import type { PlaybackErrorCode } from "../shared/playbackPolicy";

const sensitiveFieldPattern = /\b(token|access_token|auth|auth_key|key|sign|signature|expires|expire)=([^\s&]+)/gi;
const playbackUrlPattern = /\b(?:https?|rtmps?|rtsp|srt|udp|rtp):\/\/[^\s"'<>]+/gi;

function redactPlaybackUrl(value: string): string {
  const trailingMatch = value.match(/[),.;]+$/);
  const trailingText = trailingMatch?.[0] ?? "";
  const urlText = trailingText ? value.slice(0, -trailingText.length) : value;

  try {
    const url = new URL(urlText);
    if (!url.search && !url.hash && !url.username && !url.password) {
      return value;
    }

    const authPrefix = url.username || url.password ? `${url.protocol}//[redacted]@` : `${url.protocol}//`;
    const port = url.port ? `:${url.port}` : "";
    const search = url.search ? "?[redacted]" : "";
    const hash = url.hash ? "#[redacted]" : "";
    return `${authPrefix}${url.hostname}${port}${url.pathname}${search}${hash}${trailingText}`;
  } catch {
    return value.replace(/\?([^\s"'<>]+)/, "?[redacted]");
  }
}

export function redactPlaybackError(value: string): string {
  return value.replace(playbackUrlPattern, redactPlaybackUrl).replace(sensitiveFieldPattern, "$1=[redacted]");
}

export function classifyPlaybackError(value: unknown, fallback: PlaybackErrorCode): PlaybackErrorCode {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  const normalized = text.toLowerCase();

  if (
    normalized.includes("空播放地址") ||
    normalized.includes("empty play url") ||
    normalized.includes("empty playback url") ||
    normalized.includes("non-empty string")
  ) {
    return "empty_play_url";
  }

  if (
    normalized.includes("/dev/snd") ||
    normalized.includes("/dev/input") ||
    normalized.includes("device unavailable") ||
    normalized.includes("permission denied") ||
    normalized.includes("eacces") ||
    normalized.includes("eperm")
  ) {
    return "device_unavailable";
  }

  if (/\b403\b/.test(normalized) || normalized.includes("forbidden")) {
    return "http_forbidden";
  }

  if (/\b404\b/.test(normalized) || normalized.includes("not found")) {
    return "http_not_found";
  }

  if (
    normalized.includes("直播源证书") ||
    normalized.includes("self-signed certificate") ||
    normalized.includes("certificate in certificate chain") ||
    normalized.includes("cert_has_expired") ||
    normalized.includes("unable to verify")
  ) {
    return "resolve_failed";
  }

  if (
    normalized.includes("source request timed out") ||
    normalized.includes("源请求超时") ||
    normalized.includes("超时") ||
    normalized.includes("timed out") ||
    normalized.includes("timeout") ||
    normalized.includes("etimedout") ||
    normalized.includes("aborterror")
  ) {
    return "source_timeout";
  }

  return fallback;
}
