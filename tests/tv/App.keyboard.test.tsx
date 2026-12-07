import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MediaItem,
  PlaybackPlaylistState,
  PlaybackProgress,
  PlaybackQueue,
  PlaybackSkipRule,
  PlayerStatus,
  Source,
  WatchHistoryItem
} from "../../src/shared/media";
import { resolvePlaybackExecutionPlan, type PlaybackIntent } from "../../src/shared/playbackPolicy";
import { DEFAULT_PLAYBACK_PREFERENCES, DEFAULT_SUBSCRIPTION_ID, DEFAULT_TV_UI_PREFERENCES } from "../../src/shared/settings";
import { App } from "../../src/tv/App";
import appPackage from "../../package.json";

const preloadPinyinSearchInputEngineMock = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../src/tv/HlsVideo", () => ({
  HlsVideo: ({
    className,
    label,
    muted,
    onPlaybackError,
    onPlaybackEnded,
    onProgressChange,
    playbackType,
    src,
    startPositionSeconds
  }: {
    className?: string;
    label: string;
    muted?: boolean;
    onPlaybackError?: (message: string) => void;
    onPlaybackEnded?: () => void;
    onProgressChange?: (progress: { durationSeconds: number; positionSeconds: number }) => void;
    playbackType?: string;
    src: string;
    startPositionSeconds?: number;
  }) => (
    <video
      aria-label={label}
      className={className}
      data-playback-type={playbackType}
      data-start-position={startPositionSeconds ?? 0}
      data-stream-src={src}
      muted={muted}
      onEnded={onPlaybackEnded}
      onError={() => onPlaybackError?.("mock playback error")}
      onDurationChange={(event) => {
        onProgressChange?.({
          durationSeconds: Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0,
          positionSeconds: Number.isFinite(event.currentTarget.currentTime) ? event.currentTarget.currentTime : 0
        });
      }}
      onTimeUpdate={(event) => {
        onProgressChange?.({
          durationSeconds: Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0,
          positionSeconds: Number.isFinite(event.currentTarget.currentTime) ? event.currentTarget.currentTime : 0
        });
      }}
    />
  )
}));

vi.mock("../../src/tv/PinyinSearchInputProvider", () => ({
  preloadPinyinSearchInputEngine: preloadPinyinSearchInputEngineMock,
  PinyinSearchInputProvider: ({ children }: { children: React.ReactNode }) => (
    <div className="pinyin-search-input-provider" data-pinyin-state="disabled" data-testid="pinyin-search-input-provider">
      {children}
    </div>
  )
}));

const DEFAULT_TEST_SUBSCRIPTION_URL = "http://omnibox.local/api/subscription/test-subscription/tvbox2?token=test-token";
const APP_VERSION = appPackage.version;

interface HomeShelfTestItem {
  categoryId: string;
  categoryName: string;
  createdAt: string;
  enabled: boolean;
  id: string;
  name: string;
  sortOrder: number;
  sourceId: string;
  updatedAt: string;
}

interface TitleSuggestionTestItem {
  input: string;
  matchedBy: "compact" | "initials" | "pinyin" | "text";
  source: string;
  text: string;
  weight: number;
}

let delayedPreviewMediaResolve: ((response: Response) => void) | null = null;
let delayedLiveChannelsResolve: ((response: Response) => void) | null = null;
let delayedPlayerResolve: ((response: Response) => void) | null = null;
let delayedSourceASearchResolve: ((response: Response) => void) | null = null;
let delayedSourcesResolve: ((response: Response) => void) | null = null;
let extraMockSources: Source[] = [];
let serverFavorites: MediaItem[] = [];
let serverHistory: WatchHistoryItem[] = [];
let serverHomeShelves: HomeShelfTestItem[] = [];
let serverPlaybackProgress: PlaybackProgress[] = [];
let serverPlaybackQueue: PlaybackQueue = {
  currentIndex: 0,
  items: [],
  mode: "sequence",
  updatedAt: "2026-07-04T12:00:00.000Z"
};
let serverPlaybackPlaylists: PlaybackPlaylistState | null = null;

function playbackPlaylistsFromQueue(queue: PlaybackQueue): PlaybackPlaylistState {
  return {
    currentPlaylistId: "default",
    playlists: [
      {
        ...queue,
        id: "default",
        name: "默认播放列表",
        createdAt: queue.updatedAt
      }
    ],
    updatedAt: queue.updatedAt
  };
}

function activeQueueFromPlaylists(playlists: PlaybackPlaylistState): PlaybackQueue {
  const playlist = playlists.playlists.find((item) => item.id === playlists.currentPlaylistId) ?? playlists.playlists[0];
  return {
    currentIndex: playlist?.currentIndex ?? 0,
    items: playlist?.items ?? [],
    mode: playlist?.mode ?? "sequence",
    updatedAt: playlist?.updatedAt ?? playlists.updatedAt
  };
}
let serverDevicePassthrough = {
  ok: true,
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
      id: "input",
      label: "输入设备",
      path: "/dev/input",
      available: true,
      readable: true,
      reason: "可访问",
      suggestion: "无需处理。"
    },
    {
      id: "udev",
      label: "设备事件",
      path: "/run/udev",
      available: true,
      readable: true,
      reason: "可访问",
      suggestion: "无需处理。"
    }
  ]
};
let serverSystemDisplay = {
  audioDeviceProbeError: "",
  audioDevices: [
    {
      description: "HDMI 0",
      id: "alsa/hw:CARD=0,DEV=3",
      kind: "hdmi"
    }
  ],
  audioDriverOptions: ["auto", "alsa", "pipewire"],
  runtimeFile: "/data/runtime-settings.env",
  settings: {
    mpvAudioDevice: "auto",
    mpvAudioDriver: "alsa"
  }
};
let serverSystemInfo = {
  architecture: "linux/amd64",
  cpuCores: 2,
  cpuModel: "Intel Celeron",
  dataDir: "/data",
  hostname: "fnos-test",
  nodeArch: "x64",
  nodePlatform: "linux",
  nodeVersion: "v22.0.0",
  runtimeLabel: "飞牛 FPK",
  runtimeMode: "fnos-fpk",
  totalMemoryBytes: 8589934592,
  uptimeSeconds: 1234
};
let serverAppHealth = {
  ok: true
};
let serverSystemLogs = [
  {
    id: 1,
    createdAt: "2026-07-07T12:00:00.000Z",
    durationMs: 18,
    level: "warn",
    message: "GET /api/sources?token=[redacted] 500",
    method: "GET",
    path: "/api/sources?token=[redacted]",
    statusCode: 500
  }
];
let serverSkipRules: PlaybackSkipRule[] = [];
let serverSearchHistory: Array<{ keyword: string; searchedAt: string; sourceId: string }> = [];
let serverTitleSuggestions: Record<string, TitleSuggestionTestItem[]> = {};
let serverSourceAMediaItems: MediaItem[] | null = null;
let serverSourcePreferences: Record<
  string,
  {
    enabled: boolean;
    favorite: boolean;
    group: string;
    pinned: boolean;
    resolveFailureCount: number;
    resolveSuccessCount: number;
    updatedAt: string;
  }
> = {};
let serverSettings = {
  homeCategoryId: "",
  homeSourceId: "",
  playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
  subscriptionType: "tvbox2",
  subscriptionUrl: DEFAULT_TEST_SUBSCRIPTION_URL,
  updatePreferences: { checkForUpdates: false },
  tvUiPreferences: DEFAULT_TV_UI_PREFERENCES
};
let serverPlayerStatus: PlayerStatus = {
  durationSeconds: 5400,
  paused: false,
  positionSeconds: 92,
  running: true,
  url: "https://stream.example/movie.m3u8"
};
let liveStreamCounter = 0;
let shouldDelayPreviewMedia = false;
let shouldDelaySatelliteLiveChannels = false;
let shouldDelayPlayerResolve = false;
let shouldDelaySourceASearch = false;
let shouldDelaySources = false;
let shouldFailSourceBSearchOnce = false;
let shouldFailSourceBMedia = false;
let shouldFailPlayerResolve = false;
let shouldFailPlayerStatus = false;
let shouldHangSourceSwitchSearch = false;
let shouldReturnMultiLineDetail = false;
let shouldReturnNoSources = false;
let useAggregatedLiveChannels = false;
let hangingSearchSourceIds = new Set<string>();

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body
  } as Response;
}

function errorResponse(status: number): Response {
  return {
    ok: false,
    status,
    json: async () => ({ error: "request failed" })
  } as Response;
}

function sourcesResponse(): Response {
  const baseSources: Source[] = [
    { id: "source-a", name: "影视大全", type: "tvbox2", enabled: true },
    { id: "source-b", name: "备用源", type: "tvbox2", enabled: true },
    { id: "source-c", name: "无分类源", type: "tvbox2", enabled: true },
    ...extraMockSources
  ];
  const applyPreference = (source: Source): Source => {
    const preference = serverSourcePreferences[source.id];
    const originalEnabled = source.originalEnabled ?? source.enabled;
    return {
      ...source,
      enabled: originalEnabled && (preference?.enabled ?? source.enabled),
      favorite: preference?.favorite ?? source.favorite ?? false,
      group: preference?.group ?? source.group ?? "",
      originalEnabled,
      pinned: preference?.pinned ?? source.pinned ?? false,
      preferenceUpdatedAt: preference?.updatedAt ?? source.preferenceUpdatedAt
    };
  };

  return jsonResponse({
    sources: baseSources.map(applyPreference)
  });
}

function mediaDetailUrl(sourceId: string, mediaId: string, subscriptionId?: string): string {
  const params = new URLSearchParams({ mediaId });
  if (subscriptionId) {
    params.set("subscriptionId", subscriptionId);
  }
  return `/api/sources/${sourceId}/detail?${params.toString()}`;
}

function isMediaDetailRequest(url: string, sourceId: string, mediaId: string): boolean {
  const parsedUrl = new URL(url, "http://test.local");
  return (
    (parsedUrl.pathname === `/api/sources/${sourceId}/detail` && parsedUrl.searchParams.get("mediaId") === mediaId) ||
    parsedUrl.pathname === `/api/sources/${sourceId}/media/${mediaId}`
  );
}

function mediaLibraryKey(item: Pick<MediaItem, "id" | "sourceId" | "subscriptionId">): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}`;
}

function playbackProgressKey(item: Pick<PlaybackProgress, "episodeId" | "mediaId" | "sourceId" | "subscriptionId">): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId ?? ""}:${item.mediaId}:${item.episodeId}`;
}

function parseLibraryDeleteUrl(url: string, collection: "favorites" | "history"): { mediaId: string; sourceId: string; subscriptionId: string } | null {
  const parsedUrl = new URL(url, "http://test.local");
  const match = parsedUrl.pathname.match(new RegExp(`^/api/library/${collection}/([^/]+)/([^/]+)$`));
  if (!match) {
    return null;
  }

  return {
    sourceId: decodeURIComponent(match[1]),
    mediaId: decodeURIComponent(match[2]),
    subscriptionId: parsedUrl.searchParams.get("subscriptionId") ?? DEFAULT_SUBSCRIPTION_ID
  };
}

function skipRuleScopeKey(rule: Pick<PlaybackSkipRule, "mediaId" | "sourceId" | "subscriptionId" | "titleKey">): string {
  return `${rule.subscriptionId ?? ""}:${rule.sourceId ?? ""}:${rule.mediaId ?? ""}:${rule.titleKey}`;
}

async function focusFirstHomeMediaCard() {
  await screen.findByRole("button", { name: "电影片" });
  const shelfTabs = await screen.findByRole("tablist", { name: "首页分类" });
  const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
  const categoryTabs = await screen.findByRole("tablist", { name: "影视源分类" });
  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(within(shelfTabs).getByRole("tab", { name: "影视" })).toHaveAttribute("data-focused", "true");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(within(sourceTabs).getByRole("tab", { name: "影视大全" })).toHaveAttribute("data-focused", "true");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(within(categoryTabs).getByRole("tab", { name: "电影" })).toHaveAttribute("data-focused", "true");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "电影片" })).toHaveAttribute("data-focused", "true");
  });
}

async function openFirstHomeMediaDetail() {
  await focusFirstHomeMediaCard();
  fireEvent.keyDown(window, { key: "Enter" });
}

async function renderHydratedApp() {
  render(<App />);
  await screen.findByRole("button", { name: "电影片" });
}

async function openSearchFromHome() {
  await screen.findByRole("button", { name: "搜索" });
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("searchbox", { name: "搜索片名" });
}

async function selectSettingsPrimaryTab(name: string) {
  const settingsTabs = await screen.findByRole("tablist", { name: "设置分类" });
  fireEvent.click(within(settingsTabs).getByRole("tab", { name }));
}

async function selectSourceSettingsSection(name: string) {
  const sourceSettingsTabs = await screen.findByRole("tablist", { name: "内容源设置分类" });
  fireEvent.click(within(sourceSettingsTabs).getByRole("tab", { name }));
}

async function selectDiagnosticsSettingsSection(name: string) {
  const diagnosticsSettingsTabs = await screen.findByRole("tablist", { name: "诊断设置分类" });
  fireEvent.click(within(diagnosticsSettingsTabs).getByRole("tab", { name }));
}

async function focusSearchKeyboardLetterA() {
  const keyboardRegion = await screen.findByRole("region", { name: "搜索键盘" });
  await waitFor(() => {
    expect(within(keyboardRegion).getByText("屏幕键盘")).toBeInTheDocument();
  });
  fireEvent.keyDown(window, { key: "ArrowDown" });
  fireEvent.keyDown(window, { key: "ArrowDown" });
  fireEvent.keyDown(window, { key: "ArrowDown" });
  await waitFor(() => {
    expect(within(keyboardRegion).getByRole("button", { name: "A" })).toHaveAttribute("data-focused", "true");
  });
}

function wasFetchCalledWithUrl(url: string): boolean {
  return vi.mocked(globalThis.fetch).mock.calls.some(([input]) => String(input) === url);
}

function normalizeMockSearchUrl(input: RequestInfo | URL): string {
  const rawUrl = String(input);
  if (!rawUrl.startsWith("/api/sources/") || !rawUrl.includes("/search?")) {
    return rawUrl;
  }

  // 聚合搜索现在会携带 quick=true；旧夹具仍可复用同一份搜索结果，参数传递由独立 API 测试精确校验。
  const parsedUrl = new URL(rawUrl, "http://localhost");
  parsedUrl.searchParams.delete("quick");
  return `${parsedUrl.pathname}${parsedUrl.search}`;
}

function expectFetchCalledWithUrl(url: string) {
  expect(wasFetchCalledWithUrl(url)).toBe(true);
}

function expectFetchNotCalledWithUrl(url: string) {
  expect(wasFetchCalledWithUrl(url)).toBe(false);
}

function countForcedBrowserStreamStarts(): number {
  return vi.mocked(globalThis.fetch).mock.calls.filter(([url, init]) => {
    if (String(url) !== "/api/player/browser-stream" || init?.method === "DELETE") {
      return false;
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { forceTranscode?: boolean };
    return body.forceTranscode === true;
  }).length;
}

function countForcedLiveStreamStarts(): number {
  return vi.mocked(globalThis.fetch).mock.calls.filter(([url, init]) => {
    if (String(url) !== "/api/live/stream") {
      return false;
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { forceTranscode?: boolean };
    return body.forceTranscode === true;
  }).length;
}

function countProgressSaves(): number {
  return vi.mocked(globalThis.fetch).mock.calls.filter(([url, init]) => String(url) === "/api/progress" && init?.method === "POST").length;
}

function countPlayerResolveCalls(): number {
  return vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).startsWith("/api/player/resolve")).length;
}

describe("App keyboard navigation", () => {
  let originalScrollIntoView: typeof window.HTMLElement.prototype.scrollIntoView;

  beforeEach(() => {
    preloadPinyinSearchInputEngineMock.mockClear();
    originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView;
    window.history.replaceState(null, "", "/?surface=display");
    window.localStorage.clear();
    delayedPreviewMediaResolve = null;
    delayedLiveChannelsResolve = null;
    delayedPlayerResolve = null;
    delayedSourceASearchResolve = null;
    extraMockSources = [];
    useAggregatedLiveChannels = false;
    hangingSearchSourceIds = new Set<string>();
    serverFavorites = [];
    serverHistory = [];
    serverHomeShelves = [];
    serverPlaybackProgress = [];
    serverPlaybackQueue = {
      currentIndex: 0,
      items: [],
      mode: "sequence",
      updatedAt: "2026-07-04T12:00:00.000Z"
    };
    serverPlaybackPlaylists = null;
    serverDevicePassthrough = {
      ok: true,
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
          id: "input",
          label: "输入设备",
          path: "/dev/input",
          available: true,
          readable: true,
          reason: "可访问",
          suggestion: "无需处理。"
        },
        {
          id: "udev",
          label: "设备事件",
          path: "/run/udev",
          available: true,
          readable: true,
          reason: "可访问",
          suggestion: "无需处理。"
        }
      ]
    };
    serverSystemDisplay = {
      audioDeviceProbeError: "",
      audioDevices: [
        {
          description: "HDMI 0",
          id: "alsa/hw:CARD=0,DEV=3",
          kind: "hdmi"
        }
      ],
      audioDriverOptions: ["auto", "alsa", "pipewire"],
      runtimeFile: "/data/runtime-settings.env",
      settings: {
        mpvAudioDevice: "auto",
        mpvAudioDriver: "alsa"
      }
    };
    serverSystemInfo = {
      architecture: "linux/amd64",
      cpuCores: 2,
      cpuModel: "Intel Celeron",
      dataDir: "/data",
      hostname: "fnos-test",
      nodeArch: "x64",
      nodePlatform: "linux",
      nodeVersion: "v22.0.0",
      runtimeLabel: "飞牛 FPK",
      runtimeMode: "fnos-fpk",
      totalMemoryBytes: 8589934592,
      uptimeSeconds: 1234
    };
    serverAppHealth = {
      ok: true
    };
    serverSystemLogs = [
      {
        id: 1,
        createdAt: "2026-07-07T12:00:00.000Z",
        durationMs: 18,
        level: "warn",
        message: "GET /api/sources?token=[redacted] 500",
        method: "GET",
        path: "/api/sources?token=[redacted]",
        statusCode: 500
      }
    ];
    serverSkipRules = [];
    serverSearchHistory = [];
    serverSourcePreferences = {};
    serverTitleSuggestions = {
      qingy: [
        {
          input: "qingy",
          matchedBy: "compact",
          source: "影视标题",
          text: "庆余年",
          weight: 100000
        },
        {
          input: "qingy",
          matchedBy: "compact",
          source: "历史",
          text: "庆余年第二季",
          weight: 98000
        }
      ]
    };
    serverSettings = {
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptionType: "tvbox2",
      subscriptionUrl: DEFAULT_TEST_SUBSCRIPTION_URL,
      updatePreferences: { checkForUpdates: false },
      tvUiPreferences: DEFAULT_TV_UI_PREFERENCES
    };
    serverPlayerStatus = {
      durationSeconds: 5400,
      paused: false,
      positionSeconds: 92,
      running: true,
      url: "https://stream.example/movie.m3u8"
    };
    liveStreamCounter = 0;
    shouldDelayPreviewMedia = false;
    shouldDelaySatelliteLiveChannels = false;
    shouldDelayPlayerResolve = false;
    shouldDelaySourceASearch = false;
    shouldFailSourceBMedia = false;
    shouldFailPlayerStatus = false;
    shouldHangSourceSwitchSearch = false;
    shouldReturnMultiLineDetail = false;
    shouldReturnNoSources = false;

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = normalizeMockSearchUrl(input);

        if (url === "/api/settings") {
          return jsonResponse({ settings: serverSettings });
        }

        if (url === "/api/settings/android-spider") {
          return jsonResponse({ configured: false, ready: false, state: "disabled" });
        }

        if (url === "/api/settings/subscriptions/probe") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { url?: string };
          const detectedKind = body.url?.includes("tvboxmuti.json") ? "warehouse" : "single";
          return jsonResponse({ detectedKind, ok: true, sourceCount: detectedKind === "warehouse" ? 2 : 3 });
        }

        if (url === "/api/settings/subscriptions") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            subscriptions?: Array<{ kind?: "live" | "single" | "warehouse"; type?: "tvbox2"; url?: string }>;
          };
          const subscriptions = Array.isArray(body.subscriptions) ? body.subscriptions : [];
          const primarySubscription = subscriptions[0];
          serverSettings = {
            ...serverSettings,
            ...(subscriptions.length > 0 ? { subscriptions } : {}),
            subscriptionType: primarySubscription?.type ?? "tvbox2",
            subscriptionUrl: primarySubscription?.url || DEFAULT_TEST_SUBSCRIPTION_URL
          };
          return jsonResponse({ settings: serverSettings });
        }

        if (/^\/api\/settings\/subscriptions\/[^/]+\/(?:sync|test)$/.test(url)) {
          return jsonResponse({
            healthStatus: "healthy",
            lastSyncAt: "2026-07-18T06:00:00.000Z",
            ok: true,
            sourceCount: 2
          });
        }

        if (url === "/api/settings/home-source") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { categoryId?: string; sourceId?: string };
          serverSettings = { ...serverSettings, homeCategoryId: body.categoryId ?? "", homeSourceId: body.sourceId ?? "" };
          return jsonResponse({ settings: serverSettings });
        }

        if (url === "/api/settings/ui") {
          const body = JSON.parse(String(init?.body ?? "{}")) as typeof serverSettings.tvUiPreferences;
          serverSettings = { ...serverSettings, tvUiPreferences: body };
          return jsonResponse({ settings: serverSettings });
        }

        if (url === "/api/settings/playback") {
          const body = JSON.parse(String(init?.body ?? "{}")) as typeof serverSettings.playbackPreferences;
          serverSettings = { ...serverSettings, playbackPreferences: body };
          return jsonResponse({ settings: serverSettings });
        }

        if (url === "/api/settings/update") {
          const body = JSON.parse(String(init?.body ?? "{}")) as typeof serverSettings.updatePreferences;
          serverSettings = { ...serverSettings, updatePreferences: body };
          return jsonResponse({ settings: serverSettings });
        }

        if (url === "/api/releases/latest" || url === "/api/releases/latest?refresh=1") {
          return jsonResponse({
            checkedAt: "2026-07-22T00:00:00.000Z",
            currentVersion: APP_VERSION,
            downloadUrl: "https://gitee.com/ostaer/bao-tv-box/releases/download/v0.2.84/bao-tv-box_0.2.84.fpk",
            latestVersion: "0.2.84",
            notes: "修复显示输出",
            publishedAt: "2026-07-22T00:00:00.000Z",
            releaseName: "BaoTvBox 0.2.84",
            releaseUrl: "https://gitee.com/ostaer/bao-tv-box/releases/tag/v0.2.84",
            updateAvailable: true
          });
        }

        if (url === "/api/library/favorites") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body ?? "{}")) as { item?: MediaItem };
            if (body.item) {
              const nextKey = mediaLibraryKey(body.item);
              serverFavorites = [body.item, ...serverFavorites.filter((item) => mediaLibraryKey(item) !== nextKey)];
            }
            return jsonResponse({ ok: true });
          }

          return jsonResponse({ items: serverFavorites });
        }

        if (url.startsWith("/api/library/favorites/") && init?.method === "DELETE") {
          const scope = parseLibraryDeleteUrl(url, "favorites");
          if (scope) {
            const deletedKey = mediaLibraryKey({ id: scope.mediaId, sourceId: scope.sourceId, subscriptionId: scope.subscriptionId });
            serverFavorites = serverFavorites.filter((item) => mediaLibraryKey(item) !== deletedKey);
          }
          return jsonResponse({ ok: true });
        }

        if (url === "/api/library/history") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body ?? "{}")) as { episode?: { id: string; title: string }; item?: MediaItem };
            if (body.item && body.episode) {
              const nextKey = mediaLibraryKey(body.item);
              serverHistory = [
                {
                  ...body.item,
                  episodeId: body.episode.id,
                  episodeTitle: body.episode.title,
                  watchedAt: "2026-06-30T08:00:00.000Z"
                },
                ...serverHistory.filter((item) => mediaLibraryKey(item) !== nextKey)
              ];
            }
            return jsonResponse({ ok: true });
          }

          return jsonResponse({ items: serverHistory });
        }

        if (url.startsWith("/api/library/history/") && init?.method === "DELETE") {
          const scope = parseLibraryDeleteUrl(url, "history");
          if (scope) {
            const deletedKey = mediaLibraryKey({ id: scope.mediaId, sourceId: scope.sourceId, subscriptionId: scope.subscriptionId });
            serverHistory = serverHistory.filter((item) => mediaLibraryKey(item) !== deletedKey);
          }
          return jsonResponse({ ok: true });
        }

        if (url === "/api/progress") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body ?? "{}")) as { progress?: PlaybackProgress };
            if (body.progress) {
              const nextKey = playbackProgressKey(body.progress);
              serverPlaybackProgress = [body.progress, ...serverPlaybackProgress.filter((item) => playbackProgressKey(item) !== nextKey)];
            }
            return jsonResponse({ ok: true });
          }

          return jsonResponse({ items: serverPlaybackProgress });
        }

        if (url === "/api/playback/queue") {
          if (init?.method === "PUT") {
            const body = JSON.parse(String(init.body ?? "{}")) as { queue?: PlaybackQueue };
            if (body.queue) {
              serverPlaybackQueue = body.queue;
            }
            return jsonResponse({ queue: serverPlaybackQueue });
          }

          return jsonResponse({ queue: serverPlaybackQueue });
        }

        if (url === "/api/playback/playlists") {
          if (init?.method === "PUT") {
            const body = JSON.parse(String(init.body ?? "{}")) as { playlists?: PlaybackPlaylistState };
            if (body.playlists) {
              serverPlaybackPlaylists = body.playlists;
              serverPlaybackQueue = activeQueueFromPlaylists(body.playlists);
              return jsonResponse({ playlists: body.playlists });
            }
          }

          return jsonResponse({ playlists: serverPlaybackPlaylists ?? playbackPlaylistsFromQueue(serverPlaybackQueue) });
        }

        if (url === "/api/search/history") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body ?? "{}")) as { keyword?: string; sourceId?: string };
            if (body.keyword && body.sourceId) {
              serverSearchHistory = [
                {
                  keyword: body.keyword,
                  sourceId: body.sourceId,
                  searchedAt: "2026-06-30T09:00:00.000Z"
                },
                ...serverSearchHistory.filter((item) => item.keyword !== body.keyword || item.sourceId !== body.sourceId)
              ];
            }
            return jsonResponse({ ok: true });
          }

          return jsonResponse({ items: serverSearchHistory });
        }

        if (url.startsWith("/api/search/title-suggestions?")) {
          const searchParams = new URL(`http://test.local${url}`).searchParams;
          const inputValue = searchParams.get("input") ?? "";
          const limit = Number(searchParams.get("limit") ?? 9);
          const page = Math.max(1, Number(searchParams.get("page") ?? 1));
          const allCandidates = serverTitleSuggestions[inputValue] ?? [];
          const pageSize = Number.isFinite(limit) && limit > 0 ? limit : 9;
          const pageCount = Math.max(1, Math.ceil(allCandidates.length / pageSize));
          const startIndex = (page - 1) * pageSize;
          return jsonResponse({
            candidates: allCandidates.slice(startIndex, startIndex + pageSize),
            hasNextPage: page < pageCount,
            hasPreviousPage: page > 1,
            page,
            pageCount,
            pageSize,
            total: allCandidates.length
          });
        }

        if (url === "/api/live/groups") {
          return jsonResponse({
            groups: [
              { id: "央视", name: "央视", channelCount: 2 },
              { id: "卫视", name: "卫视", channelCount: 1 }
            ]
          });
        }

        if (url === "/api/live/channels?group=%E5%A4%AE%E8%A7%86") {
          if (useAggregatedLiveChannels) {
            return jsonResponse({
              channels: [
                {
                  id: "live:cctv:1",
                  name: "CCTV1 综合",
                  group: "央视",
                  url: "https://live.example/migu-cctv1.m3u8",
                  sourceName: "咪咕",
                  lines: [
                    {
                      id: "line-migu",
                      name: "CCTV1综合",
                      sourceName: "咪咕",
                      url: "https://live.example/migu-cctv1.m3u8"
                    },
                    {
                      id: "line-migu-backup",
                      name: "CCTV1超清",
                      sourceName: "咪咕",
                      url: "https://live.example/migu-cctv1-backup.m3u8"
                    },
                    {
                      id: "line-omnibox",
                      name: "CCTV-1高清",
                      sourceName: "Omnibox直播",
                      url: "https://live.example/omnibox-cctv1.m3u8"
                    }
                  ]
                }
              ]
            });
          }
          return jsonResponse({
            channels: [
              {
                id: "text:央视:CCTV1综合:0",
                name: "CCTV1综合",
                group: "央视",
                url: "https://live.example/cctv1.m3u8",
                sourceName: "咪咕"
              },
              {
                id: "text:央视:CCTV5体育:1",
                name: "CCTV5体育",
                group: "央视",
                url: "https://live.example/cctv5.m3u8",
                sourceName: "咪咕"
              }
            ]
          });
        }

        if (url === "/api/live/channels?group=%E5%8D%AB%E8%A7%86") {
          if (shouldDelaySatelliteLiveChannels) {
            return new Promise<Response>((resolve) => {
              delayedLiveChannelsResolve = resolve;
            });
          }

          return jsonResponse({
            channels: [
              {
                id: "text:卫视:湖南卫视:2",
                name: "湖南卫视",
                group: "卫视",
                url: "https://live.example/hunan.m3u8",
                sourceName: "咪咕"
              }
            ]
          });
        }

        if (url === "/api/live/stream") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            channel?: { group?: string; id?: string; name?: string; sourceName?: string; url?: string };
            forceTranscode?: boolean;
          };
          liveStreamCounter += 1;
          const streamId = `live-${liveStreamCounter}`;
          return jsonResponse({
            stream: {
              channel: body.channel,
              id: streamId,
              playbackType: body.forceTranscode ? "transcoded" : "hls",
              playlistUrl: `/api/live/streams/${streamId}/index.m3u8`,
              startedAt: "2026-07-02T00:00:00.000Z"
            }
          });
        }

        if (url === "/api/home/shelves") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body ?? "{}")) as Partial<HomeShelfTestItem>;
            const shelf: HomeShelfTestItem = {
              categoryId: body.categoryId ?? "",
              categoryName: body.categoryName ?? "",
              createdAt: "2026-07-01T00:10:00.000Z",
              enabled: body.enabled ?? true,
              id: `shelf-${serverHomeShelves.length + 1}`,
              name: body.name ?? body.categoryName ?? "",
              sortOrder: serverHomeShelves.length,
              sourceId: body.sourceId ?? "",
              updatedAt: "2026-07-01T00:10:00.000Z"
            };
            serverHomeShelves = [...serverHomeShelves, shelf];
            return jsonResponse({ shelf });
          }

          return jsonResponse({ items: serverHomeShelves });
        }

        if (url.startsWith("/api/home/shelves/") && init?.method === "DELETE") {
          const [, shelfId] = url.match(/^\/api\/home\/shelves\/([^/]+)$/) ?? [];
          serverHomeShelves = serverHomeShelves.filter((item) => item.id !== shelfId);
          return jsonResponse({ ok: true });
        }

        if (url.startsWith("/api/home/shelves/") && init?.method === "PUT") {
          const [, shelfId] = url.match(/^\/api\/home\/shelves\/([^/]+)$/) ?? [];
          const body = JSON.parse(String(init.body ?? "{}")) as Partial<HomeShelfTestItem>;
          const currentShelf = serverHomeShelves.find((item) => item.id === shelfId);
          const shelf: HomeShelfTestItem = {
            categoryId: body.categoryId ?? currentShelf?.categoryId ?? "",
            categoryName: body.categoryName ?? currentShelf?.categoryName ?? "",
            createdAt: currentShelf?.createdAt ?? "2026-07-01T00:00:00.000Z",
            enabled: body.enabled ?? currentShelf?.enabled ?? true,
            id: shelfId ?? "",
            name: body.name ?? currentShelf?.name ?? "",
            sortOrder: currentShelf?.sortOrder ?? 0,
            sourceId: body.sourceId ?? currentShelf?.sourceId ?? "",
            updatedAt: "2026-07-01T00:20:00.000Z"
          };
          serverHomeShelves = serverHomeShelves.map((item) => (item.id === shelf.id ? shelf : item));
          return jsonResponse({ shelf });
        }

        if (url.startsWith("/api/home/shelves/") && url.endsWith("/move")) {
          const [, shelfId] = url.match(/^\/api\/home\/shelves\/([^/]+)\/move$/) ?? [];
          const body = JSON.parse(String(init?.body ?? "{}")) as { direction?: string };
          const currentIndex = serverHomeShelves.findIndex((item) => item.id === shelfId);
          const targetIndex = body.direction === "up" ? currentIndex - 1 : currentIndex + 1;
          if (currentIndex >= 0 && targetIndex >= 0 && targetIndex < serverHomeShelves.length) {
            const nextShelves = [...serverHomeShelves];
            const [currentShelf] = nextShelves.splice(currentIndex, 1);
            nextShelves.splice(targetIndex, 0, currentShelf);
            serverHomeShelves = nextShelves.map((item, index) => ({
              ...item,
              sortOrder: index,
              updatedAt: "2026-07-01T00:20:00.000Z"
            }));
          }
          return jsonResponse({ items: serverHomeShelves });
        }

        if (url.startsWith("/api/playback/skip-rules")) {
          if (init?.method === "DELETE") {
            const params = new URL(`http://test.local${url}`).searchParams;
            const titleName = params.get("title");
            const subscriptionId = params.get("subscriptionId");
            const sourceId = params.get("sourceId");
            const mediaId = params.get("mediaId");
            if (titleName) {
              const deletedKey = skipRuleScopeKey({
                titleKey: titleName.trim(),
                subscriptionId: subscriptionId ?? undefined,
                sourceId: sourceId ?? undefined,
                mediaId: mediaId ?? undefined
              });
              serverSkipRules =
                subscriptionId || sourceId || mediaId
                  ? serverSkipRules.filter((rule) => skipRuleScopeKey(rule) !== deletedKey)
                  : serverSkipRules.filter((rule) => rule.titleName !== titleName);
            } else {
              serverSkipRules = [];
            }
            return jsonResponse({ ok: true });
          }

          if (init?.method === "PUT") {
            const body = JSON.parse(String(init.body ?? "{}")) as {
              introSeconds?: number | null;
              mediaId?: string;
              outroSeconds?: number | null;
              sourceId?: string;
              subscriptionId?: string;
              titleName?: string;
            };
            const titleName = body.titleName ?? "";
            const nextRule: PlaybackSkipRule = {
              titleKey: titleName.trim(),
              titleName,
              mediaId: body.mediaId,
              sourceId: body.sourceId,
              subscriptionId: body.subscriptionId,
              introSeconds: typeof body.introSeconds === "number" ? body.introSeconds : undefined,
              outroSeconds: typeof body.outroSeconds === "number" ? body.outroSeconds : undefined,
              updatedAt: "2026-06-30T11:00:00.000Z"
            };
            const nextKey = skipRuleScopeKey(nextRule);
            serverSkipRules = [nextRule, ...serverSkipRules.filter((rule) => skipRuleScopeKey(rule) !== nextKey)];
            return jsonResponse({ rule: nextRule });
          }

          const params = new URL(`http://test.local${url}`).searchParams;
          const titleName = params.get("title");
          const subscriptionId = params.get("subscriptionId");
          const sourceId = params.get("sourceId");
          const mediaId = params.get("mediaId");
          if (titleName) {
            const sameTitleRules = serverSkipRules.filter((rule) => rule.titleName === titleName);
            const rule =
              (subscriptionId && sourceId && mediaId
                ? sameTitleRules.find((item) => item.subscriptionId === subscriptionId && item.sourceId === sourceId && item.mediaId === mediaId)
                : undefined) ??
              (subscriptionId && mediaId
                ? sameTitleRules.find((item) => item.subscriptionId === subscriptionId && !item.sourceId && item.mediaId === mediaId)
                : undefined) ??
              (subscriptionId && sourceId
                ? sameTitleRules.find((item) => item.subscriptionId === subscriptionId && item.sourceId === sourceId && !item.mediaId)
                : undefined) ??
              (subscriptionId ? sameTitleRules.find((item) => item.subscriptionId === subscriptionId && !item.sourceId && !item.mediaId) : undefined) ??
              (sourceId && mediaId
                ? sameTitleRules.find((item) => !item.subscriptionId && item.sourceId === sourceId && item.mediaId === mediaId)
                : undefined) ??
              (mediaId ? sameTitleRules.find((item) => !item.subscriptionId && !item.sourceId && item.mediaId === mediaId) : undefined) ??
              (sourceId ? sameTitleRules.find((item) => !item.subscriptionId && item.sourceId === sourceId && !item.mediaId) : undefined) ??
              sameTitleRules.find((item) => !item.subscriptionId && !item.sourceId && !item.mediaId) ??
              null;
            return jsonResponse({ rule });
          }

          return jsonResponse({ items: serverSkipRules });
        }

        if (url === "/api/sources") {
          if (shouldDelaySources) {
            return new Promise<Response>((resolve) => {
              delayedSourcesResolve = resolve;
            });
          }

          if (shouldReturnNoSources) {
            return jsonResponse({ sources: [] });
          }

          return sourcesResponse();
        }

        {
          const [, preferenceSourceId] = url.match(/^\/api\/sources\/([^/]+)\/preference$/) ?? [];
          if (preferenceSourceId && init?.method === "PUT") {
            const body = JSON.parse(String(init.body ?? "{}")) as {
              enabled?: boolean;
              favorite?: boolean;
              group?: string;
              pinned?: boolean;
            };
            const previous = serverSourcePreferences[preferenceSourceId] ?? {
              enabled: true,
              favorite: false,
              group: "",
              pinned: false,
              resolveFailureCount: 0,
              resolveSuccessCount: 0,
              updatedAt: "2026-07-06T03:00:00.000Z"
            };
            const preference = {
              enabled: typeof body.enabled === "boolean" ? body.enabled : previous.enabled,
              favorite: typeof body.favorite === "boolean" ? body.favorite : previous.favorite,
              group: typeof body.group === "string" ? body.group : previous.group,
              pinned: typeof body.pinned === "boolean" ? body.pinned : previous.pinned,
              resolveFailureCount: previous.resolveFailureCount,
              resolveSuccessCount: previous.resolveSuccessCount,
              updatedAt: "2026-07-06T03:01:00.000Z"
            };
            serverSourcePreferences[preferenceSourceId] = preference;
            return jsonResponse({
              preference: {
                sourceId: preferenceSourceId,
                ...preference
              }
            });
          }
        }

        if (url === "/api/sources/source-a/categories") {
          return jsonResponse({
            categories: [
              { id: "1", sourceId: "source-a", name: "电影" },
              { id: "2", sourceId: "source-a", name: "电视剧" }
            ]
          });
        }

        if (url === "/api/sources/source-b/categories") {
          return jsonResponse({
            categories: [{ id: "9", sourceId: "source-b", name: "备用分类" }]
          });
        }

        if (url === "/api/sources/source-c/categories") {
          return jsonResponse({ categories: [] });
        }

        if (url === "/api/sources/MDrive/categories") {
          return jsonResponse({ categories: [{ id: "peizhi", sourceId: "MDrive", name: "云盘配置" }] });
        }

        if (url === "/api/sources/MDrive/actions?categoryId=peizhi") {
          return jsonResponse({
            items: [{ action: "clear-quark-cookie", id: "2222", sourceId: "MDrive", title: "清除夸父 Cookie", tags: [] }]
          });
        }

        if (url === "/api/sources/MDrive/actions/execute" && init?.method === "POST") {
          return jsonResponse({ result: { message: "夸父 Cookie 已清除" } });
        }

        if (url === "/api/sources/source-c/media?page=2") {
          return jsonResponse({
            items: [{ id: "plain-2", sourceId: "source-c", title: "无分类第二页", tags: [] }]
          });
        }

        if (url.startsWith("/api/sources/source-c/media")) {
          return jsonResponse({
            items: [{ id: "plain-1", sourceId: "source-c", title: "无分类第一页", tags: [] }]
          });
        }

        if (url === "/api/sources/source-a/media?categoryId=2&page=1") {
          return jsonResponse({
            items: [{ id: "series-1", sourceId: "source-a", title: "电视剧片", tags: [] }]
          });
        }

        if (url === "/api/sources/source-a/media?categoryId=1&page=2") {
          return jsonResponse({
            items: [{ id: "movie-2", sourceId: "source-a", title: "第二页影片", tags: [] }]
          });
        }

        if (isMediaDetailRequest(url, "source-a", "movie-1")) {
          return jsonResponse({
            detail: {
              id: "movie-1",
              sourceId: "source-a",
              title: "电影片",
              tags: ["推荐"],
              episodes: shouldReturnMultiLineDetail
                ? [
                    { id: "movie-1:0:0", mediaId: "movie-1", playFrom: "线路一", title: "正片", playUrl: "https://page.example/movie" },
                    { id: "movie-1:0:1", mediaId: "movie-1", playFrom: "线路一", title: "第二集", playUrl: "https://page.example/movie-2" },
                    { id: "movie-1:1:0", mediaId: "movie-1", playFrom: "线路二", title: "正片", playUrl: "https://two.example/movie" },
                    { id: "movie-1:1:1", mediaId: "movie-1", playFrom: "线路二", title: "第二集", playUrl: "https://two.example/movie-2" }
                  ]
                : [
                    { id: "movie-1:0:0", mediaId: "movie-1", title: "正片", playUrl: "https://page.example/movie" },
                    { id: "movie-1:0:1", mediaId: "movie-1", title: "第二集", playUrl: "https://page.example/movie-2" }
                  ]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-b", "search-exact")) {
          return jsonResponse({
            detail: {
              id: "search-exact",
              sourceId: "source-b",
              title: "庆余年",
              tags: ["古装"],
              episodes: [
                { id: "search-exact:0:0", mediaId: "search-exact", title: "第01集", playUrl: "https://page.example/qyn-1" },
                { id: "search-exact:0:1", mediaId: "search-exact", title: "第02集", playUrl: "https://page.example/qyn-2" }
              ]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-a", "server-history")) {
          return jsonResponse({
            detail: {
              id: "server-history",
              sourceId: "source-a",
              title: "云端历史",
              tags: ["历史"],
              episodes: [{ id: "server-history:0:0", mediaId: "server-history", title: "第09集", playUrl: "https://page.example/history" }]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-a", "stale-history")) {
          return jsonResponse({
            detail: {
              id: "stale-history",
              sourceId: "source-a",
              title: "失效历史",
              tags: ["历史"],
              episodes: [{ id: "stale-history:0:0", mediaId: "stale-history", title: "第01集", playUrl: "https://page.example/stale" }]
            }
          });
        }

        const hangingSearchMatch = url.match(/^\/api\/sources\/([^/]+)\/search\?keyword=/);
        if (hangingSearchMatch && hangingSearchSourceIds.has(decodeURIComponent(hangingSearchMatch[1]))) {
          return new Promise<Response>((_resolve, reject) => {
            const rejectAsAborted = () => reject(new DOMException("Aborted", "AbortError"));
            if (init?.signal?.aborted) {
              rejectAsAborted();
            } else {
              init?.signal?.addEventListener("abort", rejectAsAborted, { once: true });
            }
          });
        }

        if (url === "/api/sources/source-a/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4") {
          if (shouldDelaySourceASearch) {
            return new Promise<Response>((resolve, reject) => {
              delayedSourceASearchResolve = resolve;
              init?.signal?.addEventListener(
                "abort",
                () => {
                  reject(new DOMException("Aborted", "AbortError"));
                },
                { once: true }
              );
            });
          }

          return jsonResponse({
            items: [
              { id: "search-1", sourceId: "source-a", title: "庆余年 搜索结果", tags: ["古装"] },
              { id: "search-2", sourceId: "source-a", title: "庆余年 第二结果", tags: ["古装"] }
            ]
          });
        }

        if (url === "/api/sources/source-b/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4") {
          if (shouldFailSourceBSearchOnce) {
            shouldFailSourceBSearchOnce = false;
            return errorResponse(500);
          }

          return jsonResponse({
            items: [{ id: "search-exact", sourceId: "source-b", title: "庆余年", tags: ["古装"] }]
          });
        }

        if (url === "/api/sources/source-c/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4") {
          return jsonResponse({ items: [] });
        }

        if (url === "/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4") {
          return jsonResponse({
            failedSourceCount: 0,
            items: [
              {
                id: "search-exact",
                sourceId: "source-b",
                sourceName: "备用源",
                title: "庆余年",
                tags: ["古装"],
                matchKind: "exact",
                matchScore: 1220
              },
              {
                id: "search-1",
                sourceId: "source-a",
                sourceName: "影视大全",
                title: "庆余年 搜索结果",
                tags: ["古装"],
                matchKind: "prefix",
                matchScore: 830
              },
              {
                id: "search-2",
                sourceId: "source-a",
                sourceName: "影视大全",
                title: "庆余年 第二结果",
                tags: ["古装"],
                matchKind: "prefix",
                matchScore: 800
              }
            ],
            keyword: "庆余年",
            searchedSourceCount: 2,
            sources: [
              {
                count: 1,
                exactCount: 1,
                score: 1220,
                source: { id: "source-b", name: "备用源", type: "tvbox2", enabled: true }
              },
              {
                count: 2,
                exactCount: 0,
                score: 860,
                source: { id: "source-a", name: "影视大全", type: "tvbox2", enabled: true }
              }
            ]
          });
        }

        if (url === "/api/search?keyword=%E6%96%97%E7%BD%97%E5%A4%A7%E9%99%86") {
          return jsonResponse({
            failedSourceCount: 0,
            items: [],
            keyword: "斗罗大陆",
            searchedSourceCount: 3,
            sources: []
          });
        }

        if (url === "/api/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87") {
          return jsonResponse({
            failedSourceCount: 0,
            items: [
              {
                id: "backup-match",
                sourceId: "source-b",
                sourceName: "备用源",
                title: "电影片",
                subtitle: "1080P",
                tags: ["备用"],
                matchKind: "exact",
                matchScore: 1000
              }
            ],
            keyword: "电影片",
            searchedSourceCount: 3,
            sources: [
              {
                count: 1,
                exactCount: 1,
                score: 1220,
                source: { id: "source-b", name: "备用源", type: "tvbox2", enabled: true }
              }
            ]
          });
        }

        if (url === "/api/search?keyword=%E5%A4%B1%E8%B4%A5") {
          return jsonResponse({
            failedSourceCount: 0,
            items: [
              {
                id: "broken-search",
                sourceId: "source-a",
                sourceName: "影视大全",
                title: "失败 搜索结果",
                tags: [],
                matchKind: "prefix",
                matchScore: 840
              }
            ],
            keyword: "失败",
            searchedSourceCount: 3,
            sources: [
              {
                count: 1,
                exactCount: 0,
                score: 840,
                source: { id: "source-a", name: "影视大全", type: "tvbox2", enabled: true }
              }
            ]
          });
        }

        if (url === "/api/sources/source-b/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87") {
          return jsonResponse({
            items: [{ id: "backup-match", sourceId: "source-b", title: "电影片", subtitle: "1080P", tags: ["备用"] }]
          });
        }

        if (url === "/api/sources/source-a/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87") {
          return jsonResponse({ items: [] });
        }

        if (url === "/api/sources/source-c/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87" && shouldHangSourceSwitchSearch) {
          return new Promise<Response>(() => undefined);
        }

        if (url === "/api/sources/source-c/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87") {
          return jsonResponse({ items: [] });
        }

        if (url === "/api/sources/source-a/search?keyword=%E5%A4%B1%E8%B4%A5") {
          return jsonResponse({
            items: [{ id: "broken-search", sourceId: "source-a", title: "失败 搜索结果", tags: [] }]
          });
        }

        if (isMediaDetailRequest(url, "source-b", "backup-match")) {
          return jsonResponse({
            detail: {
              id: "backup-match",
              sourceId: "source-b",
              title: "电影片",
              subtitle: "备用源 1080P",
              tags: ["备用"],
              episodes: [
                { id: "backup-match:0:0", mediaId: "backup-match", title: "备用正片", playUrl: "https://page.example/backup" },
                { id: "backup-match:0:1", mediaId: "backup-match", title: "第二集", playUrl: "https://page.example/backup-2" }
              ]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-a", "search-1")) {
          return jsonResponse({
            detail: {
              id: "search-1",
              sourceId: "source-a",
              title: "庆余年 搜索结果",
              tags: ["古装"],
              episodes: [{ id: "search-1:0:0", mediaId: "search-1", title: "第01集", playUrl: "https://page.example/1" }]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-b", "search-exact")) {
          return jsonResponse({
            detail: {
              id: "search-exact",
              sourceId: "source-b",
              title: "庆余年",
              tags: ["古装"],
              episodes: [{ id: "search-exact:0:0", mediaId: "search-exact", title: "第01集", playUrl: "https://page.example/exact" }]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-a", "search-2")) {
          return jsonResponse({
            detail: {
              id: "search-2",
              sourceId: "source-a",
              title: "庆余年 第二结果",
              tags: ["古装"],
              episodes: [{ id: "search-2:0:0", mediaId: "search-2", title: "第01集", playUrl: "https://page.example/2" }]
            }
          });
        }

        if (isMediaDetailRequest(url, "source-a", "broken-search")) {
          return jsonResponse({ detail: {} });
        }

        if (url.startsWith("/api/player/resolve")) {
          if (shouldDelayPlayerResolve) {
            return new Promise<Response>((resolve) => {
              delayedPlayerResolve = resolve;
            });
          }
          if (shouldFailPlayerResolve) {
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: "源返回空播放地址" })
            } as Response;
          }

          return jsonResponse({
            resolved: { url: "https://stream.example/movie.m3u8" }
          });
        }

        if (url === "/api/player/playback-plan") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { intent?: PlaybackIntent };
          if (!body.intent) {
            return {
              ok: false,
              status: 400,
              json: async () => ({ error: "播放计划请求无效" })
            } as Response;
          }

          return jsonResponse({
            plan: resolvePlaybackExecutionPlan({
              intent: body.intent,
              preferences: serverSettings.playbackPreferences
            }),
            result: { status: "planned" }
          });
        }

        if (url.startsWith("/api/player/browser-stream")) {
          if (init?.method === "DELETE") {
            return jsonResponse({ ok: true });
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            forceTranscode?: boolean;
            url?: string;
          };

          return jsonResponse({
            stream: {
              channel: {
                group: "影视",
                id: "movie:source-a:movie-1:0:0",
                name: "电影片",
                sourceName: "影视大全",
                url: body.url ?? "https://stream.example/movie.m3u8"
              },
              id: "movie-stream",
              playbackType: body.forceTranscode ? "transcoded" : "hls",
              playlistUrl: "/api/live/streams/movie-stream/index.m3u8",
              startedAt: "2026-07-02T00:00:00.000Z"
            }
          });
        }

        if (url === "/api/player/status") {
          if (shouldFailPlayerStatus) {
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: "player status failed" })
            } as Response;
          }

          return jsonResponse({ status: serverPlayerStatus, ipcSocket: "/tmp/baotvbox.sock" });
        }

        if (url === "/api/player/session") {
          return jsonResponse({ session: null, status: serverPlayerStatus });
        }

        if (url === "/api/device/passthrough") {
          return jsonResponse(serverDevicePassthrough);
        }

        if (url === "/api/system/display") {
          if (init?.method === "PUT") {
            serverSystemDisplay = {
              ...serverSystemDisplay,
              settings: JSON.parse(String(init.body ?? "{}")) as typeof serverSystemDisplay.settings
            };
          }

          return jsonResponse(serverSystemDisplay);
        }

        if (url === "/api/system/display/test-audio" && init?.method === "POST") {
          return jsonResponse({
            description: "约 16 秒钢琴测试音",
            message: "测试音播放完成"
          });
        }

        if (url === "/api/system/info") {
          return jsonResponse(serverSystemInfo);
        }

        if (url === "/api/system/logs") {
          return jsonResponse({ items: serverSystemLogs });
        }

        if (url === "/api/system/cache/source-catalog") {
          return jsonResponse({ ok: true });
        }

        if (url === "/api/health") {
          return jsonResponse(serverAppHealth);
        }

        if (url === "/api/player/pause") {
          serverPlayerStatus = { ...serverPlayerStatus, paused: true };
          return jsonResponse({ ok: true });
        }

        if (url === "/api/player/resume") {
          serverPlayerStatus = { ...serverPlayerStatus, paused: false };
          return jsonResponse({ ok: true });
        }

        if (url === "/api/player/seek") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { mode?: string; seconds?: number };
          serverPlayerStatus = {
            ...serverPlayerStatus,
            positionSeconds: body.mode === "absolute" ? (body.seconds ?? 0) : serverPlayerStatus.positionSeconds + (body.seconds ?? 0)
          };
          return jsonResponse({ ok: true });
        }

        if (url === "/api/player/volume") {
          return jsonResponse({ ok: true });
        }

        if (url === "/api/player/stop") {
          serverPlayerStatus = { ...serverPlayerStatus, running: false };
          return jsonResponse({ ok: true });
        }

        if (url === "/api/sources/source-b/media?categoryId=9&page=1") {
          if (shouldFailSourceBMedia) {
            return errorResponse(503);
          }

          if (shouldDelayPreviewMedia) {
            return new Promise<Response>((resolve) => {
              delayedPreviewMediaResolve = resolve;
            });
          }

          return jsonResponse({
            items: [{ id: "backup-1", sourceId: "source-b", title: "备用影片", tags: [] }]
          });
        }

        if (url.startsWith("/api/sources/source-a/media")) {
          return jsonResponse({
            items: serverSourceAMediaItems ?? [{ id: "movie-1", sourceId: "source-a", title: "电影片", tags: [] }]
          });
        }

        if (url.startsWith("/api/sources/source-b/media")) {
          return jsonResponse({
            items: [{ id: "backup-1", sourceId: "source-b", title: "备用影片", tags: [] }]
          });
        }

        return jsonResponse({});
      })
    );
  });

  afterEach(() => {
    window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delayedPreviewMediaResolve = null;
    delayedLiveChannelsResolve = null;
    delayedPlayerResolve = null;
    delayedSourceASearchResolve = null;
    delayedSourcesResolve = null;
    extraMockSources = [];
    hangingSearchSourceIds = new Set<string>();
    serverPlaybackProgress = [];
    serverHomeShelves = [];
    serverSkipRules = [];
    serverSearchHistory = [];
    serverSourcePreferences = {};
    serverSourceAMediaItems = null;
    serverPlayerStatus = {
      durationSeconds: 5400,
      paused: false,
      positionSeconds: 92,
      running: true,
      url: "https://stream.example/movie.m3u8"
    };
    shouldDelayPreviewMedia = false;
    shouldDelaySatelliteLiveChannels = false;
    shouldDelayPlayerResolve = false;
    shouldDelaySourceASearch = false;
    shouldDelaySources = false;
    shouldFailSourceBSearchOnce = false;
    shouldFailSourceBMedia = false;
    shouldFailPlayerResolve = false;
    shouldHangSourceSwitchSearch = false;
    shouldReturnMultiLineDetail = false;
    shouldReturnNoSources = false;
  });

  it("preloads the pinyin input engine before users enter search", async () => {
    render(<App />);

    await waitFor(() => {
      expect(preloadPinyinSearchInputEngineMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("button", { name: "搜索" })).toBeInTheDocument();
  });

  it("keeps source selection out of the home page", async () => {
    serverHistory = [
      {
        id: "server-history",
        sourceId: "source-a",
        title: "上次看到的剧",
        tags: ["历史"],
        episodeId: "server-history:0:0",
        episodeTitle: "第03集",
        watchedAt: "2026-07-03T06:10:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    const homeRegion = screen.getByRole("region", { name: "首页" });
    const homeTiles = Array.from(homeRegion.querySelectorAll(".home-primary-nav > button"));
    expect(homeTiles).toHaveLength(6);
    expect(homeTiles.map((tile) => tile.getAttribute("aria-label"))).toEqual(["搜索", "影视", "直播", "历史", "播放列表", "设置"]);
    expect(screen.getByRole("button", { name: "搜索" })).toHaveAttribute("data-focused", "true");
    const homeSearchTile = screen.getByRole("button", { name: "搜索" });
    expect(within(homeSearchTile).getByText("影视搜索")).toHaveClass("home-search-placeholder");
    expect(homeSearchTile.querySelector(".home-search-icon")).not.toBeNull();
    expect(screen.queryByRole("region", { name: "继续观看" })).not.toBeInTheDocument();
    expect(screen.queryByText("上次看到的剧")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();
    expect(screen.queryByText("客厅首页")).not.toBeInTheDocument();
    expect(screen.queryByText("豆瓣推荐")).not.toBeInTheDocument();
    expect(screen.queryByText("浏览")).not.toBeInTheDocument();
    expect(screen.queryByText("频道")).not.toBeInTheDocument();
    expect(screen.queryByText("找片")).not.toBeInTheDocument();
    expect(screen.queryByText("源")).not.toBeInTheDocument();
    expect(screen.queryByText("测试流")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "搜索" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "历史" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "片库" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "源列表" })).not.toBeInTheDocument();
    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电影片", {}, { timeout: 4000 })).toBeInTheDocument();
  });

  it("renders the fixed movies shelf with source and category rows", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    expect(screen.queryByRole("button", { name: "播放器" })).not.toBeInTheDocument();
    expect(screen.queryByText("继续观看")).not.toBeInTheDocument();

    await screen.findByRole("tab", { name: "影视" });
    const shelfTabs = await screen.findByRole("tablist", { name: "首页分类" });
    expect(within(shelfTabs).getByRole("tab", { name: "影视" })).toHaveAttribute("aria-selected", "true");
    const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
    expect(within(sourceTabs).getByRole("tab", { name: "影视大全" })).toHaveAttribute("aria-selected", "true");
    expect(within(sourceTabs).getByRole("tab", { name: "备用源" })).toHaveAttribute("aria-selected", "false");
    const categoryTabs = await screen.findByRole("tablist", { name: "影视源分类" });
    expect(within(categoryTabs).getByRole("tab", { name: "电影" })).toHaveAttribute("aria-selected", "true");
    expect(within(categoryTabs).getByRole("tab", { name: "电视剧" })).toHaveAttribute("aria-selected", "false");

    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电影片")).toBeInTheDocument();
    expect(screen.queryByText("电视剧片")).not.toBeInTheDocument();
    expect(screen.queryByText("40")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(shelfTabs).getByRole("tab", { name: "影视" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(sourceTabs).getByRole("tab", { name: "影视大全" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(categoryTabs).getByRole("tab", { name: "电影" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(within(categoryTabs).getByRole("tab", { name: "电视剧" })).toHaveAttribute("aria-selected", "true");
    const seriesShelf = await screen.findByRole("region", { name: "影视" });
    expect(within(seriesShelf).getByText("电视剧片")).toBeInTheDocument();
    expect(screen.queryByText("电影片")).not.toBeInTheDocument();
  });

  it("keeps recent search keywords off home and available on the search page", async () => {
    serverSearchHistory = [{ keyword: "庆余年", searchedAt: "2026-07-07T10:00:00.000Z", sourceId: "__all__" }];
    render(<App />);

    await screen.findByRole("region", { name: "首页" });
    expect(screen.queryByRole("region", { name: "最近搜索" })).not.toBeInTheDocument();

    await openSearchFromHome();
    const historyRegion = await screen.findByRole("region", { name: "搜索记录" });
    expect(within(historyRegion).getByRole("button", { name: "庆余年" })).toBeInTheDocument();
  });

  it("switches the home source immediately without keeping stale movie cards", async () => {
    shouldDelayPreviewMedia = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电影片")).toBeInTheDocument();

    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();
    const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
    fireEvent.click(within(sourceTabs).getByRole("tab", { name: "备用源" }));

    await waitFor(() => {
      expect(within(sourceTabs).getByRole("tab", { name: "备用源" })).toHaveAttribute("aria-selected", "true");
    });
    expect(within(movieShelf).queryByText("电影片")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(true);
    });
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toHaveLength(1);

    delayedPreviewMediaResolve?.(
      jsonResponse({
        items: [{ id: "backup-1", sourceId: "source-b", title: "备用影片", tags: [] }]
      })
    );

    expect(await within(movieShelf).findByText("备用影片")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toHaveLength(1);
  });

  it("keeps switched source categories when the first media request fails", async () => {
    shouldFailSourceBMedia = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
    fireEvent.click(within(sourceTabs).getByRole("tab", { name: "备用源" }));

    await waitFor(() => {
      expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(true);
    });
    const categoryTabs = await screen.findByRole("tablist", { name: "影视源分类" });
    await waitFor(() => {
      expect(within(categoryTabs).getByRole("tab", { name: "备用分类" })).toHaveAttribute("aria-selected", "true");
    });
  });

  it("limits the active home shelf when a source returns a large first page", async () => {
    serverSourceAMediaItems = Array.from({ length: 75 }, (_, index) => ({
      id: `movie-${index + 1}`,
      sourceId: "source-a",
      title: `电影片 ${index + 1}`,
      tags: []
    }));
    render(<App />);

    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByRole("button", { name: "电影片 60" })).toBeInTheDocument();
    expect(within(movieShelf).queryByRole("button", { name: "电影片 61" })).not.toBeInTheDocument();
    expect(within(movieShelf).getAllByRole("button", { name: /^电影片/ })).toHaveLength(60);
  });

  it("loads configured home shelf media only after that shelf is selected", async () => {
    serverHomeShelves = [
      {
        id: "shelf-1",
        name: "备用分类",
        sourceId: "source-b",
        categoryId: "9",
        categoryName: "备用分类",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-01T00:01:00.000Z",
        updatedAt: "2026-07-01T00:01:00.000Z"
      }
    ];
    render(<App />);

    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电影片")).toBeInTheDocument();
    const fetchMock = vi.mocked(globalThis.fetch);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(false);

    const shelfTabs = await screen.findByRole("tablist", { name: "首页分类" });
    fireEvent.click(within(shelfTabs).getByRole("tab", { name: "备用分类" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(true);
    });
    const backupShelf = await screen.findByRole("region", { name: "备用分类" });
    expect(await within(backupShelf).findByText("备用影片")).toBeInTheDocument();
  });

  it("does not load configured home shelf media before the selected source is resolved", async () => {
    shouldDelaySources = true;
    serverHomeShelves = [
      {
        id: "shelf-1",
        name: "备用分类",
        sourceId: "source-b",
        categoryId: "9",
        categoryName: "备用分类",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-01T00:01:00.000Z",
        updatedAt: "2026-07-01T00:01:00.000Z"
      }
    ];
    render(<App />);

    const fetchMock = vi.mocked(globalThis.fetch);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/home/shelves")).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(false);

    delayedSourcesResolve?.(sourcesResponse());
    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电影片")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(false);

    const shelfTabs = await screen.findByRole("tablist", { name: "首页分类" });
    fireEvent.click(within(shelfTabs).getByRole("tab", { name: "备用分类" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/sources/source-b/media?categoryId=9&page=1")).toBe(true);
    });
  });

  it("uses the saved movies source category as the home default", async () => {
    serverSettings = {
      ...serverSettings,
      homeCategoryId: "2",
      homeSourceId: "source-a"
    };
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
    expect(within(sourceTabs).getByRole("tab", { name: "影视大全" })).toHaveAttribute("aria-selected", "true");
    const categoryTabs = await screen.findByRole("tablist", { name: "影视源分类" });
    expect(within(categoryTabs).getByRole("tab", { name: "电视剧" })).toHaveAttribute("aria-selected", "true");

    const movieShelf = await screen.findByRole("region", { name: "影视" });
    expect(await within(movieShelf).findByText("电视剧片")).toBeInTheDocument();
    expect(screen.queryByText("电影片")).not.toBeInTheDocument();
  });

  it("keeps the global status topbar hidden on interior pages", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByRole("searchbox", { name: "搜索片名" });
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await screen.findByRole("region", { name: "首页" });

    fireEvent.click(await screen.findByRole("button", { name: "历史" }));
    await screen.findByRole("region", { name: "播放历史" });
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "回首页" }));
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    await screen.findByRole("region", { name: "设置" });
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();
  });

  it("shows a TV page header with location and a home action on interior pages", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    const pageHeader = await screen.findByRole("banner", { name: "页面位置" });
    expect(within(pageHeader).getByRole("heading", { name: "搜索" })).toBeInTheDocument();
    expect(within(pageHeader).queryByText("当前位置")).not.toBeInTheDocument();
    expect(within(pageHeader).queryByText("内容归档")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();

    fireEvent.click(within(pageHeader).getByRole("button", { name: "回首页" }));
    expect(await screen.findByRole("region", { name: "首页" })).toBeInTheDocument();
  });

  it("returns focus to the selected home source category from home cards", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "搜索" })).toHaveAttribute("data-focused", "true");
    });
    const shelfTabs = await screen.findByRole("tablist", { name: "首页分类" });
    const sourceTabs = await screen.findByRole("tablist", { name: "影视内容源" });
    const categoryTabs = await screen.findByRole("tablist", { name: "影视源分类" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(shelfTabs).getByRole("tab", { name: "影视" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(sourceTabs).getByRole("tab", { name: "影视大全" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(within(categoryTabs).getByRole("tab", { name: "电影" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(categoryTabs).getByRole("tab", { name: "电视剧" })).toHaveAttribute("aria-selected", "true");

    await screen.findByRole("button", { name: "电视剧片" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "电视剧片" })).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    await waitFor(() => {
      expect(within(categoryTabs).getByRole("tab", { name: "电视剧" })).toHaveAttribute("data-focused", "true");
    });
    expect(within(categoryTabs).getByRole("tab", { name: "电影" })).not.toHaveAttribute("data-focused", "true");
  });

  it("opens live channels with in-page controls by default", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));

    expect(await screen.findByRole("region", { name: "电视直播" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("data-view", "live");
    expect(within(await screen.findByRole("banner", { name: "页面位置" })).getByRole("heading", { name: "电视直播" })).toBeInTheDocument();
    expect(screen.queryByLabelText("BaoTvBox 状态")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "央视" })).toHaveAttribute("data-focused", "true");
    const channelButton = await screen.findByRole("button", { name: "CCTV1综合" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(channelButton).toHaveAttribute("data-focused", "true");
    const preview = await screen.findByRole("region", { name: "直播预览" });
    const groupPanel = screen.getByRole("navigation", { name: "直播分组" });
    const channelPanel = screen.getByRole("region", { name: "直播频道" });
    expect(groupPanel.parentElement).toHaveClass("live-layout");
    expect(channelPanel.parentElement).toHaveClass("live-layout");
    expect(preview.parentElement).toHaveClass("live-layout");
    expect(screen.queryByText("2 个频道")).not.toBeInTheDocument();
    expect(within(preview).getByRole("heading", { name: "CCTV1综合" })).toBeInTheDocument();
    expect(within(preview).getByText("央视")).toBeInTheDocument();
    expect(within(preview).getAllByText("咪咕")).not.toHaveLength(0);
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/live/play")).toBe(false);
    await waitFor(() => {
      expect(within(preview).getByLabelText("实时预览 CCTV1综合")).toHaveAttribute(
        "data-stream-src",
        expect.stringMatching(/^\/api\/live\/streams\/live-\d+\/index\.m3u8$/)
      );
    });
    const previewStreamCallCount = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url) === "/api/live/stream").length;

    fireEvent.keyDown(window, { key: "Enter" });

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    expect(within(playerRegion).getByLabelText("直播播放 CCTV1综合")).toHaveAttribute("data-playback-type", "hls");
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url) === "/api/live/stream")).toHaveLength(previewStreamCallCount);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/player\/browser-stream\?playlistUrl=/),
        expect.objectContaining({ method: "DELETE" })
      );
    });
    expect(await screen.findByRole("region", { name: "电视直播" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CCTV1综合" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "搜索" })).toBeInTheDocument();
  });

  it("groups candidate URLs by source and lets the remote select one source", async () => {
    useAggregatedLiveChannels = true;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "直播" }));
    const channelButton = await screen.findByRole("button", { name: "CCTV1 综合" });
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(channelButton).toHaveAttribute("data-focused", "true");
    expect(channelButton).toHaveTextContent("2 个来源 · 3 条候选");
    const sourcePanel = await screen.findByRole("region", { name: "直播来源" });
    const firstSource = within(sourcePanel).getByRole("button", { name: /来源 1 咪咕 2 条候选/ });
    const secondSource = within(sourcePanel).getByRole("button", { name: /来源 2 Omnibox直播 1 条候选/ });

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(firstSource).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(secondSource).toHaveAttribute("data-focused", "true");
    expect(secondSource).toHaveAttribute("data-selected", "true");
    await waitFor(() => {
      expect(secondSource).toHaveTextContent("正常");
    });

    fireEvent.keyDown(window, { key: "Enter" });
    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    expect(within(playerRegion).getByLabelText("直播播放 CCTV1 综合")).toBeInTheDocument();
    const liveStreamRequests = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url) === "/api/live/stream");
    const lastRequestBody = JSON.parse(String(liveStreamRequests.at(-1)?.[1]?.body ?? "{}")) as {
      channel?: { sourceName?: string; url?: string };
    };
    expect(lastRequestBody.channel).toMatchObject({
      sourceName: "Omnibox直播",
      url: "https://live.example/omnibox-cctv1.m3u8"
    });
  });

  it("clears stale live preview while another group is loading", async () => {
    shouldDelaySatelliteLiveChannels = true;
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));
    const preview = await screen.findByRole("region", { name: "直播预览" });
    expect(await within(preview).findByRole("heading", { name: "CCTV1综合" })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "卫视" }));

    expect(within(preview).queryByRole("heading", { name: "CCTV1综合" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "CCTV1综合" })).not.toBeInTheDocument();
    expect(within(preview).getByText("暂无频道")).toBeInTheDocument();

    delayedLiveChannelsResolve?.(
      jsonResponse({
        channels: [
          {
            id: "text:卫视:湖南卫视:2",
            name: "湖南卫视",
            group: "卫视",
            url: "https://live.example/hunan.m3u8",
            sourceName: "咪咕"
          }
        ]
      })
    );

    expect(await within(preview).findByRole("heading", { name: "湖南卫视" })).toBeInTheDocument();
  });

  it("moves from a loaded live group into channels without clearing the group", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));
    await screen.findByRole("button", { name: "CCTV1综合" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "央视" })).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "CCTV1综合" })).toHaveAttribute("data-focused", "true");
    });
    expect(screen.getByRole("button", { name: "CCTV5体育" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "直播预览" })).toHaveTextContent("CCTV1综合");
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/live/play")).toBe(false);
  });

  it("previews a clicked live channel before fullscreen playback", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));
    fireEvent.click(await screen.findByRole("button", { name: "CCTV5体育" }));

    const preview = await screen.findByRole("region", { name: "直播预览" });
    expect(within(preview).getByRole("heading", { name: "CCTV5体育" })).toBeInTheDocument();
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/live/play")).toBe(false);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/live/stream",
        expect.objectContaining({
          body: JSON.stringify({
            channel: {
              id: "text:央视:CCTV5体育:1",
              name: "CCTV5体育",
              group: "央视",
              url: "https://live.example/cctv5.m3u8",
              sourceName: "咪咕"
            }
          }),
          method: "POST"
        })
      );
    });
    expect(within(preview).getByLabelText("实时预览 CCTV5体育")).toHaveAttribute(
      "data-stream-src",
      expect.stringMatching(/^\/api\/live\/streams\/live-\d+\/index\.m3u8$/)
    );
    const previewStreamCallCount = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url) === "/api/live/stream").length;

    fireEvent.click(within(preview).getByRole("button", { name: "浏览器播放" }));

    await screen.findByRole("heading", { name: "CCTV5体育" });
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url) === "/api/live/stream")).toHaveLength(previewStreamCallCount);
  });

  it("shows live preview playback errors from the video element", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));
    const preview = await screen.findByRole("region", { name: "直播预览" });
    await waitFor(() => {
      expect(within(preview).getByLabelText("实时预览 CCTV1综合").tagName).toBe("VIDEO");
    });

    fireEvent.error(within(preview).getByLabelText("实时预览 CCTV1综合"));

    expect(within(preview).getByText("mock playback error")).toBeInTheDocument();
  });

  it("reorders configured home shelves from the settings home tab", async () => {
    serverHomeShelves = [
      {
        id: "shelf-1",
        name: "电影",
        sourceId: "source-a",
        categoryId: "1",
        categoryName: "电影",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z"
      },
      {
        id: "shelf-2",
        name: "备用分类",
        sourceId: "source-b",
        categoryId: "9",
        categoryName: "备用分类",
        enabled: true,
        sortOrder: 1,
        createdAt: "2026-07-01T00:01:00.000Z",
        updatedAt: "2026-07-01T00:01:00.000Z"
      }
    ];
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("首页分类");

    const shelfList = await screen.findByRole("region", { name: "首页分类架" });
    fireEvent.click(within(shelfList).getByRole("button", { name: /备用分类/ }));
    fireEvent.click(screen.getByRole("button", { name: "上移" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/home/shelves/shelf-2/move",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ direction: "up" })
        })
      );
    });
    expect(await screen.findByText("首页分类顺序已保存")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(shelfList).getAllByRole("button")[1]).toHaveTextContent("备用分类");
    });
  });

  it("keeps the fixed movies shelf in settings and saves its default source category", async () => {
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("首页分类");

    const shelfList = await screen.findByRole("region", { name: "首页分类架" });
    const moviesShelf = await within(shelfList).findByRole("button", { name: /影视/ });
    expect(moviesShelf).toHaveAttribute("data-selected", "true");
    expect(within(shelfList).getByText("固定")).toBeInTheDocument();
    expect(screen.getByText("影视是首页固定入口，只能设置默认内容源和源分类。")).toBeInTheDocument();
    expect(screen.getByLabelText("首页分类名称")).toHaveValue("影视");
    expect(screen.getByLabelText("首页分类名称")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除分类" })).toBeDisabled();

    fireEvent.change(await screen.findByLabelText("首页源分类"), { target: { value: "2" } });
    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "保存默认展示" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/home-source",
        expect.objectContaining({
          body: JSON.stringify({ categoryId: "2", sourceId: "source-a" }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("影视默认展示已保存")).toBeInTheDocument();

    const sourceInput = await screen.findByRole("combobox", { name: "首页分类源" });
    fireEvent.focus(sourceInput);
    fireEvent.change(sourceInput, { target: { value: "备用" } });
    const filteredListbox = await screen.findByRole("listbox", { name: "首页分类源候选" });
    fireEvent.mouseDown(within(filteredListbox).getByRole("option", { name: "备用源 source-b" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/sources/source-b/categories");
    });
    expect(await screen.findByLabelText("首页源分类")).toHaveValue("9");

    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "保存默认展示" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/home-source",
        expect.objectContaining({
          body: JSON.stringify({ categoryId: "9", sourceId: "source-b" }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("影视默认展示已保存")).toBeInTheDocument();
  });

  it("searches source options when editing a home shelf category", async () => {
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("首页分类");
    await screen.findByRole("region", { name: "首页分类架" });
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    await screen.findByRole("button", { name: "保存分类" });

    const sourceInput = await screen.findByRole("combobox", { name: "首页分类源" });
    expect(sourceInput).toHaveAttribute("aria-controls", "home-shelf-source-options");

    fireEvent.focus(sourceInput);
    const fullListbox = await screen.findByRole("listbox", { name: "首页分类源候选" });
    expect(within(fullListbox).getByRole("option", { name: "影视大全 source-a" })).toBeInTheDocument();
    expect(within(fullListbox).getByRole("option", { name: "备用源 source-b" })).toBeInTheDocument();

    fireEvent.change(sourceInput, { target: { value: "备用" } });
    const filteredListbox = await screen.findByRole("listbox", { name: "首页分类源候选" });
    expect(within(filteredListbox).queryByRole("option", { name: "影视大全 source-a" })).not.toBeInTheDocument();
    fireEvent.mouseDown(within(filteredListbox).getByRole("option", { name: "备用源 source-b" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/sources/source-b/categories");
    });
    expect(sourceInput).toHaveValue("备用源");
    expect(await screen.findByLabelText("首页源分类")).toHaveValue("9");

    fireEvent.click(screen.getByRole("button", { name: "保存分类" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/home/shelves",
        expect.objectContaining({
          body: JSON.stringify({
            categoryId: "9",
            categoryName: "备用分类",
            enabled: true,
            name: "备用分类",
            sourceId: "source-b"
          }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("首页分类已保存")).toBeInTheDocument();
  });

  it("creates a new home shelf without updating the selected shelf", async () => {
    serverHomeShelves = [
      {
        id: "shelf-1",
        name: "电影",
        sourceId: "source-a",
        categoryId: "1",
        categoryName: "电影",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z"
      }
    ];
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("首页分类");
    const shelfList = await screen.findByRole("region", { name: "首页分类架" });
    fireEvent.click(within(shelfList).getByRole("button", { name: /电影 电影/ }));
    await screen.findByText("修改分类");

    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    fireEvent.change(await screen.findByLabelText("首页源分类"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "保存分类" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/home/shelves",
        expect.objectContaining({
          body: JSON.stringify({
            categoryId: "2",
            categoryName: "电视剧",
            enabled: true,
            name: "电视剧",
            sourceId: "source-a"
          }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("首页分类已保存")).toBeInTheDocument();
    expect(vi.mocked(globalThis.fetch).mock.calls).not.toContainEqual(["/api/home/shelves/shelf-1", expect.objectContaining({ method: "PUT" })]);
  });

  it("opens settings on the subscription tab and manages sources from the content-source tab", async () => {
    extraMockSources = Array.from({ length: 105 }, (_, index) => ({
      id: `bulk-source-${index + 1}`,
      name: index === 103 ? "儿歌动画源" : `批量源 ${index + 1}`,
      type: "tvbox2",
      enabled: true,
      qualityScore: index === 103 ? 82 : undefined
    }));
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await screen.findByRole("region", { name: "设置" });
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["订阅", "内容源", "播放", "诊断", "关于"]);
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("region", { name: "关于" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "内容源管理" })).not.toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "订阅地址" })).toBeInTheDocument();

    await selectSettingsPrimaryTab("内容源");
    const sourcePanel = await screen.findByRole("region", { name: "内容源管理" });
    expect(within(sourcePanel).getByText("共 108 个源")).toBeInTheDocument();
    fireEvent.change(within(sourcePanel).getByRole("searchbox", { name: "搜索源" }), {
      target: { value: "儿歌" }
    });
    expect(within(sourcePanel).getByText("儿歌动画源")).toBeInTheDocument();
    const sourceGroup = within(sourcePanel).getByRole("group", { name: "默认订阅 TVBox2 1 个源" });
    const sourceRow = within(sourcePanel).getByRole("article", { name: "源 儿歌动画源" });
    expect(within(sourceGroup).getByText("默认订阅")).toBeInTheDocument();
    expect(within(sourceGroup).getByText("TVBox2")).toBeInTheDocument();
    expect(within(sourceRow).queryByText("默认订阅")).not.toBeInTheDocument();
    expect(within(sourceRow).queryByText("TVBox2")).not.toBeInTheDocument();
    expect(within(sourceRow).getByText("质量 82")).toBeInTheDocument();
    expect(within(sourcePanel).queryByText("影视大全")).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(sourcePanel).getByRole("button", { name: "置顶 儿歌动画源" }));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(within(sourcePanel).getByRole("button", { name: "设为常用 儿歌动画源" }));
      await Promise.resolve();
    });
    fireEvent.change(within(sourcePanel).getByRole("textbox", { name: "儿歌动画源 分组" }), {
      target: { value: "儿童" }
    });
    await act(async () => {
      fireEvent.blur(within(sourcePanel).getByRole("textbox", { name: "儿歌动画源 分组" }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/sources/bulk-source-104/preference",
        expect.objectContaining({
          method: "PUT"
        })
      );
    });

    await selectSettingsPrimaryTab("关于");
    const aboutPanel = screen.getByRole("region", { name: "关于" });
    expect(within(aboutPanel).getAllByText("BaoTvBox")).toHaveLength(2);
    expect(within(aboutPanel).getByText(APP_VERSION)).toBeInTheDocument();
    expect(within(aboutPanel).getByText("linux/amd64")).toBeInTheDocument();
    expect(within(aboutPanel).getByText("/data")).toBeInTheDocument();
    expect(within(aboutPanel).getByText("飞牛 FPK")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "首页分类架" })).not.toBeInTheDocument();
  });

  it("keeps the subscription tab focused at the top when switching back from content sources", async () => {
    await renderHydratedApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await screen.findByRole("region", { name: "内容源管理" });

    await selectSettingsPrimaryTab("订阅");

    const subscriptionTab = screen.getByRole("tab", { name: "订阅" });
    const singleSubscriptionType = await screen.findByRole("radio", { name: "单仓" });
    expect(subscriptionTab).toHaveAttribute("aria-selected", "true");
    expect(subscriptionTab).toHaveAttribute("data-focused", "true");
    expect(subscriptionTab).toHaveAttribute("tabindex", "0");
    expect(singleSubscriptionType).not.toHaveAttribute("data-focused", "true");
    expect(singleSubscriptionType).toHaveAttribute("tabindex", "-1");
  });

  it("saves the opt-in update prompt and checks Gitee Release from the about page", async () => {
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("关于");

    const updatePanel = screen.getByRole("region", { name: "版本更新" });
    const toggle = within(updatePanel).getByRole("switch", { name: "自动检查更新提示" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/update",
        expect.objectContaining({ method: "PUT", body: JSON.stringify({ checkForUpdates: true }) })
      );
    });
    await waitFor(() => {
      expect(toggle).toHaveAttribute("aria-checked", "true");
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/releases/latest");
    });
    expect(await within(updatePanel).findByText("发现新版本 0.2.84")).toBeInTheDocument();
    expect(within(updatePanel).getByRole("button", { name: "下载 FPK" })).toBeInTheDocument();

    fireEvent.click(within(updatePanel).getByRole("button", { name: "立即检查更新" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/releases/latest?refresh=1");
    });
  });

  it("reaches update controls from the about tab with remote keys", async () => {
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("关于");
    const updatePanel = screen.getByRole("region", { name: "版本更新" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(updatePanel).getByRole("switch", { name: "自动检查更新提示" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(updatePanel).getByRole("button", { name: "立即检查更新" })).toHaveAttribute("data-focused", "true");
  });

  it("reaches every content-source control row with remote direction keys", async () => {
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    const sourcePanel = await screen.findByRole("region", { name: "内容源管理" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(screen.getByLabelText("状态筛选")).getByRole("button", { name: "全部" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(screen.getByLabelText("状态筛选")).getByRole("button", { name: "启用" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("combobox", { name: "订阅筛选" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("combobox", { name: "用途筛选" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("combobox", { name: "协议筛选" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("button", { name: "重置内容源筛选" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("searchbox", { name: "搜索源" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(sourcePanel).getByRole("button", { name: "停用订阅 默认订阅" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    const expander = within(sourcePanel).getByRole("button", { name: "展开订阅 默认订阅" });
    expect(expander).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(within(sourcePanel).getByRole("button", { name: "收起订阅 默认订阅" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(sourcePanel).getByRole("button", { name: "置顶 影视大全" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourcePanel).getByRole("textbox", { name: "影视大全 分组" })).toHaveAttribute("data-focused", "true");
  });

  it("separates content-source and diagnostics settings into secondary tabs", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "内容源" }));

    const sourceSecondaryTabs = await screen.findByRole("tablist", { name: "内容源设置分类" });
    expect(within(sourceSecondaryTabs).getByRole("tab", { name: "内容源" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("region", { name: "内容源管理" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "首页分类架" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "界面设置" })).not.toBeInTheDocument();

    fireEvent.click(within(sourceSecondaryTabs).getByRole("tab", { name: "源工具" }));
    expect(await screen.findByRole("region", { name: "源工具" })).toBeInTheDocument();
    expect(screen.getByText(/没有已启用的工具源/)).toBeInTheDocument();

    fireEvent.click(within(sourceSecondaryTabs).getByRole("tab", { name: "首页分类" }));
    expect(await screen.findByRole("region", { name: "首页分类架" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "内容源管理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "界面设置" })).not.toBeInTheDocument();

    fireEvent.click(within(sourceSecondaryTabs).getByRole("tab", { name: "界面" }));
    expect(await screen.findByRole("region", { name: "界面设置" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "内容源管理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "首页分类架" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "诊断" }));
    const diagnosticsSecondaryTabs = await screen.findByRole("tablist", { name: "诊断设置分类" });
    expect(within(diagnosticsSecondaryTabs).getByRole("tab", { name: "诊断" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("region", { name: "诊断" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "手机遥控" })).not.toBeInTheDocument();

    // 诊断次级分类只剩“诊断”；手机遥控 section 已随遥控链路退役。
    expect(within(diagnosticsSecondaryTabs).getAllByRole("tab")).toHaveLength(1);
  });

  it("executes TVBox source tools with remote two-step confirmation", async () => {
    extraMockSources = [
      {
        contentKind: "utility",
        enabled: true,
        id: "MDrive",
        name: "🗂我的云盘┃我配置",
        runtime: "android-spider",
        type: "tvbox2"
      }
    ];
    await renderHydratedApp();
    expect(screen.queryByRole("tab", { name: "🗂我的云盘┃我配置" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("源工具");
    const toolsPanel = await screen.findByRole("region", { name: "源工具" });
    const action = await within(toolsPanel).findByRole("button", { name: "执行 清除夸父 Cookie" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(toolsPanel).getByRole("combobox", { name: "工具源" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(action).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(within(toolsPanel).getByRole("button", { name: "确认执行 清除夸父 Cookie" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Enter" });

    expect(await within(toolsPanel).findByText("夸父 Cookie 已清除")).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/sources/MDrive/actions/execute",
      expect.objectContaining({ body: JSON.stringify({ action: "clear-quark-cookie" }), method: "POST" })
    );
  });

  it("shows and copies diagnostics from the settings diagnostics tab", async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    });
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "诊断" }));

    const diagnosticsPanel = await screen.findByRole("region", { name: "诊断" });
    // 设备直通 ok=true 后面板标题、服务状态和设备直通小节都会出现“正常”，用 dd 选择器锁定服务状态值。
    expect(within(diagnosticsPanel).getByText("正常", { selector: "dd" })).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("播放中")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("/tmp/baotvbox.sock")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("1:32")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("0 正常 / 0 异常 / 3 总数")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("0 正常 / 0 异常 / 最近 未同步")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("linux/amd64")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("/dev/snd")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("web-only")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("最近日志")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("GET /api/sources?token=[redacted] 500")).toBeInTheDocument();
    expect(within(diagnosticsPanel).queryByText("secret-token")).not.toBeInTheDocument();
    const diagnosticsTabs = await screen.findByRole("tablist", { name: "诊断设置分类" });
    expect(within(diagnosticsTabs).getByRole("tab", { name: "诊断" })).toHaveAttribute("data-focused", "true");
    const copyButton = within(diagnosticsPanel).getByRole("button", { name: "复制诊断信息" });

    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining("设备架构: linux/amd64"));
    });
    const copiedText = writeText.mock.calls[0]?.[0] ?? "";
    expect(copiedText).toContain("BaoTvBox 诊断信息");
    expect(copiedText).toContain(`应用版本: ${APP_VERSION}`);
    expect(copiedText).toContain("硬件模式: web-only");
    expect(copiedText).toContain("runtimeFile: /data/runtime-settings.env");
    expect(copiedText).toContain("mpvAudioDevice: auto");
    expect(copiedText).toContain("mpvAudioDriver: alsa");
    expect(await within(diagnosticsPanel).findByText("诊断信息已复制")).toBeInTheDocument();

    fireEvent.click(within(diagnosticsPanel).getByRole("button", { name: "清理缓存" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/system/cache/source-catalog", { method: "DELETE" });
    });
    expect(await within(diagnosticsPanel).findByText("缓存已清理")).toBeInTheDocument();

    fireEvent.click(within(diagnosticsPanel).getByRole("button", { name: "刷新日志" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/system/logs");
    });
    expect(await within(diagnosticsPanel).findByText("日志已刷新")).toBeInTheDocument();
  });

  it("keeps diagnostics usable when player runtime loading fails", async () => {
    shouldFailPlayerStatus = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "诊断" }));

    const diagnosticsPanel = await screen.findByRole("region", { name: "诊断" });
    expect(await within(diagnosticsPanel).findByText("linux/amd64")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("/dev/snd")).toBeInTheDocument();
    expect(within(diagnosticsPanel).getByText("web-only")).toBeInTheDocument();
    expect(screen.queryByText("播放设置加载失败")).not.toBeInTheDocument();
  });

  it("copies diagnostics from the diagnostics tab through remote-style navigation", async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    });
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await screen.findByRole("textbox", { name: "订阅地址" });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    const primaryTabs = await screen.findByRole("tablist", { name: "设置分类" });
    expect(within(primaryTabs).getByRole("tab", { name: "订阅" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(primaryTabs).getByRole("tab", { name: "诊断" })).toHaveAttribute("aria-selected", "true");
    expect(within(primaryTabs).getByRole("tab", { name: "诊断" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    const diagnosticsTabs = await screen.findByRole("tablist", { name: "诊断设置分类" });
    expect(within(diagnosticsTabs).getByRole("tab", { name: "诊断" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    const diagnosticsPanel = await screen.findByRole("region", { name: "诊断" });
    const copyButton = within(diagnosticsPanel).getByRole("button", { name: "复制诊断信息" });
    expect(copyButton).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter", repeat: true });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining("设备架构: linux/amd64"));
    });
  });

  it("updates TV UI preferences in settings and applies them immediately", async () => {
    window.history.replaceState(null, "", "/?surface=console");
    await renderHydratedApp();
    const shell = document.querySelector(".tv-shell");
    expect(shell).toHaveAttribute("data-ui-scale", "standard");
    expect(shell).toHaveAttribute("data-max-columns", "auto");
    expect(shell).toHaveAttribute("data-cover-fit", "cover");

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("界面");
    const uiPanel = await screen.findByRole("region", { name: "界面设置" });

    const fontSizeControls = within(uiPanel).getByRole("group", { name: "字体大小" });
    expect(within(fontSizeControls).getByText("150%"));
    fireEvent.click(within(fontSizeControls).getByRole("button", { name: "增大字体" }));
    fireEvent.click(within(fontSizeControls).getByRole("button", { name: "增大字体" }));
    fireEvent.click(within(fontSizeControls).getByRole("button", { name: "增大字体" }));
    fireEvent.click(within(fontSizeControls).getByRole("button", { name: "增大字体" }));
    expect(within(fontSizeControls).getByText("190%"));

    const scaleChoices = within(uiPanel).getByRole("radiogroup", { name: "按钮与间距" });
    expect(within(scaleChoices).getByRole("radio", { name: "标准" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(scaleChoices).getByRole("radio", { name: "宽松" }));
    fireEvent.click(within(uiPanel).getByRole("radio", { name: "最多 7 列" }));
    fireEvent.click(within(uiPanel).getByRole("radio", { name: "大海报" }));
    fireEvent.click(within(uiPanel).getByRole("radio", { name: "完整显示" }));
    fireEvent.click(within(uiPanel).getByRole("radio", { name: "控制层大" }));
    expect(within(scaleChoices).getByRole("radio", { name: "宽松" })).toHaveAttribute("aria-checked", "true");

    expect(shell).toHaveAttribute("data-ui-scale", "comfortable");
    expect(shell).toHaveAttribute("data-max-columns", "7");
    expect(shell).toHaveAttribute("data-cover-fit", "contain");
    expect(shell).toHaveAttribute("data-font-scale", "190");
    expect(shell).toHaveStyle({ "--tv-font-scale": "1.9" });
    expect(shell).toHaveStyle({ "--tv-home-shelf-tab-font-size-wide": "34px" });
    expect(shell).toHaveStyle({ "--tv-home-source-tab-font-size-wide": "30px" });
    expect(shell).toHaveStyle({ "--tv-home-shelf-tab-min-height-wide": "76px" });

    for (let index = 0; index < 11; index += 1) {
      fireEvent.click(within(fontSizeControls).getByRole("button", { name: "增大字体" }));
    }
    expect(within(fontSizeControls).getByText("300%"));
    expect(within(fontSizeControls).getByRole("button", { name: "增大字体" })).toHaveAttribute("aria-disabled", "true");
    expect(shell).toHaveStyle({ "--tv-tile-min-height": "91px" });
    expect(shell).toHaveStyle({ "--tv-control-scale": "1.1", "--tv-font-control-scale": "3.3000000000000003", "--tv-gap-scale": "1.08" });

    fireEvent.click(within(scaleChoices).getByRole("radio", { name: "大控件" }));
    expect(shell).toHaveStyle({ "--tv-control-scale": "1.2", "--tv-gap-scale": "1.14" });
    expect(shell).toHaveStyle({ "--tv-nav-row-height-wide": "135px" });

    fireEvent.click(within(scaleChoices).getByRole("radio", { name: "紧凑" }));
    expect(shell).toHaveStyle({ "--tv-control-scale": "0.94", "--tv-gap-scale": "0.94" });
    expect(shell).toHaveStyle({ "--tv-nav-row-height-wide": "106px" });

    fireEvent.click(within(scaleChoices).getByRole("radio", { name: "宽松" }));
    for (let index = 0; index < 11; index += 1) {
      fireEvent.click(within(fontSizeControls).getByRole("button", { name: "减小字体" }));
    }
    expect(within(fontSizeControls).getByText("190%"));

    fireEvent.click(within(uiPanel).getByRole("button", { name: "保存界面设置" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/ui",
        expect.objectContaining({
          body: JSON.stringify({
            coverFit: "contain",
            fontScalePercent: {
              console: 190,
              display: 150
            },
            maxColumns: "7",
            playerControlSize: "large",
            posterSize: "large",
            uiScale: "comfortable"
          }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("界面设置已保存")).toBeInTheDocument();
  });

  it("keeps font controls reachable when navigating the interface settings with a remote", async () => {
    window.history.replaceState(null, "", "/?surface=display");
    await renderHydratedApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await selectSettingsPrimaryTab("内容源");
    await selectSourceSettingsSection("界面");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    const uiPanel = await screen.findByRole("region", { name: "界面设置" });
    const fontControls = within(uiPanel).getByRole("group", { name: "字体大小" });
    expect(within(fontControls).getByRole("button", { name: "减小字体" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(fontControls).getByRole("button", { name: "增大字体" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(within(fontControls).getByText("160%"));

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(uiPanel).getByRole("radio", { name: "宽松" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(within(fontControls).getByRole("button", { name: "增大字体" })).toHaveAttribute("data-focused", "true");
    expect(document.querySelector(".tv-shell")).toHaveAttribute("data-font-scale", "160");

    fireEvent.click(within(fontControls).getByRole("button", { name: "恢复默认字体" }));
    expect(within(fontControls).getByText("150%"));
    expect(document.querySelector(".tv-shell")).toHaveAttribute("data-font-scale", "150");
  });

  it("updates playback preferences for live, video, music and audiobook", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "播放" }));

    const playbackPanel = await screen.findByRole("region", { name: "播放设置" });
    const policyPanel = within(playbackPanel).getByRole("region", { name: "播放方式" });
    expect(within(policyPanel).getByText("浏览器播放")).toBeInTheDocument();
    expect(within(policyPanel).getByRole("group", { name: "控制台播放方式" })).toBeInTheDocument();
    expect(within(policyPanel).getByText("纯 API 网关，视频解码在客户端完成")).toBeInTheDocument();
    const liveModes = within(policyPanel).getByRole("radiogroup", { name: "直播播放方式" });
    expect(within(liveModes).getByRole("radio", { name: "直播 自动" })).toHaveAttribute("aria-checked", "false");
    expect(within(liveModes).getByRole("radio", { name: "直播 页面播放" })).toHaveAttribute("aria-checked", "true");
    expect(within(policyPanel).getByRole("radio", { name: "音乐 页面播放" })).toHaveAttribute("aria-checked", "true");
    expect(within(policyPanel).getByRole("radio", { name: "听书 页面播放" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(within(policyPanel).getByRole("radio", { name: "直播 自动" }));
    fireEvent.click(within(policyPanel).getByRole("radio", { name: "影视 自动" }));
    fireEvent.click(within(policyPanel).getByRole("button", { name: "页面失败自动转码 开" }));
    fireEvent.click(within(policyPanel).getByRole("button", { name: "保存播放方式" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/playback",
        expect.objectContaining({
          body: JSON.stringify({
            ...DEFAULT_PLAYBACK_PREFERENCES,
            console: {
              ...DEFAULT_PLAYBACK_PREFERENCES.console,
              live: "auto",
              video: "auto"
            },
            transcodeOnBrowserFailure: false
          }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("播放方式已保存")).toBeInTheDocument();
  });

  it("navigates playback preferences with remote arrows and saves the focused action", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "播放" }));

    const playbackPanel = await screen.findByRole("region", { name: "播放设置" });
    const policyPanel = within(playbackPanel).getByRole("region", { name: "播放方式" });
    // 进入播放设置时焦点停在“直播”当前选中值；默认偏好是全内容页面播放。
    const liveBrowser = within(policyPanel).getByRole("radio", { name: "直播 页面播放" });
    expect(liveBrowser).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    const liveAuto = within(policyPanel).getByRole("radio", { name: "直播 自动" });
    expect(liveAuto).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(liveAuto).toHaveAttribute("aria-checked", "true");
    expect(liveBrowser).toHaveAttribute("aria-checked", "false");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(policyPanel).getByRole("radio", { name: "影视 自动" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(liveAuto).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(policyPanel).getByRole("radio", { name: "听书 自动" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(policyPanel).getByRole("button", { name: "页面失败自动转码 开" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(policyPanel).getByRole("button", { name: "保存播放方式" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/playback",
        expect.objectContaining({
          body: JSON.stringify({
            ...DEFAULT_PLAYBACK_PREFERENCES,
            console: {
              ...DEFAULT_PLAYBACK_PREFERENCES.console,
              live: "auto"
            }
          }),
          method: "PUT"
        })
      );
    });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(playbackPanel).getByRole("button", { name: "保存音频设置" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(within(playbackPanel).getByRole("button", { name: "播放测试音" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/system/display/test-audio",
        expect.objectContaining({
          body: JSON.stringify({
            mpvAudioDevice: "auto",
            mpvAudioDriver: "alsa"
          }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("测试音播放完成")).toBeInTheDocument();
  });

  it("keeps subscription settings in a separate settings tab", async () => {
    const subscriptionUrl = "http://omnibox.local/api/subscription/test-subscription/tvbox2?token=test-token";
    serverSettings = {
      homeCategoryId: "",
      homeSourceId: "",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptionType: "tvbox2",
      subscriptionUrl,
      updatePreferences: { checkForUpdates: false },
      tvUiPreferences: DEFAULT_TV_UI_PREFERENCES
    };
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    fireEvent.click(await screen.findByRole("tab", { name: "订阅" }));
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("data-focused", "true");
    expect(screen.getByRole("radio", { name: "单仓" })).toHaveAttribute("data-focused", "false");
    expect(screen.getByRole("radio", { name: "单仓" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("TVBox / TVBox2 JSON 点播配置，可同时读取配置内直播")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "订阅地址" })).toHaveValue(subscriptionUrl);
    expect(screen.queryByRole("region", { name: "可滚动源列表" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("源信息")).not.toBeInTheDocument();

    await selectSettingsPrimaryTab("内容源");
    const settingsTabs = await screen.findByRole("tablist", { name: "设置分类" });
    expect(within(settingsTabs).getByRole("tab", { name: "内容源" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("region", { name: "内容源管理" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "首页分类架" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "订阅地址" })).not.toBeInTheDocument();
  });

  it("opens settings at the page top with the primary tab focused", async () => {
    document.documentElement.scrollTop = 480;
    document.body.scrollTop = 480;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect(await screen.findByRole("tab", { name: "订阅" })).toHaveAttribute("data-focused", "true");
    expect(screen.getByRole("radio", { name: "单仓" })).toHaveAttribute("data-focused", "false");
    expect(document.documentElement.scrollTop).toBe(0);
    expect(document.body.scrollTop).toBe(0);
  });

  it("does not scroll the settings page when a subscription test updates asynchronously", async () => {
    const scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const testButton = await screen.findByRole("button", { name: "测试连接 默认订阅" });

    // 打开设置时的首次聚焦允许滚动；这里只验证异步测试状态本身不会重新触发定位。
    scrollIntoView.mockClear();
    fireEvent.click(testButton);
    expect(await screen.findByText("测试成功 · 2 个源")).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("manages playback skip rules from the playback settings tab", async () => {
    serverSkipRules = [
      {
        titleKey: "电影片",
        titleName: "电影片",
        introSeconds: 113,
        outroSeconds: 2520,
        updatedAt: "2026-06-30T11:00:00.000Z"
      },
      {
        titleKey: "电视剧片",
        titleName: "电视剧片",
        introSeconds: 90,
        outroSeconds: 2400,
        updatedAt: "2026-06-30T12:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "播放" }));

    const playbackPanel = await screen.findByRole("region", { name: "播放设置" });
    expect(within(playbackPanel).queryByLabelText("设备直通检测")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByText("显卡直通")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByText("未找到 /dev/dri")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByText("音频直通")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByLabelText("检测到的显示输出")).not.toBeInTheDocument();
    expect(within(playbackPanel).getByText("片头片尾按片子保存")).toBeInTheDocument();
    expect(within(playbackPanel).getByText("播放时在控制条记录当前片子的片头和片尾，下次播放同一片子会自动读取。")).toBeInTheDocument();
    expect(within(playbackPanel).queryByText("暂无片头片尾规则")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByText("电影片")).not.toBeInTheDocument();
    expect(within(playbackPanel).queryByRole("button", { name: "清空规则" })).not.toBeInTheDocument();
  });

  it("shows the server subscription URL when local storage is empty", async () => {
    await renderHydratedApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "订阅" }));

    expect(screen.getByRole("textbox", { name: "订阅地址" })).toHaveValue(DEFAULT_TEST_SUBSCRIPTION_URL);
    expect(screen.getByText("1 个订阅")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "订阅 默认订阅" })).toBeInTheDocument();
    expect(screen.getByText("TVBox2")).toBeInTheDocument();
    expect(screen.getByText("3 个源")).toBeInTheDocument();
    expect(screen.getByText("http://omnibox.local/api/subscription/test-subscription/tvbox2?token=tes…")).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_TEST_SUBSCRIPTION_URL)).not.toBeInTheDocument();
  });

  it("saves a TVBox subscription URL through the settings API and reloads sources", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "订阅" }));

    const subscriptionUrl = "http://omnibox.local/api/subscription/test-subscription/tvbox?token=test-token";
    fireEvent.change(await screen.findByRole("textbox", { name: "订阅地址" }), {
      target: { value: subscriptionUrl }
    });
    fireEvent.click(screen.getByRole("button", { name: "保存默认配置" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/subscriptions",
        expect.objectContaining({
          body: expect.stringContaining(`"url":"${subscriptionUrl}"`),
          method: "PUT"
        })
      );
    });
    const savedDefaultRequest = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url, init]) => String(url) === "/api/settings/subscriptions" && String((init as RequestInit | undefined)?.method) === "PUT");
    expect(JSON.parse(String(savedDefaultRequest?.[1]?.body)).subscriptions[0]).toMatchObject({
      healthStatus: "healthy",
      url: subscriptionUrl
    });
    expect(screen.getByText("单仓已保存")).toBeInTheDocument();
  });

  it("keeps the readable user-entered URL after adding an internationalized single subscription", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("tab", { name: "订阅" }));

    const readableUrl = "http://www.饭太硬.net/tv";
    const input = await screen.findByRole("textbox", { name: "订阅地址" });
    fireEvent.change(input, { target: { value: readableUrl } });
    fireEvent.click(screen.getByRole("button", { name: "添加单仓" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/subscriptions",
        expect.objectContaining({
          body: expect.stringContaining(`"url":"${readableUrl}"`),
          method: "PUT"
        })
      );
    });
    const addedSingleRequest = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url, init]) => String(url) === "/api/settings/subscriptions" && String((init as RequestInit | undefined)?.method) === "PUT");
    expect(JSON.parse(String(addedSingleRequest?.[1]?.body)).subscriptions.at(-1)).toMatchObject({
      healthStatus: "healthy",
      url: readableUrl
    });
    expect(input).toHaveValue(readableUrl);
    expect(await screen.findByText(readableUrl)).toBeInTheDocument();
    expect(screen.queryByText(/xn--sss604efuw\.net/)).not.toBeInTheDocument();
  });

  it("adds and automatically expands a warehouse subscription", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("radio", { name: "多仓" }));

    const warehouseUrl = "https://cdn.example/tvboxmuti.json";
    fireEvent.change(screen.getByRole("textbox", { name: "订阅地址" }), {
      target: { value: warehouseUrl }
    });
    fireEvent.click(screen.getByRole("button", { name: "添加多仓" }));

    await waitFor(() => {
      const saveCall = vi
        .mocked(globalThis.fetch)
        .mock.calls.find(([url, init]) => String(url) === "/api/settings/subscriptions" && String((init as RequestInit | undefined)?.method) === "PUT");
      expect(saveCall?.[1]?.body).toEqual(expect.stringContaining('"kind":"warehouse"'));
      expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => /^\/api\/settings\/subscriptions\/[^/]+\/sync$/.test(String(url)))).toBe(true);
    });
    expect(await screen.findByText("多仓已添加并展开 2 个子仓")).toBeInTheDocument();
  });

  it("can reach and save subscription settings by remote navigation when no source is loaded", async () => {
    shouldReturnNoSources = true;
    render(<App />);

    await screen.findByRole("button", { name: "设置" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await screen.findByRole("region", { name: "设置" });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("data-focused", "true");

    const subscriptionUrl = "http://omnibox.local/api/subscription/recovered/tvbox2?token=recovered-token";
    fireEvent.change(await screen.findByRole("textbox", { name: "订阅地址" }), {
      target: { value: subscriptionUrl }
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByRole("radio", { name: "单仓" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "保存默认配置" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/subscriptions",
        expect.objectContaining({
          body: expect.stringContaining(`"url":"${subscriptionUrl}"`),
          method: "PUT"
        })
      );
    });
  });

  it("saves the subscription URL with remote navigation", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    await screen.findByRole("textbox", { name: "订阅地址" });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "订阅" })).toHaveAttribute("data-focused", "true");

    const subscriptionUrl = "http://omnibox.local/api/subscription/test-subscription/tvbox2?token=remote-token";
    fireEvent.change(await screen.findByRole("textbox", { name: "订阅地址" }), {
      target: { value: subscriptionUrl }
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByRole("radio", { name: "单仓" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "保存默认配置" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/subscriptions",
        expect.objectContaining({
          body: expect.stringContaining(`"url":"${subscriptionUrl}"`),
          method: "PUT"
        })
      );
    });
  });

  it("loads favorites on home and keeps watch history on the history page", async () => {
    serverFavorites = [{ id: "server-fav", sourceId: "source-a", title: "云端收藏", tags: ["收藏"] }];
    serverHistory = [
      {
        id: "server-history",
        sourceId: "source-a",
        title: "云端历史",
        tags: ["历史"],
        episodeId: "server-history:0:0",
        episodeTitle: "第09集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ];

    render(<App />);

    expect(await screen.findByText("我的收藏")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "云端收藏" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "继续观看" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "云端历史" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "历史" }));
    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    expect(within(historyRegion).getByRole("article", { name: "历史卡片 云端历史" })).toBeInTheDocument();
  });

  it("opens playback history from home and deletes selected entries", async () => {
    serverHistory = [
      {
        id: "server-history",
        sourceId: "source-a",
        title: "云端历史",
        tags: ["历史"],
        episodeId: "server-history:0:0",
        episodeTitle: "第09集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      },
      {
        id: "second-history",
        sourceId: "source-a",
        title: "另一历史",
        tags: ["历史"],
        episodeId: "second-history:0:0",
        episodeTitle: "第02集",
        watchedAt: "2026-06-30T07:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "历史" });
    fireEvent.click(screen.getByRole("button", { name: "历史" }));

    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    expect(within(historyRegion).queryByText("播放历史")).not.toBeInTheDocument();
    expect(within(historyRegion).getByRole("article", { name: "历史卡片 云端历史" })).toBeInTheDocument();
    expect(within(historyRegion).queryByRole("checkbox", { name: "选择 云端历史" })).not.toBeInTheDocument();
    fireEvent.click(within(historyRegion).getByRole("button", { name: "选择" }));
    fireEvent.click(within(historyRegion).getByRole("checkbox", { name: "选择 云端历史" }));
    fireEvent.click(within(historyRegion).getByRole("checkbox", { name: "选择 另一历史" }));
    fireEvent.click(within(historyRegion).getByRole("button", { name: "删除选中" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/library/history/source-a/server-history?subscriptionId=default", { method: "DELETE" });
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/library/history/source-a/second-history?subscriptionId=default", { method: "DELETE" });
    });
    expect(within(historyRegion).queryByText("云端历史")).not.toBeInTheDocument();
    expect(within(historyRegion).queryByText("另一历史")).not.toBeInTheDocument();
  });

  it("resumes playback from a playback history entry", async () => {
    serverHistory = [
      {
        id: "server-history",
        sourceId: "source-a",
        title: "云端历史",
        tags: ["历史"],
        episodeId: "server-history:0:0",
        episodeTitle: "第09集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ];
    serverPlaybackProgress = [
      {
        mediaId: "server-history",
        episodeId: "server-history:0:0",
        positionSeconds: 420,
        durationSeconds: 3600,
        updatedAt: "2026-06-30T08:10:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "历史" });
    fireEvent.click(screen.getByRole("button", { name: "历史" }));

    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    fireEvent.click(within(historyRegion).getByRole("button", { name: "继续播放 云端历史" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(mediaDetailUrl("source-a", "server-history", "default"));
    });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/player/browser-stream",
        expect.objectContaining({
          body: expect.stringContaining('"id":"server-history:0:0"'),
          method: "POST"
        })
      );
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    expect(playerRegion).toBeInTheDocument();
    const video = (await screen.findByLabelText("影视播放 云端历史")) as HTMLVideoElement;
    expect(video).toHaveAttribute("data-start-position", "420");
    const progress = within(playerRegion).getByLabelText("播放进度");
    expect(progress).toHaveTextContent("0:00");
    expect(within(progress).queryByText("7:00")).not.toBeInTheDocument();
    expect(countProgressSaves()).toBe(0);
    expect(serverPlaybackProgress[0]).toMatchObject({
      mediaId: "server-history",
      episodeId: "server-history:0:0",
      positionSeconds: 420,
      durationSeconds: 3600
    });

    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 426;
    fireEvent.timeUpdate(video);
    await waitFor(() => {
      expect(progress).toHaveTextContent("0:06");
    });
    expect(progress).toHaveTextContent("53:00");
    await waitFor(() => {
      expect(serverPlaybackProgress[0]).toMatchObject({
        mediaId: "server-history",
        episodeId: "server-history:0:0",
        positionSeconds: 426,
        durationSeconds: 3600
      });
    });

    const progressSlider = within(progress).getByRole("slider", { name: "拖动播放进度" });
    fireEvent.change(progressSlider, { target: { value: "120" } });
    fireEvent.mouseUp(progressSlider);
    expect(video.currentTime).toBe(540);
  });

  it("adds selected detail episodes to the playback queue and opens the playlist view", async () => {
    render(<App />);

    await openFirstHomeMediaDetail();
    const detailRegion = await screen.findByRole("region", { name: "影片详情" });
    fireEvent.click(within(detailRegion).getByRole("button", { name: "选择剧集" }));
    fireEvent.click(within(detailRegion).getByRole("checkbox", { name: "选择 正片" }));
    fireEvent.click(within(detailRegion).getByRole("button", { name: "加入播放列表" }));

    await waitFor(() => {
      expect(serverPlaybackQueue.items).toHaveLength(1);
    });
    expect(serverPlaybackQueue.items[0]).toMatchObject({
      mediaId: "movie-1",
      episodeId: "movie-1:0:0",
      title: "电影片",
      episodeTitle: "正片",
      playUrl: "https://page.example/movie"
    });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/playback/playlists",
      expect.objectContaining({
        method: "PUT",
        body: expect.stringMatching(/"playlists"[\s\S]*"episodeTitle":"正片"/)
      })
    );

    fireEvent.click(within(detailRegion).getByRole("button", { name: "查看播放列表" }));
    const queueRegion = await screen.findByRole("region", { name: "播放列表" });
    expect(within(queueRegion).getByText("电影片")).toBeInTheDocument();
    expect(within(queueRegion).getByText("正片")).toBeInTheDocument();
  });

  it("asks for a target playlist when adding selected detail episodes to multiple playlists", async () => {
    const updatedAt = "2026-07-04T12:00:00.000Z";
    serverPlaybackPlaylists = {
      currentPlaylistId: "default",
      playlists: [
        {
          currentIndex: 0,
          items: [],
          mode: "sequence",
          updatedAt,
          createdAt: updatedAt,
          id: "default",
          name: "默认播放列表"
        },
        {
          currentIndex: 0,
          items: [],
          mode: "sequence",
          updatedAt,
          createdAt: updatedAt,
          id: "playlist-kids",
          name: "儿童片单"
        }
      ],
      updatedAt
    };

    render(<App />);

    await openFirstHomeMediaDetail();
    const detailRegion = await screen.findByRole("region", { name: "影片详情" });
    fireEvent.click(within(detailRegion).getByRole("button", { name: "选择剧集" }));
    fireEvent.click(within(detailRegion).getByRole("checkbox", { name: "选择 正片" }));
    fireEvent.click(within(detailRegion).getByRole("button", { name: "加入播放列表" }));

    const picker = await screen.findByRole("dialog", { name: "选择播放列表" });
    expect(within(picker).getByRole("button", { name: "加入到 默认播放列表" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(serverPlaybackPlaylists?.currentPlaylistId).toBe("playlist-kids");
    });
    const defaultPlaylist = serverPlaybackPlaylists?.playlists.find((playlist) => playlist.id === "default");
    const targetPlaylist = serverPlaybackPlaylists?.playlists.find((playlist) => playlist.id === "playlist-kids");
    expect(defaultPlaylist?.items).toHaveLength(0);
    expect(targetPlaylist?.items).toHaveLength(1);
    expect(targetPlaylist?.items[0]).toMatchObject({
      mediaId: "movie-1",
      episodeId: "movie-1:0:0",
      title: "电影片",
      episodeTitle: "正片"
    });
    expect(screen.queryByRole("dialog", { name: "选择播放列表" })).not.toBeInTheDocument();
  });

  it("opens the playlist title keyboard only after remote confirm on the title field", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "播放列表" }));
    const queueRegion = await screen.findByRole("region", { name: "播放列表" });
    const titleTrigger = within(queueRegion).getByRole("button", { name: "播放列表名称 默认播放列表" });

    await waitFor(() => {
      expect(titleTrigger).toHaveFocus();
    });
    expect(within(queueRegion).queryByRole("textbox", { name: "播放列表名称" })).not.toBeInTheDocument();
    expect(within(queueRegion).queryByRole("region", { name: "播放列表键盘" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Enter" });

    const titleInput = await within(queueRegion).findByRole("textbox", { name: "播放列表名称" });
    expect(titleInput).toHaveFocus();
    const keyboard = within(queueRegion).getByRole("region", { name: "播放列表键盘" });
    expect(within(keyboard).getByRole("button", { name: "Q" })).toBeInTheDocument();
    expect(within(keyboard).getByRole("button", { name: "1" })).toBeInTheDocument();
    expect(within(keyboard).getByRole("button", { name: "回车" })).toBeInTheDocument();

    fireEvent.click(within(keyboard).getByRole("button", { name: "Q" }));
    await waitFor(() => {
      expect(titleInput).toHaveValue("默认播放列表Q");
    });
  });

  it("loops from the last playback queue item back to the first item", async () => {
    serverPlaybackQueue = {
      currentIndex: 1,
      mode: "loop",
      updatedAt: "2026-07-04T12:10:00.000Z",
      items: [
        {
          addedAt: "2026-07-04T12:00:00.000Z",
          episodeId: "kids-song:0:0",
          episodeTitle: "第01集",
          id: "source-a:kids-song:kids-song:0:0",
          mediaId: "kids-song",
          playUrl: "https://page.example/kids-1",
          sourceId: "source-a",
          sourceName: "影视大全",
          title: "儿歌"
        },
        {
          addedAt: "2026-07-04T12:00:00.000Z",
          episodeId: "kids-song:0:1",
          episodeTitle: "第02集",
          id: "source-a:kids-song:kids-song:0:1",
          mediaId: "kids-song",
          playUrl: "https://page.example/kids-2",
          sourceId: "source-a",
          sourceName: "影视大全",
          title: "儿歌"
        }
      ]
    };
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "播放列表" }));
    const queueRegion = await screen.findByRole("region", { name: "播放列表" });
    fireEvent.click(within(queueRegion).getByRole("button", { name: "播放 儿歌 第02集" }));

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    expect(within(playerRegion).getAllByText("第02集").length).toBeGreaterThan(0);
    fireEvent.ended(await screen.findByLabelText("影视播放 儿歌"));

    await waitFor(() => {
      expect(serverPlaybackQueue.currentIndex).toBe(0);
    });
    expect(screen.getAllByText("第01集").length).toBeGreaterThan(0);
  });

  it("resumes playback from history with remote confirm", async () => {
    serverHistory = [
      {
        id: "server-history",
        sourceId: "source-a",
        title: "云端历史",
        tags: ["历史"],
        episodeId: "server-history:0:0",
        episodeTitle: "第09集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "历史" });
    fireEvent.click(screen.getByRole("button", { name: "历史" }));

    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    const resumeButton = within(historyRegion).getByRole("button", { name: "继续播放 云端历史" });
    await waitFor(() => {
      expect(resumeButton).toHaveFocus();
    });
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/player/browser-stream",
        expect.objectContaining({
          body: expect.stringContaining('"id":"server-history:0:0"'),
          method: "POST"
        })
      );
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    expect(await screen.findByRole("region", { name: "播放控制" })).toBeInTheDocument();
  });

  it("shows a visible message when the history episode is no longer available", async () => {
    serverHistory = [
      {
        id: "stale-history",
        sourceId: "source-a",
        title: "失效历史",
        tags: ["历史"],
        episodeId: "stale-history:0:8",
        episodeTitle: "第09集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "历史" });
    fireEvent.click(screen.getByRole("button", { name: "历史" }));

    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    fireEvent.click(within(historyRegion).getByRole("button", { name: "继续播放 失效历史" }));

    expect(await within(historyRegion).findByText("历史集数已失效")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放控制" })).not.toBeInTheDocument();
  });

  it("opens search from the home tile with a TV keyboard layout and opens a result detail", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = (await screen.findByRole("searchbox", { name: "搜索片名" })) as HTMLInputElement;
    expect(screen.getByRole("region", { name: "搜索键盘" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "热门搜索" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "搜索结果" })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    expect(screen.getByRole("button", { name: "返回搜索" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "搜索片名" })).not.toBeInTheDocument();
    await within(resultsPanel).findByText("庆余年 搜索结果");
    await waitFor(() => {
      expect(within(resultsPanel).getByText("庆余年").closest("button")).toHaveAttribute("data-focused", "true");
    });
    const firstResultButton = within(resultsPanel).getByText("庆余年").closest("button");
    expect(firstResultButton).not.toBeNull();
    const sourceBadge = within(firstResultButton as HTMLButtonElement).getByText("备用源");
    expect(sourceBadge).toHaveClass("source-badge");
    expect(sourceBadge.parentElement).toHaveClass("poster-frame");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(within(await screen.findByRole("region", { name: "影片详情" })).getByRole("heading", { name: "庆余年 第二结果" })).toBeInTheDocument();
    expect(screen.getByText("第01集")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    const returnedResultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    await within(returnedResultsPanel).findByText("庆余年 第二结果");
    expect(within(returnedResultsPanel).getByText("庆余年 第二结果").closest("button")).toHaveAttribute("data-focused", "true");

    fireEvent.click(screen.getByRole("button", { name: "返回搜索" }));
    expect(await screen.findByRole("searchbox", { name: "搜索片名" })).toHaveValue("庆余年");
    expect(screen.queryByRole("region", { name: "搜索结果" })).not.toBeInTheDocument();
  });

  it("keeps no-result search result navigation on the visible back command", async () => {
    shouldReturnNoSources = true;
    serverSearchHistory = [
      {
        keyword: "历史记录",
        sourceId: "source-a",
        searchedAt: "2026-06-30T09:00:00.000Z"
      }
    ];
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "斗罗大陆" } });
    fireEvent.keyDown(window, { key: "Enter" });

    await screen.findByText("暂无可用搜索源");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "返回搜索" })).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(screen.getByRole("button", { name: "返回搜索" })).toHaveAttribute("data-focused", "true");
    expect(screen.queryByRole("button", { name: "历史记录" })).not.toBeInTheDocument();
  });

  it("does not keep a clicked screen keyboard key visually focused", async () => {
    render(<App />);

    await openSearchFromHome();
    const input = (await screen.findByRole("searchbox", { name: "搜索片名" })) as HTMLInputElement;
    fireEvent.click(input);

    const keyboard = await screen.findByRole("region", { name: "搜索键盘" });
    const qKey = within(keyboard).getByRole("button", { name: "Q" });
    const mKey = within(keyboard).getByRole("button", { name: "M" });
    fireEvent.click(mKey);

    await waitFor(() => {
      expect(input).toHaveValue("M");
    });
    expect(mKey).toHaveAttribute("data-focused", "false");
    expect(qKey).toHaveAttribute("data-focused", "false");
  });

  it("searches a hot keyword with remote navigation when there is no history", async () => {
    render(<App />);

    await openSearchFromHome();

    const hotRegion = await screen.findByRole("region", { name: "热门搜索" });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(within(hotRegion).getByRole("button", { name: "斗罗大陆" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expectFetchCalledWithUrl("/api/sources/source-a/search?keyword=%E6%96%97%E7%BD%97%E5%A4%A7%E9%99%86&quick=true");
    });
  });

  it("searches the current source before pinned and favorite sources", async () => {
    serverSettings = {
      ...serverSettings,
      homeSourceId: "source-c"
    };
    serverSourcePreferences = {
      "source-b": {
        enabled: true,
        favorite: true,
        group: "常用",
        pinned: true,
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T03:00:00.000Z"
      }
    };
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      const searchedSources = vi
        .mocked(globalThis.fetch)
        .mock.calls.map(([url]) => String(url))
        .filter((url) => url.includes("/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4"))
        .map((url) => url.match(/\/api\/sources\/([^/]+)\//)?.[1])
        .filter(Boolean);
      expect(searchedSources.slice(0, 3)).toEqual(["source-c", "source-b", "source-a"]);
    });
  });

  it("shows aggregate search sources as a horizontal filter strip and filters the ranked movie grid", async () => {
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.click(within(screen.getByRole("region", { name: "搜索输入" })).getByRole("button", { name: "搜索" }));

    const sourceRegion = await screen.findByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByRole("button", { name: "全部 3" })).toHaveAttribute("data-selected", "true");
    expect(Array.from(sourceRegion.querySelectorAll(".search-source-name")).map((item) => item.textContent)).toEqual([
      "全部",
      "备用源",
      "影视大全",
      "无分类源"
    ]);

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    expect(Array.from(resultsPanel.querySelectorAll(".media-card")).map((button) => button.textContent)).toEqual([
      expect.stringContaining("庆余年"),
      expect.stringContaining("庆余年 第二结果"),
      expect.stringContaining("庆余年 搜索结果")
    ]);

    fireEvent.click(within(sourceRegion).getByRole("button", { name: "影视大全 2" }));
    expect(within(resultsPanel).queryByText("庆余年")).not.toBeInTheDocument();
    expect(within(resultsPanel).getByText("庆余年 搜索结果")).toBeInTheDocument();
    expect(within(resultsPanel).getByText("庆余年 第二结果")).toBeInTheDocument();
  });

  it("hides failed search source details while keeping healthy search results", async () => {
    shouldFailSourceBSearchOnce = true;
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const sourceRegion = await screen.findByRole("region", { name: "搜索源" });
    expect(await within(sourceRegion).findByText("3 个源 · 1 失败")).toBeInTheDocument();
    expect(within(sourceRegion).queryByText("备用源")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "搜索失败源" })).not.toBeInTheDocument();
    expect(screen.queryByText("request failed")).not.toBeInTheDocument();
    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    expect(await within(resultsPanel).findByText("庆余年 搜索结果")).toBeInTheDocument();
  });

  it("moves a failed source behind healthy sources on the next search", async () => {
    shouldFailSourceBSearchOnce = true;
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(await within(screen.getByRole("region", { name: "搜索源" })).findByText("3 个源 · 1 失败")).toBeInTheDocument();
    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "返回搜索" }));
    fireEvent.click(within(await screen.findByRole("region", { name: "搜索输入" })).getByRole("button", { name: "搜索" }));

    await waitFor(() => {
      const searchedSources = vi
        .mocked(globalThis.fetch)
        .mock.calls.map(([url]) => String(url))
        .filter((url) => url.includes("/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4"))
        .map((url) => url.match(/\/api\/sources\/([^/]+)\//)?.[1])
        .filter(Boolean);
      expect(searchedSources.slice(0, 3)).toEqual(["source-a", "source-c", "source-b"]);
    });
  });

  it("moves between search results and the horizontal source filter strip with remote keys", async () => {
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    await within(resultsPanel).findByText("庆余年 搜索结果");
    await waitFor(() => {
      expect(within(resultsPanel).getByText("庆余年").closest("button")).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    const sourceRegion = await screen.findByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByRole("button", { name: "全部 3" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(sourceRegion).getByRole("button", { name: "备用源 1" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(resultsPanel).getByText("庆余年").closest("button")).toHaveAttribute("data-focused", "true");
  });

  it("shows fast per-source search results before slow sources finish", async () => {
    shouldDelaySourceASearch = true;
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    await within(resultsPanel).findByText("庆余年");
    const sourceRegion = await screen.findByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByText("已返回 2 / 共 3")).toBeInTheDocument();
    expect(within(resultsPanel).queryByText("庆余年 搜索结果")).not.toBeInTheDocument();
    expectFetchNotCalledWithUrl("/api/search?keyword=%E5%BA%86%E4%BD%99%E5%B9%B4");

    delayedSourceASearchResolve?.(
      jsonResponse({
        items: [
          { id: "search-1", sourceId: "source-a", title: "庆余年 搜索结果", tags: ["古装"] },
          { id: "search-2", sourceId: "source-a", title: "庆余年 第二结果", tags: ["古装"] }
        ]
      })
    );

    expect(await within(resultsPanel).findByText("庆余年 搜索结果")).toBeInTheDocument();
  });

  it("keeps progressive search running beyond twelve seconds and times out hanging sources individually", async () => {
    extraMockSources = [
      { enabled: true, id: "slow-extra-a", name: "慢源甲", type: "tvbox2" },
      { enabled: true, id: "slow-extra-b", name: "慢源乙", type: "tvbox2" }
    ];
    hangingSearchSourceIds = new Set(["source-a", "source-b", "source-c", "slow-extra-a", "slow-extra-b"]);
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });

    const sourceRegion = screen.getByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByText("已返回 0 / 共 5")).toBeInTheDocument();
    expect(screen.getByText("正在搜索")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_001);
    });

    expect(within(sourceRegion).getByText("5 个源 · 5 失败")).toBeInTheDocument();
    expect(screen.getByText("搜索完成")).toBeInTheDocument();
    expect(screen.queryByText("正在搜索")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "搜索失败源" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "搜索结果" })).getByText("0 条")).toBeInTheDocument();
  });

  it("does not backfill slow source results after clearing search", async () => {
    shouldDelaySourceASearch = true;
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    await within(resultsPanel).findByText("庆余年");

    fireEvent.click(screen.getByRole("button", { name: "返回搜索" }));
    const returnedInput = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.click(within(screen.getByRole("region", { name: "搜索输入" })).getByRole("button", { name: "清空" }));
    expect(returnedInput).toHaveValue("");
    expect(within(resultsPanel).queryByText("庆余年")).not.toBeInTheDocument();

    delayedSourceASearchResolve?.(
      jsonResponse({
        items: [{ id: "search-1", sourceId: "source-a", title: "庆余年 搜索结果", tags: ["古装"] }]
      })
    );

    await waitFor(() => {
      expect(within(resultsPanel).queryByText("庆余年 搜索结果")).not.toBeInTheDocument();
    });
  });

  it("reaches search commands with remote navigation and clears typed text", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    const inputRegion = screen.getByRole("region", { name: "搜索输入" });
    expect(within(inputRegion).getByRole("button", { name: "搜索" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(inputRegion).getByRole("button", { name: "清空" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });

    expect(input).toHaveValue("");
  });

  it("types numbers and letters through the unified TV search keyboard with remote keys", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(keyboardRegion).getByRole("button", { name: "1" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(keyboardRegion).getByRole("button", { name: "2" })).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => {
      expect(input).toHaveValue("2");
    });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => {
      expect(input).toHaveValue("2A");
    });
  });

  it("moves through the pinyin full alphabet TV keyboard by visual rows with remote keys", async () => {
    render(<App />);

    await openSearchFromHome();

    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    const hotRegion = await screen.findByRole("region", { name: "热门搜索" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(keyboardRegion).getByRole("button", { name: "1" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(keyboardRegion).getByRole("button", { name: "Q" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(within(keyboardRegion).getByRole("button", { name: "A" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(keyboardRegion).getByRole("button", { name: "S" })).toHaveAttribute("data-focused", "true");

    for (let index = 0; index < 3; index += 1) {
      fireEvent.keyDown(window, { key: "ArrowDown" });
    }

    expect(within(hotRegion).getByRole("button", { name: "斗罗大陆" })).toHaveAttribute("data-focused", "true");
  });

  it("sends TV search keyboard letters through the search input key event path for pinyin candidates", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = (await screen.findByRole("searchbox", { name: "搜索片名" })) as HTMLInputElement;
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });

    const keyEvents: Array<{ code: string; key: string; target: EventTarget | null; type: string }> = [];
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "a" && event.target === input) {
        event.preventDefault();
      }
      keyEvents.push({ code: event.code, key: event.key, target: event.target, type: event.type });
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      keyEvents.push({ code: event.code, key: event.key, target: event.target, type: event.type });
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("keyup", handleKeyUp);

    try {
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        expect(keyEvents).toContainEqual({ code: "KeyA", key: "a", target: input, type: "keydown" });
      });
      expect(keyEvents).not.toContainEqual({ code: "KeyA", key: "a", target: input, type: "keyup" });
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("keyup", handleKeyUp);
    }
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");

    keyEvents.length = 0;
    const handleImeControlKeyDown = (event: KeyboardEvent) => {
      if ((event.key === " " || event.key === "Backspace") && event.target === input) {
        event.preventDefault();
      }
      keyEvents.push({ code: event.code, key: event.key, target: event.target, type: event.type });
    };
    const handleImeControlKeyUp = (event: KeyboardEvent) => {
      keyEvents.push({ code: event.code, key: event.key, target: event.target, type: event.type });
    };
    document.addEventListener("keydown", handleImeControlKeyDown);
    document.addEventListener("keyup", handleImeControlKeyUp);

    try {
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "空格" }));

      await waitFor(() => {
        expect(keyEvents).toContainEqual({ code: "Space", key: " ", target: input, type: "keydown" });
      });
      expect(keyEvents).not.toContainEqual({ code: "Space", key: " ", target: input, type: "keyup" });

      keyEvents.length = 0;
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "退格" }));

      await waitFor(() => {
        expect(keyEvents).toContainEqual({ code: "Backspace", key: "Backspace", target: input, type: "keydown" });
      });
      expect(keyEvents).not.toContainEqual({ code: "Backspace", key: "Backspace", target: input, type: "keyup" });
    } finally {
      document.removeEventListener("keydown", handleImeControlKeyDown);
      document.removeEventListener("keyup", handleImeControlKeyUp);
    }
    expect(input).toHaveValue("");
  });

  it("notifies text selection before the first TV keyboard key reaches pinyin IME", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const eventOrder: string[] = [];
    const handleSelectionChange = () => {
      eventOrder.push("selectionchange");
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "a" && event.target === input) {
        event.preventDefault();
        eventOrder.push("keydown:a");
      }
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("keydown", handleKeyDown);

    try {
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        expect(eventOrder).toEqual(["selectionchange", "keydown:a"]);
      });
    } finally {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("keydown", handleKeyDown);
    }
  });

  it("focuses the input before sending the first TV keyboard key to pinyin IME", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keydownEvents: Array<{ code: string; key: string }> = [];
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target === input) {
        keydownEvents.push({ code: event.code, key: event.key });
      }
    };
    document.addEventListener("keydown", handleKeyDown);

    try {
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        expect(keydownEvents).toContainEqual({ code: "KeyA", key: "a" });
      });
      expect(input).toHaveFocus();
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
    }
  });

  it("does not duplicate the first TV keyboard key when pinyin IME updates the input without canceling keydown", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = (await screen.findByRole("searchbox", { name: "搜索片名" })) as HTMLInputElement;
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "b" || event.target !== input) {
        return;
      }

      fireEvent.change(input, { target: { value: `${input.value}b` } });
    };
    document.addEventListener("keydown", handleKeyDown);

    try {
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "B" }));

      await waitFor(() => {
        expect(input).toHaveValue("b");
      });
      expect(input).not.toHaveValue("bb");
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
    }
  });

  it("does not send one TV keyboard key to pinyin IME as two input-producing events", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = (await screen.findByRole("searchbox", { name: "搜索片名" })) as HTMLInputElement;
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    const appendImeInput = (event: KeyboardEvent) => {
      if (event.key !== "b" || event.target !== input) {
        return;
      }

      fireEvent.change(input, { target: { value: `${input.value}b` } });
    };
    document.addEventListener("keydown", appendImeInput);
    document.addEventListener("keyup", appendImeInput);

    try {
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "B" }));

      await waitFor(() => {
        expect(input).toHaveValue("b");
      });
      expect(input).not.toHaveValue("bb");
    } finally {
      document.removeEventListener("keydown", appendImeInput);
      document.removeEventListener("keyup", appendImeInput);
    }
  });

  it("does not duplicate the first TV keyboard key when pinyin IME updates the input asynchronously", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = screen.getByRole("searchbox", { name: "搜索片名" }) as HTMLInputElement;
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "b" || event.target !== input) {
        return;
      }

      window.setTimeout(() => {
        fireEvent.change(input, { target: { value: `${input.value}b` } });
      }, 20);
    };
    document.addEventListener("keydown", handleKeyDown);

    try {
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "B" }));
      await act(async () => {
        await new Promise((resolve) => {
          window.setTimeout(resolve, 260);
        });
      });

      expect(input).toHaveValue("b");
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
    }
  });

  it("keeps continuous TV keyboard pinyin input in the same pinyin IME composition session", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });

    const keydownEvents: Array<{ code: string; key: string }> = [];
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.key === "a" || event.key === "s") && event.target === input) {
        event.preventDefault();
      }
      if (event.target === input) {
        keydownEvents.push({ code: event.code, key: event.key });
      }
    };
    const handleSelectionChange = vi.fn();
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("selectionchange", handleSelectionChange);

    try {
      fireEvent.keyDown(window, { key: "Enter" });
      await waitFor(() => {
        expect(keydownEvents).toContainEqual({ code: "KeyA", key: "a" });
      });
      const selectionChangeCountAfterFirstKey = handleSelectionChange.mock.calls.length;

      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(within(keyboardRegion).getByRole("button", { name: "S" })).toHaveAttribute("data-focused", "true");
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        expect(keydownEvents).toEqual([
          { code: "KeyA", key: "a" },
          { code: "KeyS", key: "s" }
        ]);
      });
      expect(handleSelectionChange.mock.calls.length).toBe(selectionChangeCountAfterFirstKey);
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("selectionchange", handleSelectionChange);
    }

    expect(input).toHaveValue("");
  });

  it("shows omnibox title suggestions while pinyin screen keyboard input is still composing in pinyin IME", async () => {
    serverTitleSuggestions.qyn = [
      {
        input: "qyn",
        matchedBy: "initials",
        source: "OmniBox片名",
        text: "庆余年",
        weight: 100000
      }
    ];
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const imeKeys: string[] = [];
    const handleImeKeyDown = (event: KeyboardEvent) => {
      if (["q", "y", "n"].includes(event.key) && event.target === input) {
        event.preventDefault();
        imeKeys.push(event.key);
      }
    };
    document.addEventListener("keydown", handleImeKeyDown);

    try {
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "Q" }));
      await waitFor(() => {
        expect(imeKeys).toEqual(["q"]);
      });
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "Y" }));
      await waitFor(() => {
        expect(imeKeys).toEqual(["q", "y"]);
      });
      fireEvent.click(within(keyboardRegion).getByRole("button", { name: "N" }));
      await waitFor(() => {
        expect(imeKeys).toEqual(["q", "y", "n"]);
      });

      const titleSuggestionRegion = await screen.findByRole("region", { name: "片名建议" });
      expect(within(titleSuggestionRegion).getByRole("button", { name: "庆余年 OmniBox片名" })).toBeInTheDocument();
      expect(input).toHaveValue("");

      fireEvent.keyDown(window, { key: "ArrowDown" });
      expect(within(titleSuggestionRegion).getByRole("button", { name: "庆余年 OmniBox片名" })).toHaveAttribute("data-focused", "true");
    } finally {
      document.removeEventListener("keydown", handleImeKeyDown);
    }
  });

  it("renotifies pinyin IME selection before starting a new TV keyboard composition after a commit", async () => {
    render(<App />);

    await openSearchFromHome();
    await focusSearchKeyboardLetterA();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    screen.getByTestId("pinyin-search-input-provider").setAttribute("data-pinyin-state", "ready");
    const keyboardRegion = screen.getByRole("region", { name: "搜索键盘" });
    const eventOrder: string[] = [];
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target !== input) {
        return;
      }
      if (event.key === "a" || event.key === "s") {
        event.preventDefault();
        eventOrder.push(`keydown:${event.key}`);
      }
    };
    const handleSelectionChange = () => {
      eventOrder.push("selectionchange");
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("selectionchange", handleSelectionChange);

    try {
      fireEvent.keyDown(window, { key: "Enter" });
      await waitFor(() => {
        expect(eventOrder).toEqual(["selectionchange", "keydown:a"]);
      });

      fireEvent.change(input, { target: { value: "你" } });
      await waitFor(() => {
        expect(input).toHaveValue("你");
      });
      eventOrder.length = 0;

      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(within(keyboardRegion).getByRole("button", { name: "S" })).toHaveAttribute("data-focused", "true");
      fireEvent.keyDown(window, { key: "Enter" });

      await waitFor(() => {
        expect(eventOrder).toEqual(["selectionchange", "keydown:s"]);
      });
    } finally {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("selectionchange", handleSelectionChange);
    }
  });

  it("shows the search keyboard as an input drawer and closes it after submit", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    expect(screen.getByRole("region", { name: "搜索键盘" })).toHaveClass("search-keyboard-drawer");

    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    await screen.findByText("庆余年 搜索结果");
    expect(screen.queryByRole("region", { name: "搜索键盘" })).not.toBeInTheDocument();
  });

  it("adds selected search results to the playback queue with all episodes", async () => {
    render(<App />);

    await openSearchFromHome();
    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    fireEvent.click(within(resultsPanel).getByRole("button", { name: "选择结果" }));
    fireEvent.click(await within(resultsPanel).findByRole("checkbox", { name: "选择 庆余年" }));
    fireEvent.click(within(resultsPanel).getByRole("button", { name: "加入播放列表" }));

    await waitFor(() => {
      expect(serverPlaybackQueue.items).toHaveLength(2);
    });
    expect(serverPlaybackQueue.items.map((item) => item.episodeTitle)).toEqual(["第01集", "第02集"]);
    expect(globalThis.fetch).toHaveBeenCalledWith(mediaDetailUrl("source-b", "search-exact"));
  });

  it("closes and reopens the search keyboard drawer from input focus", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.click(screen.getByRole("button", { name: "关闭键盘" }));

    expect(screen.queryByRole("region", { name: "搜索键盘" })).not.toBeInTheDocument();

    fireEvent.focus(input);

    expect(screen.getByRole("region", { name: "搜索键盘" })).toBeInTheDocument();
  });

  it("keeps Backspace inside the search input instead of returning home", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(input, { key: "Backspace" });

    expect(screen.getByRole("searchbox", { name: "搜索片名" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "片库" })).not.toBeInTheDocument();
  });

  it("keeps number keys out of title suggestion selection", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "qingy" } });

    const candidateRegion = await screen.findByRole("region", { name: "片名建议" });
    expect(within(candidateRegion).getByRole("button", { name: "庆余年 影视标题" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "2" });

    expect(screen.queryByRole("region", { name: "搜索结果页" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "片名建议" })).toBeInTheDocument();
  });

  it("moves through title suggestions with remote arrows and selects with OK", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "qingy" } });

    const candidateRegion = await screen.findByRole("region", { name: "片名建议" });
    const firstCandidate = within(candidateRegion).getByRole("button", { name: "庆余年 影视标题" });
    const secondCandidate = within(candidateRegion).getByRole("button", { name: "庆余年第二季 历史" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(firstCandidate).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(secondCandidate).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "搜索结果页" })).toHaveTextContent("庆余年第二季");
    });
  });

  it("turns title suggestion pages when remote selection moves past the page edge", async () => {
    serverTitleSuggestions.qingy = [
      { input: "qingy", matchedBy: "compact", source: "影视标题", text: "庆余年", weight: 100000 },
      { input: "qingy", matchedBy: "compact", source: "历史", text: "庆余年第二季", weight: 99000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "青云志", weight: 98000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "青簪行", weight: 97000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "请与废柴的我谈恋爱", weight: 96000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "请以你的名字呼唤我", weight: 95000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "青衣", weight: 94000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "情义无价", weight: 93000 },
      { input: "qingy", matchedBy: "compact", source: "流行词", text: "清逸", weight: 92000 },
      { input: "qingy", matchedBy: "compact", source: "影视标题", text: "晴雅集", weight: 91000 }
    ];
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "qingy" } });

    const firstPageRegion = await screen.findByRole("region", { name: "片名建议" });
    expect(within(firstPageRegion).getByText("第 1 / 2 页")).toBeInTheDocument();

    for (let index = 0; index < 9; index += 1) {
      fireEvent.keyDown(window, { key: "ArrowDown" });
      await waitFor(() => {
        expect(within(firstPageRegion).getAllByRole("button")[index]).toHaveAttribute("data-focused", "true");
      });
    }
    fireEvent.keyDown(window, { key: "ArrowDown" });

    const secondPageRegion = await screen.findByRole("region", { name: "片名建议" });
    expect(await within(secondPageRegion).findByText("第 2 / 2 页")).toBeInTheDocument();
    expect(within(secondPageRegion).getByRole("button", { name: "晴雅集 影视标题" })).toHaveAttribute("data-focused", "true");
  });

  it("shows search history and searches again from a history keyword", async () => {
    serverSearchHistory = [
      {
        keyword: "庆余年",
        sourceId: "source-a",
        searchedAt: "2026-06-30T09:00:00.000Z"
      }
    ];
    render(<App />);

    await openSearchFromHome();

    const historyRegion = await screen.findByRole("region", { name: "搜索记录" });
    fireEvent.click(within(historyRegion).getByRole("button", { name: "庆余年" }));

    await screen.findByText("庆余年 搜索结果");
    fireEvent.click(screen.getByRole("button", { name: "返回搜索" }));
    expect(screen.getByRole("searchbox", { name: "搜索片名" })).toHaveValue("庆余年");
  });

  it("searches a history keyword from the source that created it", async () => {
    serverSearchHistory = [
      {
        keyword: "电影片",
        sourceId: "source-b",
        searchedAt: "2026-06-30T09:00:00.000Z"
      }
    ];
    render(<App />);

    await openSearchFromHome();

    const historyRegion = await screen.findByRole("region", { name: "搜索记录" });
    fireEvent.click(within(historyRegion).getByRole("button", { name: "电影片" }));

    await waitFor(() => {
      expectFetchCalledWithUrl("/api/sources/source-b/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87");
    });
    expectFetchNotCalledWithUrl("/api/sources/source-a/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87");
    expectFetchNotCalledWithUrl("/api/sources/source-c/search?keyword=%E7%94%B5%E5%BD%B1%E7%89%87");
    const resultsPanel = await screen.findByRole("region", { name: "搜索结果" });
    const resultButton = within(resultsPanel).getByText("电影片").closest("button");
    expect(resultButton).not.toBeNull();
    expect(within(resultButton as HTMLButtonElement).getByText("备用源")).toHaveClass("source-badge");
  });

  it("keeps every search history chip reachable with remote navigation", async () => {
    const scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    serverSearchHistory = Array.from({ length: 10 }, (_, index) => ({
      keyword: `历史 ${index + 1}`,
      sourceId: "source-a",
      searchedAt: `2026-06-30T09:00:${String(index).padStart(2, "0")}.000Z`
    }));
    render(<App />);

    await openSearchFromHome();
    await screen.findByRole("region", { name: "搜索记录" });

    fireEvent.keyDown(window, { key: "ArrowRight" });
    for (let index = 0; index < 8; index += 1) {
      fireEvent.keyDown(window, { key: "ArrowDown" });
    }

    expect(screen.getByRole("button", { name: "历史 9" })).toHaveAttribute("data-focused", "true");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("records successful searches into durable search history", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "庆余年" } });
    fireEvent.keyDown(window, { key: "Enter" });

    await screen.findByText("庆余年 搜索结果");
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/search/history",
        expect.objectContaining({
          body: JSON.stringify({ keyword: "庆余年", sourceId: "__all__" }),
          method: "POST"
        })
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "返回搜索" }));
    expect(await screen.findByRole("button", { name: "庆余年" })).toBeInTheDocument();
  });

  it("shows detail loading errors on the search page", async () => {
    render(<App />);

    await openSearchFromHome();

    const input = await screen.findByRole("searchbox", { name: "搜索片名" });
    fireEvent.change(input, { target: { value: "失败" } });
    fireEvent.keyDown(window, { key: "Enter" });
    await screen.findByText("失败 搜索结果");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(await screen.findByText("detail response is invalid")).toBeInTheDocument();
  });

  it("opens a recommended item detail from the home page", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    expect(within(await screen.findByRole("region", { name: "影片详情" })).getByRole("heading", { name: "电影片" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "BaoTvBox 状态" })).not.toBeInTheDocument();
    expect(screen.getByText("正片")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await screen.findByRole("button", { name: "搜索" });
    expect(screen.getByText("电影片").closest("button")).toHaveAttribute("data-focused", "true");
  });

  it("shows saved playback progress on detail episodes", async () => {
    serverPlaybackProgress = [
      {
        mediaId: "movie-1",
        episodeId: "movie-1:0:0",
        positionSeconds: 120,
        durationSeconds: 3600,
        updatedAt: "2026-06-30T10:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    expect(await screen.findByText("已看 2:00")).toBeInTheDocument();
  });

  it("adds a detail item to favorites and shows it on the home page", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    expect(within(await screen.findByRole("region", { name: "影片详情" })).getByRole("heading", { name: "电影片" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "收藏" }));

    expect(await screen.findByRole("button", { name: "已收藏" })).toBeInTheDocument();
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/library/favorites",
        expect.objectContaining({
          body: JSON.stringify({
            item: {
              id: "movie-1",
              subscriptionId: "default",
              sourceId: "source-a",
              title: "电影片",
              tags: ["推荐"]
            }
          }),
          method: "POST"
        })
      );
    });
    fireEvent.keyDown(window, { key: "Escape" });

    await screen.findByText("我的收藏");
    expect(screen.getAllByRole("button", { name: "电影片" }).length).toBeGreaterThan(1);
  });

  it("toggles favorites from detail with remote navigation", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    expect(within(await screen.findByRole("region", { name: "影片详情" })).getByRole("heading", { name: "电影片" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("data-focused", "true");
    });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/library/favorites", expect.objectContaining({ method: "POST" }));
    });
    fireEvent.keyDown(window, { key: "Escape" });

    await screen.findByText("我的收藏");
  });

  it("switches a detail item to another source with remote navigation", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const sourceMatchButton = await screen.findByRole("button", { name: "换源到 备用源 电影片" }, { timeout: 4000 });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(sourceMatchButton).toHaveAttribute("data-focused", "true");

    fireEvent.keyDown(window, { key: "Enter" });

    expect(await screen.findByText("备用正片")).toBeInTheDocument();
  });

  it("switches detail lines with remote navigation before entering episodes", async () => {
    shouldReturnMultiLineDetail = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const linesRegion = await screen.findByRole("region", { name: "播放线路" });
    const firstLineButton = within(linesRegion).getByRole("button", { name: "线路 线路一 2 集 当前选择" });
    const secondLineButton = within(linesRegion).getByRole("button", { name: "线路 线路二 2 集" });
    const episodesRegion = screen.getByRole("region", { name: "播放剧集" });
    expect(within(episodesRegion).getAllByRole("button")).toHaveLength(2);

    fireEvent.keyDown(window, { key: "ArrowUp" });
    await waitFor(() => {
      expect(firstLineButton).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(secondLineButton).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(within(linesRegion).getByRole("button", { name: "线路 线路二 2 集 当前选择" })).toHaveAttribute("data-active", "true");
    });
    expect(within(episodesRegion).getByRole("button", { name: "正片" })).toHaveAttribute("data-episode-id", "movie-1:1:0");
  });

  it("scrolls remote-focused detail actions into view", async () => {
    const scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const sourceMatchButton = await screen.findByRole("button", { name: "换源到 备用源 电影片" }, { timeout: 4000 });
    const episodeButton = await screen.findByRole("button", { name: "正片" });
    await waitFor(() => {
      expect(episodeButton).toHaveAttribute("data-focused", "true");
    });

    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    await waitFor(() => {
      expect(sourceMatchButton).toHaveAttribute("data-focused", "true");
    });

    scrollIntoView.mockClear();
    fireEvent.keyDown(window, { key: "ArrowUp" });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "返回" })).toHaveAttribute("data-focused", "true");
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("shows available source matches even when another source search hangs", async () => {
    shouldHangSourceSwitchSearch = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    const movieButton = await screen.findByRole("button", { name: "电影片" }, { timeout: 4000 });
    fireEvent.click(movieButton);

    expect(await screen.findByRole("button", { name: "换源到 备用源 电影片" }, { timeout: 4000 })).toBeInTheDocument();
  });

  it("records watch history after playing an episode", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const episodeButton = await screen.findByRole("button", { name: "正片" });
    await waitFor(() => {
      expect(episodeButton).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/library/history",
        expect.objectContaining({
          method: "POST"
        })
      );
    });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });

    fireEvent.click(await screen.findByRole("button", { name: "历史" }));
    const historyRegion = await screen.findByRole("region", { name: "播放历史" });
    expect(within(historyRegion).getByText("正片")).toBeInTheDocument();
  });

  it("pre-resolves the first detail episode and reuses it when playback starts", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    await screen.findByRole("button", { name: "正片" });

    await waitFor(() => {
      expect(countPlayerResolveCalls()).toBeGreaterThan(0);
    });
    const resolveCallsAfterPreview = countPlayerResolveCalls();

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    });
    expect(countPlayerResolveCalls()).toBe(resolveCallsAfterPreview);
  });

  it("opens the player view and controls playback with remote keys", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const episodeButton = await screen.findByRole("button", { name: "正片" });
    await waitFor(() => {
      expect(episodeButton).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "Enter" });

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    expect(playerRegion).toBeInTheDocument();
    expect(within(playerRegion).getByRole("heading", { name: "电影片" })).toBeInTheDocument();
    expect(within(playerRegion).getAllByText("正片").length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    expect(await screen.findByLabelText("影视播放 电影片")).toHaveAttribute("data-stream-src", "/api/live/streams/movie-stream/index.m3u8");

    fireEvent.keyDown(window, { key: "Enter" });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/pause")).toBe(false);
    expect(within(playerRegion).getByText("已暂停")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/resume")).toBe(false);
    expect(within(playerRegion).queryByLabelText("播放状态")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(within(playerRegion).getByRole("button", { name: "返回" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(playerRegion).getByRole("button", { name: "-10s" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "正片" })).toBeInTheDocument();
  });

  it("focuses the player control strip from the menu key", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    fireEvent.keyDown(window, { key: "ContextMenu" });

    expect(within(playerRegion).getByRole("button", { name: "返回" })).toHaveFocus();
  });

  it("keeps remote focus inside the episode selector grid", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    const controls = await within(playerRegion).findByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controls).getByRole("button", { name: "选集" }));

    const episodeDialog = await screen.findByRole("dialog", { name: "选集" });
    const firstEpisodeButton = within(episodeDialog).getByRole("button", { name: "播放 正片 当前播放" });
    const secondEpisodeButton = within(episodeDialog).getByRole("button", { name: "播放 第二集" });
    expect(firstEpisodeButton).toHaveFocus();

    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(secondEpisodeButton).toHaveFocus();
    expect(episodeDialog.contains(document.activeElement)).toBe(true);
    expect(within(controls).getByRole("button", { name: "暂停" })).not.toHaveFocus();
  });

  it("changes local display browser playback volume on the video element", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    video.volume = 1;
    const controlOverlay = await screen.findByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controlOverlay).getByRole("button", { name: "音量 100%" }));
    const volumeDrawer = await screen.findByRole("dialog", { name: "音量设置" });
    fireEvent.click(within(volumeDrawer).getByRole("button", { name: "音量降低" }));

    expect(video.volume).toBeCloseTo(0.9);
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/volume")).toBe(false);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/settings/playback",
        expect.objectContaining({
          method: "PUT",
          body: expect.stringContaining('"volumePercent":90')
        })
      );
    });
  });

  it("falls back to transcoded console movie playback when browser playback fails", async () => {
    window.history.replaceState(null, "", "/?surface=console");
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    const episodeButton = await screen.findByRole("button", { name: "正片" });
    await waitFor(() => {
      expect(episodeButton).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "Enter" });

    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    expect(video).toHaveAttribute("data-playback-type", "hls");
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 95;
    fireEvent.timeUpdate(video);
    fireEvent.error(video);

    await waitFor(() => {
      expect(
        vi.mocked(globalThis.fetch).mock.calls.some(([url, init]) => {
          if (String(url) !== "/api/player/browser-stream" || init?.method === "DELETE") {
            return false;
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as { forceTranscode?: boolean };
          return body.forceTranscode === true;
        })
      ).toBe(true);
    });
    expect(await screen.findByText("已切换到转码播放")).toBeInTheDocument();
    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-playback-type", "transcoded");
    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-start-position", "95");
  });

  it("restarts a transcoded browser movie stream before resuming from pause", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 95;
    fireEvent.timeUpdate(video);
    fireEvent.error(video);

    await waitFor(() => {
      expect(countForcedBrowserStreamStarts()).toBe(1);
    });
    expect(await screen.findByText("已切换到转码播放")).toBeInTheDocument();
    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-start-position", "95");

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    const transcodedVideo = within(playerRegion).getByLabelText("影视播放 电影片") as HTMLVideoElement;
    Object.defineProperty(transcodedVideo, "duration", { configurable: true, value: 3600 });
    transcodedVideo.currentTime = 140;
    fireEvent.timeUpdate(transcodedVideo);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(within(playerRegion).getByText("已暂停")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(countForcedBrowserStreamStarts()).toBeGreaterThan(1);
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/resume")).toBe(false);
    expect(within(playerRegion).getByLabelText("影视播放 电影片")).toHaveAttribute("data-start-position", "140");
    expect(within(playerRegion).queryByLabelText("播放状态")).not.toBeInTheDocument();
  });

  it("restarts a transcoded live stream before resuming from pause", async () => {
    window.history.replaceState(null, "", "/?surface=console");
    render(<App />);

    await screen.findByRole("button", { name: "直播" });
    fireEvent.click(screen.getByRole("button", { name: "直播" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "央视" })).toHaveAttribute("data-focused", "true");
    });
    const channelButton = await screen.findByRole("button", { name: "CCTV1综合" });

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => {
      expect(channelButton).toHaveAttribute("data-focused", "true");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("实时预览 CCTV1综合")).toHaveAttribute("data-playback-type", "hls");
    });
    fireEvent.keyDown(window, { key: "Enter" });

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    const video = within(playerRegion).getByLabelText("直播播放 CCTV1综合");
    fireEvent.error(video);

    await waitFor(() => {
      expect(countForcedLiveStreamStarts()).toBe(1);
    });
    expect(await screen.findByText("已切换到转码播放")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(within(playerRegion).getByText("已暂停")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Enter" });

    await waitFor(() => {
      expect(countForcedLiveStreamStarts()).toBeGreaterThan(1);
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/resume")).toBe(false);
    expect(within(playerRegion).queryByLabelText("播放状态")).not.toBeInTheDocument();
  });

  it("plays movie episodes in the console browser without starting mpv", async () => {
    window.history.replaceState(null, "", "/?surface=console");
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    expect(await screen.findByLabelText("影视播放 电影片")).toHaveAttribute("data-stream-src", "/api/live/streams/movie-stream/index.m3u8");

    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.click(within(await screen.findByRole("group", { name: "播放器控制浮层" })).getByRole("button", { name: "停止" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/player\/browser-stream\?playlistUrl=/),
        expect.objectContaining({ method: "DELETE" })
      );
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/pause")).toBe(false);
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/stop")).toBe(false);
  });

  it("opens a recoverable player error panel when source parsing fails", async () => {
    shouldFailPlayerResolve = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    await screen.findByText("正片");

    fireEvent.keyDown(window, { key: "Enter" });

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    const alert = await within(playerRegion).findByRole("alert", { name: "解析失败" });
    expect(within(alert).getByText("未取得可播放地址，请查看具体原因")).toBeInTheDocument();
    expect(within(alert).getByText("源返回空播放地址")).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "返回" })).toBeInTheDocument();
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
  });

  it("keeps the settings page when an older playback request fails after navigation", async () => {
    shouldDelayPlayerResolve = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));
    await waitFor(() => expect(delayedPlayerResolve).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "回首页" }));
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    expect(await screen.findByRole("region", { name: "设置" })).toBeInTheDocument();

    await act(async () => {
      delayedPlayerResolve?.({
        ok: false,
        status: 503,
        json: async () => ({ error: "Android Spider 解析进程异常退出" })
      } as Response);
      await Promise.resolve();
    });

    expect(screen.getByRole("region", { name: "设置" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放控制" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert", { name: "解析失败" })).not.toBeInTheDocument();
  });

  it("retries playback from the player error panel after a parsing failure", async () => {
    shouldFailPlayerResolve = true;
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    await screen.findByText("正片");

    fireEvent.keyDown(window, { key: "Enter" });

    const playerRegion = await screen.findByRole("region", { name: "播放控制" });
    const alert = await within(playerRegion).findByRole("alert", { name: "解析失败" });
    const resolveCallsBeforeRetry = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).startsWith("/api/player/resolve")).length;

    shouldFailPlayerResolve = false;
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));

    await waitFor(() => {
      const resolveCalls = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).startsWith("/api/player/resolve")).length;
      expect(resolveCalls).toBeGreaterThan(resolveCallsBeforeRetry);
    });
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith("/api/player/browser-stream", expect.objectContaining({ method: "POST" }));
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/play")).toBe(false);
    expect(screen.queryByRole("alert", { name: "解析失败" })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(within(playerRegion).queryByLabelText("播放状态")).not.toBeInTheDocument();
    });
  });

  it("loads and saves title skip rules from the player view", async () => {
    serverSkipRules = [
      {
        titleKey: "电影片",
        titleName: "电影片",
        introSeconds: 113,
        outroSeconds: 2520,
        updatedAt: "2026-06-30T11:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    await screen.findByText("正片");
    fireEvent.keyDown(window, { key: "Enter" });

    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 5400 });
    video.currentTime = 92;
    fireEvent.timeUpdate(video);

    const controlOverlay = await screen.findByRole("group", { name: "播放器控制浮层" });
    expect(await within(controlOverlay).findByRole("button", { name: "片头 1:53" })).toBeInTheDocument();
    expect(await within(controlOverlay).findByRole("button", { name: "片尾 42:00" })).toBeInTheDocument();
    expect(within(controlOverlay).getByRole("switch", { name: "跳过 关" })).toBeInTheDocument();
    expect(within(controlOverlay).getByText("1:32")).toBeInTheDocument();

    fireEvent.click(within(controlOverlay).getByRole("button", { name: "片尾 42:00" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/playback/skip-rules",
        expect.objectContaining({
          body: JSON.stringify({
            titleName: "电影片",
            mediaId: "movie-1",
            sourceId: "source-a",
            subscriptionId: "default",
            introSeconds: 113,
            outroSeconds: 92
          }),
          method: "PUT"
        })
      );
    });
  });

  it("auto skips local display browser playback only after the skip toggle is enabled", async () => {
    serverPlayerStatus = {
      durationSeconds: 3600,
      paused: false,
      positionSeconds: 2,
      running: true,
      url: "https://stream.example/movie.m3u8"
    };
    serverSkipRules = [
      {
        titleKey: "电影片",
        titleName: "电影片",
        introSeconds: 113,
        outroSeconds: 2520,
        updatedAt: "2026-06-30T11:00:00.000Z"
      }
    ];
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();
    fireEvent.click(await screen.findByRole("button", { name: "正片" }));

    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 2;
    fireEvent.timeUpdate(video);

    const controlOverlay = await screen.findByRole("group", { name: "播放器控制浮层" });
    expect(within(controlOverlay).getByRole("switch", { name: "跳过 关" })).toBeInTheDocument();
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);
    expect(video.currentTime).toBe(2);

    fireEvent.click(within(controlOverlay).getByRole("switch", { name: "跳过 关" }));
    await waitFor(() => {
      expect(video.currentTime).toBe(113);
    });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([url]) => String(url) === "/api/player/seek")).toBe(false);
  });

  it("reports browser playback progress as the latest saved progress", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    const episodeButton = await screen.findByRole("button", { name: "正片" });
    await waitFor(() => {
      expect(episodeButton).toHaveAttribute("data-focused", "true");
    });
    fireEvent.keyDown(window, { key: "Enter" });
    const video = await screen.findByLabelText("影视播放 电影片");
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });

    (video as HTMLVideoElement).currentTime = 95;
    fireEvent.timeUpdate(video);
    await waitFor(() => {
      expect(serverPlaybackProgress[0]).toMatchObject({
        mediaId: "movie-1",
        episodeId: "movie-1:0:0",
        positionSeconds: 95,
        durationSeconds: 3600
      });
    });
    const progressSaveCountAfterFirstReport = countProgressSaves();

    (video as HTMLVideoElement).currentTime = 97;
    fireEvent.timeUpdate(video);
    expect(countProgressSaves()).toBe(progressSaveCountAfterFirstReport);
    expect(serverPlaybackProgress[0]).toMatchObject({
      mediaId: "movie-1",
      episodeId: "movie-1:0:0",
      positionSeconds: 95,
      durationSeconds: 3600
    });

    (video as HTMLVideoElement).currentTime = 150;
    fireEvent.timeUpdate(video);
    await waitFor(() => {
      expect(serverPlaybackProgress[0]).toMatchObject({
        mediaId: "movie-1",
        episodeId: "movie-1:0:0",
        positionSeconds: 150,
        durationSeconds: 3600
      });
    });
    expect(countProgressSaves()).toBe(progressSaveCountAfterFirstReport + 1);
    expect(serverPlaybackProgress.filter((item) => item.mediaId === "movie-1" && item.episodeId === "movie-1:0:0")).toHaveLength(1);
  });

  it("saves playback progress when leaving the player view", async () => {
    render(<App />);

    await screen.findByRole("button", { name: "搜索" });
    await openFirstHomeMediaDetail();

    fireEvent.click(await screen.findByRole("button", { name: "正片" }));
    await screen.findByRole("region", { name: "播放控制" });
    const video = (await screen.findByLabelText("影视播放 电影片")) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 95;
    fireEvent.timeUpdate(video);

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/progress",
        expect.objectContaining({
          body: expect.stringContaining('"positionSeconds":95'),
          method: "POST"
        })
      );
    });
  });
});
