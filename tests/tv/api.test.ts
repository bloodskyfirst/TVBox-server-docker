import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAppHealth,
  fetchAndroidSpiderStatus,
  fetchPlaybackPlaylists,
  fetchPlaybackExecutionPlan,
  fetchCategories,
  fetchDevicePassthrough,
  fetchMediaDetail,
  fetchMediaItems,
  fetchSourceActions,
  executeSourceAction,
  interactSourceAction,
  clearPlaybackSkipRules,
  CloudDriveLoginRequiredError,
  deletePlaybackSkipRule,
  fetchPlaybackProgress,
  fetchPlaybackSkipRule,
  fetchPlaybackSkipRules,
  clearSourceCatalogCache,
  createDiagnosticArchiveDownload,
  createDiagnosticArchiveShare,
  fetchHomeShelves,
  fetchTitleSuggestions,
  fetchPlaybackSession,
  fetchPlayerRuntimeInfo,
  fetchPlayerStatus,
  fetchLatestRelease,
  fetchLiveChannels,
  fetchLiveGroups,
  fetchSources,
  fetchSettings,
  fetchSystemDisplaySettings,
  fetchSystemInfo,
  fetchSystemLogs,
  moveHomeShelf,
  pausePlayback,
  playSystemAudioTest,
  removeWatchHistoryItem,
  resolvePlayUrl,
  playUrl,
  probeSubscriptionDraft,
  searchAllMediaItems,
  searchMediaItems,
  startBrowserPlaybackStream,
  startLiveStream,
  resumePlayback,
  saveHomeSourceSetting,
  saveHomeShelf,
  savePlaybackPlaylists,
  savePlaybackProgress,
  savePlaybackSkipRule,
  savePlaybackPreferences,
  saveUpdatePreferences,
  saveSourcePreference,
  saveSubscriptionsSetting,
  saveTvUiPreferences,
  saveSystemDisplaySettings,
  seekPlayback,
  setVolumePlayback,
  syncSubscription,
  testSubscriptionConnection,
  stopBrowserPlaybackStream,
  stopPlayback
} from "../../src/tv/api";
import { DEFAULT_SOURCE_CAPABILITIES, type PlaybackPlaylistState } from "../../src/shared/media";
import { DEFAULT_PLAYBACK_PREFERENCES, DEFAULT_TV_UI_PREFERENCES, type PlaybackPreferences, type Subscription } from "../../src/shared/settings";

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetch(body: unknown, ok = true, status = 200) {
  const fetchMock = vi.fn(async () => ({
    ok,
    status,
    json: async () => body
  })) as unknown as typeof fetch;
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("TV API client", () => {
  it("sends hidden live group passwords in a request header", async () => {
    const groupFetch = mockFetch({ groups: [] });
    await expect(fetchLiveGroups("24_68")).resolves.toEqual([]);
    expect(groupFetch).toHaveBeenCalledWith("/api/live/groups", { headers: { "X-BaoTvBox-Live-Password": "24_68" } });

    const channelFetch = mockFetch({ channels: [] });
    await expect(fetchLiveChannels("隐藏", undefined, "24_68")).resolves.toEqual([]);
    expect(channelFetch).toHaveBeenCalledWith("/api/live/channels?group=%E9%9A%90%E8%97%8F", {
      headers: { "X-BaoTvBox-Live-Password": "24_68" }
    });
  });

  it("fetches and saves TV UI preferences through settings", async () => {
    const playbackPreferences: PlaybackPreferences = {
      console: {
        audiobook: "auto",
        live: "auto",
        music: "auto",
        video: "auto"
      },
      transcodeOnBrowserFailure: true,
      volumePercent: 100
    };
    const settings = {
      homeCategoryId: "",
      homeSourceId: "",
      subscriptionType: "tvbox2",
      subscriptionUrl: "http://omnibox.local/subscription.json",
      subscriptions: [
        {
          enabled: true,
          healthStatus: "unknown",
          id: "default",
          kind: "single",
          lastSyncAt: "",
          name: "默认订阅",
          type: "tvbox2",
          url: "http://omnibox.local/subscription.json"
        }
      ],
      playbackPreferences,
      updatePreferences: { checkForUpdates: false },
      tvUiPreferences: {
        coverFit: "cover",
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto",
        playerControlSize: "follow",
        posterSize: "auto",
        uiScale: "standard"
      }
    };
    const fetchMock = mockFetch({ settings });

    await expect(fetchSettings()).resolves.toEqual(settings);
    expect(fetchMock).toHaveBeenCalledWith("/api/settings");

    const nextPreferences = {
      coverFit: "contain" as const,
      fontScalePercent: {
        console: 140,
        display: 160
      },
      maxColumns: "7" as const,
      playerControlSize: "large" as const,
      posterSize: "large" as const,
      uiScale: "comfortable" as const
    };
    const saveFetchMock = mockFetch({ settings: { ...settings, tvUiPreferences: nextPreferences } });

    await expect(saveTvUiPreferences(nextPreferences)).resolves.toMatchObject({
      tvUiPreferences: nextPreferences
    });
    expect(saveFetchMock).toHaveBeenCalledWith(
      "/api/settings/ui",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify(nextPreferences)
      })
    );

    const nextPlaybackPreferences: typeof settings.playbackPreferences = {
      ...settings.playbackPreferences,
      console: {
        ...settings.playbackPreferences.console,
        live: "browser" as const
      },
      transcodeOnBrowserFailure: false
    };
    const playbackFetchMock = mockFetch({ settings: { ...settings, playbackPreferences: nextPlaybackPreferences } });
    await expect(savePlaybackPreferences(nextPlaybackPreferences)).resolves.toMatchObject({
      playbackPreferences: nextPlaybackPreferences
    });
    expect(playbackFetchMock).toHaveBeenCalledWith(
      "/api/settings/playback",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify(nextPlaybackPreferences)
      })
    );

    const updateFetchMock = mockFetch({ settings: { ...settings, updatePreferences: { checkForUpdates: true } } });
    await expect(saveUpdatePreferences({ checkForUpdates: true })).resolves.toMatchObject({
      updatePreferences: { checkForUpdates: true }
    });
    expect(updateFetchMock).toHaveBeenCalledWith(
      "/api/settings/update",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ checkForUpdates: true })
      })
    );

    const homeSourceFetchMock = mockFetch({ settings: { ...settings, homeCategoryId: "2", homeSourceId: "source-a" } });
    await expect(saveHomeSourceSetting("source-a", "2")).resolves.toMatchObject({
      homeCategoryId: "2",
      homeSourceId: "source-a"
    });
    expect(homeSourceFetchMock).toHaveBeenCalledWith(
      "/api/settings/home-source",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ categoryId: "2", sourceId: "source-a" })
      })
    );
  });

  it("checks the latest release through the backend proxy", async () => {
    const release = {
      checkedAt: "2026-07-22T00:00:00.000Z",
      currentVersion: "0.2.83",
      downloadUrl: "https://gitee.com/ostaer/bao-tv-box/releases/download/v0.2.84/bao-tv-box_0.2.84.fpk",
      latestVersion: "0.2.84",
      notes: "更新说明",
      publishedAt: "2026-07-22T00:00:00.000Z",
      releaseName: "BaoTvBox 0.2.84",
      releaseUrl: "https://gitee.com/ostaer/bao-tv-box/releases/tag/v0.2.84",
      updateAvailable: true
    };
    const fetchMock = mockFetch(release);

    await expect(fetchLatestRelease({ refresh: true })).resolves.toEqual(release);
    expect(fetchMock).toHaveBeenCalledWith("/api/releases/latest?refresh=1");
  });

  it("saves the full subscription list through settings", async () => {
    const subscriptions: Subscription[] = [
      {
        enabled: true,
        healthStatus: "unknown",
        id: "default",
        kind: "single",
        lastSyncAt: "",
        name: "默认订阅",
        type: "tvbox2",
        url: "https://cdn.example/default.json"
      },
      {
        enabled: false,
        healthStatus: "unknown",
        id: "backup",
        kind: "single",
        lastSyncAt: "",
        name: "备用订阅",
        type: "tvbox2",
        url: "https://cdn.example/backup.json"
      }
    ];
    const fetchMock = mockFetch({
      settings: {
        homeCategoryId: "",
        homeSourceId: "",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions,
        subscriptionType: "tvbox2",
        subscriptionUrl: "https://cdn.example/default.json",
        tvUiPreferences: DEFAULT_TV_UI_PREFERENCES
      }
    });

    await expect(saveSubscriptionsSetting(subscriptions)).resolves.toMatchObject({
      subscriptions
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/subscriptions",
      expect.objectContaining({
        body: JSON.stringify({ subscriptions }),
        method: "PUT"
      })
    );
  });

  it("tests and syncs one subscription through settings APIs", async () => {
    const testFetchMock = mockFetch({
      androidSpider: {
        configured: false,
        ready: false,
        scanComplete: true,
        sourceCount: 4
      },
      configProfile: {
        danmakuUrl: "https://danmaku.example/search?name={name}&episode={episode}",
        ignoredFields: ["hosts", "proxy", "unexpected"],
        logoUrl: "https://img.example/logo.png",
        notice: "测试公告"
      },
      notice: {
        actionUrl: "https://mp.weixin.qq.com/s/demo_article",
        kind: "wechat",
        message: "上游提示关注公众号获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article"
      },
      ok: true,
      sourceCount: 12
    });

    await expect(testSubscriptionConnection("sub-a")).resolves.toEqual({
      androidSpider: {
        configured: false,
        ready: false,
        scanComplete: true,
        sourceCount: 4
      },
      configProfile: {
        danmakuUrl: "https://danmaku.example/search?name={name}&episode={episode}",
        ignoredFields: ["hosts", "proxy"],
        logoUrl: "https://img.example/logo.png",
        notice: "测试公告"
      },
      notice: {
        actionUrl: "https://mp.weixin.qq.com/s/demo_article",
        kind: "wechat",
        message: "上游提示关注公众号获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article"
      },
      ok: true,
      sourceCount: 12
    });
    expect(testFetchMock).toHaveBeenCalledWith("/api/settings/subscriptions/sub-a/test", { method: "POST" });

    const syncFetchMock = mockFetch({
      healthStatus: "healthy",
      lastSyncAt: "2026-07-08T05:30:00.000Z",
      sourceCount: 12
    });

    await expect(syncSubscription("sub-a")).resolves.toEqual({
      healthStatus: "healthy",
      lastSyncAt: "2026-07-08T05:30:00.000Z",
      sourceCount: 12
    });
    expect(syncFetchMock).toHaveBeenCalledWith("/api/settings/subscriptions/sub-a/sync", { method: "POST" });
  });

  it("probes a draft subscription and parses implementation counts before saving", async () => {
    const fetchMock = mockFetch({
      detectedKind: "single",
      ok: true,
      scanComplete: false,
      sourceCount: 10,
      sourceTypes: {
        androidSpider: 2,
        cms: 3,
        drpy: 1,
        httpSpider: 1,
        live: 0,
        unsupported: 3
      }
    });

    await expect(probeSubscriptionDraft("https://cdn.example/config.json", "tvbox2")).resolves.toEqual({
      detectedKind: "single",
      ok: true,
      scanComplete: false,
      sourceCount: 10,
      sourceTypes: {
        androidSpider: 2,
        cms: 3,
        drpy: 1,
        httpSpider: 1,
        live: 0,
        unsupported: 3
      }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/subscriptions/probe",
      expect.objectContaining({
        body: JSON.stringify({ type: "tvbox2", url: "https://cdn.example/config.json" }),
        method: "POST"
      })
    );
  });

  it("parses the persistent Android Spider runtime status", async () => {
    const fetchMock = mockFetch({ configured: true, ready: false, state: "unhealthy" });

    await expect(fetchAndroidSpiderStatus()).resolves.toEqual({ configured: true, ready: false, state: "unhealthy" });
    expect(fetchMock).toHaveBeenCalledWith("/api/settings/android-spider");
  });

  it("keeps a safe alternate URL on subscription probe failures", async () => {
    mockFetch(
      {
        alternateUrl: "http://www.饭太硬.net/tv",
        error: "源地址当前不可达：DNS 解析或网络连接失败；可尝试饭太硬备用地址"
      },
      false,
      502
    );

    await expect(probeSubscriptionDraft("http://www.饭太硬.com/tv", "tvbox2")).rejects.toMatchObject({
      alternateUrl: "http://www.饭太硬.net/tv",
      message: "源地址当前不可达：DNS 解析或网络连接失败；可尝试饭太硬备用地址"
    });
  });

  it("does not generate a公众号 QR code for an untrusted target returned by the API", async () => {
    mockFetch({
      notice: {
        actionUrl: "https://phishing.example/s/fake",
        kind: "wechat",
        message: "扫码获取最新地址",
        qrContent: "https://phishing.example/s/fake"
      },
      ok: false,
      sourceCount: 0
    });

    await expect(testSubscriptionConnection("sub-a")).resolves.toEqual({
      notice: {
        kind: "wechat",
        message: "扫码获取最新地址"
      },
      ok: false,
      sourceCount: 0
    });
  });

  it("projects legacy single subscription settings when the server omits subscriptions", async () => {
    const fetchMock = mockFetch({
      settings: {
        homeCategoryId: "",
        homeSourceId: "",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptionType: "tvbox2",
        subscriptionUrl: "https://cdn.example/legacy.json",
        tvUiPreferences: {
          coverFit: "cover",
          maxColumns: "auto",
          playerControlSize: "follow",
          posterSize: "auto",
          uiScale: "standard"
        }
      }
    });

    await expect(fetchSettings()).resolves.toMatchObject({
      subscriptions: [
        {
          enabled: true,
          id: "default",
          name: "默认订阅",
          type: "tvbox2",
          url: "https://cdn.example/legacy.json"
        }
      ],
      subscriptionUrl: "https://cdn.example/legacy.json"
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/settings");
  });

  it("fetches categories and media items", async () => {
    const fetchMock = mockFetch({ categories: [{ id: "1", sourceId: "demo", name: "电影" }] });
    await expect(fetchCategories("demo")).resolves.toEqual([{ id: "1", sourceId: "demo", name: "电影" }]);
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/demo/categories");

    mockFetch({ items: [{ id: "v1", sourceId: "demo", title: "光明大押", tags: [] }] });
    await expect(fetchMediaItems("demo", "1", 2)).resolves.toEqual([{ id: "v1", sourceId: "demo", title: "光明大押", tags: [] }]);

    const filteredFetch = mockFetch({ items: [] });
    await fetchMediaItems("demo", "1", 2, "child", { area: "内地", year: "2026" });
    expect(filteredFetch).toHaveBeenCalledWith(
      "/api/sources/demo/media?categoryId=1&page=2&filters=%7B%22area%22%3A%22%E5%86%85%E5%9C%B0%22%2C%22year%22%3A%222026%22%7D&subscriptionId=child"
    );
  });

  it("lists and executes TVBox source actions within the selected subscription", async () => {
    let fetchMock = mockFetch({
      items: [{ action: "login-cloud", id: "0000", sourceId: "MDrive", subscriptionId: "child", title: "登入自己网盘", tags: [] }]
    });
    await expect(fetchSourceActions("MDrive", "peizhi", "child")).resolves.toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/MDrive/actions?categoryId=peizhi&subscriptionId=child");

    fetchMock = mockFetch({ result: { message: "授权已更新" } });
    await expect(executeSourceAction("MDrive", "login-cloud", "child")).resolves.toEqual({ message: "授权已更新" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sources/MDrive/actions/execute?subscriptionId=child",
      expect.objectContaining({ body: JSON.stringify({ action: "login-cloud" }), method: "POST" })
    );

    fetchMock = mockFetch({
      result: {
        interaction: {
          imageDataUrl: "data:image/png;base64,cG5n",
          sessionId: "login-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "请扫码登录"
      }
    });
    await expect(interactSourceAction("MDrive", "login-session", { type: "refresh" }, "child")).resolves.toMatchObject({
      interaction: { sessionId: "login-session" }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sources/MDrive/actions/interact?subscriptionId=child",
      expect.objectContaining({
        body: JSON.stringify({ command: { type: "refresh" }, sessionId: "login-session" }),
        method: "POST"
      })
    );
  });

  it("shows the detailed server message instead of Fastify's generic 500 label", async () => {
    mockFetch(
      {
        error: "Internal Server Error",
        message: "Android Spider 执行失败：当前源与 x86 兼容层不兼容",
        statusCode: 500
      },
      false,
      500
    );

    await expect(fetchCategories("crashed-source")).rejects.toThrow("Android Spider 执行失败：当前源与 x86 兼容层不兼容");
  });

  it("preserves a structured cloud login challenge from play resolution", async () => {
    mockFetch(
      {
        error: "需要先登录夸克网盘。",
        errorCode: "resolve_failed",
        loginChallenge: {
          action: "baotvbox-cloud-login:quark",
          mode: "qr",
          provider: "quark",
          providerName: "夸克"
        }
      },
      false,
      409
    );

    await expect(resolvePlayUrl("玩偶", '{"flag":"夸父盘"}', "夸父原1", "child")).rejects.toEqual(
      expect.objectContaining<Partial<CloudDriveLoginRequiredError>>({
        challenge: {
          action: "baotvbox-cloud-login:quark",
          mode: "qr",
          provider: "quark",
          providerName: "夸克"
        },
        message: "需要先登录夸克网盘。"
      })
    );
  });

  it("accepts credential interactions without requiring a QR image", async () => {
    mockFetch({
      result: {
        interaction: {
          inputLabel: "百度网盘 Cookie",
          inputPlaceholder: "粘贴包含 BDUSS 的完整 Cookie",
          inputSecret: true,
          kind: "credential",
          sessionId: "cloud_credential_baidu",
          viewportHeight: 0,
          viewportWidth: 0
        },
        message: "请输入百度网盘 Cookie。"
      }
    });

    await expect(executeSourceAction("玩偶", "baotvbox-cloud-login:baidu", "child")).resolves.toMatchObject({
      interaction: {
        inputLabel: "百度网盘 Cookie",
        kind: "credential",
        sessionId: "cloud_credential_baidu"
      }
    });
  });

  it("scopes catalog, search, detail and resolve requests to a subscription", async () => {
    let fetchMock = mockFetch({ categories: [] });
    await fetchCategories("shared", "subscription-b");
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/shared/categories?subscriptionId=subscription-b");

    fetchMock = mockFetch({ items: [] });
    await fetchMediaItems("shared", "movie", 2, "subscription-b");
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/shared/media?categoryId=movie&page=2&subscriptionId=subscription-b");

    fetchMock = mockFetch({ items: [] });
    await searchMediaItems("shared", "庆余年", { page: 2, quick: true, subscriptionId: "subscription-b" });
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/shared/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4&page=2&quick=true&subscriptionId=subscription-b");

    fetchMock = mockFetch({
      detail: {
        id: "media-1",
        sourceId: "shared",
        subscriptionId: "subscription-b",
        title: "庆余年",
        tags: [],
        episodes: []
      }
    });
    await fetchMediaDetail("shared", "media-1", "subscription-b");
    expect(fetchMock).toHaveBeenCalledWith("/api/sources/shared/detail?mediaId=media-1&subscriptionId=subscription-b");

    fetchMock = mockFetch({ resolved: { url: "https://media.example/play.m3u8" } });
    await resolvePlayUrl("shared", "https://page.example/1", "线路一", "subscription-b");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/resolve?subscriptionId=subscription-b",
      expect.objectContaining({
        body: JSON.stringify({ sourceId: "shared", playUrl: "https://page.example/1", playFrom: "线路一" })
      })
    );
  });

  it("preserves the explicit default subscription scope", async () => {
    const fetchMock = mockFetch({ categories: [] });

    await fetchCategories("shared", "default");

    expect(fetchMock).toHaveBeenCalledWith("/api/sources/shared/categories?subscriptionId=default");
  });

  it("fetches system logs and ignores malformed entries", async () => {
    const fetchMock = mockFetch({
      items: [
        {
          id: 2,
          createdAt: "2026-07-07T12:00:00.000Z",
          durationMs: 18,
          level: "warn",
          message: "GET /api/sources 500",
          method: "GET",
          path: "/api/sources",
          statusCode: 500
        },
        { id: "bad", level: "info", message: "broken" }
      ]
    });

    await expect(fetchSystemLogs()).resolves.toEqual([
      {
        id: 2,
        createdAt: "2026-07-07T12:00:00.000Z",
        durationMs: 18,
        level: "warn",
        message: "GET /api/sources 500",
        method: "GET",
        path: "/api/sources",
        statusCode: 500
      }
    ]);
    expect(fetchMock).toHaveBeenCalledWith("/api/system/logs");
  });

  it("creates a temporary diagnostic archive share link", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-1234567890" }))
      .mockResolvedValueOnce(
        Response.json({
          fileName: "baotvbox-diagnostics-test.zip",
          password: "archive-password",
          provider: "GoFile",
          shareUrl: "https://gofile.io/d/test"
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(createDiagnosticArchiveShare("diagnostics text")).resolves.toEqual({
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password",
      provider: "GoFile",
      shareUrl: "https://gofile.io/d/test"
    });
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/system/diagnostics/authorize", { method: "POST" });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/system/diagnostics/share", {
      body: JSON.stringify({ diagnosticsText: "diagnostics text" }),
      headers: {
        "content-type": "application/json",
        "x-baotvbox-diagnostic-authorization": "diagnostic-authorization-token-1234567890"
      },
      method: "POST"
    });
  });

  it("accepts a tmpfile.link fallback share result", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-1234567890" }))
      .mockResolvedValueOnce(
        Response.json({
          fileName: "baotvbox-diagnostics-test.zip",
          password: "archive-password",
          provider: "tmpfile.link",
          shareUrl: "https://zip7.tempfilestorage.link/public/archive/baotvbox-diagnostics-test.zip"
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(createDiagnosticArchiveShare("diagnostics text")).resolves.toMatchObject({
      provider: "tmpfile.link",
      shareUrl: "https://zip7.tempfilestorage.link/public/archive/baotvbox-diagnostics-test.zip"
    });
  });

  it("downloads an encrypted diagnostic archive with its generated password", async () => {
    const blob = new Blob(["PK-test"], { type: "application/zip" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-1234567890" }))
      .mockResolvedValueOnce(
        new Response(blob, {
          headers: {
            "content-disposition": 'attachment; filename="baotvbox-diagnostics-test.zip"',
            "content-type": "application/zip",
            "x-baotvbox-archive-password": "archive-password"
          }
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createDiagnosticArchiveDownload("diagnostics text");

    expect(result.fileName).toBe("baotvbox-diagnostics-test.zip");
    expect(result.password).toBe("archive-password");
    expect(result.blob.type).toBe("application/zip");
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/system/diagnostics/authorize", { method: "POST" });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/system/diagnostics/archive", {
      body: JSON.stringify({ diagnosticsText: "diagnostics text" }),
      headers: {
        "content-type": "application/json",
        "x-baotvbox-diagnostic-authorization": "diagnostic-authorization-token-1234567890"
      },
      method: "POST"
    });
  });

  it("fetches sources with preferences and saves source preference", async () => {
    const fetchMock = mockFetch({
      sources: [
        {
          id: "source-a",
          name: "影视大全",
          type: "tvbox2",
          enabled: false,
          subscriptionId: "default",
          sourceId: "source-a",
          capabilities: {
            ...DEFAULT_SOURCE_CAPABILITIES,
            detail: true,
            headers: true,
            play: true,
            search: true
          },
          qualityScore: 12,
          originalEnabled: true,
          pinned: true,
          favorite: true,
          group: "儿童",
          preferenceUpdatedAt: "2026-07-06T03:00:00.000Z"
        }
      ]
    });

    await expect(fetchSources()).resolves.toEqual([
      {
        id: "source-a",
        name: "影视大全",
        type: "tvbox2",
        enabled: false,
        subscriptionId: "default",
        capabilities: {
          ...DEFAULT_SOURCE_CAPABILITIES,
          detail: true,
          headers: true,
          play: true,
          search: true
        },
        qualityScore: 12,
        originalEnabled: true,
        pinned: true,
        favorite: true,
        group: "儿童",
        preferenceUpdatedAt: "2026-07-06T03:00:00.000Z"
      }
    ]);
    expect(fetchMock).toHaveBeenCalledWith("/api/sources");

    const saveFetchMock = mockFetch({
      preference: {
        sourceId: "source-a",
        enabled: false,
        pinned: true,
        favorite: true,
        group: "儿童",
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T03:01:00.000Z"
      }
    });
    await expect(
      saveSourcePreference({
        subscriptionId: "subscription-b",
        sourceId: "source-a",
        enabled: false,
        pinned: true,
        favorite: true,
        group: "儿童"
      })
    ).resolves.toMatchObject({
      sourceId: "source-a",
      enabled: false,
      pinned: true,
      favorite: true,
      group: "儿童"
    });
    expect(saveFetchMock).toHaveBeenCalledWith(
      "/api/sources/source-a/preference?subscriptionId=subscription-b",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          enabled: false,
          favorite: true,
          group: "儿童",
          pinned: true
        })
      })
    );
  });

  it("fetches, saves and reorders home shelves", async () => {
    const shelf = {
      id: "shelf-1",
      name: "电影",
      sourceId: "demo",
      categoryId: "1",
      categoryName: "电影",
      enabled: true,
      sortOrder: 0,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z"
    };
    const fetchMock = mockFetch({ items: [shelf] });

    await expect(fetchHomeShelves()).resolves.toEqual([shelf]);
    expect(fetchMock).toHaveBeenCalledWith("/api/home/shelves");

    const saveFetchMock = mockFetch({ shelf: { ...shelf, id: "shelf-2", name: "电视剧", categoryId: "2", categoryName: "电视剧" } });
    await expect(
      saveHomeShelf({
        categoryId: "2",
        categoryName: "电视剧",
        enabled: true,
        name: "电视剧",
        sourceId: "demo"
      })
    ).resolves.toMatchObject({ id: "shelf-2", name: "电视剧" });
    expect(saveFetchMock).toHaveBeenCalledWith(
      "/api/home/shelves",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          categoryId: "2",
          categoryName: "电视剧",
          enabled: true,
          name: "电视剧",
          sourceId: "demo"
        })
      })
    );

    const moveFetchMock = mockFetch({ items: [{ ...shelf, id: "shelf-2", sortOrder: 0 }] });
    await expect(moveHomeShelf("shelf-2", "up")).resolves.toMatchObject([{ id: "shelf-2", sortOrder: 0 }]);
    expect(moveFetchMock).toHaveBeenCalledWith(
      "/api/home/shelves/shelf-2/move",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ direction: "up" })
      })
    );
  });

  it("fetches detail and resolves playable URLs", async () => {
    const detailFetchMock = mockFetch({
      detail: {
        id: "v1",
        sourceId: "demo",
        title: "光明大押",
        tags: [],
        episodes: [{ id: "v1:0:0", mediaId: "v1", title: "第01集", playUrl: "https://page.example/1" }]
      }
    });
    await expect(fetchMediaDetail("demo", "v1")).resolves.toMatchObject({ id: "v1", title: "光明大押" });
    expect(detailFetchMock).toHaveBeenCalledWith("/api/sources/demo/detail?mediaId=v1");

    const urlMediaFetchMock = mockFetch({
      detail: {
        id: "http://res1.ubestkid.com/blk/m/001_xtzgg.mp4@@小兔子乖乖",
        sourceId: "demo",
        title: "小兔子乖乖",
        tags: [],
        episodes: []
      }
    });
    await expect(fetchMediaDetail("demo", "http://res1.ubestkid.com/blk/m/001_xtzgg.mp4@@小兔子乖乖")).resolves.toMatchObject({
      title: "小兔子乖乖"
    });
    expect(urlMediaFetchMock).toHaveBeenCalledWith(
      "/api/sources/demo/detail?mediaId=http%3A%2F%2Fres1.ubestkid.com%2Fblk%2Fm%2F001_xtzgg.mp4%40%40%E5%B0%8F%E5%85%94%E5%AD%90%E4%B9%96%E4%B9%96"
    );

    const resolveFetchMock = mockFetch({
      resolved: {
        url: "https://media.example/index.m3u8",
        headers: { Referer: "https://site.example/" }
      }
    });
    await expect(resolvePlayUrl("demo", "https://page.example/1", "线路一")).resolves.toEqual({
      url: "https://media.example/index.m3u8",
      headers: { Referer: "https://site.example/" }
    });
    expect(resolveFetchMock).toHaveBeenCalledWith(
      "/api/player/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ sourceId: "demo", playUrl: "https://page.example/1", playFrom: "线路一" })
      })
    );
  });

  it("passes headers when starting playback", async () => {
    const fetchMock = mockFetch({ ok: true });

    await playUrl("https://media.example/index.m3u8", { Referer: "https://site.example/" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/play",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          url: "https://media.example/index.m3u8",
          headers: { Referer: "https://site.example/" }
        })
      })
    );
  });

  it("passes initial volume when starting playback", async () => {
    const fetchMock = mockFetch({ ok: true });

    await playUrl("https://media.example/index.m3u8", { volumePercent: 70 });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/play",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          url: "https://media.example/index.m3u8",
          volumePercent: 70
        })
      })
    );
  });

  it("passes direct playback preference when starting playback", async () => {
    const fetchMock = mockFetch({ ok: true });

    await playUrl("https://media.example/live.m3u8", { isLive: true, preferDirect: true, volumePercent: 70 });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/play",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          url: "https://media.example/live.m3u8",
          isLive: true,
          preferDirect: true,
          volumePercent: 70
        })
      })
    );
  });

  it("uses backend error text for resolve and playback failures", async () => {
    mockFetch({ error: "源返回空播放地址" }, false, 500);
    await expect(resolvePlayUrl("demo", "https://page.example/1", "线路一")).rejects.toThrow("源返回空播放地址");

    mockFetch({ error: "mpv is not running" }, false, 500);
    await expect(playUrl("https://media.example/index.m3u8")).rejects.toThrow("mpv is not running");
  });

  it("reads aggregate search buckets from the backend", async () => {
    mockFetch({
      failedSourceCount: 0,
      items: [
        {
          id: "exact",
          sourceId: "strong",
          sourceName: "正片源",
          title: "庆余年",
          tags: ["剧集"],
          matchScore: 1000,
          matchKind: "exact"
        }
      ],
      keyword: "庆余年",
      searchedSourceCount: 2,
      sources: [
        {
          count: 1,
          exactCount: 1,
          score: 1220,
          source: { id: "strong", name: "正片源", type: "tvbox2", enabled: true }
        }
      ]
    });

    const result = await searchAllMediaItems("庆余年");

    expect(globalThis.fetch).toHaveBeenCalledWith("/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4");
    expect(result.sources[0].source.name).toBe("正片源");
    expect(result.items[0].matchKind).toBe("exact");
  });

  it("fetches title suggestions for pinyin input", async () => {
    const fetchMock = mockFetch({
      page: 2,
      pageCount: 3,
      pageSize: 5,
      total: 12,
      hasNextPage: true,
      hasPreviousPage: true,
      candidates: [
        {
          input: "qingy",
          matchedBy: "compact",
          source: "搜索记录",
          text: "庆余年",
          weight: 90000
        }
      ]
    });

    await expect(fetchTitleSuggestions("qingy", { limit: 5, page: 2 })).resolves.toEqual({
      page: 2,
      pageCount: 3,
      pageSize: 5,
      total: 12,
      hasNextPage: true,
      hasPreviousPage: true,
      candidates: [
        {
          input: "qingy",
          matchedBy: "compact",
          source: "搜索记录",
          text: "庆余年",
          weight: 90000
        }
      ]
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/search/title-suggestions?input=qingy&limit=5&page=2");
  });

  it("passes abort signals when fetching title suggestions", async () => {
    const fetchMock = mockFetch({
      page: 1,
      pageCount: 1,
      pageSize: 9,
      total: 0,
      hasNextPage: false,
      hasPreviousPage: false,
      candidates: []
    });
    const controller = new AbortController();

    await expect(fetchTitleSuggestions("q", { signal: controller.signal })).resolves.toMatchObject({
      candidates: [],
      total: 0
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/search/title-suggestions?input=q&limit=9&page=1", {
      signal: controller.signal
    });
  });

  it("starts a browser playback stream for the console player", async () => {
    const fetchMock = mockFetch({
      stream: {
        channel: {
          group: "影视",
          id: "movie:source-a:movie-1:0:0",
          name: "电影片",
          sourceName: "影视大全",
          url: "https://stream.example/movie.m3u8"
        },
        id: "movie-stream",
        playbackType: "hls",
        playlistUrl: "/api/live/streams/movie-stream/index.m3u8",
        startedAt: "2026-07-02T00:00:00.000Z"
      }
    });
    const item = { id: "movie-1", sourceId: "source-a", title: "电影片", tags: ["推荐"] };
    const episode = { id: "movie-1:0:0", mediaId: "movie-1", title: "正片", playUrl: "https://page.example/movie" };

    const stream = await startBrowserPlaybackStream("https://stream.example/movie.m3u8", {
      episode,
      headers: { Referer: "https://site.example/" },
      item,
      sourceName: "影视大全"
    });

    expect(stream.playlistUrl).toBe("/api/live/streams/movie-stream/index.m3u8");
    expect(stream.playbackType).toBe("hls");
    const [, request] = vi.mocked(fetchMock).mock.calls[0];
    expect(fetchMock).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(String(request?.body))).toEqual({
      url: "https://stream.example/movie.m3u8",
      headers: { Referer: "https://site.example/" },
      item,
      episode,
      sourceName: "影视大全"
    });
  });

  it("requests FFmpeg fallback for console playback when browser playback fails", async () => {
    const fetchMock = mockFetch({
      stream: {
        channel: {
          group: "影视",
          id: "movie:source-a:movie-1:0:0",
          name: "电影片",
          sourceName: "影视大全",
          url: "https://stream.example/movie.m3u8"
        },
        id: "movie-stream",
        playbackType: "transcoded",
        playlistUrl: "/api/live/streams/movie-stream/index.m3u8",
        startedAt: "2026-07-02T00:00:00.000Z"
      }
    });

    await startBrowserPlaybackStream("https://stream.example/movie.m3u8", {
      forceTranscode: true,
      headers: { Referer: "https://site.example/" }
    });

    const [, request] = vi.mocked(fetchMock).mock.calls[0];
    expect(JSON.parse(String(request?.body))).toEqual({
      url: "https://stream.example/movie.m3u8",
      forceTranscode: true,
      headers: { Referer: "https://site.example/" }
    });
  });

  it("passes playback session metadata when starting playback", async () => {
    const fetchMock = mockFetch({ ok: true });
    const item = { id: "v1", sourceId: "demo", title: "光明大押", tags: ["港剧"] };
    const episode = { id: "v1:0:0", mediaId: "v1", title: "第01集", playUrl: "https://page.example/1", playFrom: "线路一" };

    await playUrl("https://media.example/index.m3u8", {
      headers: { Referer: "https://site.example/" },
      item,
      episode,
      sourceName: "演示源",
      lineName: "线路一"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/play",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          url: "https://media.example/index.m3u8",
          headers: { Referer: "https://site.example/" },
          item,
          episode,
          sourceName: "演示源",
          lineName: "线路一"
        })
      })
    );
  });

  it("fetches backend playback execution plans from a playback intent", async () => {
    const intent = {
      contentType: "video" as const,
      kind: "episode" as const,
      surface: "console" as const
    };
    const fetchMock = mockFetch({
      plan: {
        contentType: "video",
        deliveryOrder: ["direct", "proxy", "transcode"],
        executionTarget: "browser",
        fallbackOrder: [],
        intent,
        mode: "browser",
        surface: "console",
        target: "browser",
        transcodeOnBrowserFailure: true
      },
      result: {
        status: "planned"
      }
    });

    await expect(fetchPlaybackExecutionPlan(intent)).resolves.toMatchObject({
      plan: {
        deliveryOrder: ["direct", "proxy", "transcode"],
        executionTarget: "browser",
        fallbackOrder: [],
        intent
      },
      result: {
        status: "planned"
      }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/player/playback-plan",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ intent })
      })
    );
  });

  it("rejects invalid backend playback plan responses", async () => {
    mockFetch({
      plan: {
        contentType: "video",
        deliveryOrder: ["direct", "proxy", "transcode"],
        executionTarget: "browser",
        fallbackOrder: [],
        intent: {
          contentType: "video",
          kind: "episode",
          surface: "console",
          target: "browser"
        },
        mode: "browser",
        surface: "console",
        target: "browser",
        transcodeOnBrowserFailure: true
      },
      result: {
        status: "planned"
      }
    });

    await expect(
      fetchPlaybackExecutionPlan({
        contentType: "video",
        kind: "episode",
        surface: "console"
      })
    ).rejects.toThrow("playback plan response is invalid");
  });

  it("starts a browser-playable live stream", async () => {
    const channel = {
      id: "text:央视:CCTV1综合:0",
      name: "CCTV1综合",
      group: "央视",
      url: "https://live.example/cctv1.m3u8",
      sourceName: "咪咕"
    };
    const fetchMock = mockFetch({
      stream: {
        channel,
        id: "live-cctv1",
        playbackType: "hls",
        playlistUrl: "/api/live/streams/live-cctv1/index.m3u8",
        startedAt: "2026-07-02T00:00:00.000Z"
      }
    });

    await expect(startLiveStream(channel)).resolves.toEqual({
      channel,
      id: "live-cctv1",
      playbackType: "hls",
      playlistUrl: "/api/live/streams/live-cctv1/index.m3u8",
      startedAt: "2026-07-02T00:00:00.000Z"
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/live/stream",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ channel })
      })
    );
  });

  it("requests FFmpeg fallback for live playback when browser playback fails", async () => {
    const channel = {
      id: "text:央视:CCTV1综合:0",
      name: "CCTV1综合",
      group: "央视",
      url: "https://live.example/cctv1.m3u8",
      sourceName: "咪咕"
    };
    const fetchMock = mockFetch({
      stream: {
        channel,
        id: "live-cctv1",
        playbackType: "transcoded",
        playlistUrl: "/api/live/streams/live-cctv1/index.m3u8",
        startedAt: "2026-07-02T00:00:00.000Z"
      }
    });

    await expect(startLiveStream(channel, { forceTranscode: true })).resolves.toMatchObject({
      id: "live-cctv1",
      playbackType: "transcoded"
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/live/stream",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ channel, forceTranscode: true })
      })
    );
  });

  it("fetches player status and playback session", async () => {
    const statusBody = {
      status: {
        durationSeconds: 120,
        error: "mpv exited with code 2: HTTP error 403 Forbidden",
        paused: false,
        positionSeconds: 42,
        running: true,
        url: "https://media.example/index.m3u8"
      }
    };
    const fetchMock = mockFetch(statusBody);

    await expect(fetchPlayerStatus()).resolves.toEqual(statusBody.status);
    expect(fetchMock).toHaveBeenCalledWith("/api/player/status");

    mockFetch({ ...statusBody, ipcSocket: "/tmp/baotvbox.sock" });
    await expect(fetchPlayerRuntimeInfo()).resolves.toEqual({
      ipcSocket: "/tmp/baotvbox.sock",
      status: statusBody.status
    });

    mockFetch({
      session: {
        item: { id: "v1", sourceId: "demo", title: "光明大押", tags: [] },
        episode: { id: "v1:0:0", mediaId: "v1", title: "第01集", playUrl: "https://page.example/1" },
        startedAt: "2026-06-30T12:00:00.000Z",
        sourceName: "演示源",
        lineName: "线路一"
      },
      status: statusBody.status
    });

    await expect(fetchPlaybackSession()).resolves.toMatchObject({
      session: {
        item: { id: "v1", title: "光明大押" },
        episode: { id: "v1:0:0", title: "第01集" }
      },
      status: statusBody.status
    });
  });

  it("controls playback with pause, resume, seek and stop requests", async () => {
    const fetchMock = mockFetch({ ok: true });

    await pausePlayback();
    await resumePlayback();
    await seekPlayback(30, "relative");
    await seekPlayback(90, "absolute");
    await setVolumePlayback(80);
    await stopBrowserPlaybackStream("/api/live/streams/movie-stream/index.m3u8");
    await stopPlayback();

    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/player/pause", expect.objectContaining({ method: "POST" }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/player/resume", expect.objectContaining({ method: "POST" }));
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/player/seek",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ seconds: 30, mode: "relative" }) })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/player/seek",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ seconds: 90, mode: "absolute" }) })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/player/volume",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ volumePercent: 80 }) })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/player/browser-stream?playlistUrl=%2Fapi%2Flive%2Fstreams%2Fmovie-stream%2Findex.m3u8",
      expect.objectContaining({ method: "DELETE" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(7, "/api/player/stop", expect.objectContaining({ method: "POST" }));
  });

  it("saves playback progress", async () => {
    const fetchMock = mockFetch({ ok: true });
    const progress = {
      mediaId: "v1",
      episodeId: "v1:0:0",
      positionSeconds: 180,
      durationSeconds: 3600,
      updatedAt: "2026-06-30T10:00:00.000Z"
    };

    await savePlaybackProgress(progress);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/progress",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ progress })
      })
    );
  });

  it("removes a watch history item", async () => {
    const fetchMock = mockFetch({ ok: true });

    await removeWatchHistoryItem("source-a", "movie-1");

    expect(fetchMock).toHaveBeenCalledWith("/api/library/history/source-a/movie-1", { method: "DELETE" });

    const scopedFetchMock = mockFetch({ ok: true });
    await removeWatchHistoryItem("source-a", "movie-1", "sub-a");

    expect(scopedFetchMock).toHaveBeenCalledWith("/api/library/history/source-a/movie-1?subscriptionId=sub-a", { method: "DELETE" });
  });

  it("fetches playback progress", async () => {
    const progress = {
      mediaId: "v1",
      episodeId: "v1:0:0",
      positionSeconds: 180,
      durationSeconds: 3600,
      updatedAt: "2026-06-30T10:00:00.000Z"
    };
    const fetchMock = mockFetch({ items: [progress] });

    await expect(fetchPlaybackProgress()).resolves.toEqual([progress]);
    expect(fetchMock).toHaveBeenCalledWith("/api/progress");
  });

  it("fetches and saves named playback playlists", async () => {
    const playlists: PlaybackPlaylistState = {
      currentPlaylistId: "playlist-main",
      playlists: [
        {
          id: "playlist-main",
          name: "客厅追剧",
          currentIndex: 0,
          items: [
            {
              id: "sub-a:source-a:album-1:album-1:0:0",
              subscriptionId: "sub-a",
              sourceId: "source-a",
              mediaId: "album-1",
              title: "儿歌合集",
              coverUrl: "https://img.example/album.jpg",
              episodeId: "album-1:0:0",
              episodeTitle: "小星星",
              playUrl: "https://page.example/star",
              playFrom: "儿歌",
              sourceName: "演示源",
              addedAt: "2026-07-04T12:30:00.000Z"
            }
          ],
          mode: "sequence",
          createdAt: "2026-07-04T12:00:00.000Z",
          updatedAt: "2026-07-04T12:30:00.000Z"
        }
      ],
      updatedAt: "2026-07-04T12:30:00.000Z"
    };

    const fetchMock = mockFetch({ playlists });
    await expect(fetchPlaybackPlaylists()).resolves.toEqual(playlists);
    expect(fetchMock).toHaveBeenCalledWith("/api/playback/playlists");

    const saveFetchMock = mockFetch({ playlists: { ...playlists, currentPlaylistId: "playlist-main" } });
    await expect(savePlaybackPlaylists(playlists)).resolves.toMatchObject({ currentPlaylistId: "playlist-main" });
    expect(saveFetchMock).toHaveBeenCalledWith(
      "/api/playback/playlists",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ playlists })
      })
    );
  });

  it("fetches and saves playback skip rules", async () => {
    const rule = {
      titleKey: "电影片",
      titleName: "电影片",
      introSeconds: 113,
      outroSeconds: 2520,
      updatedAt: "2026-06-30T11:00:00.000Z"
    };
    const fetchMock = mockFetch({ rule });

    await expect(fetchPlaybackSkipRule("电影片")).resolves.toEqual(rule);
    expect(fetchMock).toHaveBeenCalledWith("/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87");

    const scopedFetchMock = mockFetch({ rule: { ...rule, mediaId: "movie-1", sourceId: "demo" } });
    await expect(fetchPlaybackSkipRule("电影片", { mediaId: "movie-1", sourceId: "demo" })).resolves.toMatchObject({
      mediaId: "movie-1",
      sourceId: "demo"
    });
    expect(scopedFetchMock).toHaveBeenCalledWith("/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&sourceId=demo&mediaId=movie-1");

    const subscriptionFetchMock = mockFetch({ rule: { ...rule, mediaId: "movie-1", sourceId: "demo", subscriptionId: "sub-a" } });
    await expect(fetchPlaybackSkipRule("电影片", { mediaId: "movie-1", sourceId: "demo", subscriptionId: "sub-a" })).resolves.toMatchObject({
      mediaId: "movie-1",
      sourceId: "demo",
      subscriptionId: "sub-a"
    });
    expect(subscriptionFetchMock).toHaveBeenCalledWith(
      "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&subscriptionId=sub-a&sourceId=demo&mediaId=movie-1"
    );

    mockFetch({ items: [rule] });
    await expect(fetchPlaybackSkipRules()).resolves.toEqual([rule]);

    mockFetch({ rule: { ...rule, introSeconds: 120 } });
    await expect(
      savePlaybackSkipRule({
        titleName: "电影片",
        sourceId: "demo",
        mediaId: "movie-1",
        introSeconds: 120,
        outroSeconds: 2520
      })
    ).resolves.toMatchObject({
      titleName: "电影片",
      introSeconds: 120
    });

    const deleteFetchMock = mockFetch({ ok: true });
    await deletePlaybackSkipRule("电影片");
    expect(deleteFetchMock).toHaveBeenCalledWith("/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87", {
      method: "DELETE"
    });

    const scopedDeleteFetchMock = mockFetch({ ok: true });
    await deletePlaybackSkipRule("电影片", { mediaId: "movie-1", sourceId: "demo" });
    expect(scopedDeleteFetchMock).toHaveBeenCalledWith("/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&sourceId=demo&mediaId=movie-1", {
      method: "DELETE"
    });

    const subscriptionDeleteFetchMock = mockFetch({ ok: true });
    await deletePlaybackSkipRule("电影片", { mediaId: "movie-1", sourceId: "demo", subscriptionId: "sub-a" });
    expect(subscriptionDeleteFetchMock).toHaveBeenCalledWith(
      "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&subscriptionId=sub-a&sourceId=demo&mediaId=movie-1",
      { method: "DELETE" }
    );

    const clearFetchMock = mockFetch({ ok: true });
    await clearPlaybackSkipRules();
    expect(clearFetchMock).toHaveBeenCalledWith("/api/playback/skip-rules", { method: "DELETE" });
  });

  it("fetches device passthrough diagnostics", async () => {
    const fetchMock = mockFetch({
      ok: true,
      profile: "web-only",
      items: [
        {
          id: "snd",
          label: "音频直通",
          path: "/dev/snd",
          available: true,
          readable: true,
          reason: "可访问",
          suggestion: "无需处理。"
        },
        {
          id: "dri",
          label: "显卡直通",
          path: "/dev/dri",
          available: false,
          readable: false,
          reason: "未找到 /dev/dri",
          suggestion: "已退役的显示直通项应被过滤。"
        }
      ]
    });

    // 设备直通只认 input/snd/udev；退役的 dri 项被客户端过滤。
    await expect(fetchDevicePassthrough()).resolves.toEqual({
      ok: true,
      profile: "web-only",
      items: [
        {
          id: "snd",
          label: "音频直通",
          path: "/dev/snd",
          available: true,
          readable: true,
          reason: "可访问",
          suggestion: "无需处理。"
        }
      ]
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/device/passthrough");
  });

  it("fetches and saves HDMI display settings", async () => {
    const report = {
      audioDeviceProbeError: "",
      audioDevices: [
        { description: "自动选择", id: "auto", kind: "auto" },
        { description: "HDA Intel PCH, TCL TV HDMI", id: "alsa/hdmi:CARD=PCH,DEV=0", kind: "hdmi" }
      ],
      audioDriverOptions: ["auto", "alsa", "pipewire"],
      runtimeFile: "/data/runtime-settings.env",
      settings: {
        mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
        mpvAudioDriver: "alsa"
      }
    };
    const fetchMock = mockFetch(report);

    await expect(fetchSystemDisplaySettings()).resolves.toEqual(report);
    expect(fetchMock).toHaveBeenCalledWith("/api/system/display");

    const saveFetchMock = mockFetch({
      ...report,
      settings: { ...report.settings, mpvAudioDevice: "alsa/hw:CARD=0,DEV=3" }
    });
    await expect(
      saveSystemDisplaySettings({ ...report.settings, mpvAudioDevice: "alsa/hw:CARD=0,DEV=3" })
    ).resolves.toMatchObject({
      settings: { mpvAudioDevice: "alsa/hw:CARD=0,DEV=3" }
    });
    expect(saveFetchMock).toHaveBeenCalledWith(
      "/api/system/display",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ ...report.settings, mpvAudioDevice: "alsa/hw:CARD=0,DEV=3" })
      })
    );

    const audioTestFetchMock = mockFetch({ message: "测试音播放完成" });
    await expect(
      playSystemAudioTest({
        mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
        mpvAudioDriver: "alsa"
      })
    ).resolves.toBe("测试音播放完成");
    expect(audioTestFetchMock).toHaveBeenCalledWith(
      "/api/system/display/test-audio",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
          mpvAudioDriver: "alsa"
        })
      })
    );
  });

  it("fetches app health status with safe defaults", async () => {
    const fetchMock = mockFetch({ ok: true });

    await expect(fetchAppHealth()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/health");

    mockFetch({ ok: "yes" });

    await expect(fetchAppHealth()).resolves.toEqual({ ok: false });
  });

  it("clears source catalog cache through the system endpoint", async () => {
    const fetchMock = mockFetch({ ok: true });

    await expect(clearSourceCatalogCache()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("/api/system/cache/source-catalog", { method: "DELETE" });
  });

  it("fetches system runtime info with defaults for malformed fields", async () => {
    const info = {
      architecture: "linux/amd64",
      cpuCores: 4,
      cpuModel: "Intel N100",
      dataDir: "/data",
      hostname: "fnos",
      nodeArch: "x64",
      nodePlatform: "linux",
      nodeVersion: "v22.0.0",
      runtimeLabel: "飞牛 FPK",
      runtimeMode: "fnos-fpk",
      totalMemoryBytes: 17179869184,
      uptimeSeconds: 3600
    };
    const fetchMock = mockFetch(info);

    await expect(fetchSystemInfo()).resolves.toEqual(info);
    expect(fetchMock).toHaveBeenCalledWith("/api/system/info");

    mockFetch({
      architecture: 1,
      cpuCores: "4",
      totalMemoryBytes: "bad"
    });

    await expect(fetchSystemInfo()).resolves.toMatchObject({
      architecture: "unknown/unknown",
      cpuCores: 0,
      dataDir: "",
      runtimeLabel: "本地运行",
      runtimeMode: "local",
      totalMemoryBytes: 0
    });
  });

});
