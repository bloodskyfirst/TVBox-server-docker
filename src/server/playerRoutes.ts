import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import type { BrowserPlaybackType, LiveChannel, ResolvedPlay, SourceCapabilities, SourcePreference, SourceResolveResultInput } from "../shared/media";
import { resolvePlaybackExecutionPlan } from "../shared/playbackPolicy";
import type { AppSettings } from "../shared/settings";
import { isSupportedLiveInputUrl } from "./liveInput";
import { readCloudDriveLoginChallenge } from "./cloudDriveService";
import { fetchDanmakuComments } from "./danmaku";
import { classifyPlaybackError, redactPlaybackError } from "./playbackError";
import { fetchPlaybackResource } from "./playbackFetch";
import { resolveSourcePlayWithFallback, type IndirectPlayResolver } from "./indirectPlayResolver";
import { registerPlayerControlRoutes } from "./playerControlRoutes";
import { createPlayResolveCacheFromEnv, type PlayResolveCache } from "./playResolveCache";
import {
  buildProxyPlaylistUrl,
  cleanupBrowserProxySessions,
  clearBrowserOwnedProxySessions,
  createBrowserProxyStream,
  isHlsPlaylistResponse,
  isResolverStylePlaybackUrl,
  normalizeHttpProxyUrl,
  probeBrowserPlaybackType,
  probeLiveBrowserPlaybackType,
  probeRequiredBrowserPlaybackType,
  readBrowserProxySessionId,
  readBrowserTranscoderStreamId,
  refreshBrowserProxySession,
  rewriteHlsPlaylist,
  safeProxyHeaders,
  type BrowserStreamTranscoderController,
  type PlayerController,
  type PlayerRouteState
} from "./playbackRuntime";
import {
  readEpisode,
  readErrorMessage,
  readLiveChannel,
  readMediaItem,
  readPlaybackIntent,
  readPlaybackHeaders,
  readPlaybackDrm,
  readString
} from "./routeReaders";

interface PlayerRoutesSourceAdapter {
  readonly capabilities: SourceCapabilities;
  executeProxy?(
    sourceId: string,
    params: Record<string, string>,
    signal?: AbortSignal
  ): Promise<{
    body: string;
    contentType: string;
    headers?: Record<string, string>;
    statusCode: number;
  }>;
  resolvePlay(input: { playFrom?: string; playUrl: string; sourceId: string }): Promise<ResolvedPlay>;
}

interface RegisterPlayerRoutesOptions {
  adapterForRequest(request: FastifyRequest, reply: FastifyReply, subscriptionIdOverride?: string): Promise<PlayerRoutesSourceAdapter | undefined>;
  app: FastifyInstance;
  browserStreamTranscoder: BrowserStreamTranscoderController;
  indirectPlayResolver: IndirectPlayResolver;
  ipcSocket: string;
  player: PlayerController;
  port: number;
  /** 播放地址解析缓存；默认按环境变量创建，每个应用实例独立一份。 */
  playResolveCache?: PlayResolveCache;
  recordSourceResolveResult?(input: SourceResolveResultInput): Promise<SourcePreference>;
  readEffectiveSettings(): Promise<AppSettings>;
  state: PlayerRouteState;
}

function isHtmlPlaybackResponse(contentType: string, body: string): boolean {
  const normalizedType = contentType.toLowerCase();
  const normalizedBody = body.trimStart().toLowerCase();
  return normalizedType.includes("text/html") || normalizedBody.startsWith("<!doctype html") || normalizedBody.startsWith("<html");
}

function livePlaybackTypeFromFormat(format?: string): BrowserPlaybackType | undefined {
  const normalized = format?.trim().toLowerCase();
  if (normalized === "hls" || normalized === "m3u8" || normalized === "application/vnd.apple.mpegurl" || normalized === "application/x-mpegurl") {
    return "hls";
  }
  if (normalized === "flv" || normalized === "video/x-flv") return "flv";
  if (normalized === "mp4" || normalized === "video/mp4") return "mp4";
  return undefined;
}

async function resolveLiveChannelForPlayback(channel: LiveChannel, resolver: IndirectPlayResolver): Promise<LiveChannel> {
  if ((channel.parse ?? 0) <= 0) return channel;
  const resolved = await resolver({ headers: channel.headers, url: channel.url });
  return {
    ...channel,
    headers: { ...(channel.headers ?? {}), ...(resolved.headers ?? {}) },
    parse: 0,
    url: resolved.url
  };
}

const SOURCE_PROXY_PATH = "/api/player/source-proxy";
const SOURCE_PROXY_FORWARD_HEADERS = new Set(["accept-ranges", "cache-control", "content-disposition", "content-range", "etag", "last-modified"]);

function readDrpyLocalProxyParams(inputUrl: string): Record<string, string> | undefined {
  const trimmed = inputUrl.trim();
  let searchParams: URLSearchParams;
  if (/^proxy:\/\//i.test(trimmed)) {
    searchParams = new URLSearchParams(trimmed.replace(/^proxy:\/\//i, "").replace(/^\?/, ""));
  } else {
    try {
      const url = new URL(trimmed);
      const isLoopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
      if (!isLoopback || url.port !== "9978" || url.pathname !== "/proxy") return undefined;
      searchParams = url.searchParams;
    } catch {
      return undefined;
    }
  }
  const entries = [...searchParams.entries()]
    .map(([key, value]) => [key.trim().slice(0, 128), value.slice(0, 8_192)] as const)
    .filter(([key]) => Boolean(key))
    .slice(0, 64);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function buildSourceProxyPath(sourceId: string, subscriptionId: string | undefined, params: Record<string, string>): string {
  const query = new URLSearchParams(params);
  query.set("sourceId", sourceId);
  if (subscriptionId) query.set("subscriptionId", subscriptionId);
  return `${SOURCE_PROXY_PATH}?${query.toString()}`;
}

function normalizeResolvedSourceProxy(resolved: ResolvedPlay, sourceId: string, subscriptionId?: string, localPort?: number): ResolvedPlay {
  const params = readDrpyLocalProxyParams(resolved.url);
  if (!params) return resolved;
  const path = buildSourceProxyPath(sourceId, subscriptionId, params);
  return { ...resolved, url: localPort ? new URL(path, `http://127.0.0.1:${localPort}`).toString() : path };
}

function normalizeLocalPlaybackUrl(inputUrl: string, port: number): string {
  const trimmed = inputUrl.trim();
  return trimmed.startsWith(`${SOURCE_PROXY_PATH}?`) ? new URL(trimmed, `http://127.0.0.1:${port}`).toString() : trimmed;
}

function rewriteDrpyProxyBody(body: string, sourceId: string, subscriptionId?: string): string {
  if (!body.includes("127.0.0.1:9978") && !body.includes("localhost:9978") && !body.includes("proxy://")) return body;
  return body
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost):9978\/proxy\?([^\s"'<>]+)/gi, (_match, query: string) =>
      buildSourceProxyPath(sourceId, subscriptionId, Object.fromEntries(new URLSearchParams(query)))
    )
    .replace(/proxy:\/\/([^\s"'<>]+)/gi, (_match, query: string) =>
      buildSourceProxyPath(sourceId, subscriptionId, Object.fromEntries(new URLSearchParams(query)))
    );
}

function hlsUpstreamError(status: number, contentType: string, body: string): { error: string; errorCode: string; statusCode: number } | undefined {
  // 上游网关经常把 504 网页伪装成 .m3u8；必须先校验清单，再交给播放器，避免继续改写 HTML 链接。
  if (status === 504) {
    return { error: "上游线路超时", errorCode: "upstream_timeout", statusCode: 504 };
  }
  if (status < 200 || status >= 300) {
    return { error: `上游线路返回 HTTP ${status}`, errorCode: "upstream_http_error", statusCode: 502 };
  }
  if (!body.trimStart().startsWith("#EXTM3U")) {
    return isHtmlPlaybackResponse(contentType, body)
      ? { error: "上游线路返回网页，未提供 HLS 播放清单", errorCode: "invalid_hls", statusCode: 502 }
      : { error: "上游线路没有返回有效 HLS 播放清单", errorCode: "invalid_hls", statusCode: 502 };
  }
  return undefined;
}

export function registerPlayerRoutes(options: RegisterPlayerRoutesOptions): void {
  const { app, browserStreamTranscoder, player, port, state } = options;
  // 每个应用实例独占一份缓存：同一部剧重复点击直接复用上次成功结果，
  // 避开 Android Spider 源 11~15 秒解析耗时与客户端 15 秒超时的冲突。
  const playResolveCache = options.playResolveCache ?? createPlayResolveCacheFromEnv();

  app.post<{ Body: { intent?: unknown } }>("/api/player/playback-plan", async (request, reply) => {
    const intent = readPlaybackIntent(request.body?.intent);
    if (!intent) {
      reply.code(400);
      return { error: "播放计划请求无效" };
    }

    const settings = await options.readEffectiveSettings();
    const plan = resolvePlaybackExecutionPlan({
      intent,
      preferences: settings.playbackPreferences,
      sourceCapabilities: (await options.adapterForRequest(request, reply))?.capabilities
    });

    // 该接口只负责解析后续执行计划，不启动播放；真正执行仍由现有播放入口负责。
    return {
      plan,
      result: {
        status: "planned" as const
      }
    };
  });

  app.post<{ Body: { channel?: unknown; forceTranscode?: unknown } }>("/api/live/stream", async (request, reply) => {
    const requestedChannel = readLiveChannel(request.body?.channel);
    if (!requestedChannel) {
      reply.code(400);
      return { error: "channel must be a valid live channel" };
    }

    if (requestedChannel.drm) {
      reply.code(501);
      return { error: `页面播放器暂不支持 ${requestedChannel.drm.type} DRM 授权播放`, errorCode: "drm_not_supported" };
    }

    let channel: LiveChannel;
    try {
      channel = await resolveLiveChannelForPlayback(requestedChannel, options.indirectPlayResolver);
    } catch (error: unknown) {
      const detail = readErrorMessage(error, requestedChannel.click ? "当前直播 click 规则未返回可播放地址" : "直播地址解析失败");
      reply.code(502);
      return { error: redactPlaybackError(detail), errorCode: classifyPlaybackError(detail, "resolve_failed") };
    }

    if (request.body?.forceTranscode !== true) {
      let allowInsecureTls = false;
      let proxyPlaybackType: BrowserPlaybackType | undefined;
      try {
        if (isResolverStylePlaybackUrl(channel.url)) {
          // 解析器先严格校验证书，仅遇到证书错误才为当前直播会话启用自签名证书回退。
          const requiredProbe = await probeRequiredBrowserPlaybackType(channel.url, channel.headers);
          allowInsecureTls = requiredProbe.allowInsecureTls;
          proxyPlaybackType = requiredProbe.playbackType;
        } else {
          proxyPlaybackType = livePlaybackTypeFromFormat(channel.format) ?? (await probeLiveBrowserPlaybackType(channel.url, channel.headers));
        }
      } catch (error: unknown) {
        const rawDetail = readErrorMessage(error, "直播源连接失败");
        const detail = redactPlaybackError(rawDetail);
        reply.code(502);
        return { error: detail, errorCode: classifyPlaybackError(rawDetail, "resolve_failed") };
      }
      const proxyStream = createBrowserProxyStream(state, channel, channel.headers, proxyPlaybackType, "browser", port, allowInsecureTls);
      if (proxyStream) {
        state.currentSession = null;
        return { stream: proxyStream };
      }
    }

    try {
      const stream = channel.headers ? await browserStreamTranscoder.start(channel, channel.headers) : await browserStreamTranscoder.start(channel);
      state.currentSession = null;
      return { stream: { ...stream, playbackType: "transcoded" as const } };
    } catch {
      reply.code(502);
      return { error: "直播转码启动失败" };
    }
  });

  app.get<{ Params: { sessionId: string }; Querystring: { url?: unknown } }>("/api/player/proxy/:sessionId", async (request, reply) => {
    cleanupBrowserProxySessions(state);
    const session = state.browserProxySessions.get(request.params.sessionId);
    if (!session) {
      reply.code(404);
      return { error: "browser proxy session not found" };
    }

    const targetUrl = normalizeHttpProxyUrl(readString(request.query.url) || session.rootUrl);
    if (!targetUrl) {
      reply.code(400);
      return { error: "proxy url must be http or https" };
    }
    if (!session.allowedUrls.has(targetUrl)) {
      reply.code(403);
      return { error: "proxy url is not part of this playback session" };
    }
    refreshBrowserProxySession(session);

    const upstream = await fetchPlaybackResource(
      targetUrl,
      {
        headers: safeProxyHeaders(session.headers, request)
      },
      session.allowInsecureTls
    );
    const contentType = upstream.headers.get("content-type") ?? "";
    const upstreamBaseUrl = normalizeHttpProxyUrl(upstream.url) ?? targetUrl;
    session.allowedUrls.add(upstreamBaseUrl);
    if (session.forcedHlsPlaylistUrls.has(targetUrl)) {
      session.forcedHlsPlaylistUrls.add(upstreamBaseUrl);
    }
    if (session.forcedHlsPlaylistUrls.has(targetUrl) || isHlsPlaylistResponse(upstreamBaseUrl, contentType)) {
      const text = await upstream.text();
      const upstreamError = hlsUpstreamError(upstream.status, contentType, text);
      if (upstreamError) {
        request.log.warn(
          {
            contentType,
            errorCode: upstreamError.errorCode,
            status: upstream.status,
            targetUrl
          },
          "HLS upstream response rejected"
        );
        reply.code(upstreamError.statusCode);
        return { error: upstreamError.error, errorCode: upstreamError.errorCode };
      }

      reply.code(upstream.status);
      reply.type("application/vnd.apple.mpegurl");
      return rewriteHlsPlaylist(text, upstreamBaseUrl, (nextUrl) => {
        const normalizedNextUrl = normalizeHttpProxyUrl(nextUrl);
        if (!normalizedNextUrl) {
          return nextUrl;
        }
        session.allowedUrls.add(normalizedNextUrl);
        return buildProxyPlaylistUrl(session, normalizedNextUrl, port);
      });
    }

    reply.code(upstream.status);
    if (contentType) {
      reply.type(contentType);
    }

    const contentRange = upstream.headers.get("content-range");
    const acceptRanges = upstream.headers.get("accept-ranges");
    if (contentRange) {
      reply.header("content-range", contentRange);
    }
    if (acceptRanges) {
      reply.header("accept-ranges", acceptRanges);
    }

    if (!upstream.body) {
      return "";
    }

    return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]));
  });

  app.get<{ Params: { fileName: string; streamId: string } }>("/api/live/streams/:streamId/:fileName", async (request, reply) => {
    const filePath = browserStreamTranscoder.resolveFile?.(request.params.streamId, request.params.fileName);
    if (!filePath) {
      reply.code(404);
      return { error: "live stream file not found" };
    }

    try {
      await stat(filePath);
    } catch {
      reply.code(404);
      return { error: "live stream file not found" };
    }

    reply.header("cache-control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    reply.header("pragma", "no-cache");
    reply.header("expires", "0");
    reply.type(request.params.fileName.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t");
    return reply.send(createReadStream(filePath));
  });

  app.get<{ Querystring: { url?: unknown } }>("/api/player/danmaku", async (request, reply) => {
    const url = readString(request.query.url);
    if (!url) {
      reply.code(400);
      return { error: "danmaku url must be a non-empty string" };
    }
    try {
      const comments = await fetchDanmakuComments(url);
      return { comments };
    } catch (error: unknown) {
      reply.code(502);
      return { error: readErrorMessage(error, "弹幕加载失败") };
    }
  });

  app.get<{ Querystring: Record<string, unknown> }>(SOURCE_PROXY_PATH, async (request, reply) => {
    const sourceId = readString(request.query.sourceId);
    const subscriptionId = readString(request.query.subscriptionId) || undefined;
    if (!sourceId) {
      reply.code(400);
      return { error: "sourceId must be a non-empty string" };
    }
    const adapter = await options.adapterForRequest(request, reply, subscriptionId);
    if (!adapter) return { error: "invalid OmniBox subscription URL" };
    if (!adapter.executeProxy) {
      reply.code(501);
      return { error: "当前源协议不支持本地代理" };
    }

    const params = Object.fromEntries(
      Object.entries(request.query)
        .filter(([key, value]) => key !== "sourceId" && key !== "subscriptionId" && typeof value === "string")
        .map(([key, value]) => [key, String(value)] as const)
    );
    if (Object.keys(params).length === 0) {
      reply.code(400);
      return { error: "proxy params must not be empty" };
    }

    const controller = new AbortController();
    const onClose = () => controller.abort(new Error("DRPY 本地代理请求已取消"));
    request.raw.once("close", onClose);
    try {
      const response = await adapter.executeProxy(sourceId, params, controller.signal);
      reply.code(response.statusCode);
      reply.type(response.contentType);
      for (const [key, value] of Object.entries(response.headers ?? {})) {
        if (SOURCE_PROXY_FORWARD_HEADERS.has(key.toLowerCase())) reply.header(key, value);
      }
      return reply.send(rewriteDrpyProxyBody(response.body, sourceId, subscriptionId));
    } finally {
      request.raw.removeListener("close", onClose);
    }
  });

  app.post<{
    Body: { sourceId?: unknown; playUrl?: unknown; playFrom?: unknown };
    Querystring: { subscriptionId?: unknown };
  }>("/api/player/resolve", async (request, reply) => {
    const subscriptionId = readString(request.query.subscriptionId) || undefined;
    const adapter = await options.adapterForRequest(request, reply, subscriptionId);
    if (!adapter) {
      return { error: "invalid OmniBox subscription URL" };
    }

    const sourceId = readString(request.body?.sourceId);
    const playUrl = readString(request.body?.playUrl);
    const playFrom = readString(request.body?.playFrom);
    if (!sourceId || !playUrl) {
      reply.code(400);
      return { error: "sourceId and playUrl must be non-empty strings" };
    }

    try {
      const cacheInput = { subscriptionId, sourceId, playFrom: playFrom || undefined, playUrl };
      const outcome = await playResolveCache.resolve(cacheInput, async () =>
        normalizeResolvedSourceProxy(
          await resolveSourcePlayWithFallback(
            adapter,
            {
              sourceId,
              playUrl,
              playFrom: playFrom || undefined
            },
            options.indirectPlayResolver
          ),
          sourceId,
          subscriptionId
        )
      );
      // 只用响应头标记命中情况，避免给客户端响应体增加字段破坏既有断言。
      reply.header("x-baotvbox-resolve-cache", outcome.cached ? "hit" : outcome.shared ? "shared" : "miss");
      if (outcome.cached) {
        return {
          resolved: outcome.value
        };
      }
      await options.recordSourceResolveResult?.({
        subscriptionId,
        sourceId,
        succeeded: true
      });
      return {
        resolved: outcome.value
      };
    } catch (error: unknown) {
      const rawDetail = readErrorMessage(error, "播放地址解析失败");
      const detail = redactPlaybackError(rawDetail);
      const loginChallenge = readCloudDriveLoginChallenge(error);
      reply.code(loginChallenge ? 409 : 500);
      // 缺少用户登录态不是源故障，不能因此累计失败次数或暂停该源。
      if (!loginChallenge) {
        await options.recordSourceResolveResult?.({
          error: detail,
          subscriptionId,
          sourceId,
          succeeded: false
        });
      }
      return {
        error: detail,
        errorCode: classifyPlaybackError(rawDetail, "resolve_failed"),
        ...(loginChallenge ? { loginChallenge } : {})
      };
    }
  });

  app.post<{
    Body: {
      episode?: unknown;
      forceTranscode?: unknown;
      headers?: unknown;
      drm?: unknown;
      danmaku?: unknown;
      item?: unknown;
      sourceName?: unknown;
      subtitles?: unknown;
      url?: unknown;
    };
  }>("/api/player/browser-stream", async (request, reply) => {
    const url = request.body?.url;
    if (typeof url !== "string" || url.trim().length === 0) {
      reply.code(400);
      return { error: "url must be a non-empty string", errorCode: "empty_play_url" };
    }
    const playUrl = normalizeLocalPlaybackUrl(url, port);
    if (!isSupportedLiveInputUrl(playUrl)) {
      reply.code(400);
      return { error: "url must be a supported media URL" };
    }

    const item = readMediaItem(request.body?.item);
    const episode = readEpisode(request.body?.episode);
    const sourceName = readString(request.body?.sourceName) || item?.sourceId || "影视";
    const channel: LiveChannel = {
      group: "影视",
      id: `movie:${item?.sourceId ?? "raw"}:${episode?.id ?? Date.now()}`,
      name: item?.title ?? episode?.title ?? "页面播放",
      sourceName,
      url: playUrl
    };

    const playbackHeaders = readPlaybackHeaders(request.body?.headers);
    const playbackDrm = readPlaybackDrm(request.body?.drm);
    if (playbackDrm) {
      reply.code(501);
      return { error: `页面播放器暂不支持 ${playbackDrm.type} DRM 授权播放`, errorCode: "drm_not_supported" };
    }
    if (request.body?.forceTranscode !== true) {
      const proxyStream = createBrowserProxyStream(state, channel, playbackHeaders, await probeBrowserPlaybackType(playUrl, playbackHeaders), "browser", port);
      if (proxyStream) {
        return { stream: proxyStream };
      }
    }

    try {
      const transcodedStream = playbackHeaders ? await browserStreamTranscoder.start(channel, playbackHeaders) : await browserStreamTranscoder.start(channel);
      return {
        stream: {
          ...transcodedStream,
          playbackType: "transcoded" as const
        }
      };
    } catch (error: unknown) {
      reply.code(502);
      return { error: readErrorMessage(error, "页面播放转码启动失败") };
    }
  });

  app.delete<{ Querystring: { playlistUrl?: unknown } }>("/api/player/browser-stream", async (request) => {
    const playlistUrl = readString(request.query.playlistUrl);
    const proxySessionId = readBrowserProxySessionId(playlistUrl, port);
    const transcoderStreamId = readBrowserTranscoderStreamId(playlistUrl, port);

    if (proxySessionId) {
      clearBrowserOwnedProxySessions(state, proxySessionId);
    } else if (!playlistUrl) {
      clearBrowserOwnedProxySessions(state);
    }

    if (transcoderStreamId) {
      browserStreamTranscoder.stop(transcoderStreamId);
    } else if (!playlistUrl) {
      browserStreamTranscoder.stop();
    }
    return { ok: true };
  });

  registerPlayerControlRoutes({
    app,
    browserStreamTranscoder,
    ipcSocket: options.ipcSocket,
    player,
    state
  });
}
