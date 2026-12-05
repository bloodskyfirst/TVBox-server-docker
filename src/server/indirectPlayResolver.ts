import { execFile } from "node:child_process";
import type { BrowserPlaybackType, ResolvedPlay } from "../shared/media";
import { probeBrowserPlaybackType } from "./playbackRuntime";

const DEFAULT_HTML_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_YT_DLP_TIMEOUT_MS = 20_000;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_YT_DLP_OUTPUT_BYTES = 4 * 1024 * 1024;
const STATIC_MEDIA_PATH_PATTERN = /\.(?:flv|m3u8|m4v|mov|mp4|mpd|webm)$/i;

export interface IndirectPlayInput {
  headers?: Record<string, string>;
  url: string;
}

export type IndirectPlayResolver = (input: IndirectPlayInput) => Promise<ResolvedPlay>;
export type YtDlpRunner = (url: string) => Promise<unknown>;

interface CreateIndirectPlayResolverOptions {
  fetchImpl?: typeof fetch;
  htmlFetchTimeoutMs?: number;
  probePlaybackType?: (url: string, headers?: Record<string, string>) => Promise<BrowserPlaybackType | undefined>;
  runYtDlp?: YtDlpRunner;
}

interface SourcePlayAdapter {
  resolvePlay(input: SourcePlayInput): Promise<ResolvedPlay>;
}

interface SourcePlayInput {
  playFrom?: string;
  playUrl: string;
  sourceId: string;
}

export class MissingSourcePlayUrlError extends Error {
  readonly code = "source_play_url_missing";

  constructor(message = "TVBox 源解析器未返回播放地址。") {
    super(message);
    this.name = "MissingSourcePlayUrlError";
  }
}

function isMissingSourcePlayUrlError(error: unknown): error is MissingSourcePlayUrlError {
  return (
    error instanceof MissingSourcePlayUrlError ||
    (Boolean(error) && typeof error === "object" && (error as { code?: unknown }).code === "source_play_url_missing")
  );
}

function withoutSentenceTerminator(value: string): string {
  return value.trim().replace(/[。.!！]+$/u, "");
}

function unresolvedOriginalPlayUrlError(error: MissingSourcePlayUrlError, playUrl: string): MissingSourcePlayUrlError {
  const prefix = withoutSentenceTerminator(error.message) || "TVBox 源解析器未返回播放地址";
  const value = playUrl.trim();
  const hasExplicitScheme = /^[a-z][a-z\d+.-]*:/iu.test(value);
  if (!hasExplicitScheme || value.startsWith("//")) {
    return new MissingSourcePlayUrlError(`${prefix}，原始剧集地址又是相对路径，无法确定上游站点。`);
  }
  return new MissingSourcePlayUrlError(`${prefix}，原始剧集地址也不是可播放的 HTTP/HTTPS 地址。`);
}

function normalizeHttpUrl(value: string, baseUrl?: string): string | undefined {
  try {
    const url = baseUrl ? new URL(value, baseUrl) : new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function normalizedHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function mergeHeaders(...values: Array<Record<string, string> | undefined>): Record<string, string> | undefined {
  const merged = Object.assign({}, ...values.filter(Boolean));
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function containsHeader(headers: Record<string, string> | undefined, name: string): boolean {
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === name.toLowerCase());
}

function decodeEmbeddedMediaValue(value: string): string {
  return value
    .replace(/\\\//g, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/&amp;/gi, "&")
    .trim();
}

export function extractStaticMediaUrl(html: string, pageUrl: string): string | undefined {
  const patterns = [/\b(?:main|file|url)\s*[:=]\s*["']([^"']+)["']/gi, /<(?:source|video)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html))) {
      const candidate = decodeEmbeddedMediaValue(match[1] ?? "");
      const resolved = normalizeHttpUrl(candidate, pageUrl);
      if (!resolved) {
        continue;
      }
      try {
        if (STATIC_MEDIA_PATH_PATTERN.test(new URL(resolved).pathname)) {
          return resolved;
        }
      } catch {
        // 单个候选地址无效时继续检查页面中的其它静态媒体字段。
      }
    }
  }
  return undefined;
}

async function readLimitedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    return "";
  }

  const decoder = new TextDecoder();
  let bytesRead = 0;
  let text = "";
  try {
    while (bytesRead < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      const remaining = MAX_HTML_BYTES - bytesRead;
      const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
      text += decoder.decode(chunk, { stream: true });
      bytesRead += chunk.byteLength;
      if (value.byteLength > remaining) {
        break;
      }
    }
    text += decoder.decode();
    return text;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function extractMediaFromHtml(input: IndirectPlayInput, fetchImpl: typeof fetch, timeoutMs: number): Promise<ResolvedPlay | undefined> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("网页播放地址探测超时")), timeoutMs);
  timeoutId.unref?.();
  try {
    const requestHeaders = new Headers(input.headers);
    if (!requestHeaders.has("accept")) {
      requestHeaders.set("accept", "text/html,application/xhtml+xml,*/*;q=0.8");
    }
    const response = await fetchImpl(input.url, {
      headers: Object.fromEntries(requestHeaders.entries()),
      redirect: "follow",
      signal: controller.signal
    });
    if (!response.ok) {
      return undefined;
    }

    const finalPageUrl = normalizeHttpUrl(response.url) ?? input.url;
    const mediaUrl = extractStaticMediaUrl(await readLimitedText(response), finalPageUrl);
    if (!mediaUrl) {
      return undefined;
    }

    const refererHeaders = containsHeader(input.headers, "referer") ? undefined : { Referer: finalPageUrl };
    return {
      headers: mergeHeaders(input.headers, refererHeaders),
      parse: 0,
      url: mediaUrl
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function defaultRunYtDlp(url: string): Promise<unknown> {
  const binary = process.env.YT_DLP_BINARY?.trim() || "yt-dlp";
  const args = [
    "--no-playlist",
    "--no-warnings",
    "--skip-download",
    "--socket-timeout",
    "10",
    "--format",
    "best[protocol^=m3u8]/best[ext=mp4]/best",
    "--dump-single-json",
    url
  ];

  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        encoding: "utf8",
        maxBuffer: MAX_YT_DLP_OUTPUT_BYTES,
        timeout: DEFAULT_YT_DLP_TIMEOUT_MS,
        windowsHide: true
      },
      (error, stdout) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            reject(new Error("网页解析需要 yt-dlp，但当前运行环境未安装。"));
            return;
          }
          reject(new Error("yt-dlp 未能解析该网页地址。"));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("yt-dlp 返回了无效的解析结果。"));
        }
      }
    );
  });
}

function parseYtDlpResult(input: unknown, inheritedHeaders?: Record<string, string>): ResolvedPlay | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }

  const result = input as {
    http_headers?: unknown;
    requested_downloads?: unknown;
    url?: unknown;
  };
  const requestedDownloads = Array.isArray(result.requested_downloads) ? result.requested_downloads : [];
  const requestedDownload = requestedDownloads.find(
    (item): item is { http_headers?: unknown; url?: unknown } =>
      Boolean(item) && typeof item === "object" && typeof (item as { url?: unknown }).url === "string"
  );
  const url = normalizeHttpUrl(typeof result.url === "string" ? result.url : typeof requestedDownload?.url === "string" ? requestedDownload.url : "");
  if (!url) {
    return undefined;
  }

  return {
    headers: mergeHeaders(inheritedHeaders, normalizedHeaders(result.http_headers), normalizedHeaders(requestedDownload?.http_headers)),
    parse: 0,
    url
  };
}

export function createIndirectPlayResolver(options: CreateIndirectPlayResolverOptions = {}): IndirectPlayResolver {
  const fetchImpl = options.fetchImpl ?? fetch;
  const htmlFetchTimeoutMs = options.htmlFetchTimeoutMs ?? DEFAULT_HTML_FETCH_TIMEOUT_MS;
  const probePlaybackType = options.probePlaybackType ?? probeBrowserPlaybackType;
  const runYtDlp = options.runYtDlp ?? defaultRunYtDlp;

  return async (input) => {
    const url = normalizeHttpUrl(input.url.trim());
    if (!url) {
      throw new Error("间接播放地址必须使用 HTTP 或 HTTPS。");
    }

    const playbackType = await probePlaybackType(url, input.headers);
    if (playbackType) {
      return {
        headers: mergeHeaders(input.headers),
        parse: 0,
        url
      };
    }

    try {
      const staticResult = await extractMediaFromHtml({ headers: input.headers, url }, fetchImpl, htmlFetchTimeoutMs);
      if (staticResult) {
        return staticResult;
      }
    } catch {
      // 静态 HTML 探测失败时仍允许 yt-dlp 尝试；最终错误由统一解析结果给出。
    }

    const ytDlpResult = parseYtDlpResult(await runYtDlp(url), input.headers);
    if (!ytDlpResult) {
      throw new Error("网页解析器未返回可播放地址。");
    }
    return ytDlpResult;
  };
}

export async function resolveSourcePlayWithFallback(
  adapter: SourcePlayAdapter,
  input: SourcePlayInput,
  indirectResolver: IndirectPlayResolver
): Promise<ResolvedPlay> {
  let resolved: ResolvedPlay;
  try {
    resolved = await adapter.resolvePlay(input);
  } catch (error: unknown) {
    if (!isMissingSourcePlayUrlError(error)) {
      throw error;
    }
    if (!normalizeHttpUrl(input.playUrl.trim())) {
      throw unresolvedOriginalPlayUrlError(error, input.playUrl);
    }
    return indirectResolver({ url: input.playUrl });
  }

  // parse=0 明确表示源已经返回最终媒体；其它响应再经过探测，兼容网页解析地址和无扩展名媒体直链。
  if (resolved.parse === 0) {
    return resolved;
  }
  const indirect = await indirectResolver({ headers: resolved.headers, url: resolved.url });
  // 字幕、弹幕、解析器来源和格式属于 playerContent 元数据；网页探测只替换最终 URL/请求头，不能把这些字段丢掉。
  return { ...resolved, ...indirect, parse: 0 };
}
