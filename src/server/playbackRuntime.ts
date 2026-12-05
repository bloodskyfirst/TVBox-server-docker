import type { FastifyRequest } from "fastify";
import type { BrowserPlaybackType, LiveChannel, LiveStream, PlaybackSession, PlaybackSubtitle, PlayerStatus } from "../shared/media";
import { fetchPlaybackResource } from "./playbackFetch";
import { readHeaderString, readPlaybackHeaders, readString } from "./routeReaders";

/** 历史播放控制接口的跳转模式；原定义随 mpv 播放器退役迁移至此。 */
export type MpvSeekMode = "absolute" | "relative";

const BROWSER_PROXY_SESSION_MAX_COUNT = 128;
const BROWSER_PROXY_SESSION_TTL_MS = 30 * 60 * 1000;
const BROWSER_PLAYBACK_PROBE_BYTES = 4096;
const BROWSER_PLAYBACK_PROBE_TIMEOUT_MS = 2500;
const LIVE_HLS_PROBE_TIMEOUT_MS = 1500;
const PLAYBACK_PROXY_HEADER_ALLOWLIST = new Set(["accept", "cookie", "origin", "referer", "user-agent"]);
// 动态脚本通常返回重定向或播放清单，不能按普通媒体直链处理，需要先探测实际媒体类型。
const RESOLVER_STYLE_PATH_PATTERN = /\.(?:asp|aspx|cgi|do|jsp|php\d*)(?:$|\/)/i;

interface BrowserPlaybackProbeOptions {
  requireRecognizedMedia?: boolean;
}

export interface BrowserProxySession {
  allowInsecureTls: boolean;
  allowedUrls: Set<string>;
  expiresAtMs: number;
  forcedHlsPlaylistUrls: Set<string>;
  headers?: Record<string, string>;
  id: string;
  owner: "browser" | "player";
  rootUrl: string;
  startedAt: string;
}

export interface RequiredBrowserPlaybackProbe {
  allowInsecureTls: boolean;
  playbackType: BrowserPlaybackType;
}

export interface PlayerRouteState {
  browserProxyCounter: number;
  browserProxySessions: Map<string, BrowserProxySession>;
  currentSession: PlaybackSession | null;
}

export interface PlayerController {
  getStatus(): Promise<PlayerStatus>;
  pause(): Promise<void>;
  play(url: string, headers?: Record<string, string>, volumePercent?: number, isLive?: boolean, subtitles?: PlaybackSubtitle[]): Promise<void> | void;
  resume(): Promise<void>;
  seek(seconds: number, mode: MpvSeekMode): Promise<void>;
  setVolume(volumePercent: number): Promise<void>;
  stop(): Promise<void> | void;
  isRunning(): boolean;
}

export interface BrowserStreamTranscoderController {
  isRunning?(): boolean;
  resolveFile?(streamId: string, fileName: string): string | undefined;
  start(channel: LiveChannel, headers?: Record<string, string>): Promise<LiveStream>;
  stop(streamId?: string): Promise<void> | void;
}

export function createPlayerRouteState(): PlayerRouteState {
  return {
    browserProxyCounter: 0,
    browserProxySessions: new Map<string, BrowserProxySession>(),
    currentSession: null
  };
}

export async function stopPlayerRouteResources(
  state: PlayerRouteState,
  browserStreamTranscoder: BrowserStreamTranscoderController,
  player: PlayerController
): Promise<void> {
  state.browserProxySessions.clear();
  state.currentSession = null;
  // 任一媒体进程清理失败时仍要尝试停止另一个进程，最后再把首个错误交给关闭链处理。
  const results = await Promise.allSettled([Promise.resolve().then(() => browserStreamTranscoder.stop()), Promise.resolve().then(() => player.stop())]);
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure) {
    throw failure.reason;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function inferBrowserPlaybackType(inputUrl: string): BrowserPlaybackType | undefined {
  try {
    const url = new URL(inputUrl.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return undefined;
    }

    const path = url.pathname.toLowerCase();
    if (path.endsWith(".m3u8")) {
      return "hls";
    }
    if (path.endsWith(".flv")) {
      return "flv";
    }
    if (path.endsWith(".mp4") || path.endsWith(".m4v") || path.endsWith(".mov")) {
      return "mp4";
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeHttpProxyUrl(inputUrl: string): string | undefined {
  try {
    const url = new URL(inputUrl.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function isResolverStylePlaybackUrl(inputUrl: string): boolean {
  try {
    const url = new URL(inputUrl.trim());
    return (url.protocol === "http:" || url.protocol === "https:") && RESOLVER_STYLE_PATH_PATTERN.test(url.pathname);
  } catch {
    return false;
  }
}

function containsLikelyH265Signal(value: string): boolean {
  return /(?:h265|hevc|hvc1|hev1|hd265|videocodec\s*=\s*h265)/i.test(value);
}

export async function probeLiveBrowserPlaybackType(inputUrl: string, headers?: Record<string, string>): Promise<BrowserPlaybackType | undefined> {
  const knownType = inferBrowserPlaybackType(inputUrl);
  if (knownType) {
    return knownType;
  }

  const targetUrl = normalizeHttpProxyUrl(inputUrl);
  if (!targetUrl) {
    return undefined;
  }

  try {
    const response = await fetch(targetUrl, {
      headers: { accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*", ...safePlaybackHeaders(headers) },
      signal: AbortSignal.timeout(LIVE_HLS_PROBE_TIMEOUT_MS)
    });
    const contentType = response.headers.get("content-type") ?? "";
    const headerType = inferBrowserPlaybackTypeFromContentType(contentType);
    if (headerType && headerType !== "hls") {
      return headerType;
    }

    const text = await response.text();
    if (containsLikelyH265Signal(`${response.url}\n${text}`)) {
      return "transcoded";
    }
    if (headerType === "hls" || text.trimStart().startsWith("#EXTM3U")) {
      return "hls";
    }
  } catch {
    // 预探测只是优化 H.265 直播兜底；网络失败时维持快速直通策略。
  }

  return "hls";
}

export function isHlsPlaylistResponse(targetUrl: string, contentType: string): boolean {
  return /\.m3u8(?:$|[?#])/i.test(targetUrl) || /application\/(vnd\.apple\.mpegurl|x-mpegurl)/i.test(contentType);
}

function inferBrowserPlaybackTypeFromContentType(contentType: string): BrowserPlaybackType | undefined {
  const normalized = contentType.toLowerCase();
  if (/application\/(vnd\.apple\.mpegurl|x-mpegurl)/i.test(normalized) || normalized.includes("m3u8")) {
    return "hls";
  }
  if (normalized.includes("video/mp4")) {
    return "mp4";
  }
  if (normalized.includes("video/x-flv") || normalized.includes("video/flv")) {
    return "flv";
  }
  return undefined;
}

function inferBrowserPlaybackTypeFromSample(sample: Uint8Array): BrowserPlaybackType | undefined {
  const text = new TextDecoder().decode(sample.slice(0, BROWSER_PLAYBACK_PROBE_BYTES));
  if (/#extm3u|#ext-x-/i.test(text)) {
    return "hls";
  }
  if (text.startsWith("FLV")) {
    return "flv";
  }
  if (sample.length >= 12 && sample[4] === 0x66 && sample[5] === 0x74 && sample[6] === 0x79 && sample[7] === 0x70) {
    return "mp4";
  }
  return undefined;
}

function safePlaybackHeaders(headers: Record<string, string> | undefined, range?: string): Record<string, string> {
  const nextHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(readPlaybackHeaders(headers) ?? {})) {
    if (PLAYBACK_PROXY_HEADER_ALLOWLIST.has(key.toLowerCase())) {
      nextHeaders[key] = value;
    }
  }
  if (range) {
    nextHeaders.Range = range;
  }
  return nextHeaders;
}

export function safeProxyHeaders(headers: Record<string, string> | undefined, request: FastifyRequest): Record<string, string> {
  return safePlaybackHeaders(headers, readHeaderString(request.headers.range));
}

async function readResponseSample(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    return new Uint8Array();
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (totalBytes < maxBytes) {
    const { done, value } = await reader.read();
    if (done || !value) {
      break;
    }

    const remainingBytes = maxBytes - totalBytes;
    const nextChunk = value.byteLength > remainingBytes ? value.slice(0, remainingBytes) : value;
    chunks.push(nextChunk);
    totalBytes += nextChunk.byteLength;
    if (value.byteLength > remainingBytes) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }

  const sample = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    sample.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return sample;
}

function readPlaybackProbeErrorChain(error: unknown): string[] {
  const messages: string[] = [];
  const visited = new Set<unknown>();
  let current = error;

  // Node fetch 会把 TLS、连接超时等真实原因放在 cause 中；同时兼容浏览器风格的 DOMException。
  while (current && !visited.has(current) && messages.length < 4) {
    visited.add(current);
    if (current instanceof Error) {
      messages.push(`${current.name}: ${current.message}`);
      current = (current as Error & { cause?: unknown }).cause;
      continue;
    }
    if (typeof current === "object") {
      const errorLike = current as { cause?: unknown; message?: unknown; name?: unknown };
      if (typeof errorLike.message === "string") {
        const name = typeof errorLike.name === "string" ? errorLike.name : "Error";
        messages.push(`${name}: ${errorLike.message}`);
      }
      current = errorLike.cause;
      continue;
    }
    if (typeof current === "string") {
      messages.push(current);
    }
    break;
  }

  return messages;
}

function isPlaybackCertificateError(error: unknown): boolean {
  const normalized = readPlaybackProbeErrorChain(error).join(" ").toLowerCase();
  return (
    normalized.includes("self-signed") ||
    normalized.includes("certificate") ||
    normalized.includes("cert_has_expired") ||
    normalized.includes("unable to verify") ||
    normalized.includes("unable_to_verify") ||
    normalized.includes("直播源证书异常")
  );
}

function createRequiredPlaybackProbeError(error: unknown): Error {
  const messages = readPlaybackProbeErrorChain(error);
  const existingSourceMessage = messages.map((message) => message.replace(/^[A-Za-z]+Error:\s*/, "").trim()).find((message) => message.startsWith("直播源"));
  if (existingSourceMessage) {
    return new Error(existingSourceMessage);
  }

  const normalized = messages.join(" ").toLowerCase();
  if (isPlaybackCertificateError(error)) {
    return new Error("直播源证书异常");
  }
  if (
    normalized.includes("aborterror") ||
    normalized.includes("timed out") ||
    normalized.includes("timeout") ||
    normalized.includes("etimedout") ||
    normalized.includes("und_err_connect_timeout")
  ) {
    return new Error("直播源连接超时");
  }

  return new Error("直播源连接失败");
}

async function probeBrowserPlaybackTypeOnce(
  targetUrl: string,
  headers: Record<string, string> | undefined,
  options: BrowserPlaybackProbeOptions,
  allowInsecureTls: boolean
): Promise<BrowserPlaybackType | undefined> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BROWSER_PLAYBACK_PROBE_TIMEOUT_MS);
  try {
    const response = await fetchPlaybackResource(
      targetUrl,
      {
        headers: safePlaybackHeaders(headers, `bytes=0-${BROWSER_PLAYBACK_PROBE_BYTES - 1}`),
        signal: controller.signal
      },
      allowInsecureTls
    );
    if (options.requireRecognizedMedia && !response.ok) {
      throw new Error(`直播源返回 HTTP ${response.status}`);
    }
    const headerType = inferBrowserPlaybackTypeFromContentType(response.headers.get("content-type") ?? "");
    if (headerType) {
      return headerType;
    }

    const sample = await readResponseSample(response, BROWSER_PLAYBACK_PROBE_BYTES);
    const sampleType = inferBrowserPlaybackTypeFromSample(sample);
    if (!sampleType && options.requireRecognizedMedia) {
      throw new Error("直播源未返回可播放媒体流");
    }
    return sampleType;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function probeBrowserPlaybackType(
  inputUrl: string,
  headers?: Record<string, string>,
  options: BrowserPlaybackProbeOptions = {}
): Promise<BrowserPlaybackType | undefined> {
  const knownType = inferBrowserPlaybackType(inputUrl);
  if (knownType) {
    return knownType;
  }
  const targetUrl = normalizeHttpProxyUrl(inputUrl);
  if (!targetUrl) {
    return undefined;
  }

  try {
    return await probeBrowserPlaybackTypeOnce(targetUrl, headers, options, false);
  } catch (error: unknown) {
    if (options.requireRecognizedMedia) {
      throw createRequiredPlaybackProbeError(error);
    }
    return undefined;
  }
}

export async function probeRequiredBrowserPlaybackType(inputUrl: string, headers?: Record<string, string>): Promise<RequiredBrowserPlaybackProbe> {
  const knownType = inferBrowserPlaybackType(inputUrl);
  if (knownType) {
    return { allowInsecureTls: false, playbackType: knownType };
  }
  const targetUrl = normalizeHttpProxyUrl(inputUrl);
  if (!targetUrl) {
    throw new Error("直播源连接失败");
  }

  try {
    const playbackType = await probeBrowserPlaybackTypeOnce(targetUrl, headers, { requireRecognizedMedia: true }, false);
    if (!playbackType) {
      throw new Error("直播源未返回可播放媒体流");
    }
    return { allowInsecureTls: false, playbackType };
  } catch (error: unknown) {
    if (!isPlaybackCertificateError(error)) {
      throw createRequiredPlaybackProbeError(error);
    }
  }

  try {
    // 仅证书校验失败才重试；超时、HTTP 错误和无效媒体不会放宽 TLS。
    const playbackType = await probeBrowserPlaybackTypeOnce(targetUrl, headers, { requireRecognizedMedia: true }, true);
    if (!playbackType) {
      throw new Error("直播源未返回可播放媒体流");
    }
    return { allowInsecureTls: true, playbackType };
  } catch (error: unknown) {
    throw createRequiredPlaybackProbeError(error);
  }
}

export function rewriteHlsPlaylist(playlist: string, baseUrl: string, createProxyUrl: (targetUrl: string) => string): string {
  return playlist
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return line;
      }

      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
          try {
            return `URI="${createProxyUrl(new URL(uri, baseUrl).toString())}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }

      try {
        return createProxyUrl(new URL(trimmed, baseUrl).toString());
      } catch {
        return line;
      }
    })
    .join("\n");
}

export function cleanupBrowserProxySessions(state: PlayerRouteState): void {
  const now = Date.now();
  for (const [sessionId, session] of state.browserProxySessions) {
    if (session.expiresAtMs <= now) {
      state.browserProxySessions.delete(sessionId);
    }
  }
  while (state.browserProxySessions.size > BROWSER_PROXY_SESSION_MAX_COUNT) {
    const oldestSessionId = state.browserProxySessions.keys().next().value as string | undefined;
    if (!oldestSessionId) {
      break;
    }
    state.browserProxySessions.delete(oldestSessionId);
  }
}

export function refreshBrowserProxySession(session: BrowserProxySession): void {
  session.expiresAtMs = Date.now() + BROWSER_PROXY_SESSION_TTL_MS;
}

export function clearBrowserOwnedProxySessions(state: PlayerRouteState, targetSessionId?: string): void {
  if (targetSessionId) {
    const session = state.browserProxySessions.get(targetSessionId);
    if (session?.owner === "browser") {
      state.browserProxySessions.delete(targetSessionId);
    }
    return;
  }

  for (const [sessionId, session] of state.browserProxySessions) {
    if (session.owner === "browser") {
      state.browserProxySessions.delete(sessionId);
    }
  }
}

function buildBrowserProxyUrl(sessionId: string, targetUrl: string): string {
  return `/api/player/proxy/${encodeURIComponent(sessionId)}?url=${encodeURIComponent(targetUrl)}`;
}

export function buildLocalBrowserProxyUrl(proxyPath: string, port: number): string {
  return new URL(proxyPath, `http://127.0.0.1:${port}`).toString();
}

function readPlaybackStreamUrl(value: unknown, port: number): URL | undefined {
  const text = readString(value);
  if (!text) {
    return undefined;
  }

  try {
    return new URL(text, `http://127.0.0.1:${port}`);
  } catch {
    return undefined;
  }
}

export function readBrowserProxySessionId(value: unknown, port: number): string | undefined {
  const url = readPlaybackStreamUrl(value, port);
  const match = url?.pathname.match(/^\/api\/player\/proxy\/([^/]+)$/);
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

export function readBrowserTranscoderStreamId(value: unknown, port: number): string | undefined {
  const url = readPlaybackStreamUrl(value, port);
  const match = url?.pathname.match(/^\/api\/live\/streams\/([^/]+)\/index\.m3u8$/);
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

export function buildProxyPlaylistUrl(session: BrowserProxySession, targetUrl: string, port: number): string {
  const proxyPath = buildBrowserProxyUrl(session.id, targetUrl);
  return session.owner === "player" ? buildLocalBrowserProxyUrl(proxyPath, port) : proxyPath;
}

export function createBrowserProxyStream(
  state: PlayerRouteState,
  channel: LiveChannel,
  headers: Record<string, string> | undefined,
  forcedPlaybackType: BrowserPlaybackType | undefined,
  owner: BrowserProxySession["owner"],
  _port: number,
  allowInsecureTls = false
): LiveStream | undefined {
  const playbackType = forcedPlaybackType ?? inferBrowserPlaybackType(channel.url);
  if (!playbackType || playbackType === "transcoded") {
    return undefined;
  }
  const rootUrl = normalizeHttpProxyUrl(channel.url);
  if (!rootUrl) {
    return undefined;
  }

  cleanupBrowserProxySessions(state);
  state.browserProxyCounter += 1;
  const startedAt = nowIso();
  const sessionId = `proxy-${Date.now()}-${state.browserProxyCounter}`;
  state.browserProxySessions.set(sessionId, {
    allowInsecureTls,
    allowedUrls: new Set([rootUrl]),
    expiresAtMs: Date.now() + BROWSER_PROXY_SESSION_TTL_MS,
    forcedHlsPlaylistUrls: playbackType === "hls" ? new Set([rootUrl]) : new Set(),
    headers,
    id: sessionId,
    owner,
    rootUrl,
    startedAt
  });
  return {
    channel,
    id: sessionId,
    playbackType,
    playlistUrl: buildBrowserProxyUrl(sessionId, rootUrl),
    startedAt
  };
}
