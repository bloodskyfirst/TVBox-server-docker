import { describe, expect, it } from "vitest";
import { classifyPlaybackError, redactPlaybackError } from "../../src/server/playbackError";

describe("playback error helpers", () => {
  it.each([
    ["源返回空播放地址", "empty_play_url"],
    ["EACCES: permission denied, open /dev/snd/pcm0p", "device_unavailable"],
    ["[ffmpeg] https: HTTP error 403 Forbidden", "http_forbidden"],
    ["upstream returned HTTP 404 Not Found", "http_not_found"],
    ["source request timed out after 8000ms", "source_timeout"]
  ] as const)("classifies %s", (message, errorCode) => {
    expect(classifyPlaybackError(message, "resolve_failed")).toBe(errorCode);
  });

  it("keeps unknown playback errors on the caller supplied fallback code", () => {
    expect(classifyPlaybackError("browser stream ended unexpectedly", "transcode_failed")).toBe("transcode_failed");
  });

  it("classifies upstream certificate failures as source resolution errors", () => {
    expect(classifyPlaybackError("直播源证书异常", "transcode_failed")).toBe("resolve_failed");
  });

  it("redacts playback URLs and query secrets before details are exposed", () => {
    const detail = redactPlaybackError("failed https://cdn.example/video.m3u8?token=secret&sign=hidden");

    expect(detail).toBe("failed https://cdn.example/video.m3u8?[redacted]");
    expect(detail).not.toContain("secret");
    expect(detail).not.toContain("hidden");
  });
});
