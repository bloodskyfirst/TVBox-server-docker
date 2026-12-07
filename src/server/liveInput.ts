export const SUPPORTED_LIVE_INPUT_PROTOCOLS = [
  "http:",
  "https:",
  "rtmp:",
  "rtmps:",
  "rtsp:",
  "srt:",
  "udp:",
  "rtp:"
] as const;

export type LiveInputProtocol = (typeof SUPPORTED_LIVE_INPUT_PROTOCOLS)[number];

const supportedProtocolSet = new Set<string>(SUPPORTED_LIVE_INPUT_PROTOCOLS);
const MAX_LIVE_INPUT_URL_LENGTH = 4096;
const allowedFfmpegHeaderNames = new Set(["accept", "cookie", "origin", "range", "referer", "user-agent"]);

export function getLiveInputProtocol(inputUrl: string): LiveInputProtocol | undefined {
  const normalizedUrl = inputUrl.trim();
  if (!normalizedUrl || normalizedUrl.length > MAX_LIVE_INPUT_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(normalizedUrl)) {
    return undefined;
  }

  try {
    const protocol = new URL(normalizedUrl).protocol.toLowerCase();
    return supportedProtocolSet.has(protocol) ? (protocol as LiveInputProtocol) : undefined;
  } catch {
    return undefined;
  }
}

export function isSupportedLiveInputUrl(inputUrl: string): boolean {
  return getLiveInputProtocol(inputUrl) !== undefined;
}

function buildFfmpegHeaderArgs(headers: Record<string, string> | undefined): string[] {
  if (!headers) {
    return [];
  }

  const headerLines = Object.entries(headers)
    .map(([key, value]) => [key.trim(), value.trim()] as const)
    .filter(([key, value]) => allowedFfmpegHeaderNames.has(key.toLowerCase()) && value.length > 0 && !/[\r\n]/.test(value))
    .map(([key, value]) => `${key}: ${value}`);

  if (headerLines.length === 0) {
    return [];
  }

  // FFmpeg 的 -headers 需要用 CRLF 结尾的完整头集合，主要用于带 Referer/Cookie 的影视源。
  return ["-headers", `${headerLines.join("\r\n")}\r\n`];
}

export function buildFfmpegLiveInputArgs(inputUrl: string, headers?: Record<string, string>): string[] {
  const protocol = getLiveInputProtocol(inputUrl);
  if (!protocol) {
    throw new Error("unsupported live input protocol");
  }

  if (protocol === "http:" || protocol === "https:") {
    return [
      // HTTP/HLS/HTTP-FLV 源断线较常见，使用 FFmpeg 的 HTTP reconnect 选项自动重连。
      "-reconnect",
      "1",
      "-reconnect_streamed",
      "1",
      "-reconnect_delay_max",
      "5",
      ...buildFfmpegHeaderArgs(headers),
      "-i",
      inputUrl
    ];
  }

  if (protocol === "rtsp:") {
    return [
      // RTSP 默认 UDP 容易被家用网络/NAS 环境丢包，优先 TCP 更稳。
      "-rtsp_transport",
      "tcp",
      "-i",
      inputUrl
    ];
  }

  return ["-i", inputUrl];
}
