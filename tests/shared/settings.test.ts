import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  DEFAULT_TV_UI_PREFERENCES,
  DEFAULT_UPDATE_PREFERENCES,
  createDefaultSubscription,
  normalizeSubscriptionKind,
  normalizeSubscriptionUrl,
  normalizeSubscriptions,
  normalizePlaybackPreferences,
  normalizeUpdatePreferences,
  normalizeTvUiPreferences
} from "../../src/shared/settings";

describe("update preferences", () => {
  it("keeps automatic update checks disabled by default", () => {
    expect(DEFAULT_UPDATE_PREFERENCES).toEqual({ checkForUpdates: false });
    expect(normalizeUpdatePreferences(undefined)).toEqual(DEFAULT_UPDATE_PREFERENCES);
    expect(normalizeUpdatePreferences({ checkForUpdates: true })).toEqual({ checkForUpdates: true });
    expect(normalizeUpdatePreferences({ checkForUpdates: "yes" })).toEqual(DEFAULT_UPDATE_PREFERENCES);
  });
});

describe("TV UI preferences", () => {
  it("uses 150% as the standard font default", () => {
    expect(DEFAULT_TV_UI_PREFERENCES).toEqual({
      coverFit: "cover",
      fontScalePercent: {
        console: 150,
        display: 150
      },
      maxColumns: "auto",
      playerControlSize: "follow",
      posterSize: "auto",
      uiScale: "standard"
    });
  });

  it("normalizes partial and invalid TV UI preference payloads", () => {
    expect(
      normalizeTvUiPreferences({
        coverFit: "contain",
        fontScalePercent: {
          console: 137,
          display: 184
        },
        maxColumns: "7",
        playerControlSize: "large",
        posterSize: "large",
        uiScale: "comfortable"
      })
    ).toEqual({
      coverFit: "contain",
      fontScalePercent: {
        console: 140,
        display: 180
      },
      maxColumns: "7",
      playerControlSize: "large",
      posterSize: "large",
      uiScale: "comfortable"
    });

    expect(
      normalizeTvUiPreferences({
        coverFit: "stretch",
        fontScalePercent: {
          console: 20,
          display: 999
        },
        maxColumns: "12",
        playerControlSize: "tiny",
        posterSize: "huge",
        uiScale: "massive"
      })
    ).toEqual({
      ...DEFAULT_TV_UI_PREFERENCES,
      fontScalePercent: {
        console: 80,
        display: 300
      }
    });

    expect(
      normalizeTvUiPreferences({
        fontScalePercent: {
          console: "large",
          display: null
        }
      })
    ).toEqual(DEFAULT_TV_UI_PREFERENCES);
  });

  it("migrates the legacy combined UI scale without making existing text smaller", () => {
    expect(normalizeTvUiPreferences({ uiScale: "compact" }).fontScalePercent).toEqual({ console: 90, display: 90 });
    expect(normalizeTvUiPreferences({ uiScale: "comfortable" }).fontScalePercent).toEqual({ console: 110, display: 110 });
    expect(normalizeTvUiPreferences({ uiScale: "large" }).fontScalePercent).toEqual({ console: 120, display: 120 });
  });
});

describe("playback preferences", () => {
  it("uses browser playback choices and safe fallbacks by default", () => {
    expect(DEFAULT_PLAYBACK_PREFERENCES).toEqual({
      console: {
        audiobook: "browser",
        live: "browser",
        music: "browser",
        video: "browser"
      },
      transcodeOnBrowserFailure: true,
      volumePercent: 100
    });
  });

  it("normalizes partial and invalid playback preference payloads", () => {
    expect(
      normalizePlaybackPreferences({
        console: {
          video: "mpv"
        },
        display: {
          live: "browser",
          music: "mpv"
        },
        fallbackToBrowserOnMpvFailure: false,
        transcodeOnBrowserFailure: false,
        volumePercent: 72
      })
    ).toEqual({
      // 旧版本的 "mpv" 选项与 display/fallback 键都已退役，normalize 后优雅回退为 browser 默认值。
      console: { ...DEFAULT_PLAYBACK_PREFERENCES.console },
      transcodeOnBrowserFailure: false,
      volumePercent: 72
    });

    expect(
      normalizePlaybackPreferences({
        console: {
          video: "vlc"
        },
        display: {
          live: "direct"
        },
        fallbackToBrowserOnMpvFailure: "no",
        transcodeOnBrowserFailure: "no",
        volumePercent: 180
      })
    ).toEqual(DEFAULT_PLAYBACK_PREFERENCES);
  });
});

describe("subscription settings", () => {
  it("projects a legacy single subscription URL into the default subscription", () => {
    expect(
      createDefaultSubscription({
        type: "tvbox2",
        url: "https://cdn.example/subscription.json?token=secret"
      })
    ).toEqual({
      enabled: true,
      healthStatus: "unknown",
      id: "default",
      kind: "single",
      lastSyncAt: "",
      name: "默认订阅",
      type: "tvbox2",
      url: "https://cdn.example/subscription.json?token=secret"
    });
  });

  it("normalizes subscription lists and drops invalid entries", () => {
    expect(
      normalizeSubscriptions(
        [
          {
            enabled: false,
            healthStatus: "healthy",
            id: "  main  ",
            kind: "live",
            lastSyncAt: "2026-07-07T00:00:00.000Z",
            name: "  主订阅  ",
            type: "tvbox2",
            url: "https://cdn.example/main.json"
          },
          {
            id: "bad",
            name: "坏订阅",
            type: "tvbox2",
            url: "file:///tmp/bad.json"
          }
        ],
        {
          legacyType: "tvbox2",
          legacyUrl: "https://cdn.example/fallback.json"
        }
      )
    ).toEqual([
      {
        enabled: false,
        healthStatus: "healthy",
        id: "main",
        kind: "live",
        lastSyncAt: "2026-07-07T00:00:00.000Z",
        name: "主订阅",
        type: "tvbox2",
        url: "https://cdn.example/main.json"
      }
    ]);
  });

  it("keeps the original readable internationalized subscription URL", () => {
    const readableUrl = "http://www.饭太硬.net/tv";
    expect(
      normalizeSubscriptions([
        {
          enabled: true,
          healthStatus: "unknown",
          id: "readable-domain",
          kind: "single",
          lastSyncAt: "",
          name: "饭太硬",
          type: "tvbox2",
          url: `  ${readableUrl}  `
        }
      ])
    ).toMatchObject([
      {
        id: "readable-domain",
        url: readableUrl
      }
    ]);
    expect(normalizeSubscriptionUrl(readableUrl)).toBe("http://www.xn--sss604efuw.net/tv");
  });

  it("falls back to the legacy single subscription when no valid subscription remains", () => {
    expect(
      normalizeSubscriptions([{ id: "", type: "tvbox2", url: "" }], {
        legacyType: "tvbox2",
        legacyUrl: "https://cdn.example/legacy.json"
      })
    ).toEqual([
      {
        enabled: true,
        healthStatus: "unknown",
        id: "default",
        kind: "single",
        lastSyncAt: "",
        name: "默认订阅",
        type: "tvbox2",
        url: "https://cdn.example/legacy.json"
      }
    ]);
  });

  it("normalizes the three user-facing subscription kinds and keeps legacy configs as single", () => {
    expect(normalizeSubscriptionKind(undefined)).toBe("single");
    expect(normalizeSubscriptionKind("warehouse")).toBe("warehouse");
    expect(normalizeSubscriptionKind("live")).toBe("live");
    expect(() => normalizeSubscriptionKind("script")).toThrow("订阅用途无效");

    expect(
      normalizeSubscriptions([
        {
          enabled: true,
          healthStatus: "unknown",
          id: "legacy",
          lastSyncAt: "",
          name: "旧版配置",
          type: "tvbox2",
          url: "https://cdn.example/legacy.json"
        }
      ])
    ).toEqual([
      {
        enabled: true,
        healthStatus: "unknown",
        id: "legacy",
        kind: "single",
        lastSyncAt: "",
        name: "旧版配置",
        type: "tvbox2",
        url: "https://cdn.example/legacy.json"
      }
    ]);
  });

  it("keeps valid warehouse children and clears invalid parent relations", () => {
    expect(
      normalizeSubscriptions([
        {
          enabled: true,
          healthStatus: "unknown",
          id: "warehouse-a",
          kind: "warehouse",
          lastSyncAt: "",
          name: "主多仓",
          type: "tvbox2",
          url: "https://cdn.example/warehouse.json"
        },
        {
          enabled: true,
          healthStatus: "unknown",
          id: "child-a",
          kind: "single",
          lastSyncAt: "",
          name: "线路 A",
          parentId: "warehouse-a",
          type: "tvbox2",
          url: "https://cdn.example/child-a.json"
        },
        {
          enabled: true,
          healthStatus: "unknown",
          id: "orphan",
          kind: "single",
          lastSyncAt: "",
          name: "孤立线路",
          parentId: "missing",
          type: "tvbox2",
          url: "https://cdn.example/orphan.json"
        }
      ])
    ).toEqual([
      expect.objectContaining({ id: "warehouse-a", kind: "warehouse" }),
      expect.objectContaining({ id: "child-a", kind: "single", parentId: "warehouse-a" }),
      expect.not.objectContaining({ parentId: expect.anything() })
    ]);
  });
});
