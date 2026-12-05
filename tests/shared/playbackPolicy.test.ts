import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYBACK_PREFERENCES } from "../../src/shared/settings";
import {
  inferPlaybackContentType,
  isPlaybackExecutionResult,
  PLAYBACK_FALLBACK_MATRIX,
  resolvePlaybackExecutionPlan,
  resolvePlaybackPlan,
  type PlaybackExecutionResult
} from "../../src/shared/playbackPolicy";

describe("playback policy", () => {
  it("defaults every content type to browser playback", () => {
    expect(resolvePlaybackPlan({ contentType: "live", preferences: DEFAULT_PLAYBACK_PREFERENCES, surface: "display" })).toMatchObject({
      target: "browser"
    });
    expect(resolvePlaybackPlan({ contentType: "video", preferences: DEFAULT_PLAYBACK_PREFERENCES, surface: "display" })).toMatchObject({
      target: "browser"
    });
    expect(resolvePlaybackPlan({ contentType: "music", preferences: DEFAULT_PLAYBACK_PREFERENCES, surface: "display" })).toMatchObject({
      target: "browser"
    });
    expect(resolvePlaybackPlan({ contentType: "audiobook", preferences: DEFAULT_PLAYBACK_PREFERENCES, surface: "display" })).toMatchObject({
      target: "browser"
    });
    expect(resolvePlaybackPlan({ contentType: "live", preferences: DEFAULT_PLAYBACK_PREFERENCES, surface: "console" })).toMatchObject({
      target: "browser"
    });
  });

  it("resolves the console preference map and always targets the browser", () => {
    const preferences = {
      ...DEFAULT_PLAYBACK_PREFERENCES,
      console: {
        ...DEFAULT_PLAYBACK_PREFERENCES.console,
        video: "auto" as const
      },
      transcodeOnBrowserFailure: false
    };

    expect(resolvePlaybackPlan({ contentType: "live", preferences, surface: "display" })).toEqual({
      contentType: "live",
      mode: "browser",
      surface: "display",
      target: "browser",
      transcodeOnBrowserFailure: false
    });
    expect(resolvePlaybackPlan({ contentType: "video", preferences, surface: "console" })).toMatchObject({
      mode: "auto",
      target: "browser"
    });
  });

  it("infers music and audiobook media before falling back to video", () => {
    expect(inferPlaybackContentType({ title: "周杰伦 MV 合集", tags: [] })).toBe("music");
    expect(inferPlaybackContentType({ title: "三体广播剧", tags: ["科幻"] })).toBe("audiobook");
    expect(inferPlaybackContentType({ title: "纪录片", tags: ["电影"] })).toBe("video");
  });

  it("describes browser playback execution order without changing the legacy plan", () => {
    const plan = resolvePlaybackExecutionPlan({
      intent: {
        contentType: "live",
        kind: "preview",
        surface: "display"
      },
      preferences: DEFAULT_PLAYBACK_PREFERENCES
    });

    expect(plan).toMatchObject({
      contentType: "live",
      executionTarget: "browser",
      intent: {
        contentType: "live",
        kind: "preview",
        surface: "display"
      },
      mode: "browser",
      surface: "display",
      target: "browser"
    });
    expect(plan.deliveryOrder).toEqual(["direct", "proxy", "transcode"]);
    expect(plan.fallbackOrder).toEqual([]);
  });

  it("keeps a single browser execution target without fallback targets", () => {
    const plan = resolvePlaybackExecutionPlan({
      intent: {
        contentType: "live",
        kind: "live",
        surface: "console"
      },
      preferences: DEFAULT_PLAYBACK_PREFERENCES
    });

    expect(plan).toMatchObject({
      deliveryOrder: ["direct", "proxy", "transcode"],
      executionTarget: "browser",
      fallbackOrder: [],
      target: "browser"
    });
    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "video",
          kind: "queue-continuation",
          surface: "console"
        },
        preferences: DEFAULT_PLAYBACK_PREFERENCES
      })
    ).toMatchObject({
      executionTarget: "browser",
      fallbackOrder: [],
      target: "browser"
    });
  });

  it("keeps browser transcode fallback controlled by playback preferences", () => {
    const preferences = {
      ...DEFAULT_PLAYBACK_PREFERENCES,
      transcodeOnBrowserFailure: false
    };

    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "video",
          kind: "episode",
          surface: "console"
        },
        preferences
      }).deliveryOrder
    ).toEqual(["direct", "proxy"]);
  });

  it("uses adapter capabilities and resolved play metadata to choose delivery order", () => {
    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "video",
          kind: "episode",
          surface: "console"
        },
        preferences: DEFAULT_PLAYBACK_PREFERENCES,
        resolved: {
          headers: {
            Referer: "https://site.example/"
          },
          url: "https://media.example/index.m3u8"
        }
      }).deliveryOrder
    ).toEqual(["proxy", "transcode"]);

    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "video",
          kind: "episode",
          surface: "console"
        },
        preferences: DEFAULT_PLAYBACK_PREFERENCES,
        sourceCapabilities: {
          audiobook: false,
          detail: true,
          headers: true,
          live: false,
          music: false,
          play: true,
          requiresProxy: true,
          search: true
        }
      }).deliveryOrder
    ).toEqual(["proxy", "transcode"]);
  });

  it("keeps live preview in the browser while accepting source-switch as an execution intent", () => {
    const preferences = {
      ...DEFAULT_PLAYBACK_PREFERENCES,
      console: {
        ...DEFAULT_PLAYBACK_PREFERENCES.console,
        live: "auto" as const,
        video: "auto" as const
      }
    };

    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "live",
          kind: "preview",
          surface: "display"
        },
        preferences
      })
    ).toMatchObject({
      executionTarget: "browser",
      mode: "browser",
      target: "browser"
    });
    expect(
      resolvePlaybackExecutionPlan({
        intent: {
          contentType: "video",
          kind: "source-switch",
          surface: "display"
        },
        preferences
      })
    ).toMatchObject({
      executionTarget: "browser",
      mode: "auto",
      target: "browser"
    });
  });

  it("keeps the current fallback matrix explicit in code", () => {
    expect(PLAYBACK_FALLBACK_MATRIX.live).toEqual(["direct", "proxy", "transcode"]);
    expect(PLAYBACK_FALLBACK_MATRIX.video).toEqual(["direct", "proxy", "transcode"]);
    expect(PLAYBACK_FALLBACK_MATRIX.music).toEqual(["direct", "proxy", "transcode"]);
    expect(PLAYBACK_FALLBACK_MATRIX.audiobook).toEqual(["direct", "proxy", "transcode"]);
  });

  it("supports structured execution result states", () => {
    const result: PlaybackExecutionResult = {
      errorCode: "browser_stream_failed",
      message: "浏览器播放失败",
      status: "failed"
    };

    expect(result).toMatchObject({
      errorCode: "browser_stream_failed",
      message: "浏览器播放失败",
      status: "failed"
    });
    expect(isPlaybackExecutionResult(result)).toBe(true);
    expect(
      isPlaybackExecutionResult({
        errorCode: "http_forbidden",
        message: "上游返回 403",
        status: "failed"
      })
    ).toBe(true);
    expect(
      isPlaybackExecutionResult({
        errorCode: "unknown_code",
        status: "failed"
      })
    ).toBe(false);
  });
});