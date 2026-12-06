import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request as httpRequest, type ClientRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BaoTvBoxConfig } from "../../src/server/config";
import { CloudDriveLoginRequiredError } from "../../src/server/cloudDriveService";
import { MissingSourcePlayUrlError } from "../../src/server/indirectPlayResolver";
import { TvBoxConfigNoticeError } from "../../src/server/omnibox/tvboxConfig";
import { DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG } from "../../src/server/titleSuggestionSync";
import { registerRoutes, type RouteDependencies } from "../../src/server/routes";
import { SourceCatalogCache } from "../../src/server/sourceCatalogCache";
import type { SourceAdapter } from "../../src/server/sourceAdapterRegistry";
import { DEFAULT_SOURCE_CAPABILITIES, type PlaybackPlaylistState, type PlayerStatus, type SourcePreference } from "../../src/shared/media";
import { DEFAULT_PLAYBACK_PREFERENCES, createDefaultSubscription } from "../../src/shared/settings";

const config: BaoTvBoxConfig = {
  androidSpider: {
    serviceUrl: "",
    timeoutMs: 30_000,
    token: ""
  },
  drpy: {
    serviceUrl: "",
    socketPath: "",
    timeoutMs: 15_000,
    token: ""
  },
  port: 0,
  dataDir: "/tmp/baotvbox-test",
  omnibox: {
    baseUrl: "http://omnibox.local",
    subscriptionId: "dummy-subscription",
    subscriptionUrl: "",
    subscriptionUrls: [],
    token: "dummy-token"
  },
  titleSuggestions: {
    ...DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG
  },
  player: {
    ffmpegBinary: "ffmpeg-test",
    ipcSocket: "/tmp/baotvbox-test.sock",
    audioDevice: "auto",
    audioDriver: "alsa"
  }
};

const TEST_SUBSCRIPTION_URL = "http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token";

function createTestSubscriptions(url = TEST_SUBSCRIPTION_URL) {
  return [
    createDefaultSubscription({
      type: "tvbox2",
      url
    })
  ];
}

function createDeferred<T>() {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

async function createPlaybackTestServer(): Promise<{ close(): Promise<void>; requestCount(): number; url: string }> {
  let requestCount = 0;
  const server = createHttpServer((request, response) => {
    requestCount += 1;
    if (request.url === "/live.php") {
      response.writeHead(302, { location: "/playlist/index.m3u8" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
    response.end("#EXTM3U\n#EXTINF:6,\nsegment000.ts");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("测试播放服务监听失败");
  }
  return {
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
    requestCount: () => requestCount,
    url: `http://127.0.0.1:${address.port}/live.php`
  };
}

function createDependencies() {
  return {
    audioDeviceProbe: vi.fn(async () => ({
      devices: [
        { description: "自动选择", id: "auto", kind: "auto" as const },
        { description: "HDA Intel PCH, TCL TV HDMI", id: "alsa/hdmi:CARD=PCH,DEV=0", kind: "hdmi" as const }
      ],
      error: ""
    })),
    audioTestPlayer: vi.fn(async () => undefined),
    adapter: {
      capabilities: {
        ...DEFAULT_SOURCE_CAPABILITIES,
        detail: true,
        headers: true,
        live: true,
        play: true,
        search: true
      },
      listSources: vi.fn(async () => [{ id: "demo", name: "演示源", type: "tvbox2" as const, enabled: true }]),
      listCategories: vi.fn(async () => [{ id: "1", sourceId: "demo", name: "电影" }]),
      listMedia: vi.fn(async () => [
        {
          id: "media-1",
          sourceId: "demo",
          subscriptionId: "default",
          title: "光明大押",
          subtitle: "更新至 04",
          tags: ["港剧"]
        }
      ]),
      listActions: vi.fn(async () => [
        {
          action: "login-cloud",
          id: "0000",
          sourceId: "demo",
          title: "登入自己网盘",
          tags: []
        }
      ]),
      executeAction: vi.fn(async () => ({ message: "网盘授权已更新" })),
      interactAction: vi.fn(async () => ({
        interaction: {
          imageDataUrl: "data:image/png;base64,cG5n",
          sessionId: "login-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "登录画面已刷新"
      })),
      executeProxy: vi.fn(async () => ({
        body: "#EXTM3U\nhttps://media.example/segment.ts",
        contentType: "application/vnd.apple.mpegurl",
        headers: { "cache-control": "no-cache" },
        statusCode: 200
      })),
      searchMedia: vi.fn(async (_input?: { keyword?: string; signal?: AbortSignal; sourceId?: string }) => [
        {
          id: "search-1",
          sourceId: "demo",
          title: "庆余年",
          tags: ["剧集"]
        }
      ]),
      getMediaDetail: vi.fn(async () => ({
        id: "media-1",
        sourceId: "demo",
        title: "光明大押",
        description: "当铺故事",
        tags: ["港剧"],
        episodes: [
          {
            id: "media-1:0:0",
            mediaId: "media-1",
            title: "第01集",
            playUrl: "https://page.example/1",
            playFrom: "线路一"
          }
        ]
      })),
      resolvePlay: vi.fn(async () => ({
        url: "https://media.example/index.m3u8",
        headers: {
          Referer: "https://site.example/"
        },
        parse: 0
      })),
      listLiveGroups: vi.fn(async () => [
        { id: "央视", name: "央视", channelCount: 1 },
        { id: "卫视", name: "卫视", channelCount: 1 }
      ]),
      listLiveChannels: vi.fn(async ({ group, keyword } = {}) =>
        [
          {
            id: "text:央视:CCTV1综合:0",
            name: "CCTV1综合",
            group: "央视",
            url: "https://live.example/cctv1.m3u8",
            sourceName: "咪咕"
          },
          {
            id: "text:卫视:湖南卫视:1",
            name: "湖南卫视",
            group: "卫视",
            url: "https://live.example/hunan.m3u8",
            sourceName: "咪咕"
          }
        ].filter((channel) => (!group || channel.group === group) && (!keyword || channel.name.toLowerCase().includes(String(keyword).toLowerCase())))
      )
    },
    player: {
      play: vi.fn(),
      pause: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
      seek: vi.fn(async () => undefined),
      setVolume: vi.fn(async () => undefined),
      stop: vi.fn(),
      getStatus: vi.fn(async (): Promise<PlayerStatus> => ({
        durationSeconds: 120,
        paused: false,
        positionSeconds: 42,
        running: true,
        url: "https://media.example/video.m3u8"
      })),
      isRunning: vi.fn(() => true)
    },
    liveTranscoder: {
      start: vi.fn(async (channel) => ({
        channel,
        id: "live-cctv1",
        playbackType: "transcoded" as const,
        playlistUrl: "/api/live/streams/live-cctv1/index.m3u8",
        startedAt: "2026-07-02T00:00:00.000Z"
      })),
      stop: vi.fn()
    },
    progressStore: {
      list: vi.fn(async () => [
        {
          mediaId: "media-1",
          episodeId: "episode-1",
          positionSeconds: 42,
          durationSeconds: 120,
          updatedAt: "2026-06-30T00:00:00.000Z"
        }
      ]),
      save: vi.fn(async () => undefined)
    },
    appStore: {
      clearPlaybackSkipRules: vi.fn(async () => undefined),
      close: vi.fn(),
      deletePlaybackSkipRule: vi.fn(async () => undefined),
      deleteHomeShelf: vi.fn(async () => undefined),
      listHomeShelves: vi.fn(async () => [
        {
          id: "shelf-1",
          name: "电影",
          sourceId: "demo",
          categoryId: "1",
          categoryName: "电影",
          enabled: true,
          sortOrder: 0,
          createdAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z"
        }
      ]),
      listFavorites: vi.fn(async () => [
        {
          id: "favorite-1",
          sourceId: "demo",
          title: "收藏影片",
          tags: ["收藏"]
        }
      ]),
      listHistory: vi.fn(async () => [
        {
          id: "history-1",
          sourceId: "demo",
          title: "历史影片",
          tags: ["历史"],
          episodeId: "episode-1",
          episodeTitle: "第01集",
          watchedAt: "2026-06-30T08:00:00.000Z"
        }
      ]),
      listPlaybackProgress: vi.fn(async () => [
        {
          mediaId: "media-1",
          episodeId: "episode-1",
          positionSeconds: 42,
          durationSeconds: 120,
          updatedAt: "2026-06-30T00:00:00.000Z"
        }
      ]),
      readPlaybackQueue: vi.fn(async () => ({
        currentIndex: 0,
        items: [
          {
            id: "demo:media-1:media-1:0:0",
            sourceId: "demo",
            mediaId: "media-1",
            title: "光明大押",
            episodeId: "media-1:0:0",
            episodeTitle: "第01集",
            playUrl: "https://page.example/1",
            playFrom: "线路一",
            sourceName: "演示源",
            addedAt: "2026-07-04T12:30:00.000Z"
          }
        ],
        mode: "sequence" as const,
        updatedAt: "2026-07-04T12:31:00.000Z"
      })),
      readPlaybackPlaylists: vi.fn(async (): Promise<PlaybackPlaylistState> => ({
        currentPlaylistId: "playlist-main",
        playlists: [
          {
            id: "playlist-main",
            name: "默认播放列表",
            currentIndex: 0,
            items: [],
            mode: "sequence",
            createdAt: "2026-07-04T12:00:00.000Z",
            updatedAt: "2026-07-04T12:00:00.000Z"
          }
        ],
        updatedAt: "2026-07-04T12:00:00.000Z"
      })),
      listPlaybackSkipRules: vi.fn(async () => [
        {
          titleKey: "电影片",
          titleName: "电影片",
          introSeconds: 113,
          outroSeconds: 2520,
          updatedAt: "2026-06-30T11:00:00.000Z"
        }
      ]),
      listSourcePreferences: vi.fn(async (): Promise<SourcePreference[]> => []),
      listSearchHistory: vi.fn(async () => [
        {
          keyword: "庆余年",
          sourceId: "demo",
          searchedAt: "2026-06-30T09:00:00.000Z"
        }
      ]),
      recordSourceResolveResult: vi.fn(async (input) => ({
        sourceId: input.sourceId,
        enabled: true,
        favorite: false,
        group: "",
        lastResolveAt: "2026-07-07T12:00:00.000Z",
        lastResolveError: input.succeeded ? "" : (input.error ?? "解析失败"),
        pinned: false,
        resolveFailureCount: input.succeeded ? 0 : 1,
        resolveSuccessCount: input.succeeded ? 1 : 0,
        updatedAt: "2026-07-07T12:00:00.000Z"
      })),
      readSettings: vi.fn(async () => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions: createTestSubscriptions(),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: TEST_SUBSCRIPTION_URL,
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        }
      })),
      removeFavorite: vi.fn(async () => undefined),
      removeHistory: vi.fn(async () => undefined),
      getPlaybackSkipRule: vi.fn(async () => ({
        titleKey: "电影片",
        titleName: "电影片",
        introSeconds: 113,
        outroSeconds: 2520,
        updatedAt: "2026-06-30T11:00:00.000Z"
      })),
      saveFavorite: vi.fn(async () => undefined),
      saveHomeShelf: vi.fn(async (input) => ({
        id: "shelf-2",
        ...input,
        sortOrder: 1,
        createdAt: "2026-07-01T00:10:00.000Z",
        updatedAt: "2026-07-01T00:10:00.000Z"
      })),
      updateHomeShelf: vi.fn(async (id, input) => ({
        id,
        ...input,
        sortOrder: 0,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:20:00.000Z"
      })),
      saveHistory: vi.fn(async () => undefined),
      saveHomeSourceId: vi.fn(async (_sourceId, categoryId = "") => ({
        homeCategoryId: categoryId,
        homeSourceId: "backup",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions: createTestSubscriptions(),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: TEST_SUBSCRIPTION_URL,
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        }
      })),
      saveTvUiPreferences: vi.fn(async (tvUiPreferences) => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions: createTestSubscriptions(),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: TEST_SUBSCRIPTION_URL,
        tvUiPreferences
      })),
      savePlaybackPreferences: vi.fn(async (playbackPreferences) => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences,
        subscriptions: createTestSubscriptions(),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: TEST_SUBSCRIPTION_URL,
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        }
      })),
      saveUpdatePreferences: vi.fn(async (updatePreferences) => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions: createTestSubscriptions(),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: TEST_SUBSCRIPTION_URL,
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        },
        updatePreferences
      })),
      savePlaybackProgress: vi.fn(async () => undefined),
      savePlaybackQueue: vi.fn(async (queue) => queue),
      savePlaybackPlaylists: vi.fn(async (playlists: PlaybackPlaylistState) => playlists),
      saveSubscriptions: vi.fn(async (subscriptions) => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions,
        subscriptionType: subscriptions[0]?.type ?? ("tvbox2" as const),
        subscriptionUrl: subscriptions[0]?.url ?? "",
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        }
      })),
      saveSourcePreference: vi.fn(async (input) => ({
        enabled: input.enabled ?? true,
        favorite: input.favorite ?? false,
        group: input.group ?? "",
        lastResolveAt: "",
        lastResolveError: "",
        pinned: input.pinned ?? false,
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        sourceId: input.sourceId,
        updatedAt: "2026-07-06T03:00:00.000Z"
      })),
      saveSearchKeyword: vi.fn(async () => undefined),
      savePlaybackSkipRule: vi.fn(async () => ({
        titleKey: "电影片",
        titleName: "电影片",
        introSeconds: 120,
        outroSeconds: 2520,
        updatedAt: "2026-06-30T11:30:00.000Z"
      })),
      moveHomeShelf: vi.fn(async (id, direction) => [
        {
          id,
          name: direction === "up" ? "电视剧" : "电影",
          sourceId: "demo",
          categoryId: direction === "up" ? "2" : "1",
          categoryName: direction === "up" ? "电视剧" : "电影",
          enabled: true,
          sortOrder: 0,
          createdAt: "2026-07-01T00:10:00.000Z",
          updatedAt: "2026-07-01T00:20:00.000Z"
        }
      ]),
      saveSubscriptionUrl: vi.fn(async () => ({
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptions: createTestSubscriptions("http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token"),
        subscriptionType: "tvbox2" as const,
        subscriptionUrl: "http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token",
        tvUiPreferences: {
          coverFit: "cover" as const,
          fontScalePercent: {
            console: 100,
            display: 100
          },
          maxColumns: "auto" as const,
          playerControlSize: "follow" as const,
          posterSize: "auto" as const,
          uiScale: "standard" as const
        }
      }))
    }
  };
}

type TestRouteDependencies = ReturnType<typeof createDependencies> & RouteDependencies;

async function createServer(overrides: Partial<RouteDependencies> = {}, configOverrides: Partial<BaoTvBoxConfig> = {}) {
  const app = Fastify({ logger: false });
  const dependencies = Object.assign(createDependencies(), { disableSourceCatalogPrewarm: true }, overrides) as TestRouteDependencies;
  await registerRoutes(app, { ...config, ...configOverrides }, dependencies);
  return { app, dependencies };
}

async function authorizeDiagnosticRequest(app: Awaited<ReturnType<typeof createServer>>["app"]) {
  const response = await app.inject({ method: "POST", url: "/api/system/diagnostics/authorize" });
  expect(response.statusCode).toBe(200);
  const body = JSON.parse(response.body) as { authorization?: string };
  const setCookie = response.headers["set-cookie"];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0] ?? "";
  expect(body.authorization).toBeTruthy();
  expect(cookie).toContain("baotvbox_diag_session=");
  return {
    cookie,
    "x-baotvbox-diagnostic-authorization": body.authorization ?? ""
  };
}

describe("server routes", () => {
  it("returns health", async () => {
    const { app } = await createServer();

    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    await app.close();
  });

  it("detects a draft subscription and reports source implementation counts before saving", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    adapter.inspectSubscription = vi.fn(async () => ({
      androidSpiderSourceCount: 2,
      sourceTypes: {
        androidSpider: 2,
        cms: 3,
        drpy: 1,
        httpSpider: 1,
        live: 0,
        unsupported: 4
      }
    }));
    const subscriptionProbeFetch = vi.fn(
      async () => new Response(JSON.stringify({ sites: [{ api: "https://cms.example/api.php", key: "cms", name: "CMS", type: 1 }] }), { status: 200 })
    ) as unknown as typeof fetch;
    const { app, dependencies } = await createServer({ adapter, subscriptionProbeFetch });

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/probe",
      payload: { type: "tvbox2", url: "https://cdn.example/config.json" }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      androidSpider: {
        configured: false,
        ready: false,
        scanComplete: true,
        sourceCount: 2,
        state: "disabled"
      },
      detectedKind: "single",
      ok: true,
      scanComplete: true,
      sourceCount: 1,
      sourceTypes: {
        androidSpider: 2,
        cms: 3,
        drpy: 1,
        httpSpider: 1,
        live: 0,
        unsupported: 4
      }
    });
    expect(dependencies.appStore.saveSubscriptions).not.toHaveBeenCalled();
    await app.close();
  });

  it("reports Android Spider disabled, downloading, unhealthy, and ready runtime states", async () => {
    const disabledServer = await createServer();
    const disabledResponse = await disabledServer.app.inject({ method: "GET", url: "/api/settings/android-spider" });
    expect(JSON.parse(disabledResponse.body)).toEqual({ configured: false, ready: false, state: "disabled" });
    await disabledServer.app.close();

    const getRuntimeState = vi.fn(async () => "downloading" as const);
    const configuredServer = await createServer({
      androidSpiderExecutor: {
        execute: vi.fn(async () => ({})),
        getRuntimeState,
        proxy: vi.fn(async () => new Response("proxy")),
        proxyBaseUrl: "http://android-spider.local:9979"
      }
    });
    const configuredResponse = await configuredServer.app.inject({ method: "GET", url: "/api/settings/android-spider" });
    expect(JSON.parse(configuredResponse.body)).toEqual({ configured: true, ready: false, state: "downloading" });
    expect(getRuntimeState).toHaveBeenCalledOnce();
    await configuredServer.app.close();

    const unhealthyServer = await createServer({
      androidSpiderExecutor: {
        execute: vi.fn(async () => ({})),
        getRuntimeState: vi.fn(async () => "unhealthy" as const),
        proxy: vi.fn(async () => new Response("proxy")),
        proxyBaseUrl: "http://android-spider.local:9979"
      }
    });
    const unhealthyResponse = await unhealthyServer.app.inject({ method: "GET", url: "/api/settings/android-spider" });
    expect(JSON.parse(unhealthyResponse.body)).toEqual({ configured: true, ready: false, state: "unhealthy" });
    await unhealthyServer.app.close();
  });

  it("returns a clear unreachable-source error and the Fantaiying backup URL", async () => {
    const subscriptionProbeFetch = vi.fn(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    }) as unknown as typeof fetch;
    const { app } = await createServer({ subscriptionProbeFetch });

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/probe",
      payload: { type: "tvbox2", url: "http://www.饭太硬.com/tv" }
    });

    expect(response.statusCode).toBe(502);
    expect(JSON.parse(response.body)).toEqual({
      alternateUrl: "http://www.饭太硬.net/tv",
      error: "源地址当前不可达：DNS 解析或网络连接失败；可尝试饭太硬备用地址"
    });
    await app.close();
  });

  it("returns normalized system architecture diagnostics", async () => {
    const { app } = await createServer();
    const expectedArchitecture = `${process.platform}/${process.arch === "x64" ? "amd64" : process.arch}`;

    const response = await app.inject({ method: "GET", url: "/api/system/info" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      architecture: expectedArchitecture,
      dataDir: "/tmp/baotvbox-test",
      nodeArch: process.arch,
      nodePlatform: process.platform,
      nodeVersion: process.version,
      runtimeLabel: expect.any(String),
      runtimeMode: expect.any(String)
    });
    expect(JSON.parse(response.body).cpuCores).toEqual(expect.any(Number));
    expect(JSON.parse(response.body).totalMemoryBytes).toEqual(expect.any(Number));
    await app.close();
  });

  it("returns selectable audio devices with the audio runtime settings", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({ method: "GET", url: "/api/system/display" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      audioDeviceProbeError: "",
      audioDevices: [
        { description: "自动选择", id: "auto", kind: "auto" },
        { description: "HDA Intel PCH, TCL TV HDMI", id: "alsa/hdmi:CARD=PCH,DEV=0", kind: "hdmi" }
      ],
      settings: { mpvAudioDevice: "auto" }
    });
    expect(dependencies.audioDeviceProbe).toHaveBeenCalled();
    await app.close();
  });

  it("plays the packaged piano test audio through the selected draft audio device", async () => {
    const baseDependencies = createDependencies();
    const player = {
      ...baseDependencies.player,
      isRunning: vi.fn(() => false)
    };
    const audioTestPlayer = vi.fn(async () => undefined);
    const { app } = await createServer({ audioTestPlayer, player });

    const response = await app.inject({
      method: "POST",
      url: "/api/system/display/test-audio",
      payload: {
        mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
        mpvAudioDriver: "alsa"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      message: "测试音播放完成",
      description: "约 16 秒钢琴测试音"
    });
    expect(audioTestPlayer).toHaveBeenCalledWith({
      audioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
      audioDriver: "alsa",
      ffmpegBinary: "ffmpeg-test"
    });
    await app.close();
  });

  it("does not start an audio device test while mpv is already playing", async () => {
    const audioTestPlayer = vi.fn(async () => undefined);
    const { app } = await createServer({ audioTestPlayer });

    const response = await app.inject({
      method: "POST",
      url: "/api/system/display/test-audio",
      payload: { mpvAudioDevice: "auto", mpvAudioDriver: "alsa" }
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: "请先停止当前播放，再测试音频设备" });
    expect(audioTestPlayer).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns recent system logs with sensitive query values redacted", async () => {
    const { app } = await createServer();

    await app.inject({ method: "GET", url: "/api/health?token=secret-token&keep=ok" });
    await app.inject({ method: "GET", url: "/api/player/status?token=secret-token&keep=ok" });
    const response = await app.inject({ method: "GET", url: "/api/system/logs" });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      items?: Array<{ level?: string; message?: string; method?: string; path?: string; statusCode?: number }>;
    };
    const healthLog = body.items?.find((item) => item.path?.startsWith("/api/health"));
    const playerLog = body.items?.find((item) => item.path?.startsWith("/api/player/status"));
    expect(healthLog).toBeUndefined();
    expect(playerLog).toMatchObject({
      level: "info",
      method: "GET",
      path: "/api/player/status?token=[redacted]&keep=ok",
      statusCode: 200
    });
    expect(playerLog?.message).toContain("GET /api/player/status?token=[redacted]&keep=ok 200");
    expect(JSON.stringify(body)).not.toContain("secret-token");
    await app.close();
  });

  it("creates and uploads an encrypted diagnostic ZIP through the share endpoint", async () => {
    const archive = {
      buffer: Buffer.from("PK-test-archive"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password"
    };
    const diagnosticArchiveService = {
      create: vi.fn(async () => archive),
      upload: vi.fn(async () => ({ provider: "GoFile" as const, shareUrl: "https://gofile.io/d/test" }))
    };
    const { app } = await createServer({ diagnosticArchiveService });
    const headers = await authorizeDiagnosticRequest(app);

    const response = await app.inject({
      headers,
      method: "POST",
      url: "/api/system/diagnostics/share",
      payload: { diagnosticsText: "BaoTvBox diagnostics" }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      fileName: archive.fileName,
      password: archive.password,
      provider: "GoFile",
      shareUrl: "https://gofile.io/d/test"
    });
    expect(diagnosticArchiveService.create).toHaveBeenCalledWith("BaoTvBox diagnostics");
    expect(diagnosticArchiveService.upload).toHaveBeenCalledWith(archive);
    await app.close();
  });

  it("rejects diagnostic archive upload and download without a short-lived browser authorization", async () => {
    const diagnosticArchiveService = {
      create: vi.fn(),
      upload: vi.fn()
    };
    const { app } = await createServer({ diagnosticArchiveService });

    const shareResponse = await app.inject({
      method: "POST",
      url: "/api/system/diagnostics/share",
      payload: { diagnosticsText: "BaoTvBox diagnostics" }
    });
    const archiveResponse = await app.inject({
      method: "POST",
      url: "/api/system/diagnostics/archive",
      payload: { diagnosticsText: "BaoTvBox diagnostics" }
    });

    expect(shareResponse.statusCode).toBe(403);
    expect(archiveResponse.statusCode).toBe(403);
    expect(diagnosticArchiveService.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("binds a diagnostic authorization to one same-origin browser session and consumes it once", async () => {
    const archive = {
      buffer: Buffer.from("PK-test-archive"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password"
    };
    const diagnosticArchiveService = {
      create: vi.fn(async () => archive),
      upload: vi.fn(async () => ({ provider: "GoFile" as const, shareUrl: "https://gofile.io/d/test" }))
    };
    const { app } = await createServer({ diagnosticArchiveService });

    const rejectedAuthorization = await app.inject({
      method: "POST",
      remoteAddress: "192.168.0.50",
      url: "/api/system/diagnostics/authorize"
    });
    expect(rejectedAuthorization.statusCode).toBe(403);

    const authorizationResponse = await app.inject({
      headers: { host: "baotvbox.local:8088", origin: "http://baotvbox.local:8088" },
      method: "POST",
      remoteAddress: "192.168.0.50",
      url: "/api/system/diagnostics/authorize"
    });
    const authorizationBody = JSON.parse(authorizationResponse.body) as { authorization?: string };
    const cookie = String(authorizationResponse.headers["set-cookie"] ?? "").split(";", 1)[0] ?? "";
    const headers = {
      cookie,
      "x-baotvbox-diagnostic-authorization": authorizationBody.authorization ?? ""
    };
    const firstResponse = await app.inject({
      headers,
      method: "POST",
      payload: { diagnosticsText: "BaoTvBox diagnostics" },
      remoteAddress: "192.168.0.50",
      url: "/api/system/diagnostics/share"
    });
    const replayResponse = await app.inject({
      headers,
      method: "POST",
      payload: { diagnosticsText: "BaoTvBox diagnostics" },
      remoteAddress: "192.168.0.50",
      url: "/api/system/diagnostics/share"
    });

    expect(authorizationResponse.statusCode).toBe(200);
    expect(firstResponse.statusCode).toBe(200);
    expect(replayResponse.statusCode).toBe(403);
    expect(diagnosticArchiveService.create).toHaveBeenCalledOnce();
    await app.close();
  });

  it("bounds outstanding diagnostic authorizations and evicts the oldest entry", async () => {
    const archive = {
      buffer: Buffer.from("PK-test-archive"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password"
    };
    const diagnosticArchiveService = {
      create: vi.fn(async () => archive),
      upload: vi.fn(async () => ({ provider: "GoFile" as const, shareUrl: "https://gofile.io/d/test" }))
    };
    const { app } = await createServer({ diagnosticArchiveService });
    const issued: Array<{ cookie: string; ip: string; token: string }> = [];

    for (let index = 1; index <= 65; index += 1) {
      const ip = `192.168.10.${index}`;
      const response = await app.inject({
        headers: { host: "baotvbox.local:8088", origin: "http://baotvbox.local:8088" },
        method: "POST",
        remoteAddress: ip,
        url: "/api/system/diagnostics/authorize"
      });
      const body = JSON.parse(response.body) as { authorization?: string };
      issued.push({
        cookie: String(response.headers["set-cookie"] ?? "").split(";", 1)[0] ?? "",
        ip,
        token: body.authorization ?? ""
      });
    }

    const postShare = (item: (typeof issued)[number]) =>
      app.inject({
        headers: {
          cookie: item.cookie,
          "x-baotvbox-diagnostic-authorization": item.token
        },
        method: "POST",
        payload: { diagnosticsText: "BaoTvBox diagnostics" },
        remoteAddress: item.ip,
        url: "/api/system/diagnostics/share"
      });

    expect((await postShare(issued[0]!)).statusCode).toBe(403);
    expect((await postShare(issued.at(-1)!)).statusCode).toBe(200);
    expect(diagnosticArchiveService.create).toHaveBeenCalledOnce();
    await app.close();
  });

  it("keeps only the latest outstanding diagnostic authorization for one client", async () => {
    const archive = {
      buffer: Buffer.from("PK-test-archive"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password"
    };
    const diagnosticArchiveService = {
      create: vi.fn(async () => archive),
      upload: vi.fn(async () => ({ provider: "GoFile" as const, shareUrl: "https://gofile.io/d/test" }))
    };
    const { app } = await createServer({ diagnosticArchiveService });
    const ip = "192.168.20.10";
    const issueAuthorization = async () => {
      const response = await app.inject({
        headers: { host: "baotvbox.local:8088", origin: "http://baotvbox.local:8088" },
        method: "POST",
        remoteAddress: ip,
        url: "/api/system/diagnostics/authorize"
      });
      const body = JSON.parse(response.body) as { authorization?: string };
      return {
        cookie: String(response.headers["set-cookie"] ?? "").split(";", 1)[0] ?? "",
        token: body.authorization ?? ""
      };
    };
    const first = await issueAuthorization();
    const latest = await issueAuthorization();
    const postShare = (item: Awaited<ReturnType<typeof issueAuthorization>>) =>
      app.inject({
        headers: {
          cookie: item.cookie,
          "x-baotvbox-diagnostic-authorization": item.token
        },
        method: "POST",
        payload: { diagnosticsText: "BaoTvBox diagnostics" },
        remoteAddress: ip,
        url: "/api/system/diagnostics/share"
      });

    expect((await postShare(first)).statusCode).toBe(403);
    expect((await postShare(latest)).statusCode).toBe(200);
    await app.close();
  });

  it("returns the encrypted diagnostic ZIP for local download", async () => {
    const archive = {
      buffer: Buffer.from("PK-test-archive"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "archive-password"
    };
    const diagnosticArchiveService = {
      create: vi.fn(async () => archive),
      upload: vi.fn()
    };
    const { app } = await createServer({ diagnosticArchiveService });
    const headers = await authorizeDiagnosticRequest(app);

    const response = await app.inject({
      headers,
      method: "POST",
      url: "/api/system/diagnostics/archive",
      payload: { diagnosticsText: "BaoTvBox diagnostics" }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/zip");
    expect(response.headers["content-disposition"]).toContain(archive.fileName);
    expect(response.headers["x-baotvbox-archive-password"]).toBe(archive.password);
    expect(response.rawPayload).toEqual(archive.buffer);
    expect(diagnosticArchiveService.upload).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects an oversized client diagnostics report before creating an archive", async () => {
    const diagnosticArchiveService = {
      create: vi.fn(),
      upload: vi.fn()
    };
    const { app } = await createServer({ diagnosticArchiveService });
    const headers = await authorizeDiagnosticRequest(app);

    const response = await app.inject({
      headers,
      method: "POST",
      url: "/api/system/diagnostics/share",
      payload: { diagnosticsText: "x".repeat(600 * 1024) }
    });

    expect(response.statusCode).toBe(413);
    expect(JSON.parse(response.body)).toEqual({ error: "诊断信息过大，请刷新页面后重试" });
    expect(diagnosticArchiveService.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("clears source catalog cache through the system cache endpoint", async () => {
    const sourceCatalogCache = new SourceCatalogCache();
    const invalidateAll = vi.spyOn(sourceCatalogCache, "invalidateAll");
    const { app } = await createServer({ sourceCatalogCache });

    const response = await app.inject({ method: "DELETE", url: "/api/system/cache/source-catalog" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(invalidateAll).toHaveBeenCalledOnce();
    await app.close();
  });

  it("resolves backend playback execution plans from a playback intent", async () => {
    const { app, dependencies } = await createServer();
    dependencies.appStore.readSettings.mockResolvedValueOnce({
      homeCategoryId: "1",
      homeSourceId: "demo",
      playbackPreferences: {
        ...DEFAULT_PLAYBACK_PREFERENCES,
        console: {
          ...DEFAULT_PLAYBACK_PREFERENCES.console,
          video: "auto"
        }
      },
      subscriptions: createTestSubscriptions(),
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: TEST_SUBSCRIPTION_URL,
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });

    const intent = {
      contentType: "video",
      kind: "episode",
      surface: "console"
    };
    const response = await app.inject({
      method: "POST",
      url: "/api/player/playback-plan",
      payload: {
        intent
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      plan: {
        contentType: "video",
        deliveryOrder: ["direct", "proxy", "transcode"],
        executionTarget: "browser",
        fallbackOrder: [],
        intent,
        mode: "auto",
        surface: "console",
        target: "browser",
        transcodeOnBrowserFailure: true
      },
      result: {
        status: "planned"
      }
    });
    expect(dependencies.adapter.resolvePlay).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects invalid backend playback plan requests", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/player/playback-plan",
      payload: {
        intent: {
          contentType: "movie",
          kind: "episode",
          surface: "display"
        }
      }
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "播放计划请求无效" });
    expect(dependencies.appStore.readSettings).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects playback plan intents that try to override the backend target decision", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/player/playback-plan",
      payload: {
        intent: {
          contentType: "video",
          kind: "episode",
          surface: "console",
          target: "browser"
        }
      }
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "播放计划请求无效" });
    expect(dependencies.appStore.readSettings).not.toHaveBeenCalled();
    await app.close();
  });

  it("reads and saves the persisted playback queue", async () => {
    const { app, dependencies } = await createServer();
    const queue = {
      currentIndex: 0,
      items: [
        {
          id: "demo:media-1:media-1:0:0",
          subscriptionId: "sub-a",
          sourceId: "demo",
          mediaId: "media-1",
          title: "光明大押",
          episodeId: "media-1:0:0",
          episodeTitle: "第01集",
          playUrl: "https://page.example/1",
          playFrom: "线路一",
          sourceName: "演示源",
          addedAt: "2026-07-04T12:30:00.000Z"
        }
      ],
      mode: "loop",
      updatedAt: "2026-07-04T12:31:00.000Z"
    };

    const readResponse = await app.inject({ method: "GET", url: "/api/playback/queue" });
    const saveResponse = await app.inject({
      method: "PUT",
      url: "/api/playback/queue",
      payload: { queue }
    });

    expect(readResponse.statusCode).toBe(200);
    expect(JSON.parse(readResponse.body).queue.items[0]).toMatchObject({ episodeTitle: "第01集" });
    expect(saveResponse.statusCode).toBe(200);
    expect(JSON.parse(saveResponse.body)).toEqual({ queue });
    expect(dependencies.appStore.savePlaybackQueue).toHaveBeenCalledWith(queue);
    await app.close();
  });

  it("reads and saves named playback playlists", async () => {
    const { app, dependencies } = await createServer();
    const playlists: PlaybackPlaylistState = {
      currentPlaylistId: "playlist-main",
      playlists: [
        {
          id: "playlist-main",
          name: "客厅追剧",
          currentIndex: 0,
          items: [
            {
              id: "sub-a:demo:media-1:media-1:0:0",
              subscriptionId: "sub-a",
              sourceId: "demo",
              mediaId: "media-1",
              title: "光明大押",
              episodeId: "media-1:0:0",
              episodeTitle: "第01集",
              playUrl: "https://page.example/1",
              playFrom: "线路一",
              sourceName: "演示源",
              addedAt: "2026-07-04T12:30:00.000Z"
            }
          ],
          mode: "loop",
          createdAt: "2026-07-04T12:00:00.000Z",
          updatedAt: "2026-07-04T12:31:00.000Z"
        }
      ],
      updatedAt: "2026-07-04T12:31:00.000Z"
    };

    const readResponse = await app.inject({ method: "GET", url: "/api/playback/playlists" });
    const saveResponse = await app.inject({
      method: "PUT",
      url: "/api/playback/playlists",
      payload: { playlists }
    });

    expect(readResponse.statusCode).toBe(200);
    expect(JSON.parse(readResponse.body).playlists.currentPlaylistId).toBe("playlist-main");
    expect(saveResponse.statusCode).toBe(200);
    expect(JSON.parse(saveResponse.body)).toEqual({ playlists });
    expect(dependencies.appStore.savePlaybackPlaylists).toHaveBeenCalledWith(playlists);
    await app.close();
  });

  it("rejects invalid playback queue payloads", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/playback/queue",
      payload: {
        queue: {
          currentIndex: 0,
          items: [
            {
              id: "broken",
              sourceId: "demo",
              mediaId: "media-1",
              title: "光明大押",
              episodeId: "media-1:0:0",
              episodeTitle: "第01集",
              playUrl: "",
              addedAt: "2026-07-04T12:30:00.000Z"
            }
          ],
          mode: "sequence",
          updatedAt: "2026-07-04T12:31:00.000Z"
        }
      }
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "queue must be valid" });
    expect(dependencies.appStore.savePlaybackQueue).not.toHaveBeenCalled();
    await app.close();
  });

  it("saves audio runtime settings through the system display endpoint", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "baotvbox-display-routes-"));
    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    await registerRoutes(app, { ...config, dataDir }, dependencies);

    try {
      const saveResponse = await app.inject({
        method: "PUT",
        payload: {
          mpvAudioDevice: "alsa/hw:CARD=0,DEV=3",
          mpvAudioDriver: "alsa"
        },
        url: "/api/system/display"
      });
      const reloadResponse = await app.inject({ method: "GET", url: "/api/system/display" });

      expect(saveResponse.statusCode).toBe(200);
      expect(JSON.parse(saveResponse.body)).toMatchObject({
        settings: { mpvAudioDevice: "alsa/hw:CARD=0,DEV=3", mpvAudioDriver: "alsa" }
      });
      expect(reloadResponse.statusCode).toBe(200);
      expect(JSON.parse(reloadResponse.body)).toMatchObject({
        settings: { mpvAudioDevice: "alsa/hw:CARD=0,DEV=3", mpvAudioDriver: "alsa" }
      });
    } finally {
      await app.close();
      await rm(dataDir, { force: true, recursive: true });
    }
  });

  it("returns sources from the OmniBox adapter without duplicate sourceId aliases", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({ method: "GET", url: "/api/sources" });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { sources: Array<Record<string, unknown>> };
    expect(body.sources).toMatchObject([{ id: "demo", name: "演示源", type: "tvbox2", enabled: true, originalEnabled: true }]);
    expect(body.sources[0]).not.toHaveProperty("sourceId");
    expect(dependencies.adapter.listSources).toHaveBeenCalledOnce();
    await app.close();
  });

  it("aggregates same-ID sources from healthy or untested enabled subscriptions while pausing errors", async () => {
    const firstAdapter = createDependencies().adapter as SourceAdapter;
    const secondAdapter = createDependencies().adapter as SourceAdapter;
    vi.mocked(firstAdapter.listSources).mockResolvedValue([{ id: "shared", name: "订阅一同名源", type: "tvbox2", enabled: true }]);
    vi.mocked(secondAdapter.listSources).mockResolvedValue([{ id: "shared", name: "订阅二同名源", type: "tvbox2", enabled: true }]);
    vi.mocked(firstAdapter.searchMedia).mockResolvedValue([{ id: "media-a", sourceId: "shared", title: "庆余年", tags: [] }]);
    vi.mocked(secondAdapter.searchMedia).mockResolvedValue([{ id: "media-b", sourceId: "shared", title: "庆余年", tags: [] }]);
    const testDependencies = createDependencies();
    testDependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "1",
      homeSourceId: "shared",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "healthy",
          id: "subscription-a",
          kind: "single",
          lastSyncAt: "",
          name: "订阅一",
          type: "tvbox2",
          url: "https://subscription-a.example/config.json"
        },
        {
          enabled: true,
          healthStatus: "healthy",
          id: "subscription-b",
          kind: "single",
          lastSyncAt: "",
          name: "订阅二",
          type: "tvbox2",
          url: "https://subscription-b.example/config.json"
        },
        {
          enabled: true,
          healthStatus: "error",
          id: "subscription-error",
          kind: "single",
          lastSyncAt: "",
          name: "异常暂停订阅",
          type: "tvbox2",
          url: "https://subscription-error.example/config.json"
        },
        {
          enabled: false,
          healthStatus: "unknown",
          id: "disabled",
          kind: "single",
          lastSyncAt: "",
          name: "停用订阅",
          type: "tvbox2",
          url: "https://disabled.example/config.json"
        }
      ],
      subscriptionType: "tvbox2",
      subscriptionUrl: "https://subscription-a.example/config.json",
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
    });
    const createAdapter = vi.fn((_type, input: { subscriptionUrl: string }) =>
      input.subscriptionUrl.includes("subscription-b") ? secondAdapter : firstAdapter
    );
    const { app } = await createServer({
      adapter: undefined,
      appStore: testDependencies.appStore,
      sourceAdapterRegistry: { create: createAdapter }
    });

    const response = await app.inject({ method: "GET", url: "/api/sources" });
    const searchResponse = await app.inject({
      method: "GET",
      url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4"
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).sources).toMatchObject([
      { id: "shared", name: "订阅一同名源", subscriptionId: "subscription-a" },
      { id: "shared", name: "订阅二同名源", subscriptionId: "subscription-b" }
    ]);
    expect(searchResponse.statusCode).toBe(200);
    const searchBody = JSON.parse(searchResponse.body);
    expect(searchBody.searchedSourceCount).toBe(2);
    expect(searchBody.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "media-a", subscriptionId: "subscription-a" }),
        expect.objectContaining({ id: "media-b", subscriptionId: "subscription-b" })
      ])
    );
    expect(createAdapter).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("reuses subscription adapters and clears them after saving subscription settings", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    const createAdapter = vi.fn(() => adapter);
    const { app } = await createServer({
      adapter: undefined,
      sourceAdapterRegistry: { create: createAdapter }
    });

    await app.inject({ method: "GET", url: "/api/sources" });
    await app.inject({ method: "GET", url: "/api/sources" });
    expect(createAdapter).toHaveBeenCalledTimes(1);

    await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: createTestSubscriptions() }
    });
    await app.inject({ method: "GET", url: "/api/sources" });

    expect(createAdapter).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("recreates the subscription adapter before sync and reuses the refreshed instance", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    const createAdapter = vi.fn(() => adapter);
    const { app } = await createServer({
      adapter: undefined,
      sourceAdapterRegistry: { create: createAdapter }
    });

    await app.inject({ method: "GET", url: "/api/sources" });
    await app.inject({ method: "POST", url: "/api/settings/subscriptions/default/sync" });
    await app.inject({ method: "GET", url: "/api/sources" });

    expect(createAdapter).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("applies saved source preferences to the source list", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.listSources.mockResolvedValue([
      { id: "plain", name: "普通源", type: "tvbox2", enabled: true },
      { id: "favorite", name: "常用源", type: "tvbox2", enabled: true },
      { id: "disabled-by-user", name: "用户停用源", type: "tvbox2", enabled: true },
      { id: "disabled-by-adapter", name: "订阅停用源", type: "tvbox2", enabled: false }
    ]);
    dependencies.appStore.listSourcePreferences.mockResolvedValue([
      {
        sourceId: "favorite",
        enabled: true,
        pinned: true,
        favorite: true,
        group: "儿童",
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T03:00:00.000Z"
      },
      {
        sourceId: "disabled-by-user",
        enabled: false,
        pinned: false,
        favorite: false,
        group: "低频",
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T03:01:00.000Z"
      }
    ]);

    const response = await app.inject({ method: "GET", url: "/api/sources" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).sources).toMatchObject([
      {
        id: "favorite",
        enabled: true,
        originalEnabled: true,
        pinned: true,
        favorite: true,
        group: "儿童"
      },
      { id: "plain", enabled: true, originalEnabled: true, pinned: false, favorite: false },
      { id: "disabled-by-user", enabled: false, originalEnabled: true, group: "低频" },
      { id: "disabled-by-adapter", enabled: false, originalEnabled: false }
    ]);
    await app.close();
  });

  it("saves source preferences through the source preference endpoint", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/sources/source-a/preference",
      payload: {
        enabled: false,
        pinned: true,
        favorite: true,
        group: "儿童"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).preference).toMatchObject({
      enabled: false,
      favorite: true,
      group: "儿童",
      pinned: true,
      sourceId: "source-a"
    });
    expect(dependencies.appStore.saveSourcePreference).toHaveBeenCalledWith({
      enabled: false,
      favorite: true,
      group: "儿童",
      pinned: true,
      sourceId: "source-a"
    });
    await app.close();
  });

  it("invalidates a disabled source cache and asynchronously warms an enabled source", async () => {
    const sourceCatalogCache = new SourceCatalogCache();
    const invalidateSource = vi.spyOn(sourceCatalogCache, "invalidateSource");
    const warmSource = vi.spyOn(sourceCatalogCache, "warmSource");
    const { app, dependencies } = await createServer({ sourceCatalogCache });

    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    await app.inject({
      method: "PUT",
      url: "/api/sources/demo/preference",
      payload: { enabled: false }
    });
    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });

    expect(invalidateSource).toHaveBeenCalledWith("default", "demo");
    expect(dependencies.adapter.listCategories).toHaveBeenCalledTimes(2);

    await app.inject({
      method: "PUT",
      url: "/api/sources/demo/preference",
      payload: { enabled: true }
    });
    await vi.waitFor(() => expect(warmSource).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(dependencies.adapter.listMedia).toHaveBeenCalledOnce());

    await app.close();
  });

  it("limits concurrent source warmups when several sources are enabled together", async () => {
    const releases: Array<() => void> = [];
    let activeWarmups = 0;
    let maxActiveWarmups = 0;
    const { app, dependencies } = await createServer();
    dependencies.adapter.listSources.mockResolvedValue(
      Array.from({ length: 5 }, (_, index) => ({
        id: `source-${index + 1}`,
        name: `源 ${index + 1}`,
        type: "tvbox2" as const,
        enabled: true
      }))
    );
    dependencies.adapter.listCategories.mockImplementation(
      (...args: unknown[]) =>
        new Promise((resolve) => {
          const sourceId = String(args[0]);
          activeWarmups += 1;
          maxActiveWarmups = Math.max(maxActiveWarmups, activeWarmups);
          releases.push(() => {
            activeWarmups -= 1;
            resolve([{ id: "1", sourceId, name: "电影" }]);
          });
        })
    );

    await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        app.inject({
          method: "PUT",
          url: `/api/sources/source-${index + 1}/preference`,
          payload: { enabled: true }
        })
      )
    );
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    expect(maxActiveWarmups).toBe(3);

    releases.splice(0, 3).forEach((release) => release());
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.splice(0, 2).forEach((release) => release());
    await vi.waitFor(() => expect(dependencies.adapter.listMedia).toHaveBeenCalledTimes(5));

    await app.close();
  });

  it("saves source preferences in the requested subscription scope", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/sources/source-a/preference?subscriptionId=subscription-b",
      payload: { favorite: true }
    });

    expect(response.statusCode).toBe(200);
    expect(dependencies.appStore.saveSourcePreference).toHaveBeenCalledWith({
      favorite: true,
      sourceId: "source-a",
      subscriptionId: "subscription-b"
    });
    await app.close();
  });

  it("proxies remote poster images with a cache header", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("poster-bytes", {
          headers: {
            "content-type": "image/jpeg"
          },
          status: 200
        })
    ) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const { app } = await createServer();

    const response = await app.inject({
      method: "GET",
      url: `/api/posters/proxy?url=${encodeURIComponent("https://img.example/poster.jpg")}`
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/jpeg");
    expect(response.headers["cache-control"]).toBe("public, max-age=86400");
    expect(response.body).toBe("poster-bytes");
    expect(fetchMock).toHaveBeenCalledWith("https://img.example/poster.jpg", {
      headers: {
        accept: "image/avif,image/webp,image/*,*/*;q=0.8"
      }
    });
    await app.close();
    vi.unstubAllGlobals();
  });

  it("rejects non-image poster proxy responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("<html></html>", {
          headers: {
            "content-type": "text/html"
          },
          status: 200
        })
    ) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const { app } = await createServer();

    const response = await app.inject({
      method: "GET",
      url: `/api/posters/proxy?url=${encodeURIComponent("https://img.example/not-image")}`
    });

    expect(response.statusCode).toBe(415);
    expect(JSON.parse(response.body).error).toBe("poster response must be image");
    await app.close();
    vi.unstubAllGlobals();
  });

  it("uses a per-request OmniBox subscription URL when the header is present", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sites: [
          {
            key: "header-source",
            name: "请求头源",
            type: 1,
            api: "https://source.example/api.php"
          }
        ]
      })
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);

    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    await registerRoutes(app, config, {
      player: dependencies.player,
      progressStore: dependencies.progressStore
    });

    const subscriptionUrl = "http://omnibox.local/api/subscription/test-subscription/tvbox?token=test-token";
    const response = await app.inject({
      method: "GET",
      url: "/api/sources",
      headers: {
        "x-baotvbox-subscription-url": subscriptionUrl
      }
    });
    const repeatedResponse = await app.inject({
      method: "GET",
      url: "/api/sources",
      headers: {
        "x-baotvbox-subscription-url": subscriptionUrl
      }
    });

    expect(response.statusCode).toBe(200);
    expect(repeatedResponse.statusCode).toBe(200);
    expect(JSON.parse(response.body).sources).toMatchObject([{ id: "header-source", name: "请求头源", type: "cms", enabled: true, originalEnabled: true }]);
    expect(fetchMock).toHaveBeenCalledWith(subscriptionUrl, {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await app.close();
    vi.unstubAllGlobals();
  });

  it("accepts generic HTTP subscription URLs in settings", async () => {
    const { app, dependencies } = await createServer();
    const subscriptionUrl = "https://cdn.example/subscriptions/demo.json?token=next-token";
    dependencies.appStore.saveSubscriptionUrl.mockResolvedValueOnce({
      homeCategoryId: "1",
      homeSourceId: "demo",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "unknown",
          id: "default",
          kind: "single",
          lastSyncAt: "",
          name: "默认订阅",
          type: "tvbox2" as const,
          url: subscriptionUrl
        }
      ],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl,
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscription",
      payload: {
        type: "tvbox2",
        url: subscriptionUrl
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).settings.subscriptionUrl).toBe(subscriptionUrl);
    expect(JSON.parse(response.body).settings.subscriptions).toEqual([
      {
        enabled: true,
        healthStatus: "unknown",
        id: "default",
        kind: "single",
        lastSyncAt: "",
        name: "默认订阅",
        type: "tvbox2",
        url: subscriptionUrl
      }
    ]);
    expect(dependencies.appStore.saveSubscriptionUrl).toHaveBeenCalledWith(subscriptionUrl, "tvbox2");
    await app.close();
  });

  it("uses the enabled subscription URL from settings when no request override is provided", async () => {
    const oldSubscriptionUrl = "https://cdn.example/subscriptions/old.json";
    const enabledSubscriptionUrl = "https://cdn.example/subscriptions/enabled.json";
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        sites: [
          {
            key: "enabled-source",
            name: "启用订阅源",
            type: 1,
            api: "https://source.example/api.php"
          }
        ]
      })
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    dependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: false,
          healthStatus: "unknown",
          id: "old",
          kind: "single",
          lastSyncAt: "",
          name: "旧订阅",
          type: "tvbox2" as const,
          url: oldSubscriptionUrl
        },
        {
          enabled: true,
          healthStatus: "unknown",
          id: "enabled",
          kind: "single",
          lastSyncAt: "",
          name: "启用订阅",
          type: "tvbox2" as const,
          url: enabledSubscriptionUrl
        }
      ],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: oldSubscriptionUrl,
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });
    await registerRoutes(app, config, {
      appStore: dependencies.appStore,
      player: dependencies.player,
      progressStore: dependencies.progressStore
    });

    const response = await app.inject({ method: "GET", url: "/api/sources" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).sources).toMatchObject([{ id: "enabled-source", name: "启用订阅源" }]);
    expect(fetchMock).toHaveBeenCalledWith(enabledSubscriptionUrl, {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
    await app.close();
    vi.unstubAllGlobals();
  });

  it("uses the requested subscription id when resolving a source adapter", async () => {
    const firstSubscriptionUrl = "https://cdn.example/subscriptions/first.json";
    const secondSubscriptionUrl = "https://cdn.example/subscriptions/second.json";
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        sites: [
          {
            key: url === secondSubscriptionUrl ? "second-source" : "first-source",
            name: url === secondSubscriptionUrl ? "第二订阅源" : "第一订阅源",
            type: 1,
            api: "https://source.example/api.php"
          }
        ]
      })
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    dependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "unknown",
          id: "first",
          kind: "single",
          lastSyncAt: "",
          name: "第一订阅",
          type: "tvbox2" as const,
          url: firstSubscriptionUrl
        },
        {
          enabled: true,
          healthStatus: "unknown",
          id: "second",
          kind: "single",
          lastSyncAt: "",
          name: "第二订阅",
          type: "tvbox2" as const,
          url: secondSubscriptionUrl
        }
      ],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: firstSubscriptionUrl,
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });
    await registerRoutes(app, config, {
      appStore: dependencies.appStore,
      player: dependencies.player,
      progressStore: dependencies.progressStore
    });

    const response = await app.inject({ method: "GET", url: "/api/sources?subscriptionId=second" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).sources).toMatchObject([
      {
        id: "second-source",
        name: "第二订阅源",
        subscriptionId: "second"
      }
    ]);
    expect(fetchMock).toHaveBeenCalledWith(secondSubscriptionUrl, {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
    await app.close();
    vi.unstubAllGlobals();
  });

  it("returns categories and media for a source", async () => {
    const { app, dependencies } = await createServer();

    const categoriesResponse = await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    const mediaResponse = await app.inject({
      method: "GET",
      url: "/api/sources/demo/media?categoryId=1&page=2"
    });

    expect(categoriesResponse.statusCode).toBe(200);
    expect(JSON.parse(categoriesResponse.body)).toEqual({
      categories: [{ id: "1", sourceId: "demo", name: "电影" }]
    });
    expect(mediaResponse.statusCode).toBe(200);
    expect(JSON.parse(mediaResponse.body)).toEqual({
      items: [
        {
          id: "media-1",
          sourceId: "demo",
          subscriptionId: "default",
          title: "光明大押",
          subtitle: "更新至 04",
          tags: ["港剧"]
        }
      ]
    });
    expect(dependencies.adapter.listCategories).toHaveBeenCalledWith("demo");
    expect(dependencies.adapter.listMedia).toHaveBeenCalledWith({ sourceId: "demo", categoryId: "1", page: 2 });
    await app.close();
  });

  it("caches source categories and media within the catalog cache day", async () => {
    const { app, dependencies } = await createServer({ disableSourceCatalogPrewarm: true } as Partial<RouteDependencies>);

    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    await app.inject({ method: "GET", url: "/api/sources/demo/media?categoryId=1&page=1" });
    await app.inject({ method: "GET", url: "/api/sources/demo/media?categoryId=1&page=1" });

    expect(dependencies.adapter.listCategories).toHaveBeenCalledTimes(1);
    expect(dependencies.adapter.listMedia).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("warms the home catalog after startup when today's cache is missing", async () => {
    const { app, dependencies } = await createServer({ disableSourceCatalogPrewarm: false });

    await vi.waitFor(() => {
      expect(dependencies.adapter.listCategories).toHaveBeenCalledWith("demo", expect.any(AbortSignal));
      expect(dependencies.adapter.listMedia).toHaveBeenCalledWith({ sourceId: "demo", categoryId: "1", page: 1 }, expect.any(AbortSignal));
    });
    await app.close();
  });

  it("invalidates cached source categories after changing the subscription URL", async () => {
    const { app, dependencies } = await createServer();
    const subscriptionUrl = "https://cdn.example/subscriptions/new.json";

    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });
    expect(dependencies.adapter.listCategories).toHaveBeenCalledTimes(1);

    await app.inject({
      method: "PUT",
      url: "/api/settings/subscription",
      payload: {
        type: "tvbox2",
        url: subscriptionUrl
      }
    });
    await app.inject({ method: "GET", url: "/api/sources/demo/categories" });

    expect(dependencies.adapter.listCategories).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("aggregates search results across enabled sources and ranks exact matches first", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.listSources.mockResolvedValue([
      { id: "weak", name: "剪辑源", type: "tvbox2", enabled: true },
      { id: "strong", name: "正片源", type: "tvbox2", enabled: true },
      { id: "disabled", name: "关闭源", type: "tvbox2", enabled: false }
    ]);
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => {
      const sourceId = input?.sourceId ?? "";
      if (sourceId === "strong") {
        return [
          { id: "exact", sourceId, title: "庆余年", tags: ["剧集"] },
          { id: "season-2", sourceId, title: "庆余年第二季", tags: ["剧集"] }
        ];
      }
      if (sourceId === "weak") {
        return [{ id: "reaction", sourceId, title: "庆余年 reaction", tags: ["解说"] }];
      }
      return [{ id: "disabled-hit", sourceId, title: "庆余年", tags: [] }];
    });

    const response = await app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.sources.map((bucket: { source: { id: string } }) => bucket.source.id)).toEqual(["strong", "weak"]);
    expect(body.sources.map((bucket: { count: number }) => bucket.count)).toEqual([2, 1]);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["exact", "season-2", "reaction"]);
    expect(body.items[0]).toMatchObject({ sourceId: "strong", sourceName: "正片源", matchKind: "exact" });
    expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("prioritizes the current source before pinned and favorite sources in aggregate search", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.listSources.mockResolvedValue([
      { id: "plain", name: "普通源", type: "tvbox2", enabled: true },
      { id: "favorite", name: "常用源", type: "tvbox2", enabled: true },
      { id: "current", name: "当前源", type: "tvbox2", enabled: true }
    ]);
    dependencies.appStore.listSourcePreferences.mockResolvedValue([
      {
        sourceId: "favorite",
        enabled: true,
        pinned: true,
        favorite: true,
        group: "",
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T03:00:00.000Z"
      }
    ]);
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => [
      { id: `${input?.sourceId ?? "unknown"}-hit`, sourceId: input?.sourceId ?? "", title: "庆余年", tags: [] }
    ]);

    const response = await app.inject({
      method: "GET",
      url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4&sourceId=current"
    });

    expect(response.statusCode).toBe(200);
    expect(dependencies.adapter.searchMedia.mock.calls.map(([input]) => input?.sourceId)).toEqual(["current", "favorite", "plain"]);
    await app.close();
  });

  it("keeps aggregate search usable when one source fails", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.listSources.mockResolvedValue([
      { id: "good", name: "可用源", type: "tvbox2", enabled: true },
      { id: "bad", name: "坏源", type: "tvbox2", enabled: true }
    ]);
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => {
      const sourceId = input?.sourceId ?? "";
      if (sourceId === "bad") {
        throw new Error("source timed out");
      }
      return [{ id: "good-hit", sourceId, title: "庆余年", tags: [] }];
    });

    const response = await app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["good-hit"]);
    expect(body.failedSourceCount).toBe(1);
    expect(body.sources.find((bucket: { source: { id: string } }) => bucket.source.id === "bad")).toMatchObject({
      count: 0,
      failed: true,
      qualityLevel: "failed",
      qualityScore: 0,
      responseTimeMs: expect.any(Number)
    });
    await app.close();
  });

  it("times out slow aggregate search sources while returning fast results", async () => {
    vi.useFakeTimers();
    const { app, dependencies } = await createServer();
    let slowSignal: AbortSignal | undefined;
    dependencies.adapter.listSources.mockResolvedValue([
      { id: "fast", name: "快速源", type: "tvbox2", enabled: true },
      { id: "slow", name: "卡住源", type: "tvbox2", enabled: true }
    ]);
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { signal?: AbortSignal; sourceId?: string }) => {
      const sourceId = input?.sourceId ?? "";
      if (sourceId === "slow") {
        slowSignal = input?.signal;
        return new Promise(() => undefined);
      }
      return [{ id: "fast-hit", sourceId, title: "庆余年", tags: [] }];
    });

    const responsePromise = app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });
    await vi.advanceTimersByTimeAsync(15_001);
    const response = await responsePromise;

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["fast-hit"]);
    expect(body.failedSourceCount).toBe(1);
    expect(body.sources.find((bucket: { source: { id: string } }) => bucket.source.id === "slow")).toMatchObject({
      count: 0,
      failed: true,
      error: "搜索源超时",
      qualityLevel: "failed",
      qualityScore: 0,
      responseTimeMs: 15_000
    });
    expect(slowSignal).toBeInstanceOf(AbortSignal);
    expect(slowSignal?.aborted).toBe(true);
    await app.close();
    vi.useRealTimers();
  });

  it("runs ten aggregate searches concurrently and waits for queued sources beyond twelve seconds", async () => {
    vi.useFakeTimers();
    const { app, dependencies } = await createServer();
    const sourceIds = Array.from({ length: 11 }, (_value, index) => `source-${index + 1}`);
    const pending = new Map<string, ReturnType<typeof createDeferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>>>();
    dependencies.adapter.listSources.mockResolvedValue(sourceIds.map((id) => ({ id, name: `源 ${id}`, type: "tvbox2" as const, enabled: true })));
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => {
      const sourceId = input?.sourceId ?? "";
      const request = createDeferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>();
      pending.set(sourceId, request);
      return request.promise;
    });

    const responsePromise = app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });
    let settled = false;
    void responsePromise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(10);

      await vi.advanceTimersByTimeAsync(12_001);
      expect(settled).toBe(false);

      pending.forEach((request, sourceId) => {
        request.resolve([{ id: `${sourceId}-hit`, sourceId, title: "庆余年", tags: [] }]);
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(11);

      pending.get("source-11")?.resolve([{ id: "source-11-hit", sourceId: "source-11", title: "庆余年", tags: [] }]);
      await vi.advanceTimersByTimeAsync(0);
      const response = await responsePromise;
      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(body.items).toHaveLength(11);
      expect(body.searchedSourceCount).toBe(11);
      expect(body.failedSourceCount).toBe(0);
      expect(body.sources).toHaveLength(11);
    } finally {
      if (!settled) {
        pending.forEach((request) => request.resolve([]));
        await vi.advanceTimersByTimeAsync(0);
      }
      await responsePromise.catch(() => undefined);
      await app.close();
      vi.useRealTimers();
    }
  });

  it("aggregates every enabled quick-search source instead of stopping after eighty sources", async () => {
    const { app, dependencies } = await createServer();
    const sourceIds = Array.from({ length: 81 }, (_value, index) => `source-${index + 1}`);
    dependencies.adapter.listSources.mockResolvedValue(
      sourceIds.map((id) => ({ id, name: `源 ${id}`, runtime: "http" as const, type: "tvbox2" as const, enabled: true }))
    );
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => [
      { id: `${input?.sourceId}-hit`, sourceId: input?.sourceId ?? "", title: "庆余年", tags: [] }
    ]);

    const response = await app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });
    const body = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(81);
    expect(body.searchedSourceCount).toBe(81);
    expect(body.sources).toHaveLength(81);
    await app.close();
  });

  it("limits aggregate Android Spider and DRPY searches while allowing ten total requests", async () => {
    const { app, dependencies } = await createServer();
    const sources = [
      ...Array.from({ length: 2 }, (_value, index) => ({
        enabled: true,
        id: `android-${index + 1}`,
        name: `Android ${index + 1}`,
        runtime: "android-spider" as const,
        type: "tvbox2" as const
      })),
      ...Array.from({ length: 3 }, (_value, index) => ({
        enabled: true,
        id: `drpy-${index + 1}`,
        name: `DRPY ${index + 1}`,
        runtime: "drpy" as const,
        type: "tvbox2" as const
      })),
      ...Array.from({ length: 7 }, (_value, index) => ({
        enabled: true,
        id: `http-${index + 1}`,
        name: `HTTP ${index + 1}`,
        runtime: "http" as const,
        type: "tvbox2" as const
      }))
    ];
    const pending = new Map<string, ReturnType<typeof createDeferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>>>();
    dependencies.adapter.listSources.mockResolvedValue(sources);
    dependencies.adapter.searchMedia.mockImplementation(async (input?: { sourceId?: string }) => {
      const sourceId = input?.sourceId ?? "";
      const request = createDeferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>();
      pending.set(sourceId, request);
      return request.promise;
    });

    const responsePromise = app.inject({ method: "GET", url: "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4" });
    await vi.waitFor(() => {
      expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(10);
    });
    expect(dependencies.adapter.searchMedia.mock.calls.map(([input]) => input?.sourceId)).toEqual([
      "android-1",
      "drpy-1",
      "drpy-2",
      "http-1",
      "http-2",
      "http-3",
      "http-4",
      "http-5",
      "http-6",
      "http-7"
    ]);

    pending.forEach((request, sourceId) => {
      request.resolve([{ id: `${sourceId}-hit`, sourceId, title: "庆余年", tags: [] }]);
    });
    await vi.waitFor(() => {
      expect(dependencies.adapter.searchMedia).toHaveBeenCalledTimes(12);
    });
    pending.forEach((request, sourceId) => {
      request.resolve([{ id: `${sourceId}-hit`, sourceId, title: "庆余年", tags: [] }]);
    });

    const response = await responsePromise;
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).searchedSourceCount).toBe(12);
    await app.close();
  });

  it("returns title suggestions from the synced OmniBox title index without live search or durable library words", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "baotvbox-title-suggestions-routes-"));
    const app = Fastify({ logger: false });
    const dependencies = Object.assign(createDependencies(), { disableSourceCatalogPrewarm: true }) as TestRouteDependencies;
    await registerRoutes(app, { ...config, dataDir }, dependencies);
    dependencies.appStore.listFavorites.mockResolvedValueOnce([{ id: "favorite-qing", sourceId: "demo", title: "青云志", tags: ["收藏"] }]);
    dependencies.appStore.listHistory.mockResolvedValueOnce([
      {
        id: "history-qing",
        sourceId: "demo",
        title: "庆余年",
        tags: ["历史"],
        episodeId: "episode-1",
        episodeTitle: "第01集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ]);
    dependencies.appStore.listSearchHistory.mockResolvedValueOnce([{ keyword: "庆余年第二季", sourceId: "demo", searchedAt: "2026-06-30T09:01:00.000Z" }]);
    dependencies.adapter.listMedia.mockResolvedValueOnce([
      {
        id: "omnibox-qing",
        sourceId: "demo",
        subscriptionId: "default",
        subtitle: "",
        title: "庆余年特别篇",
        tags: ["OmniBox"]
      }
    ]);

    try {
      await app.inject({ method: "POST", url: "/api/search/title-suggestions/sync" });
      const response = await app.inject({ method: "GET", url: "/api/search/title-suggestions?input=qing&limit=2&page=1" });

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        page: 1,
        pageCount: 1,
        pageSize: 2,
        total: 1,
        hasNextPage: false,
        hasPreviousPage: false,
        candidates: [
          {
            input: "qing",
            matchedBy: "compact",
            source: "OmniBox片名",
            text: "庆余年特别篇",
            weight: 80000
          }
        ]
      });
      expect(dependencies.appStore.listFavorites).not.toHaveBeenCalled();
      expect(dependencies.appStore.listHistory).not.toHaveBeenCalled();
      expect(dependencies.appStore.listSearchHistory).not.toHaveBeenCalled();
      expect(dependencies.adapter.searchMedia).not.toHaveBeenCalled();
    } finally {
      await app.close();
      await rm(dataDir, { force: true, recursive: true });
    }
  });

  it("exposes manual title suggestion sync and queries through the dictionary service", async () => {
    const titleSuggestionService = {
      close: vi.fn(),
      querySuggestions: vi.fn(async () => ({
        page: 1,
        pageCount: 1,
        pageSize: 5,
        total: 1,
        hasNextPage: false,
        hasPreviousPage: false,
        candidates: [
          {
            input: "yfx",
            matchedBy: "initials" as const,
            source: "OmniBox片名",
            text: "与凤行",
            weight: 80000
          }
        ]
      })),
      refreshNow: vi.fn(async () => ({
        sources: [{ id: "omnibox", label: "OmniBox片名", status: "ok" as const, wordCount: 1 }],
        total: 1,
        updatedAt: "2026-07-03T10:00:00.000Z"
      })),
      start: vi.fn(async () => undefined)
    };
    const { app } = await createServer({ titleSuggestionService });

    const queryResponse = await app.inject({ method: "GET", url: "/api/search/title-suggestions?input=yfx&limit=5&page=1" });
    const syncResponse = await app.inject({ method: "POST", url: "/api/search/title-suggestions/sync" });

    expect(queryResponse.statusCode).toBe(200);
    expect(JSON.parse(queryResponse.body).candidates[0].text).toBe("与凤行");
    expect(titleSuggestionService.querySuggestions).toHaveBeenCalledWith({ input: "yfx", limit: 5, page: 1 });
    expect(syncResponse.statusCode).toBe(200);
    expect(JSON.parse(syncResponse.body)).toEqual({
      sources: [{ id: "omnibox", label: "OmniBox片名", status: "ok", wordCount: 1 }],
      total: 1,
      updatedAt: "2026-07-03T10:00:00.000Z"
    });
    expect(titleSuggestionService.refreshNow).toHaveBeenCalledOnce();
    await app.close();
    expect(titleSuggestionService.close).toHaveBeenCalledOnce();
  });

  it("keeps legacy IME title suggestion routes as compatibility aliases", async () => {
    const titleSuggestionService = {
      close: vi.fn(),
      querySuggestions: vi.fn(async () => ({
        page: 1,
        pageCount: 1,
        pageSize: 5,
        total: 1,
        hasNextPage: false,
        hasPreviousPage: false,
        candidates: [
          {
            input: "yfx",
            matchedBy: "initials" as const,
            source: "OmniBox片名",
            text: "与凤行",
            weight: 80000
          }
        ]
      })),
      refreshNow: vi.fn(async () => ({
        sources: [{ id: "omnibox", label: "OmniBox片名", status: "ok" as const, wordCount: 1 }],
        total: 1,
        updatedAt: "2026-07-03T10:00:00.000Z"
      })),
      start: vi.fn(async () => undefined)
    };
    const { app } = await createServer({ titleSuggestionService });

    const queryResponse = await app.inject({ method: "GET", url: "/api/ime/candidates?input=yfx&limit=5&page=1" });
    const syncResponse = await app.inject({ method: "POST", url: "/api/ime/sync" });

    expect(queryResponse.statusCode).toBe(200);
    expect(JSON.parse(queryResponse.body).candidates[0].text).toBe("与凤行");
    expect(syncResponse.statusCode).toBe(200);
    expect(titleSuggestionService.querySuggestions).toHaveBeenCalledWith({ input: "yfx", limit: 5, page: 1 });
    expect(titleSuggestionService.refreshNow).toHaveBeenCalledOnce();
    await app.close();
    expect(titleSuggestionService.close).toHaveBeenCalledOnce();
  });

  it("lists, creates, updates, deletes and reorders home shelves", async () => {
    const { app, dependencies } = await createServer();

    const listResponse = await app.inject({ method: "GET", url: "/api/home/shelves" });
    const createResponse = await app.inject({
      method: "POST",
      url: "/api/home/shelves",
      payload: {
        categoryId: "2",
        categoryName: "电视剧",
        enabled: true,
        name: "电视剧",
        sourceId: "demo"
      }
    });
    const updateResponse = await app.inject({
      method: "PUT",
      url: "/api/home/shelves/shelf-1",
      payload: {
        categoryId: "3",
        categoryName: "综艺",
        enabled: false,
        name: "每周综艺",
        sourceId: "demo",
        subscriptionId: "subscription-a"
      }
    });
    const deleteResponse = await app.inject({
      method: "DELETE",
      url: "/api/home/shelves/shelf-1"
    });
    const moveResponse = await app.inject({
      method: "POST",
      url: "/api/home/shelves/shelf-2/move",
      payload: { direction: "up" }
    });

    expect(listResponse.statusCode).toBe(200);
    expect(JSON.parse(listResponse.body).items).toEqual([
      {
        id: "shelf-1",
        name: "电影",
        sourceId: "demo",
        categoryId: "1",
        categoryName: "电影",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z"
      }
    ]);
    expect(createResponse.statusCode).toBe(200);
    expect(JSON.parse(createResponse.body).shelf).toMatchObject({
      id: "shelf-2",
      name: "电视剧",
      sourceId: "demo",
      categoryId: "2",
      categoryName: "电视剧",
      enabled: true,
      sortOrder: 1
    });
    expect(updateResponse.statusCode).toBe(200);
    expect(JSON.parse(updateResponse.body).shelf).toMatchObject({
      id: "shelf-1",
      name: "每周综艺",
      subscriptionId: "subscription-a",
      sourceId: "demo",
      categoryId: "3",
      categoryName: "综艺",
      enabled: false,
      sortOrder: 0
    });
    expect(deleteResponse.statusCode).toBe(200);
    expect(JSON.parse(deleteResponse.body)).toEqual({ ok: true });
    expect(moveResponse.statusCode).toBe(200);
    expect(JSON.parse(moveResponse.body).items[0]).toMatchObject({ id: "shelf-2", sortOrder: 0 });
    expect(dependencies.appStore.saveHomeShelf).toHaveBeenCalledWith({
      categoryId: "2",
      categoryName: "电视剧",
      enabled: true,
      name: "电视剧",
      sourceId: "demo"
    });
    expect(dependencies.appStore.updateHomeShelf).toHaveBeenCalledWith("shelf-1", {
      categoryId: "3",
      categoryName: "综艺",
      enabled: false,
      name: "每周综艺",
      sourceId: "demo",
      subscriptionId: "subscription-a"
    });
    expect(dependencies.appStore.deleteHomeShelf).toHaveBeenCalledWith("shelf-1");
    expect(dependencies.appStore.moveHomeShelf).toHaveBeenCalledWith("shelf-2", "up");
    await app.close();
  });

  it("searches media and returns detail", async () => {
    const { app, dependencies } = await createServer();

    const searchResponse = await app.inject({
      method: "GET",
      url: "/api/sources/demo/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4&page=2&quick=true"
    });
    const detailResponse = await app.inject({ method: "GET", url: "/api/sources/demo/media/media-1" });

    expect(searchResponse.statusCode).toBe(200);
    expect(JSON.parse(searchResponse.body)).toEqual({
      items: [{ id: "search-1", sourceId: "demo", subscriptionId: "default", title: "庆余年", tags: ["剧集"] }],
      page: 2
    });
    expect(detailResponse.statusCode).toBe(200);
    expect(JSON.parse(detailResponse.body).detail.episodes).toEqual([
      {
        id: "media-1:0:0",
        mediaId: "media-1",
        title: "第01集",
        playUrl: "https://page.example/1",
        playFrom: "线路一"
      }
    ]);
    expect(dependencies.adapter.searchMedia).toHaveBeenCalledWith({
      sourceId: "demo",
      keyword: "庆余年",
      page: 2,
      quick: true,
      signal: expect.any(AbortSignal)
    });
    expect(dependencies.adapter.getMediaDetail).toHaveBeenCalledWith("demo", "media-1");
    await app.close();
  });

  it("lists and executes TVBox source actions without routing them through media detail", async () => {
    const { app, dependencies } = await createServer();

    const listResponse = await app.inject({
      method: "GET",
      url: "/api/sources/demo/actions?categoryId=peizhi"
    });
    const executeResponse = await app.inject({
      method: "POST",
      url: "/api/sources/demo/actions/execute",
      payload: { action: "login-cloud" }
    });
    const interactionResponse = await app.inject({
      method: "POST",
      url: "/api/sources/demo/actions/interact",
      payload: { command: { type: "refresh" }, sessionId: "login-session" }
    });
    const rejectedInteractionResponse = await app.inject({
      method: "POST",
      url: "/api/sources/demo/actions/interact",
      payload: { command: { type: "shell", value: "id" }, sessionId: "login-session" }
    });
    const baiduCookie = `BDUSS=${"a".repeat(5_300)}`;
    const credentialInteractionResponse = await app.inject({
      method: "POST",
      url: "/api/sources/demo/actions/interact",
      payload: { command: { text: baiduCookie, type: "text" }, sessionId: "cloud_credential_baidu" }
    });
    const oversizedCredentialResponse = await app.inject({
      method: "POST",
      url: "/api/sources/demo/actions/interact",
      payload: { command: { text: "a".repeat(16_385), type: "text" }, sessionId: "cloud_credential_baidu" }
    });

    expect(listResponse.statusCode).toBe(200);
    expect(JSON.parse(listResponse.body).items[0]).toMatchObject({ action: "login-cloud", subscriptionId: "default" });
    expect(executeResponse.statusCode).toBe(200);
    expect(JSON.parse(executeResponse.body)).toEqual({ result: { message: "网盘授权已更新" } });
    expect(interactionResponse.statusCode).toBe(200);
    expect(JSON.parse(interactionResponse.body).result).toMatchObject({ interaction: { sessionId: "login-session" } });
    expect(rejectedInteractionResponse.statusCode).toBe(400);
    expect(credentialInteractionResponse.statusCode).toBe(200);
    expect(oversizedCredentialResponse.statusCode).toBe(400);
    expect(JSON.parse(oversizedCredentialResponse.body)).toEqual({
      error: "网盘凭证为空、过长或格式无效（最多 16384 字符）"
    });
    expect(dependencies.adapter.listActions).toHaveBeenCalledWith("demo", "peizhi", expect.any(AbortSignal));
    expect(dependencies.adapter.executeAction).toHaveBeenCalledWith("demo", "login-cloud", expect.any(AbortSignal));
    expect(dependencies.adapter.interactAction).toHaveBeenCalledWith("demo", "login-session", { type: "refresh" }, expect.any(AbortSignal));
    expect(dependencies.adapter.interactAction).toHaveBeenCalledWith(
      "demo",
      "cloud_credential_baidu",
      { text: baiduCookie, type: "text" },
      expect.any(AbortSignal)
    );
    expect(dependencies.adapter.getMediaDetail).not.toHaveBeenCalled();
    await app.close();
  });

  it("aborts a single-source search when the HTTP client disconnects", async () => {
    const { app, dependencies } = await createServer();
    let clientRequest: ClientRequest | undefined;
    let releaseSearch: (() => void) | undefined;
    let resolveStarted: (() => void) | undefined;
    let searchSignal: AbortSignal | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    dependencies.adapter.searchMedia.mockImplementation(
      (input?: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          searchSignal = input?.signal;
          releaseSearch = () => resolve([]);
          resolveStarted?.();
          input?.signal?.addEventListener("abort", () => reject(input.signal?.reason ?? new Error("request aborted")), { once: true });
        })
    );

    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      const address = app.server.address();
      if (!address || typeof address === "string") {
        throw new Error("test server did not expose a TCP port");
      }
      clientRequest = httpRequest({
        host: "127.0.0.1",
        method: "GET",
        path: "/api/sources/demo/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4",
        port: address.port
      });
      clientRequest.on("error", () => undefined);
      clientRequest.end();

      await started;
      clientRequest.destroy();
      await vi.waitFor(() => {
        expect(searchSignal?.aborted).toBe(true);
      });
    } finally {
      releaseSearch?.();
      clientRequest?.destroy();
      await app.close();
    }
  });

  it("returns detail for media ids that contain slashes", async () => {
    const { app, dependencies } = await createServer();
    const mediaId = "http://res1.ubestkid.com/blk/m/001_xtzgg.mp4@@小兔子乖乖";

    const response = await app.inject({
      method: "GET",
      url: `/api/sources/demo/detail?mediaId=${encodeURIComponent(mediaId)}`
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).detail.title).toBe("光明大押");
    expect(dependencies.adapter.getMediaDetail).toHaveBeenCalledWith("demo", mediaId);
    await app.close();
  });

  it("resolves source play URLs before playback", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/player/resolve",
      payload: {
        sourceId: "demo",
        playUrl: "https://page.example/1",
        playFrom: "线路一"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      resolved: {
        url: "https://media.example/index.m3u8",
        headers: { Referer: "https://site.example/" },
        parse: 0
      }
    });
    expect(dependencies.adapter.resolvePlay).toHaveBeenCalledWith({
      sourceId: "demo",
      playUrl: "https://page.example/1",
      playFrom: "线路一"
    });
    expect(dependencies.appStore.recordSourceResolveResult).toHaveBeenCalledWith({
      sourceId: "demo",
      succeeded: true
    });
    await app.close();
  });

  it("reuses the cached play resolution for a repeated request", async () => {
    const { app, dependencies } = await createServer();
    const payload = { sourceId: "demo", playUrl: "https://page.example/1", playFrom: "线路一" };

    const first = await app.inject({ method: "POST", url: "/api/player/resolve", payload });
    const second = await app.inject({ method: "POST", url: "/api/player/resolve", payload });

    expect(first.statusCode).toBe(200);
    expect(first.headers["x-baotvbox-resolve-cache"]).toBe("miss");
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-baotvbox-resolve-cache"]).toBe("hit");
    expect(JSON.parse(second.body)).toEqual(JSON.parse(first.body));
    // 命中缓存时不再重复执行源解析，也不再重复累计成功统计。
    expect(dependencies.adapter.resolvePlay).toHaveBeenCalledTimes(1);
    expect(dependencies.appStore.recordSourceResolveResult).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("does not cache failed play resolutions", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.resolvePlay.mockRejectedValueOnce(new Error("源返回空播放地址"));
    const payload = { sourceId: "demo", playUrl: "https://page.example/1", playFrom: "线路一" };

    const first = await app.inject({ method: "POST", url: "/api/player/resolve", payload });
    const second = await app.inject({ method: "POST", url: "/api/player/resolve", payload });

    expect(first.statusCode).toBe(500);
    expect(second.statusCode).toBe(200);
    expect(dependencies.adapter.resolvePlay).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("rewrites and executes DRPY local proxy URLs through the BaoTvBox route", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.resolvePlay.mockResolvedValueOnce({
      headers: { Referer: "https://site.example/" },
      parse: 0,
      url: "http://127.0.0.1:9978/proxy?do=js&id=v1"
    });

    const resolveResponse = await app.inject({
      method: "POST",
      url: "/api/player/resolve",
      payload: { sourceId: "demo", playUrl: "https://page.example/1", playFrom: "线路一" }
    });
    const proxyPath = JSON.parse(resolveResponse.body).resolved.url as string;
    const proxyResponse = await app.inject({ method: "GET", url: proxyPath });

    expect(proxyPath).toContain("/api/player/source-proxy?");
    expect(proxyPath).toContain("sourceId=demo");
    expect(proxyResponse.statusCode).toBe(200);
    expect(proxyResponse.headers["content-type"]).toContain("application/vnd.apple.mpegurl");
    expect(proxyResponse.body).toContain("#EXTM3U");
    expect(dependencies.adapter.executeProxy).toHaveBeenCalledWith("demo", { do: "js", id: "v1" }, expect.any(AbortSignal));
    await app.close();
  });

  it("probes the original episode address when the source play response has no URL", async () => {
    const indirectPlayResolver = vi.fn(async () => ({
      parse: 0 as const,
      url: "https://media.example/fallback/index.m3u8"
    }));
    const { app, dependencies } = await createServer({ indirectPlayResolver });
    dependencies.adapter.resolvePlay.mockRejectedValueOnce(new MissingSourcePlayUrlError());

    const response = await app.inject({
      method: "POST",
      url: "/api/player/resolve",
      payload: {
        sourceId: "demo",
        playUrl: "https://page.example/share/1",
        playFrom: "分享线路"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      resolved: {
        parse: 0,
        url: "https://media.example/fallback/index.m3u8"
      }
    });
    expect(indirectPlayResolver).toHaveBeenCalledWith({ url: "https://page.example/share/1" });
    expect(dependencies.appStore.recordSourceResolveResult).toHaveBeenCalledWith({
      sourceId: "demo",
      succeeded: true
    });
    await app.close();
  });

  it("records source resolve failures before returning an error", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.resolvePlay.mockRejectedValueOnce(new Error("源返回空播放地址"));

    const response = await app.inject({
      method: "POST",
      url: "/api/player/resolve",
      payload: {
        sourceId: "demo",
        playUrl: "https://page.example/1",
        playFrom: "线路一"
      }
    });

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toEqual({ error: "源返回空播放地址", errorCode: "empty_play_url" });
    expect(dependencies.appStore.recordSourceResolveResult).toHaveBeenCalledWith({
      error: "源返回空播放地址",
      sourceId: "demo",
      succeeded: false
    });
    await app.close();
  });

  it("returns a structured cloud login challenge without marking the source unhealthy", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.resolvePlay.mockRejectedValueOnce(new CloudDriveLoginRequiredError("quark"));

    const response = await app.inject({
      method: "POST",
      url: "/api/player/resolve",
      payload: {
        sourceId: "玩偶",
        playUrl: '{"flag":"夸父盘"}',
        playFrom: "夸父原1"
      }
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toMatchObject({
      error: "需要先登录夸克网盘。",
      errorCode: "resolve_failed",
      loginChallenge: {
        action: "baotvbox-cloud-login:quark",
        mode: "qr",
        provider: "quark",
        providerName: "夸克"
      }
    });
    expect(dependencies.appStore.recordSourceResolveResult).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns live groups and filters live channels", async () => {
    const { app, dependencies } = await createServer();

    const groupsResponse = await app.inject({ method: "GET", url: "/api/live/groups" });
    const channelsResponse = await app.inject({ method: "GET", url: "/api/live/channels?group=%E5%A4%AE%E8%A7%86&keyword=CCTV1" });

    expect(groupsResponse.statusCode).toBe(200);
    expect(JSON.parse(groupsResponse.body)).toEqual({
      groups: [
        { id: "央视", name: "央视", channelCount: 1 },
        { id: "卫视", name: "卫视", channelCount: 1 }
      ]
    });
    expect(channelsResponse.statusCode).toBe(200);
    expect(JSON.parse(channelsResponse.body)).toMatchObject({
      channels: [
        {
          id: "live:cctv:1",
          name: "CCTV1 综合",
          group: "央视",
          url: "https://live.example/cctv1.m3u8",
          sourceName: "咪咕",
          lines: [{ name: "CCTV1综合", sourceName: "咪咕", url: "https://live.example/cctv1.m3u8" }]
        }
      ]
    });
    expect(dependencies.adapter.listLiveGroups).not.toHaveBeenCalled();
    expect(dependencies.adapter.listLiveChannels).toHaveBeenCalledTimes(2);
    expect(dependencies.adapter.listLiveChannels).toHaveBeenNthCalledWith(1);
    expect(dependencies.adapter.listLiveChannels).toHaveBeenNthCalledWith(2);
    await app.close();
  });

  it("keeps password live groups hidden until the matching password is supplied", async () => {
    const { app, dependencies } = await createServer();
    dependencies.adapter.listLiveChannels.mockResolvedValue([
      { group: "公开", id: "public", name: "公开频道", sourceName: "测试源", url: "https://live.example/public.m3u8" },
      { group: "隐藏", groupPassword: "2468", id: "hidden", name: "隐藏频道", sourceName: "测试源", url: "https://live.example/hidden.m3u8" }
    ] as never);

    const lockedGroups = await app.inject({ method: "GET", url: "/api/live/groups" });
    const lockedChannels = await app.inject({ method: "GET", url: "/api/live/channels?group=%E9%9A%90%E8%97%8F" });
    const unlockedGroups = await app.inject({ headers: { "x-baotvbox-live-password": "2468" }, method: "GET", url: "/api/live/groups" });
    const unlockedChannels = await app.inject({
      headers: { "x-baotvbox-live-password": "2468" },
      method: "GET",
      url: "/api/live/channels?group=%E9%9A%90%E8%97%8F"
    });

    expect(JSON.parse(lockedGroups.body).groups).toEqual([
      { channelCount: 1, id: "公开", name: "公开" },
      { channelCount: 1, id: "__locked__", locked: true, name: "隐藏分组" }
    ]);
    expect(JSON.parse(lockedChannels.body).channels).toEqual([]);
    expect(JSON.parse(unlockedGroups.body).groups).toEqual([
      { channelCount: 1, id: "公开", name: "公开" },
      { channelCount: 1, id: "隐藏", name: "隐藏" }
    ]);
    expect(JSON.parse(unlockedChannels.body).channels).toMatchObject([{ group: "隐藏", id: "hidden", name: "隐藏频道" }]);
    expect(JSON.parse(unlockedChannels.body).channels[0]).not.toHaveProperty("groupPassword");
    await app.close();
  });

  it("aggregates embedded and standalone live subscriptions", async () => {
    const primaryAdapter = createDependencies().adapter as SourceAdapter;
    const liveAdapter = createDependencies().adapter as SourceAdapter;
    vi.mocked(primaryAdapter.listLiveGroups).mockResolvedValue([{ id: "央视", name: "央视", channelCount: 1 }]);
    vi.mocked(primaryAdapter.listLiveChannels).mockResolvedValue([
      { id: "cctv-1", group: "央视", name: "CCTV1", sourceName: "内嵌直播", url: "https://live.example/cctv1.m3u8" }
    ]);
    vi.mocked(liveAdapter.listLiveGroups).mockResolvedValue([
      { id: "央视", name: "央视", channelCount: 1 },
      { id: "卫视", name: "卫视", channelCount: 1 }
    ]);
    vi.mocked(liveAdapter.listLiveChannels).mockResolvedValue([
      { id: "cctv-1-hd", group: "央视", name: "CCTV-1高清", sourceName: "独立直播", url: "https://live.example/cctv1-hd.m3u8" }
    ]);
    const testDependencies = createDependencies();
    testDependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "healthy",
          id: "single-a",
          kind: "single",
          lastSyncAt: "",
          name: "单仓 A",
          type: "tvbox2",
          url: "https://subscription.example/single.json"
        },
        {
          enabled: true,
          healthStatus: "healthy",
          id: "live-a",
          kind: "live",
          lastSyncAt: "",
          name: "直播 A",
          type: "tvbox2",
          url: "https://subscription.example/live.txt"
        }
      ],
      subscriptionType: "tvbox2",
      subscriptionUrl: "https://subscription.example/single.json",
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
    });
    const sourceAdapterRegistry = {
      create: vi.fn((_type, input) => (input.subscriptionUrl.endsWith("live.txt") ? liveAdapter : primaryAdapter))
    };
    const { app } = await createServer({ adapter: undefined, appStore: testDependencies.appStore, sourceAdapterRegistry });

    const groupsResponse = await app.inject({ method: "GET", url: "/api/live/groups" });
    const channelsResponse = await app.inject({ method: "GET", url: "/api/live/channels?group=%E5%A4%AE%E8%A7%86" });

    expect(JSON.parse(groupsResponse.body)).toEqual({
      groups: [{ id: "央视", name: "央视", channelCount: 1 }]
    });
    expect(JSON.parse(channelsResponse.body)).toMatchObject({
      channels: [
        {
          id: "live:cctv:1",
          name: "CCTV1 综合",
          lines: [
            { name: "CCTV1", sourceName: "内嵌直播" },
            { name: "CCTV-1高清", sourceName: "独立直播" }
          ]
        }
      ]
    });
    expect(sourceAdapterRegistry.create).toHaveBeenCalledWith("tvbox2", {
      subscriptionKind: "live",
      subscriptionUrl: "https://subscription.example/live.txt"
    });
    await app.close();
  });

  it("starts a proxied HLS live stream without waiting for FFmpeg transcoding", async () => {
    const { app, dependencies } = await createServer();

    const playResponse = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          id: "text:央视:CCTV1综合:0",
          name: "CCTV1综合",
          group: "央视",
          url: "https://live.example/cctv1.m3u8",
          sourceName: "咪咕"
        }
      }
    });
    const sessionResponse = await app.inject({ method: "GET", url: "/api/player/session" });

    expect(playResponse.statusCode).toBe(200);
    expect(JSON.parse(playResponse.body)).toMatchObject({
      stream: {
        channel: {
          id: "text:央视:CCTV1综合:0",
          name: "CCTV1综合",
          group: "央视",
          url: "https://live.example/cctv1.m3u8",
          sourceName: "咪咕"
        },
        playbackType: "hls",
        startedAt: expect.any(String)
      }
    });
    expect(JSON.parse(playResponse.body).stream.playlistUrl).toMatch(/^\/api\/player\/proxy\/[^?]+\?url=/);
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    expect(dependencies.player.play).not.toHaveBeenCalledWith("https://live.example/cctv1.m3u8");
    expect(JSON.parse(sessionResponse.body).session).toBeNull();
    await app.close();
  });

  it("resolves parse-enabled live channels and preserves advanced playback metadata", async () => {
    const indirectPlayResolver = vi.fn(async () => ({
      headers: { Authorization: "Bearer resolved" },
      parse: 0 as const,
      url: "https://media.example/resolved.m3u8"
    }));
    const { app } = await createServer({ indirectPlayResolver });

    const response = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          click: ".play",
          format: "application/vnd.apple.mpegurl",
          group: "测试",
          headers: { Referer: "https://page.example/" },
          id: "inline:test:1",
          name: "解析直播",
          parse: 1,
          timeZone: "Asia/Shanghai",
          url: "https://page.example/live?id=1"
        }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(indirectPlayResolver).toHaveBeenCalledWith({ headers: { Referer: "https://page.example/" }, url: "https://page.example/live?id=1" });
    expect(JSON.parse(response.body).stream.channel).toMatchObject({
      click: ".play",
      format: "application/vnd.apple.mpegurl",
      headers: { Authorization: "Bearer resolved", Referer: "https://page.example/" },
      parse: 0,
      timeZone: "Asia/Shanghai",
      url: "https://media.example/resolved.m3u8"
    });
    await app.close();
  });

  it("keeps inline ClearKey DRM metadata and reports the unsupported playback boundary", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          drm: { key: '{"keys":[]}', type: "clearkey" },
          group: "测试",
          id: "inline:test:clearkey",
          name: "ClearKey直播",
          url: "https://media.example/live.mpd"
        }
      }
    });

    expect(response.statusCode).toBe(501);
    expect(JSON.parse(response.body)).toEqual({ error: "页面播放器暂不支持 clearkey DRM 授权播放", errorCode: "drm_not_supported" });
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    await app.close();
  });

  it("starts extensionless HTTP live entries through the browser HLS proxy", async () => {
    const { app, dependencies } = await createServer();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000\nlive/01.m3u8", {
            headers: { "content-type": "application/vnd.apple.mpegurl" },
            status: 200
          })
      )
    );

    const playResponse = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          id: "m3u:央视:CCTV1综合:0",
          name: "CCTV1综合",
          group: "央视",
          url: "http://172.30.0.200:7788/608807420",
          sourceName: "咪咕"
        }
      }
    });

    expect(playResponse.statusCode).toBe(200);
    expect(JSON.parse(playResponse.body)).toMatchObject({
      stream: {
        playbackType: "hls",
        playlistUrl: expect.stringMatching(/^\/api\/player\/proxy\/[^?]+\?url=/)
      }
    });
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    await app.close();
    vi.unstubAllGlobals();
  });

  it("uses browser proxy for common web formats and FFmpeg for native stream protocols", async () => {
    const { app, dependencies } = await createServer();
    const urls = [
      "https://live.example/cctv1.m3u8",
      "http://live.example/cctv1.flv",
      "https://live.example/cctv1.mp4",
      "rtmp://live.example/app/cctv1",
      "rtmps://live.example/app/cctv1",
      "rtsp://camera.example/live/ch1",
      "srt://live.example:9000?mode=caller",
      "udp://@239.3.1.10:8000",
      "rtp://239.3.1.10:8000"
    ];

    for (const [index, url] of urls.entries()) {
      const response = await app.inject({
        method: "POST",
        url: "/api/live/stream",
        payload: {
          channel: {
            id: `common-${index}`,
            name: `直播${index}`,
            group: "测试",
            url
          }
        }
      });

      expect(response.statusCode).toBe(200);
    }

    expect(dependencies.liveTranscoder.start).toHaveBeenCalledTimes(6);
    expect(dependencies.liveTranscoder.start).toHaveBeenLastCalledWith({
      id: "common-8",
      name: "直播8",
      group: "测试",
      url: "rtp://239.3.1.10:8000",
      sourceName: undefined
    });
    await app.close();
  });

  it("rejects live stream requests with invalid channel urls", async () => {
    const { app, dependencies } = await createServer();

    const playResponse = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          id: "bad",
          name: "坏地址",
          group: "测试",
          url: "javascript:alert(1)"
        }
      }
    });

    expect(playResponse.statusCode).toBe(400);
    expect(JSON.parse(playResponse.body)).toEqual({ error: "channel must be a valid live channel" });
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    expect(dependencies.player.play).not.toHaveBeenCalledWith("javascript:alert(1)");
    await app.close();
  });

  it("returns a stable error when live stream transcoding fallback cannot start", async () => {
    const { app, dependencies } = await createServer();
    dependencies.liveTranscoder.start.mockRejectedValueOnce(new Error("ffmpeg exited with code 1"));

    const response = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          id: "text:央视:CCTV1综合:0",
          name: "CCTV1综合",
          group: "央视",
          url: "rtsp://camera.example/live/ch1"
        }
      }
    });

    expect(response.statusCode).toBe(502);
    expect(JSON.parse(response.body)).toEqual({ error: "直播转码启动失败" });
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
  });

  it("transcodes H.265 live HLS before handing it to the browser", async () => {
    const { app, dependencies } = await createServer();
    const fetchMock = vi.fn(
      async () =>
        new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\ncctv1hd265/01.m3u8?videocodec=h265", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
          status: 200
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.inject({
      method: "POST",
      url: "/api/live/stream",
      payload: {
        channel: {
          id: "m3u:央视:CCTV1综合:0",
          name: "CCTV1综合",
          group: "央视",
          url: "http://172.30.0.200:7788/608807420",
          sourceName: "咪咕"
        }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).stream.playbackType).toBe("transcoded");
    expect(dependencies.liveTranscoder.start).toHaveBeenCalledWith({
      id: "m3u:央视:CCTV1综合:0",
      name: "CCTV1综合",
      group: "央视",
      url: "http://172.30.0.200:7788/608807420",
      sourceName: "咪咕"
    });
    await app.close();
    vi.unstubAllGlobals();
  });

  it("prevents browser caching for transcoded live stream files", async () => {
    const streamRoot = await mkdtemp(join(tmpdir(), "baotvbox-live-route-"));
    const playlistPath = join(streamRoot, "index.m3u8");
    const { app } = await createServer({
      liveTranscoder: {
        start: vi.fn(),
        stop: vi.fn(),
        resolveFile: vi.fn((streamId, fileName) => (streamId === "live-cctv1" && fileName === "index.m3u8" ? playlistPath : undefined))
      }
    });
    await writeFile(playlistPath, "#EXTM3U\n#EXTINF:2,\nsegment000.ts\n");

    const response = await app.inject({
      method: "GET",
      url: "/api/live/streams/live-cctv1/index.m3u8"
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store, no-cache, must-revalidate, proxy-revalidate");
    expect(response.headers.pragma).toBe("no-cache");
    expect(response.headers.expires).toBe("0");
    await app.close();
    await rm(streamRoot, { recursive: true, force: true });
  });

  it("starts a browser stream for console movie playback without stopping HDMI playback", async () => {
    const { app, dependencies } = await createServer();
    const item = {
      id: "media-1",
      sourceId: "demo",
      title: "光明大押",
      tags: ["港剧"]
    };
    const episode = {
      id: "media-1:0:0",
      mediaId: "media-1",
      title: "第01集",
      playUrl: "https://page.example/1"
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "https://media.example/video.m3u8",
        headers: { Referer: "https://site.example/" },
        item,
        episode,
        sourceName: "演示源"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).stream).toMatchObject({
      channel: {
        group: "影视",
        id: "movie:demo:media-1:0:0",
        name: "光明大押",
        sourceName: "演示源",
        url: "https://media.example/video.m3u8"
      },
      playbackType: "hls"
    });
    expect(JSON.parse(response.body).stream.playlistUrl).toMatch(/^\/api\/player\/proxy\/[^?]+\?url=/);
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
  });

  it("probes extensionless HTTP movie URLs before falling back to FFmpeg", async () => {
    const { app, dependencies } = await createServer();
    const fetchMock = vi.fn(async () => {
      const response = new Response("#EXTM3U\n#EXTINF:6,\nsegment000.ts", {
        headers: { "content-type": "text/plain" },
        status: 206
      });
      response.arrayBuffer = vi.fn(async () => {
        throw new Error("probe should only read a bounded response sample");
      });
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "https://media.example/play/608807420",
        headers: { Referer: "https://site.example/" },
        sourceName: "演示源"
      }
    });

    expect(response.statusCode).toBe(200);
    const stream = JSON.parse(response.body).stream;
    expect(JSON.parse(response.body).stream).toMatchObject({
      playbackType: "hls",
      playlistUrl: expect.stringMatching(/^\/api\/player\/proxy\/[^?]+\?url=/)
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://media.example/play/608807420",
      expect.objectContaining({
        headers: { Range: "bytes=0-4095", Referer: "https://site.example/" }
      })
    );

    const playlistResponse = await app.inject({ method: "GET", url: stream.playlistUrl });

    expect(playlistResponse.statusCode).toBe(206);
    expect(playlistResponse.headers["content-type"]).toContain("application/vnd.apple.mpegurl");
    expect(playlistResponse.body).toContain(encodeURIComponent("https://media.example/play/segment000.ts"));
    expect(dependencies.liveTranscoder.start).not.toHaveBeenCalled();
    await app.close();
    vi.unstubAllGlobals();
  });

  it("stops the browser stream without stopping HDMI playback", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({ method: "DELETE", url: "/api/player/browser-stream" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(dependencies.liveTranscoder.stop).toHaveBeenCalledOnce();
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
  });

  it("stops only the selected browser proxy session", async () => {
    const { app, dependencies } = await createServer();
    const fetchMock = vi.fn(async (url: URL | RequestInfo) => {
      const urlText = String(url);
      if (urlText.includes("display.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:6,\ndisplay000.ts", {
          headers: { "content-type": "application/vnd.apple.mpegurl" },
          status: 200
        });
      }
      return new Response("#EXTM3U\n#EXTINF:6,\nconsole000.ts", {
        headers: { "content-type": "application/vnd.apple.mpegurl" },
        status: 200
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const displayStreamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: { url: "https://media.example/display.m3u8" }
    });
    const displayPlaylistUrl = JSON.parse(displayStreamResponse.body).stream.playlistUrl as string;

    const consoleStreamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: { url: "https://media.example/console.m3u8" }
    });
    const consolePlaylistUrl = JSON.parse(consoleStreamResponse.body).stream.playlistUrl as string;
    const stopBrowserResponse = await app.inject({
      method: "DELETE",
      url: `/api/player/browser-stream?playlistUrl=${encodeURIComponent(consolePlaylistUrl)}`
    });

    const displayPlaylistResponse = await app.inject({ method: "GET", url: displayPlaylistUrl });
    const consolePlaylistResponse = await app.inject({ method: "GET", url: consolePlaylistUrl });

    expect(displayStreamResponse.statusCode).toBe(200);
    expect(stopBrowserResponse.statusCode).toBe(200);
    expect(displayPlaylistResponse.statusCode).toBe(200);
    expect(displayPlaylistResponse.body).toContain("display000.ts");
    expect(consolePlaylistResponse.statusCode).toBe(404);
    expect(dependencies.liveTranscoder.stop).not.toHaveBeenCalled();
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
    vi.unstubAllGlobals();
  });

  it("stops only the selected transcoded browser stream", async () => {
    const { app, dependencies } = await createServer();

    const streamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        forceTranscode: true,
        sourceName: "演示源",
        url: "https://media.example/video.m3u8"
      }
    });
    const playlistUrl = JSON.parse(streamResponse.body).stream.playlistUrl as string;
    const stopBrowserResponse = await app.inject({
      method: "DELETE",
      url: `/api/player/browser-stream?playlistUrl=${encodeURIComponent(playlistUrl)}`
    });

    expect(streamResponse.statusCode).toBe(200);
    expect(stopBrowserResponse.statusCode).toBe(200);
    expect(dependencies.liveTranscoder.stop).toHaveBeenCalledWith("live-cctv1");
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
  });

  it("falls back to FFmpeg for browser movie playback when the URL is not browser-compatible", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "rtsp://camera.example/live/ch1",
        sourceName: "监控源"
      }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).stream.playbackType).toBe("transcoded");
    expect(dependencies.liveTranscoder.start).toHaveBeenCalledWith({
      group: "影视",
      id: expect.stringMatching(/^movie:raw:/),
      name: "页面播放",
      sourceName: "监控源",
      url: "rtsp://camera.example/live/ch1"
    });
    expect(dependencies.player.stop).not.toHaveBeenCalled();
    await app.close();
  });

  it("proxies HLS playlists through the browser playback session and rewrites segment URLs", async () => {
    const { app } = await createServer();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://media.example/video.m3u8");
      expect(init?.headers).toMatchObject({ Referer: "https://site.example/" });
      return new Response(
        ["#EXTM3U", '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"', "#EXTINF:6,", "segment000.ts", "#EXTINF:6,", "https://cdn.example/segment001.ts"].join("\n"),
        { headers: { "content-type": "application/vnd.apple.mpegurl" }, status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const streamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "https://media.example/video.m3u8",
        headers: { Referer: "https://site.example/" }
      }
    });
    const playlistUrl = JSON.parse(streamResponse.body).stream.playlistUrl as string;

    const playlistResponse = await app.inject({ method: "GET", url: playlistUrl });

    expect(playlistResponse.statusCode).toBe(200);
    expect(playlistResponse.headers["content-type"]).toContain("application/vnd.apple.mpegurl");
    expect(playlistResponse.body).toContain("/api/player/proxy/");
    expect(playlistResponse.body).not.toContain("http://127.0.0.1");
    expect(playlistResponse.body).toContain(encodeURIComponent("https://media.example/segment000.ts"));
    expect(playlistResponse.body).toContain(encodeURIComponent("https://media.example/key.bin"));
    expect(playlistResponse.body).toContain(encodeURIComponent("https://cdn.example/segment001.ts"));
    await app.close();
    vi.unstubAllGlobals();
  });

  it("rewrites redirected HLS playlist segments against the final upstream URL", async () => {
    const { app } = await createServer();
    const fetchMock = vi.fn(async () => {
      const response = new Response("#EXTM3U\n#EXTINF:6,\nsegment000.ts", {
        headers: { "content-type": "application/vnd.apple.mpegurl" },
        status: 200
      });
      Object.defineProperty(response, "url", {
        value: "https://gslbmgsplive.miguvideo.com/migu/kailu/cctv1hd265/50/20191230/index.m3u8"
      });
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);
    const streamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "https://media.example/redirect.m3u8"
      }
    });
    const playlistUrl = JSON.parse(streamResponse.body).stream.playlistUrl as string;

    const playlistResponse = await app.inject({ method: "GET", url: playlistUrl });

    expect(playlistResponse.statusCode).toBe(200);
    expect(playlistResponse.body).toContain(encodeURIComponent("https://gslbmgsplive.miguvideo.com/migu/kailu/cctv1hd265/50/20191230/segment000.ts"));
    await app.close();
    vi.unstubAllGlobals();
  });

  it("rejects browser proxy URLs that were not discovered from the current playlist", async () => {
    const { app } = await createServer();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("#EXTM3U\n#EXTINF:6,\nsegment000.ts", { headers: { "content-type": "application/vnd.apple.mpegurl" } }))
    );
    const streamResponse = await app.inject({
      method: "POST",
      url: "/api/player/browser-stream",
      payload: {
        url: "https://media.example/video.m3u8"
      }
    });
    const playlistUrl = JSON.parse(streamResponse.body).stream.playlistUrl as string;
    const sessionId = playlistUrl.match(/\/api\/player\/proxy\/([^?]+)/)?.[1] ?? "";

    await app.inject({ method: "GET", url: playlistUrl });
    const response = await app.inject({
      method: "GET",
      url: `/api/player/proxy/${sessionId}?url=${encodeURIComponent("https://private.example/admin")}`
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error).toBe("proxy url is not part of this playback session");
    await app.close();
    vi.unstubAllGlobals();
  });

  it("returns player status and controls playback", async () => {
    const { app, dependencies } = await createServer();

    const statusResponse = await app.inject({ method: "GET", url: "/api/player/status" });
    const pauseResponse = await app.inject({ method: "POST", url: "/api/player/pause" });
    const resumeResponse = await app.inject({ method: "POST", url: "/api/player/resume" });
    const seekResponse = await app.inject({
      method: "POST",
      url: "/api/player/seek",
      payload: { seconds: 30, mode: "relative" }
    });
    const absoluteSeekResponse = await app.inject({
      method: "POST",
      url: "/api/player/seek",
      payload: { seconds: 90, mode: "absolute" }
    });
    const volumeResponse = await app.inject({
      method: "POST",
      url: "/api/player/volume",
      payload: { volumePercent: 80 }
    });

    expect(statusResponse.statusCode).toBe(200);
    expect(JSON.parse(statusResponse.body)).toEqual({
      ipcSocket: "/tmp/baotvbox-test.sock",
      status: {
        durationSeconds: 120,
        paused: false,
        positionSeconds: 42,
        running: true,
        url: "https://media.example/video.m3u8"
      }
    });
    expect(pauseResponse.statusCode).toBe(200);
    expect(resumeResponse.statusCode).toBe(200);
    expect(seekResponse.statusCode).toBe(200);
    expect(absoluteSeekResponse.statusCode).toBe(200);
    expect(volumeResponse.statusCode).toBe(200);
    expect(dependencies.player.getStatus).toHaveBeenCalledOnce();
    expect(dependencies.player.pause).toHaveBeenCalledOnce();
    expect(dependencies.player.resume).toHaveBeenCalledOnce();
    expect(dependencies.player.seek).toHaveBeenNthCalledWith(1, 30, "relative");
    expect(dependencies.player.seek).toHaveBeenNthCalledWith(2, 90, "absolute");
    expect(dependencies.player.setVolume).toHaveBeenCalledWith(80);
    await app.close();
  });

  it("returns device passthrough diagnostics", async () => {
    const { app } = await createServer();

    const response = await app.inject({ method: "GET", url: "/api/device/passthrough" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      items: expect.arrayContaining([
        expect.objectContaining({ id: "snd", path: "/dev/snd" }),
        expect.objectContaining({ id: "input", path: "/dev/input" }),
        expect.objectContaining({ id: "udev", path: "/run/udev" })
      ]),
      ok: true,
      profile: "web-only"
    });
    await app.close();
  });

  it("rejects invalid seek payloads", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "POST",
      url: "/api/player/seek",
      payload: { seconds: "fast" }
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "seconds must be a finite number" });
    expect(dependencies.player.seek).not.toHaveBeenCalled();
    await app.close();
  });

  it("stops playback when the app closes", async () => {
    const { app, dependencies } = await createServer();

    await app.close();

    expect(dependencies.player.stop).toHaveBeenCalledOnce();
  });

  it("still stops mpv when transcoder cleanup fails during app close", async () => {
    const { app, dependencies } = await createServer();
    dependencies.liveTranscoder.stop.mockRejectedValueOnce(new Error("transcoder cleanup failed"));

    await expect(app.close()).rejects.toThrow("transcoder cleanup failed");

    expect(dependencies.player.stop).toHaveBeenCalledOnce();
    expect(dependencies.appStore.close).toHaveBeenCalledOnce();
  });

  it("returns persisted playback progress", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({ method: "GET", url: "/api/progress" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      items: [
        {
          mediaId: "media-1",
          episodeId: "episode-1",
          positionSeconds: 42,
          durationSeconds: 120,
          updatedAt: "2026-06-30T00:00:00.000Z"
        }
      ]
    });
    expect(dependencies.progressStore.list).toHaveBeenCalledOnce();
    await app.close();
  });

  it("saves playback progress", async () => {
    const { app, dependencies } = await createServer();
    const progress = {
      mediaId: "media-1",
      episodeId: "episode-1",
      positionSeconds: 90,
      durationSeconds: 120,
      updatedAt: "2026-06-30T10:00:00.000Z"
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/progress",
      payload: { progress }
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(dependencies.progressStore.save).toHaveBeenCalledWith(progress);
    await app.close();
  });

  it("reads and saves playback skip rules", async () => {
    const { app, dependencies } = await createServer();

    const listResponse = await app.inject({ method: "GET", url: "/api/playback/skip-rules" });
    const getResponse = await app.inject({
      method: "GET",
      url: "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87"
    });
    const scopedGetResponse = await app.inject({
      method: "GET",
      url: "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&sourceId=demo&mediaId=movie-1"
    });
    const saveResponse = await app.inject({
      method: "PUT",
      url: "/api/playback/skip-rules",
      payload: {
        titleName: "电影片",
        sourceId: "demo",
        mediaId: "movie-1",
        introSeconds: 120,
        outroSeconds: 2520
      }
    });
    const deleteResponse = await app.inject({
      method: "DELETE",
      url: "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87"
    });
    const scopedDeleteResponse = await app.inject({
      method: "DELETE",
      url: "/api/playback/skip-rules?title=%E7%94%B5%E5%BD%B1%E7%89%87&sourceId=demo&mediaId=movie-1"
    });
    const clearResponse = await app.inject({
      method: "DELETE",
      url: "/api/playback/skip-rules"
    });

    expect(listResponse.statusCode).toBe(200);
    expect(JSON.parse(listResponse.body).items).toHaveLength(1);
    expect(getResponse.statusCode).toBe(200);
    expect(scopedGetResponse.statusCode).toBe(200);
    expect(JSON.parse(getResponse.body).rule).toMatchObject({ titleName: "电影片", introSeconds: 113 });
    expect(saveResponse.statusCode).toBe(200);
    expect(JSON.parse(saveResponse.body).rule).toMatchObject({ titleName: "电影片", introSeconds: 120 });
    expect(dependencies.appStore.getPlaybackSkipRule).toHaveBeenCalledWith("电影片");
    expect(dependencies.appStore.getPlaybackSkipRule).toHaveBeenCalledWith({
      titleName: "电影片",
      sourceId: "demo",
      mediaId: "movie-1"
    });
    expect(dependencies.appStore.savePlaybackSkipRule).toHaveBeenCalledWith({
      titleName: "电影片",
      sourceId: "demo",
      mediaId: "movie-1",
      introSeconds: 120,
      outroSeconds: 2520
    });
    expect(deleteResponse.statusCode).toBe(200);
    expect(scopedDeleteResponse.statusCode).toBe(200);
    expect(clearResponse.statusCode).toBe(200);
    expect(dependencies.appStore.deletePlaybackSkipRule).toHaveBeenCalledWith("电影片");
    expect(dependencies.appStore.deletePlaybackSkipRule).toHaveBeenCalledWith({
      titleName: "电影片",
      sourceId: "demo",
      mediaId: "movie-1"
    });
    expect(dependencies.appStore.clearPlaybackSkipRules).toHaveBeenCalledOnce();
    await app.close();
  });

  it("reads and updates durable settings through the app store", async () => {
    const { app, dependencies } = await createServer();

    const settingsResponse = await app.inject({ method: "GET", url: "/api/settings" });
    const subscriptionResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/subscription",
      payload: {
        type: "tvbox2",
        url: "http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token"
      }
    });
    const homeSourceResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/home-source",
      payload: { categoryId: "9", sourceId: "backup" }
    });
    const uiResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/ui",
      payload: {
        coverFit: "contain",
        fontScalePercent: {
          console: 140,
          display: 160
        },
        maxColumns: "7",
        playerControlSize: "large",
        posterSize: "large",
        uiScale: "comfortable"
      }
    });
    const playbackResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/playback",
      payload: {
        ...DEFAULT_PLAYBACK_PREFERENCES,
        console: {
          ...DEFAULT_PLAYBACK_PREFERENCES.console,
          live: "browser"
        },
        transcodeOnBrowserFailure: false
      }
    });
    const updateResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/update",
      payload: { checkForUpdates: true }
    });

    expect(settingsResponse.statusCode).toBe(200);
    expect(JSON.parse(settingsResponse.body)).toEqual({
      settings: {
        homeCategoryId: "1",
        homeSourceId: "demo",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptionType: "tvbox2",
        subscriptionUrl: "http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token",
        subscriptions: [
          createDefaultSubscription({
            type: "tvbox2",
            url: "http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token"
          })
        ],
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
        },
        updatePreferences: { checkForUpdates: false }
      }
    });
    expect(subscriptionResponse.statusCode).toBe(200);
    expect(JSON.parse(subscriptionResponse.body).settings.subscriptionUrl).toBe("http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token");
    expect(homeSourceResponse.statusCode).toBe(200);
    expect(JSON.parse(homeSourceResponse.body).settings.homeCategoryId).toBe("9");
    expect(JSON.parse(homeSourceResponse.body).settings.homeSourceId).toBe("backup");
    expect(uiResponse.statusCode).toBe(200);
    expect(JSON.parse(uiResponse.body).settings.tvUiPreferences).toEqual({
      coverFit: "contain",
      fontScalePercent: {
        console: 140,
        display: 160
      },
      maxColumns: "7",
      playerControlSize: "large",
      posterSize: "large",
      uiScale: "comfortable"
    });
    expect(playbackResponse.statusCode).toBe(200);
    expect(JSON.parse(playbackResponse.body).settings.playbackPreferences).toEqual({
      ...DEFAULT_PLAYBACK_PREFERENCES,
      console: {
        ...DEFAULT_PLAYBACK_PREFERENCES.console,
        live: "browser"
      },
      transcodeOnBrowserFailure: false
    });
    expect(updateResponse.statusCode).toBe(200);
    expect(JSON.parse(updateResponse.body).settings.updatePreferences).toEqual({ checkForUpdates: true });
    expect(dependencies.appStore.saveSubscriptionUrl).toHaveBeenCalledWith("http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token", "tvbox2");
    expect(dependencies.appStore.saveHomeSourceId).toHaveBeenCalledWith("backup", "9");
    expect(dependencies.appStore.saveTvUiPreferences).toHaveBeenCalledWith({
      coverFit: "contain",
      fontScalePercent: {
        console: 140,
        display: 160
      },
      maxColumns: "7",
      playerControlSize: "large",
      posterSize: "large",
      uiScale: "comfortable"
    });
    expect(dependencies.appStore.savePlaybackPreferences).toHaveBeenCalledWith({
      ...DEFAULT_PLAYBACK_PREFERENCES,
      console: {
        ...DEFAULT_PLAYBACK_PREFERENCES.console,
        live: "browser"
      },
      transcodeOnBrowserFailure: false
    });
    expect(dependencies.appStore.saveUpdatePreferences).toHaveBeenCalledWith({ checkForUpdates: true });
    await app.close();
  });

  it("persists successful tests and syncs one subscription without exposing the subscription url", async () => {
    const { app, dependencies } = await createServer();

    const testResponse = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/test"
    });
    expect(testResponse.statusCode).toBe(200);
    expect(JSON.parse(testResponse.body)).toEqual({ healthStatus: "healthy", ok: true, sourceCount: 1 });
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([
      expect.objectContaining({
        enabled: true,
        healthStatus: "healthy",
        id: "default",
        lastSyncAt: ""
      })
    ]);
    dependencies.appStore.saveSubscriptions.mockClear();

    const syncResponse = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/sync"
    });
    expect(syncResponse.statusCode).toBe(200);
    expect(JSON.parse(syncResponse.body)).toEqual({
      healthStatus: "healthy",
      lastSyncAt: expect.any(String),
      sourceCount: 1
    });
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([
      expect.objectContaining({
        healthStatus: "healthy",
        id: "default",
        lastSyncAt: expect.any(String)
      })
    ]);
    expect(syncResponse.body).not.toContain("test-token");
    await app.close();
  });

  it("persists failed tests as error without deleting or disabling the subscription", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    vi.mocked(adapter.listSources).mockRejectedValueOnce(new Error("getaddrinfo ENOTFOUND unavailable.example"));
    const { app, dependencies } = await createServer({ adapter });

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/test"
    });

    expect(response.statusCode).toBe(502);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([
      expect.objectContaining({
        enabled: true,
        healthStatus: "error",
        id: "default",
        lastSyncAt: ""
      })
    ]);
    await app.close();
  });

  it("reports optional Android Spider requirements only when the subscription contains runnable csp sources", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    adapter.inspectSubscription = vi.fn(async () => ({ androidSpiderSourceCount: 4 }));
    const getRuntimeState = vi.fn(async () => "ready" as const);
    const { app } = await createServer({
      adapter,
      androidSpiderExecutor: {
        execute: vi.fn(async () => ({})),
        getRuntimeState,
        proxy: vi.fn(async () => new Response("proxy")),
        proxyBaseUrl: "http://android-spider.local:9979"
      }
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/test"
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      androidSpider: {
        configured: true,
        ready: true,
        scanComplete: true,
        sourceCount: 4,
        state: "ready"
      },
      healthStatus: "healthy",
      ok: true,
      sourceCount: 1
    });
    // 订阅探测可能刚好耗尽自身 8 秒预算；Spider 健康检查必须使用独立超时，不能复用已取消的探测信号。
    expect(getRuntimeState).toHaveBeenCalledWith();
    await app.close();
  });

  it("returns a safe公众号 notice instead of treating an HTML landing page as executable config", async () => {
    const adapter = createDependencies().adapter as SourceAdapter;
    adapter.listSources = vi.fn(async () => {
      throw new TvBoxConfigNoticeError({
        actionUrl: "https://mp.weixin.qq.com/s/demo_article",
        kind: "wechat",
        message: "上游提示关注公众号获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article"
      });
    });
    const { app, dependencies } = await createServer({ adapter });

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/test"
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      healthStatus: "error",
      notice: {
        actionUrl: "https://mp.weixin.qq.com/s/demo_article",
        kind: "wechat",
        message: "上游提示关注公众号获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article"
      },
      ok: false,
      sourceCount: 0
    });

    const syncResponse = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/sync"
    });
    expect(syncResponse.statusCode).toBe(200);
    expect(JSON.parse(syncResponse.body)).toEqual({
      healthStatus: "error",
      lastSyncAt: expect.any(String),
      notice: {
        actionUrl: "https://mp.weixin.qq.com/s/demo_article",
        kind: "wechat",
        message: "上游提示关注公众号获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article"
      },
      sourceCount: 0
    });
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([
      expect.objectContaining({ healthStatus: "error", id: "default", lastSyncAt: expect.any(String) })
    ]);
    await app.close();
  });

  it("tests and syncs a warehouse into managed single subscriptions", async () => {
    const testDependencies = createDependencies();
    let currentSettings = {
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "unknown" as const,
          id: "warehouse-a",
          kind: "warehouse" as const,
          lastSyncAt: "",
          name: "主多仓",
          type: "tvbox2" as const,
          url: "https://cdn.example/warehouse.json"
        },
        {
          enabled: false,
          healthStatus: "healthy" as const,
          id: "child-a",
          kind: "single" as const,
          lastSyncAt: "2026-07-17T00:00:00.000Z",
          name: "旧线路 A",
          parentId: "warehouse-a",
          type: "tvbox2" as const,
          url: "https://cdn.example/a.json"
        }
      ],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: "https://cdn.example/a.json",
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    };
    testDependencies.appStore.readSettings.mockImplementation(async () => currentSettings);
    testDependencies.appStore.saveSubscriptions.mockImplementation(async (subscriptions) => {
      currentSettings = { ...currentSettings, subscriptions };
      return currentSettings;
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          urls: [
            { name: "线路 A", url: "https://cdn.example/a.json" },
            { name: "线路 B", url: "https://cdn.example/b.json" }
          ]
        })
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const { app } = await createServer({ appStore: testDependencies.appStore });

    const testResponse = await app.inject({ method: "POST", url: "/api/settings/subscriptions/warehouse-a/test" });
    const syncResponse = await app.inject({ method: "POST", url: "/api/settings/subscriptions/warehouse-a/sync" });

    const sourceTypes = { androidSpider: 0, cms: 0, drpy: 0, httpSpider: 0, live: 0, unsupported: 0 };
    expect(JSON.parse(testResponse.body)).toEqual({ healthStatus: "healthy", ok: true, sourceCount: 2, sourceTypes });
    expect(JSON.parse(syncResponse.body)).toEqual({
      healthStatus: "healthy",
      lastSyncAt: expect.any(String),
      sourceCount: 2,
      sourceTypes
    });
    expect(testDependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([
      expect.objectContaining({ healthStatus: "healthy", id: "warehouse-a", kind: "warehouse" }),
      expect.objectContaining({ enabled: false, id: "child-a", name: "线路 A", parentId: "warehouse-a" }),
      expect.objectContaining({ enabled: true, kind: "single", name: "线路 B", parentId: "warehouse-a" })
    ]);
    expect(fetchMock).toHaveBeenCalledWith("https://cdn.example/warehouse.json", {
      headers: { accept: "application/json,text/plain,*/*" },
      signal: expect.any(AbortSignal)
    });
    await app.close();
    vi.unstubAllGlobals();
  });

  it("does not report a local sync persistence failure as an upstream subscription failure", async () => {
    const { app, dependencies } = await createServer();
    dependencies.appStore.saveSubscriptions.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/subscriptions/default/sync"
    });

    expect(response.statusCode).toBe(500);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("rejects the whole subscription payload when any item is invalid", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: {
        subscriptions: [
          createTestSubscriptions()[0],
          {
            enabled: true,
            healthStatus: "unknown",
            id: "broken",
            lastSyncAt: "",
            name: "损坏订阅",
            type: "tvbox2",
            url: "file:///tmp/subscription.json"
          }
        ]
      }
    });

    expect(response.statusCode).toBe(400);
    expect(dependencies.appStore.saveSubscriptions).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects duplicate subscription ids instead of silently dropping an item", async () => {
    const { app, dependencies } = await createServer();
    const subscription = createTestSubscriptions()[0];

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: [subscription, { ...subscription, name: "重复订阅" }] }
    });

    expect(response.statusCode).toBe(400);
    expect(dependencies.appStore.saveSubscriptions).not.toHaveBeenCalled();
    await app.close();
  });

  it("persists single, warehouse and live subscription kinds with valid parent relations", async () => {
    const { app, dependencies } = await createServer();
    const subscriptions = [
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
        healthStatus: "healthy",
        id: "child-a",
        kind: "single",
        lastSyncAt: "2026-07-18T00:00:00.000Z",
        name: "线路 A",
        parentId: "warehouse-a",
        type: "tvbox2",
        url: "https://cdn.example/child-a.json"
      },
      {
        enabled: true,
        healthStatus: "unknown",
        id: "live-a",
        kind: "live",
        lastSyncAt: "",
        name: "直播源",
        type: "tvbox2",
        url: "https://cdn.example/live.txt"
      }
    ] as const;

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions }
    });

    expect(response.statusCode).toBe(200);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith(subscriptions);
    await app.close();
  });

  it("rejects invalid subscription kinds and orphan warehouse children", async () => {
    const { app, dependencies } = await createServer();
    const baseSubscription = {
      enabled: true,
      healthStatus: "unknown",
      lastSyncAt: "",
      name: "测试配置",
      type: "tvbox2",
      url: "https://cdn.example/config.json"
    };

    const invalidKindResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: [{ ...baseSubscription, id: "bad-kind", kind: "script" }] }
    });
    const orphanResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: {
        subscriptions: [{ ...baseSubscription, id: "orphan", kind: "single", parentId: "missing" }]
      }
    });

    expect(invalidKindResponse.statusCode).toBe(400);
    expect(orphanResponse.statusCode).toBe(400);
    expect(dependencies.appStore.saveSubscriptions).not.toHaveBeenCalled();
    await app.close();
  });

  it("accepts an explicit empty subscription list", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: [] }
    });

    expect(response.statusCode).toBe(200);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledWith([]);
    await app.close();
  });

  it("does not report a subscription persistence failure as an invalid payload", async () => {
    const { app, dependencies } = await createServer();
    dependencies.appStore.saveSubscriptions.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: createTestSubscriptions() }
    });

    expect(response.statusCode).toBe(500);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("merges sync health into the latest subscription without overwriting concurrent edits", async () => {
    const { app, dependencies } = await createServer();
    let currentSettings = await dependencies.appStore.readSettings();
    const probeStarted = createDeferred<void>();
    const probeResult = createDeferred<Array<{ enabled: boolean; id: string; name: string; type: "tvbox2" }>>();
    dependencies.appStore.readSettings.mockImplementation(async () => currentSettings);
    dependencies.appStore.saveSubscriptions.mockImplementation(async (subscriptions) => {
      currentSettings = {
        ...currentSettings,
        subscriptions,
        subscriptionType: subscriptions[0]?.type ?? "tvbox2",
        subscriptionUrl: subscriptions[0]?.url ?? ""
      };
      return currentSettings;
    });
    dependencies.adapter.listSources.mockImplementationOnce(async () => {
      probeStarted.resolve();
      return probeResult.promise;
    });

    const syncRequest = app.inject({ method: "POST", url: "/api/settings/subscriptions/default/sync" });
    await probeStarted.promise;
    const editedSubscriptions = currentSettings.subscriptions.map((subscription) => ({
      ...subscription,
      enabled: false,
      name: "同步期间重命名"
    }));
    const editResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: editedSubscriptions }
    });
    probeResult.resolve([{ enabled: true, id: "demo", name: "演示源", type: "tvbox2" }]);
    const syncResponse = await syncRequest;

    expect(editResponse.statusCode).toBe(200);
    expect(syncResponse.statusCode).toBe(200);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenLastCalledWith([
      expect.objectContaining({
        enabled: false,
        healthStatus: "healthy",
        id: "default",
        name: "同步期间重命名"
      })
    ]);
    await app.close();
  });

  it.each(["success", "failure"] as const)("returns conflict after a concurrent url change on sync %s", async (probeOutcome) => {
    const { app, dependencies } = await createServer();
    let currentSettings = await dependencies.appStore.readSettings();
    const probeStarted = createDeferred<void>();
    const probeResult = createDeferred<Array<{ enabled: boolean; id: string; name: string; type: "tvbox2" }>>();
    dependencies.appStore.readSettings.mockImplementation(async () => currentSettings);
    dependencies.appStore.saveSubscriptions.mockImplementation(async (subscriptions) => {
      currentSettings = {
        ...currentSettings,
        subscriptions,
        subscriptionType: subscriptions[0]?.type ?? "tvbox2",
        subscriptionUrl: subscriptions[0]?.url ?? ""
      };
      return currentSettings;
    });
    dependencies.adapter.listSources.mockImplementationOnce(async () => {
      probeStarted.resolve();
      return probeResult.promise;
    });

    const syncRequest = app.inject({ method: "POST", url: "/api/settings/subscriptions/default/sync" });
    await probeStarted.promise;
    const nextUrl = "http://omnibox.local/api/subscription/replaced/tvbox2?token=next-token";
    const changedSubscriptions = currentSettings.subscriptions.map((subscription) => ({ ...subscription, url: nextUrl }));
    const editResponse = await app.inject({
      method: "PUT",
      url: "/api/settings/subscriptions",
      payload: { subscriptions: changedSubscriptions }
    });
    if (probeOutcome === "success") {
      probeResult.resolve([{ enabled: true, id: "demo", name: "演示源", type: "tvbox2" }]);
    } else {
      probeResult.reject(new Error("upstream unavailable"));
    }
    const syncResponse = await syncRequest;

    expect(editResponse.statusCode).toBe(200);
    expect(syncResponse.statusCode).toBe(409);
    expect(dependencies.appStore.saveSubscriptions).toHaveBeenCalledTimes(1);
    expect(currentSettings.subscriptions[0]?.url).toBe(nextUrl);
    await app.close();
  });

  it("exposes the configured subscription URL when the database has no override", async () => {
    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    dependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: "",
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });
    await registerRoutes(app, config, {
      adapter: dependencies.adapter,
      appStore: dependencies.appStore,
      player: dependencies.player,
      progressStore: dependencies.progressStore
    });

    const response = await app.inject({ method: "GET", url: "/api/settings" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      settings: {
        homeCategoryId: "",
        homeSourceId: "",
        playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
        subscriptionType: "tvbox2",
        subscriptionUrl: "http://omnibox.local/api/subscription/dummy-subscription/tvbox2?token=dummy-token",
        subscriptions: [
          createDefaultSubscription({
            type: "tvbox2",
            url: "http://omnibox.local/api/subscription/dummy-subscription/tvbox2?token=dummy-token"
          })
        ],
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
        },
        updatePreferences: { checkForUpdates: false }
      }
    });
    await app.close();
  });

  it("prefers a configured full subscription URL over split OmniBox fields", async () => {
    const app = Fastify({ logger: false });
    const dependencies = createDependencies();
    dependencies.appStore.readSettings.mockResolvedValue({
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: "",
      tvUiPreferences: {
        coverFit: "cover" as const,
        fontScalePercent: {
          console: 100,
          display: 100
        },
        maxColumns: "auto" as const,
        playerControlSize: "follow" as const,
        posterSize: "auto" as const,
        uiScale: "standard" as const
      }
    });
    await registerRoutes(
      app,
      {
        ...config,
        omnibox: {
          ...config.omnibox,
          subscriptionUrl: "http://omnibox.local/api/subscription/full-sub/tvbox2?token=full-token"
        }
      },
      {
        adapter: dependencies.adapter,
        appStore: dependencies.appStore,
        player: dependencies.player,
        progressStore: dependencies.progressStore
      }
    );

    const response = await app.inject({ method: "GET", url: "/api/settings" });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).settings.subscriptionUrl).toBe("http://omnibox.local/api/subscription/full-sub/tvbox2?token=full-token");
    await app.close();
  });

  it("rejects unsupported subscription types", async () => {
    const { app, dependencies } = await createServer();

    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/subscription",
      payload: {
        type: "cms",
        url: "http://omnibox.local/api/subscription/next-sub/tvbox2?token=next-token"
      }
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "当前仅支持 TVBox2 订阅" });
    expect(dependencies.appStore.saveSubscriptionUrl).not.toHaveBeenCalled();
    await app.close();
  });

  it("persists favorites and watch history through library routes", async () => {
    const { app, dependencies } = await createServer();

    const favoritePayload = {
      item: {
        id: "favorite-2",
        sourceId: "demo",
        title: "新收藏",
        tags: ["动作"]
      }
    };
    const historyPayload = {
      item: {
        id: "history-2",
        sourceId: "demo",
        title: "新历史",
        tags: ["剧集"]
      },
      episode: {
        id: "episode-2",
        mediaId: "history-2",
        title: "第02集",
        playUrl: "https://page.example/2"
      }
    };

    const favoritesResponse = await app.inject({ method: "GET", url: "/api/library/favorites" });
    const saveFavoriteResponse = await app.inject({
      method: "POST",
      url: "/api/library/favorites",
      payload: favoritePayload
    });
    const deleteFavoriteResponse = await app.inject({
      method: "DELETE",
      url: "/api/library/favorites/demo/favorite-2?subscriptionId=sub-a"
    });
    const historyResponse = await app.inject({ method: "GET", url: "/api/library/history" });
    const saveHistoryResponse = await app.inject({
      method: "POST",
      url: "/api/library/history",
      payload: historyPayload
    });
    const deleteHistoryResponse = await app.inject({
      method: "DELETE",
      url: "/api/library/history/demo/history-2?subscriptionId=sub-a"
    });

    expect(favoritesResponse.statusCode).toBe(200);
    expect(JSON.parse(favoritesResponse.body)).toEqual({
      items: [{ id: "favorite-1", sourceId: "demo", title: "收藏影片", tags: ["收藏"] }]
    });
    expect(saveFavoriteResponse.statusCode).toBe(200);
    expect(deleteFavoriteResponse.statusCode).toBe(200);
    expect(historyResponse.statusCode).toBe(200);
    expect(JSON.parse(historyResponse.body)).toEqual({
      items: [
        {
          id: "history-1",
          sourceId: "demo",
          title: "历史影片",
          tags: ["历史"],
          episodeId: "episode-1",
          episodeTitle: "第01集",
          watchedAt: "2026-06-30T08:00:00.000Z"
        }
      ]
    });
    expect(saveHistoryResponse.statusCode).toBe(200);
    expect(deleteHistoryResponse.statusCode).toBe(200);
    expect(dependencies.appStore.saveFavorite).toHaveBeenCalledWith(favoritePayload.item);
    expect(dependencies.appStore.removeFavorite).toHaveBeenCalledWith("demo", "favorite-2", "sub-a");
    expect(dependencies.appStore.saveHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        episodeId: "episode-2",
        episodeTitle: "第02集",
        id: "history-2",
        sourceId: "demo"
      })
    );
    expect(dependencies.appStore.removeHistory).toHaveBeenCalledWith("demo", "history-2", "sub-a");
    await app.close();
  });

  it("persists and lists search history through search routes", async () => {
    const { app, dependencies } = await createServer();

    const historyResponse = await app.inject({ method: "GET", url: "/api/search/history" });
    const saveResponse = await app.inject({
      method: "POST",
      url: "/api/search/history",
      payload: {
        keyword: "三体",
        sourceId: "demo",
        subscriptionId: "sub-a"
      }
    });

    expect(historyResponse.statusCode).toBe(200);
    expect(JSON.parse(historyResponse.body)).toEqual({
      items: [
        {
          keyword: "庆余年",
          sourceId: "demo",
          searchedAt: "2026-06-30T09:00:00.000Z"
        }
      ]
    });
    expect(saveResponse.statusCode).toBe(200);
    expect(dependencies.appStore.saveSearchKeyword).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: "三体",
        sourceId: "demo",
        subscriptionId: "sub-a"
      })
    );
    await app.close();
  });
});
