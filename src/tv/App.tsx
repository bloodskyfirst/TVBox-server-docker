import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSourceScopeKey, DEFAULT_PLAYBACK_PLAYLIST_NAME, isBrowsableMediaSource } from "../shared/media";
import type {
  BrowserPlaybackType,
  Episode,
  LiveChannel,
  LiveGroup,
  LiveProgram,
  LiveStream,
  MediaDetail,
  MediaItem,
  PlaybackPlaylist,
  PlaybackQueueItem,
  PlaybackQueueMode,
  PlaybackSession,
  PlaybackSkipRule,
  PlayerStatus,
  SearchHistoryItem,
  SourcePreferenceInput,
  WatchHistoryItem
} from "../shared/media";
import type { PlaybackPlan, PlaybackTarget } from "../shared/playbackPolicy";
import type { RemoteControlKey } from "../shared/remote";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  DEFAULT_SUBSCRIPTION_ID,
  DEFAULT_TV_UI_PREFERENCES,
  DEFAULT_UPDATE_PREFERENCES,
  TV_FONT_SCALE_DEFAULT_PERCENT,
  createDefaultSubscription,
  normalizeSubscriptionUrl,
  type PlaybackPreferences,
  type Subscription,
  type SubscriptionKind,
  type SubscriptionType,
  type TvUiPreferences,
  type UpdatePreferences,
  validateSubscriptionUrl
} from "../shared/settings";
import type { ReleaseUpdateInfo } from "../shared/update";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS, type RuntimeDisplaySettings } from "../shared/system";
import {
  clearSourceCatalogCache,
  fetchAppHealth,
  type AppHealthReport,
  fetchDevicePassthrough,
  type DevicePassthroughReport,
  fetchLiveChannels,
  fetchLiveGroups,
  fetchLivePrograms,
  fetchLatestRelease,
  fetchMediaDetail,
  fetchPlaybackSkipRule,
  fetchPlayerRuntimeInfo,
  type PlayerRuntimeInfo,
  fetchPlayerStatus,
  fetchSettings,
  fetchSystemInfo,
  fetchSystemDisplaySettings,
  fetchSystemLogs,
  type SystemDisplayReport,
  type SystemLogEntry,
  type SystemRuntimeInfo,
  pausePlayback,
  playSystemAudioTest,
  probeSubscriptionDraft,
  resumePlayback,
  savePlaybackSkipRule,
  savePlaybackPreferences,
  saveSystemDisplaySettings,
  saveSourcePreference,
  saveSubscriptionsSetting,
  saveTvUiPreferences,
  saveUpdatePreferences,
  seekPlayback,
  setVolumePlayback,
  startBrowserPlaybackStream,
  startLiveStream,
  stopBrowserPlaybackStream,
  stopPlayback,
  syncSubscription,
  type SubscriptionConnectionResult,
  testSubscriptionConnection
} from "./api";
import { DetailView } from "./DetailView";
import { groupEpisodesByLine } from "./episodeLines";
import type { FocusLayoutItem } from "./focus";
import { HistoryView } from "./HistoryView";
import { HomeView } from "./HomeView";
import { createHomeTiles } from "./homeTiles";
import { LibraryView } from "./LibraryView";
import { LiveView } from "./LiveView";
import type { LiveChannelSource } from "./liveChannelLines";
import {
  createHomeFocusLayout,
  type DetailFocusArea,
  type DetailReturnView,
  getColumnCount,
  getRenderedGridColumnCount,
  getSearchKeyboardKeys,
  getSearchKeyboardColumnCount,
  getSearchResultColumnCount,
  homeFocusableCount,
  DIAGNOSTICS_SETTINGS_ACTION_COUNT,
  type HomeFocusArea,
  type LibraryFocusArea,
  type LiveFocusArea,
  type QueueFocusArea,
  type SearchFocusArea,
  type SettingsFocusArea,
  type ViewMode
} from "./navigation";
import { PageHeader } from "./PageHeader";
import { PlayerView } from "./PlayerView";
import { preloadPinyinSearchInputEngine } from "./PinyinSearchInputProvider";
import { QueueView } from "./QueueView";
import { createPlayerFailure, readErrorMessage, STOPPED_PLAYER_STATUS, type PlayerFailure } from "./playbackState";
import {
  getPlaybackPolicyModeActionIndex,
  getPlaybackSettingsActionCount,
  getPlaybackSettingsFocusLayout,
  PLAYBACK_POLICY_ACTION_COUNT,
  PLAYBACK_POLICY_MODE_OPTIONS
} from "./playbackSettingsActions";
import { HOT_SEARCH_KEYWORDS, SearchView } from "./SearchView";
import {
  DIAGNOSTICS_SETTINGS_SECTION_LABELS,
  SOURCE_SETTINGS_SECTION_LABELS,
  SettingsView,
  type DiagnosticsSettingsSection,
  type SettingsTab,
  type SourceSettingsSection
} from "./SettingsView";
import { type DetailSourceMatch, useDetailSourceMatches } from "./sourceSwitching";
import { TV_UI_SETTINGS_ACTION_COUNT } from "./tvUiSettings";
import { useHomeShelfSettings } from "./useHomeShelfSettings";
import { useEpisodePlayback, type BrowserPlaybackRequest } from "./hooks/useEpisodePlayback";
import { useLivePlayback } from "./hooks/useLivePlayback";
import { useMediaDetailController } from "./hooks/useMediaDetailController";
import { usePlaybackController, type PlayEpisodeFromController } from "./hooks/usePlaybackController";
import { usePlaybackPlaylistsController } from "./hooks/usePlaybackPlaylistsController";
import { useScreenKeyboardInputController } from "./hooks/useScreenKeyboardInputController";
import { SEARCH_ALL_SOURCE_ID, useSearchController } from "./hooks/useSearchController";
import { useSearchInputController } from "./hooks/useSearchInputController";
import {
  activePlaybackPlaylist,
  appendItemsToPlaylist,
  createDefaultPlaybackPlaylist,
  createPlaybackPlaylistId,
  emptyPlaybackQueue
} from "./playbackPlaylists";
import { useMediaCatalog } from "./useMediaCatalog";
import { useMediaLibraryState } from "./useMediaLibraryState";
import { useResolvedPlayCache } from "./useResolvedPlayCache";
import { useTvNavigationController } from "./useTvNavigationController";

const SETTINGS_TABS: SettingsTab[] = ["subscription", "sources", "playback", "diagnostics", "about"];
const SOURCE_SETTINGS_SECTIONS = SOURCE_SETTINGS_SECTION_LABELS.map((section) => section.id);
const DIAGNOSTICS_SETTINGS_SECTIONS = DIAGNOSTICS_SETTINGS_SECTION_LABELS.map((section) => section.id);
const EMPTY_HOME_RECENT_SEARCHES: SearchHistoryItem[] = [];
const SUPPORTED_SUBSCRIPTION_KINDS: SubscriptionKind[] = ["single", "warehouse", "live"];
const UI_SCALE_CONFIG: Record<TvUiPreferences["uiScale"], { control: number; gap: number; poster: number; player: number }> = {
  compact: { control: 0.94, gap: 0.94, poster: 0.92, player: 0.94 },
  standard: { control: 1, gap: 1, poster: 1, player: 1 },
  comfortable: { control: 1.1, gap: 1.08, poster: 1.1, player: 1.12 },
  large: { control: 1.2, gap: 1.14, poster: 1.2, player: 1.24 }
};
const POSTER_SIZE_SCALE: Record<TvUiPreferences["posterSize"], number | null> = {
  auto: null,
  small: 0.92,
  standard: 1,
  large: 1.14
};
const PLAYER_CONTROL_SIZE_SCALE: Record<TvUiPreferences["playerControlSize"], number | null> = {
  follow: null,
  standard: 1,
  large: 1.18
};

interface PendingPlaylistAdd {
  count: number;
  items: PlaybackQueueItem[];
  source: "detail" | "search";
}

function createSubscriptionId(): string {
  const randomId =
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `subscription-${randomId}`;
}

function subscriptionKindLabel(kind: SubscriptionKind): string {
  if (kind === "warehouse") {
    return "多仓";
  }
  if (kind === "live") {
    return "直播";
  }
  return "单仓";
}

function subscriptionResultUnit(kind: SubscriptionKind): string {
  if (kind === "warehouse") {
    return "个子仓";
  }
  if (kind === "live") {
    return "个频道";
  }
  return "个源";
}

function subscriptionProbeSuffix(result: SubscriptionConnectionResult): string {
  if (result.notice) {
    return `；${result.notice.message}`;
  }
  if (!result.androidSpider) {
    return "";
  }
  if (!result.androidSpider.configured) {
    return `；检测到 ${result.androidSpider.sourceCount} 个 Android Spider 源，请在飞牛应用设置中确认风险后开启`;
  }
  if (!result.androidSpider.ready) {
    return "；Android Spider 已开启，镜像仍在下载或容器正在启动";
  }
  return "；Android Spider 已就绪";
}

function createSubscriptionName(url: string, index: number, kind: SubscriptionKind): string {
  try {
    const parsedHost = new URL(url).hostname;
    const originalHost = url.trim().match(/^[a-z][a-z\d+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]+\]|[^:/?#]+)(?::\d+)?(?:[/?#]|$)/i)?.[1];
    // URL.hostname 会把中文域名转换成 punycode；自动名称优先展示用户实际输入的主机名。
    const host = originalHost || parsedHost;
    return host ? `${subscriptionKindLabel(kind)} ${index} · ${host}` : `${subscriptionKindLabel(kind)} ${index}`;
  } catch {
    return `${subscriptionKindLabel(kind)} ${index}`;
  }
}

function createSubscriptionDraft(input: { index: number; kind: SubscriptionKind; type: SubscriptionType; url: string }): Subscription {
  return {
    enabled: true,
    healthStatus: "unknown",
    id: createSubscriptionId(),
    kind: input.kind,
    lastSyncAt: "",
    name: createSubscriptionName(input.url, input.index, input.kind),
    type: input.type,
    url: input.url
  };
}

type TvUiPreferenceStyle = CSSProperties & Record<`--${string}`, string>;

function px(value: number): string {
  return `${Math.round(value)}px`;
}

function controlMinHeight(input: { baseHeight: number; controlScale: number; fontSize: number; fontScale: number; verticalSpace: number }): string {
  // 控件档位缩放整个“文字行高 + 四周留白”，避免大字体时文字高度吞掉档位差异。
  const contentHeight = (input.fontSize * input.fontScale * 1.2 + input.verticalSpace) * input.controlScale;
  return px(Math.max(input.baseHeight * input.controlScale, contentHeight));
}

function createTvUiPreferenceStyle(preferences: TvUiPreferences, surfaceMode: SurfaceMode): TvUiPreferenceStyle {
  const scale = UI_SCALE_CONFIG[preferences.uiScale] ?? UI_SCALE_CONFIG.standard;
  const fontScale = (preferences.fontScalePercent[surfaceMode] ?? TV_FONT_SCALE_DEFAULT_PERCENT) / 100;
  const posterScale = POSTER_SIZE_SCALE[preferences.posterSize] ?? scale.poster;
  const playerScale = PLAYER_CONTROL_SIZE_SCALE[preferences.playerControlSize] ?? scale.player;

  return {
    "--tv-control-scale": String(scale.control),
    "--tv-font-scale": String(fontScale),
    "--tv-font-control-scale": String(fontScale * scale.control),
    "--tv-gap-scale": String(scale.gap),
    "--tv-root-font-size": px(16 * fontScale),
    "--tv-page-title-size": px(28 * fontScale),
    "--tv-page-title-size-wide": px(36 * fontScale),
    "--tv-page-home-min-height": controlMinHeight({ baseHeight: 42, controlScale: scale.control, fontSize: 14, fontScale, verticalSpace: 18 }),
    "--tv-page-home-min-height-wide": controlMinHeight({ baseHeight: 58, controlScale: scale.control, fontSize: 19, fontScale, verticalSpace: 20 }),
    "--tv-page-home-font-size": px(14 * fontScale),
    "--tv-page-home-font-size-wide": px(19 * fontScale),
    "--tv-nav-row-height": controlMinHeight({ baseHeight: 54, controlScale: scale.control, fontSize: 18, fontScale, verticalSpace: 18 }),
    "--tv-nav-row-height-compact": controlMinHeight({ baseHeight: 48, controlScale: scale.control, fontSize: 18, fontScale, verticalSpace: 18 }),
    "--tv-nav-row-height-wide": controlMinHeight({ baseHeight: 80, controlScale: scale.control, fontSize: 24, fontScale, verticalSpace: 26 }),
    "--tv-tile-min-height-wide": controlMinHeight({ baseHeight: 76, controlScale: scale.control, fontSize: 24, fontScale, verticalSpace: 24 }),
    "--tv-tile-min-height": controlMinHeight({ baseHeight: 50, controlScale: scale.control, fontSize: 18, fontScale, verticalSpace: 18 }),
    "--tv-tile-title-size": px(18 * fontScale),
    "--tv-home-search-field-height": controlMinHeight({ baseHeight: 38, controlScale: scale.control, fontSize: 13, fontScale, verticalSpace: 18 }),
    "--tv-home-search-field-font-size": px(13 * fontScale),
    "--tv-settings-tab-font-size": px(15 * fontScale),
    "--tv-settings-tab-min-height": controlMinHeight({ baseHeight: 42, controlScale: scale.control, fontSize: 15, fontScale, verticalSpace: 20 }),
    "--tv-settings-secondary-tab-min-height": controlMinHeight({ baseHeight: 38, controlScale: scale.control, fontSize: 14, fontScale, verticalSpace: 18 }),
    "--tv-home-shelf-stack-gap": px(18 * scale.gap),
    "--tv-home-shelf-stack-gap-wide": px(26 * scale.gap),
    "--tv-home-shelf-tab-gap": px(10 * scale.gap),
    "--tv-home-shelf-tab-gap-wide": px(12 * scale.gap),
    "--tv-home-shelf-tab-min-width": px(104 * scale.control),
    "--tv-home-shelf-tab-max-width": px(180 * scale.control),
    "--tv-home-shelf-tab-min-width-wide": px(146 * scale.control),
    "--tv-home-shelf-tab-max-width-wide": px(240 * scale.control),
    "--tv-home-shelf-tab-min-height-wide": controlMinHeight({ baseHeight: 58, controlScale: scale.control, fontSize: 18, fontScale, verticalSpace: 28 }),
    "--tv-home-shelf-tab-padding-block": px(10 * scale.control),
    "--tv-home-shelf-tab-padding-inline": px(14 * scale.control),
    "--tv-home-shelf-tab-padding-block-wide": px(14 * scale.control),
    "--tv-home-shelf-tab-padding-inline-wide": px(20 * scale.control),
    "--tv-home-shelf-tab-font-size": px(14 * fontScale),
    "--tv-home-shelf-tab-font-size-wide": px(18 * fontScale),
    "--tv-home-shelf-tab-strong-size": px(12 * fontScale),
    "--tv-home-shelf-tab-strong-size-wide": px(14 * fontScale),
    "--tv-home-source-tab-min-width": px(96 * scale.control),
    "--tv-home-source-tab-min-width-wide": px(132 * scale.control),
    "--tv-home-source-category-tab-min-width": px(86 * scale.control),
    "--tv-home-source-tab-min-height-wide": controlMinHeight({ baseHeight: 52, controlScale: scale.control, fontSize: 16, fontScale, verticalSpace: 24 }),
    "--tv-home-source-tab-padding-block": px(9 * scale.control),
    "--tv-home-source-tab-padding-inline": px(13 * scale.control),
    "--tv-home-source-tab-padding-block-wide": px(12 * scale.control),
    "--tv-home-source-tab-padding-inline-wide": px(18 * scale.control),
    "--tv-home-source-tab-font-size": px(13 * fontScale),
    "--tv-home-source-tab-font-size-wide": px(16 * fontScale),
    "--tv-media-grid-gap": px(20 * scale.gap),
    "--tv-media-grid-gap-compact": px(16 * scale.gap),
    "--tv-media-grid-gap-mid": px(18 * scale.gap),
    "--tv-media-grid-gap-wide": px(26 * scale.gap),
    "--tv-media-grid-min-card-width": px(260 * posterScale),
    "--tv-media-grid-min-card-width-compact": px(190 * posterScale),
    "--tv-media-grid-min-card-width-mid": px(220 * posterScale),
    "--tv-media-grid-min-card-width-wide": px(320 * posterScale),
    "--tv-search-result-row-height": px(312 * posterScale),
    "--tv-search-result-row-height-compact": px(286 * posterScale),
    "--tv-search-result-row-height-mid": px(286 * posterScale),
    "--tv-search-result-row-height-wide": px(382 * posterScale),
    "--tv-player-control-min-height": controlMinHeight({
      baseHeight: 40,
      controlScale: playerScale,
      fontSize: 14 * playerScale,
      fontScale,
      verticalSpace: 14
    }),
    "--tv-player-control-font-size": px(14 * playerScale * fontScale),
    "--tv-player-control-padding-block": px(7 * playerScale),
    "--tv-player-control-padding-inline": px(10 * playerScale)
  };
}

type SurfaceMode = "console" | "display";

function historyItemKey(item: MediaItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}`;
}

function mediaItemKey(item: MediaItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}`;
}

function readSurfaceMode(): SurfaceMode {
  // 纯 API 网关：本机显示会话已退役，页面恒定运行在控制台表面；display 键仅保留给旧配置的字体缩放数据。
  return "console";
}

function clampVolumePercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 100)));
}

function schedulePinyinInputPreload(run: () => void): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }

  if ("requestIdleCallback" in window && "cancelIdleCallback" in window) {
    const idleId = window.requestIdleCallback(run, { timeout: 2500 });
    return () => window.cancelIdleCallback(idleId);
  }

  // 飞牛设备首次加载 3MB+ 拼音字典较慢，退化环境下也延后到首页首帧之后再预热。
  const timeoutId = globalThis.setTimeout(run, 300);
  return () => globalThis.clearTimeout(timeoutId);
}

export function App() {
  const surfaceMode = useMemo(readSurfaceMode, []);
  const [view, setView] = useState<ViewMode>("home");
  const [detailFocusArea, setDetailFocusArea] = useState<DetailFocusArea>("episodes");
  const [detailActionFocusIndex, setDetailActionFocusIndex] = useState(0);
  const [selectedDetailLineId, setSelectedDetailLineId] = useState("");
  const [selectedSearchResultKeys, setSelectedSearchResultKeys] = useState<string[]>([]);
  const [isSearchResultSelectionMode, setIsSearchResultSelectionMode] = useState(false);
  const [playbackStatus, setPlaybackStatus] = useState("待机");
  const [playbackSession, setPlaybackSession] = useState<PlaybackSession | null>(null);
  const [playbackSkipRule, setPlaybackSkipRule] = useState<PlaybackSkipRule | null>(null);
  const [episodeSelectorRequestId, setEpisodeSelectorRequestId] = useState(0);
  const [isPlaybackSkipEnabled, setIsPlaybackSkipEnabled] = useState(false);
  const [playerFailure, setPlayerFailure] = useState<PlayerFailure | null>(null);
  const [playerMessage, setPlayerMessage] = useState<string | null>(null);
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>(STOPPED_PLAYER_STATUS);
  const [playerVolumePercent, setPlayerVolumePercent] = useState(DEFAULT_PLAYBACK_PREFERENCES.volumePercent);
  const [playerRuntime, setPlayerRuntime] = useState<PlayerRuntimeInfo | null>(null);
  const [appHealth, setAppHealth] = useState<AppHealthReport | null>(null);
  const [devicePassthrough, setDevicePassthrough] = useState<DevicePassthroughReport | null>(null);
  const [systemDisplay, setSystemDisplay] = useState<SystemDisplayReport | null>(null);
  const [systemDisplayDraft, setSystemDisplayDraft] = useState<RuntimeDisplaySettings>(DEFAULT_RUNTIME_DISPLAY_SETTINGS);
  const [systemInfo, setSystemInfo] = useState<SystemRuntimeInfo | null>(null);
  const [systemLogs, setSystemLogs] = useState<SystemLogEntry[]>([]);
  const [isLoadingPlaybackSettings, setIsLoadingPlaybackSettings] = useState(false);
  const [isPlayingAudioTest, setIsPlayingAudioTest] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const [homeFocusArea, setHomeFocusArea] = useState<HomeFocusArea>("tiles");
  const [selectedHomeShelfIndex, setSelectedHomeShelfIndex] = useState(0);
  const [libraryFocusArea, setLibraryFocusArea] = useState<LibraryFocusArea>("media");
  const [categoryFocusIndex, setCategoryFocusIndex] = useState(0);
  const [libraryFilterFocusIndex, setLibraryFilterFocusIndex] = useState(0);
  const [pagerFocusIndex, setPagerFocusIndex] = useState(0);
  const [searchFocusArea, setSearchFocusArea] = useState<SearchFocusArea>("input");
  const [searchReturnView, setSearchReturnView] = useState<"home" | "library">("home");
  const [selectedHistoryKeys, setSelectedHistoryKeys] = useState<string[]>([]);
  const [isHistorySelectionMode, setIsHistorySelectionMode] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("subscription");
  const [sourceSettingsSection, setSourceSettingsSection] = useState<SourceSettingsSection>("sources");
  const [diagnosticsSettingsSection, setDiagnosticsSettingsSection] = useState<DiagnosticsSettingsSection>("diagnostics");
  const [settingsFocusArea, setSettingsFocusArea] = useState<SettingsFocusArea>("subscriptionType");
  const [settingsActionFocusIndex, setSettingsActionFocusIndex] = useState(0);
  const [sourceSettingsActionCount, setSourceSettingsActionCount] = useState(0);
  const [sourceSettingsFocusLayout, setSourceSettingsFocusLayout] = useState<FocusLayoutItem[]>([]);
  const [subscriptionTypeFocusIndex, setSubscriptionTypeFocusIndex] = useState(0);
  const [columns, setColumns] = useState(getColumnCount);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [historyMessage, setHistoryMessage] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [subscriptionDraft, setSubscriptionDraft] = useState("");
  const subscriptionDraftEditedRef = useRef(false);
  const [subscriptionKind, setSubscriptionKind] = useState<SubscriptionKind>("single");
  const [subscriptionType, setSubscriptionType] = useState<SubscriptionType>("tvbox2");
  const [playbackPreferences, setPlaybackPreferences] = useState<PlaybackPreferences>(DEFAULT_PLAYBACK_PREFERENCES);
  const [tvUiPreferences, setTvUiPreferences] = useState<TvUiPreferences>(DEFAULT_TV_UI_PREFERENCES);
  const [updatePreferences, setUpdatePreferences] = useState<UpdatePreferences>(DEFAULT_UPDATE_PREFERENCES);
  const [releaseUpdate, setReleaseUpdate] = useState<ReleaseUpdateInfo | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const automaticUpdateCheckStartedRef = useRef(false);
  const [liveGroups, setLiveGroups] = useState<LiveGroup[]>([]);
  const [liveChannels, setLiveChannels] = useState<LiveChannel[]>([]);
  const [selectedLiveGroupId, setSelectedLiveGroupId] = useState("");
  const [liveGroupPassword, setLiveGroupPassword] = useState("");
  const [liveFocusArea, setLiveFocusArea] = useState<LiveFocusArea>("groups");
  const [liveGroupFocusIndex, setLiveGroupFocusIndex] = useState(0);
  const [liveSourceFocusIndex, setLiveSourceFocusIndex] = useState(0);
  const [liveProgramFocusIndex, setLiveProgramFocusIndex] = useState(0);
  const [livePrograms, setLivePrograms] = useState<LiveProgram[]>([]);
  const [isLoadingLivePrograms, setIsLoadingLivePrograms] = useState(false);
  const [liveProgramError, setLiveProgramError] = useState<string | null>(null);
  const [previewLiveChannelId, setPreviewLiveChannelId] = useState("");
  const [previewLiveStream, setPreviewLiveStream] = useState<LiveStream | null>(null);
  const [isPreparingLivePreview, setIsPreparingLivePreview] = useState(false);
  const [livePreviewError, setLivePreviewError] = useState<string | null>(null);
  const [livePlaybackChannel, setLivePlaybackChannel] = useState<LiveChannel | null>(null);
  const [livePlaybackStreamUrl, setLivePlaybackStreamUrl] = useState("");
  const [browserPlaybackStreamUrl, setBrowserPlaybackStreamUrl] = useState("");
  const [browserPlaybackStartPositionSeconds, setBrowserPlaybackStartPositionSeconds] = useState(0);
  const [playbackProgressBaseSeconds, setPlaybackProgressBaseSeconds] = useState(0);
  const [pendingPlaylistAdd, setPendingPlaylistAdd] = useState<PendingPlaylistAdd | null>(null);
  const [playlistPickerFocusIndex, setPlaylistPickerFocusIndex] = useState(0);
  const [playlistNameInput, setPlaylistNameInput] = useState(DEFAULT_PLAYBACK_PLAYLIST_NAME);
  const [queueFocusArea, setQueueFocusArea] = useState<QueueFocusArea>("title");
  const [isPlaylistNameEditing, setIsPlaylistNameEditing] = useState(false);
  const [isPlaylistKeyboardOpen, setIsPlaylistKeyboardOpen] = useState(false);
  const [playlistTitleRawInput, setPlaylistTitleRawInput] = useState("");
  const [selectedDetailEpisodeIds, setSelectedDetailEpisodeIds] = useState<string[]>([]);
  const [isDetailEpisodeSelectionMode, setIsDetailEpisodeSelectionMode] = useState(false);
  const [browserPlaybackStreamType, setBrowserPlaybackStreamType] = useState<BrowserPlaybackType>("hls");
  const [livePlaybackStreamType, setLivePlaybackStreamType] = useState<BrowserPlaybackType>("hls");
  const [activePlaybackTarget, setActivePlaybackTarget] = useState<PlaybackTarget>("browser");
  const [playerReturnView, setPlayerReturnView] = useState<"detail" | "home" | "live">("home");
  const [isLoadingLive, setIsLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const detailReturnViewRef = useRef<DetailReturnView>("library");
  const searchReturnFocusIndexRef = useRef(0);
  const homeReturnFocusIndexRef = useRef(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const queueTitleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const queueTitleInputRef = useRef<HTMLInputElement | null>(null);
  const queueKeyboardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const playlistPickerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const detailActionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const detailLineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const sourceMatchRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const settingsActionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const sourceSettingsActionRefs = useRef<Array<HTMLElement | null>>([]);
  const settingsSectionTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const settingsTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const subscriptionActionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const subscriptionTypeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const homeShelfTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const homeSourceTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const homeCategoryTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const homeRecentSearchRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const categoryRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const libraryFilterRefs = useRef<Array<HTMLSelectElement | null>>([]);
  const pagerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const playbackSessionRef = useRef<PlaybackSession | null>(null);
  const playbackProgressSaveRef = useRef<{ key: string; positionSeconds: number } | null>(null);
  const playerPausedRef = useRef(false);
  const playerVolumePercentRef = useRef(DEFAULT_PLAYBACK_PREFERENCES.volumePercent);
  const playerStatusRef = useRef<PlayerStatus>(STOPPED_PLAYER_STATUS);
  const playbackPreferencesRef = useRef<PlaybackPreferences>(DEFAULT_PLAYBACK_PREFERENCES);
  const activePlaybackPlanRef = useRef<PlaybackPlan | null>(null);
  const activeQueueItemIdRef = useRef<string | null>(null);
  const continuePlaybackAfterEndRef = useRef<() => Promise<void>>(async () => undefined);
  const hasHandledDisplayPlaybackEndRef = useRef(false);
  const openEpisodeSelectorRef = useRef<(() => void) | null>(null);
  const playEpisodeRef = useRef<PlayEpisodeFromController | null>(null);
  const playbackIntentVersionRef = useRef(0);
  const playerControlVersionRef = useRef(0);
  const seekPlayerRef = useRef<((seconds: number) => void | Promise<void>) | null>(null);
  const togglePlayerPausedRef = useRef<(() => void | Promise<void>) | null>(null);
  const volumePreferenceSaveVersionRef = useRef(0);
  const searchHistoryRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchCommandRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchKeyboardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchCandidateRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchSourceRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchKeywordValueRef = useRef("");
  const liveGroupRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const liveChannelRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const liveSourceRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const liveProgramRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const livePreviewRequestRef = useRef<{ key: string; promise: Promise<LiveStream> } | null>(null);
  const browserPlaybackRequestRef = useRef<BrowserPlaybackRequest | null>(null);
  const browserPlaybackFallbackRef = useRef<number | null>(null);
  const {
    categories,
    configuredHomeShelves,
    homeShelves,
    invalidateSourceMediaItems,
    isLoadingLibrary,
    isLoadingHomeShelves,
    libraryError,
    libraryFolderStack,
    libraryPage,
    mediaItems,
    openLibraryFolder,
    closeLibraryFolder,
    browseHomeSource,
    selectedCategoryId,
    selectedCategoryFilters,
    selectedSource,
    selectedSourceId,
    selectedSubscriptionId,
    reloadSources,
    replaceConfiguredHomeShelves,
    selectHomeSource,
    setIsLoadingLibrary,
    setLibraryError,
    setLibraryPage,
    setCategoryFilter,
    setSelectedCategoryId,
    setSelectedSourceId,
    sources
  } = useMediaCatalog(selectedHomeShelfIndex);
  const { closeDetail: clearMediaDetail, detail, isOpeningDetail, openDetail: requestMediaDetail, setDetail } = useMediaDetailController();
  const detailEpisodeLines = useMemo(() => groupEpisodesByLine(detail?.episodes ?? []), [detail?.episodes]);
  const selectedDetailLine = detailEpisodeLines.find((line) => line.id === selectedDetailLineId) ?? detailEpisodeLines[0];
  const detailEpisodeEntries = selectedDetailLine?.entries ?? [];
  const { persistPlaybackPlaylists, persistPlaybackQueue, playbackPlaylists, playbackQueue, playbackQueueRef, queueMessage, setQueueMessage } =
    usePlaybackPlaylistsController();
  const {
    canLoadMoreSearchResults,
    cancelSearchWork,
    isLoadingSearch,
    isSearchResultMode,
    loadMoreSearchResults,
    resetSearchResults,
    retrySearchSource,
    searchError,
    searchHistory,
    searchSourceBuckets,
    searchedSourceCount,
    selectedSearchSourceId,
    setIsSearchResultMode,
    setSearchError,
    setSelectedSearchSourceId,
    submitSearch: runSearch,
    totalSearchSourceCount,
    visibleSearchResults
  } = useSearchController({
    selectedSourceId,
    selectedSubscriptionId,
    setFocusIndex,
    setSearchFocusArea,
    sources
  });
  const homeShelfSettings = useHomeShelfSettings({
    configuredHomeShelves,
    replaceConfiguredHomeShelves,
    saveDefaultHomeShelf: async (sourceId, categoryId, subscriptionId) => {
      await selectHomeSource(sourceId, categoryId, subscriptionId);
    },
    selectedCategoryId,
    selectedSourceId,
    selectedSubscriptionId,
    setSettingsActionFocusIndex,
    setSettingsFocusArea,
    setSettingsMessage,
    sourceSettingsSection,
    settingsTab,
    sources,
    view
  });
  useEffect(
    () =>
      schedulePinyinInputPreload(() => {
        void preloadPinyinSearchInputEngine().catch(() => undefined);
      }),
    []
  );
  const sourceNamesById = useMemo(
    () => Object.fromEntries(sources.map((source) => [buildSourceScopeKey(source.id, source.subscriptionId), source.name])),
    [sources]
  );
  const resetSearchResultSelection = () => {
    setSelectedSearchResultKeys([]);
    setIsSearchResultSelectionMode(false);
  };
  const {
    clearSearchKeyword,
    closeSearchKeyboard,
    commitSubmittedSearchKeyword,
    deleteSearchKeyword,
    hideTitleSuggestions,
    inputRef: searchInputRef,
    isSearchKeyboardOpen,
    nextTitleSuggestionPage,
    openSearchKeyboard,
    pressSearchKeyboardKey,
    previousTitleSuggestionPage,
    resetSearchKeyboardImeSelection,
    searchInputMode,
    searchKeyword,
    selectTitleSuggestionByIndex,
    setIsSearchKeyboardOpen,
    titleSuggestionHasNextPage,
    titleSuggestionHasPreviousPage,
    titleSuggestionPage,
    titleSuggestionPageCount,
    updateSearchKeyword,
    visibleTitleSuggestions
  } = useSearchInputController({
    cancelSearchWork,
    isSearchResultMode,
    resetSearchResultMode: () => {
      setIsSearchResultMode(false);
    },
    resetSearchResults,
    resetSearchResultSelection,
    searchFocusArea,
    setFocusIndex,
    setSearchFocusArea,
    submitSearch: (keyword) => {
      resetSearchResultSelection();
      return runSearch(keyword ?? searchKeywordValueRef.current);
    },
    view
  });
  searchKeywordValueRef.current = searchKeyword;
  const submitSearch = async (nextKeyword?: string, sourceIdOverride?: string) => {
    const keyword = (nextKeyword ?? searchInputRef.current?.value ?? searchKeyword).trim();
    if (keyword) {
      commitSubmittedSearchKeyword(keyword);
      setIsSearchKeyboardOpen(false);
      resetSearchResultSelection();
    } else {
      setIsSearchKeyboardOpen(true);
    }
    await runSearch(keyword, sourceIdOverride);
  };
  const searchKeyboardKeys = useMemo(() => getSearchKeyboardKeys(searchInputMode), [searchInputMode]);
  const playlistKeyboardKeys = useMemo(() => searchKeyboardKeys.map((key) => (key === "搜索" ? "完成" : key)), [searchKeyboardKeys]);
  const updatePlaylistNameInput = (value: string) => {
    setPlaylistNameInput((current) => {
      if (current !== value) {
        setPlaylistTitleRawInput("");
      }
      return value;
    });
  };
  const applyPlaylistTitleComposingKey = (key: string) => {
    if (/^[A-Z0-9]$/.test(key)) {
      setPlaylistTitleRawInput((current) => `${current}${key.toLowerCase()}`);
      return;
    }

    if (key === "退格") {
      setPlaylistTitleRawInput((current) => current.slice(0, -1));
    }
  };
  const commitRawPlaylistTitleInput = () => {
    if (!playlistTitleRawInput) {
      return;
    }

    setPlaylistNameInput((current) => `${current}${playlistTitleRawInput}`);
    setPlaylistTitleRawInput("");
  };
  const applyPlaylistTitleFallbackKey = (key: string, options: { replacePrevious?: boolean }) => {
    if (key === "退格") {
      setPlaylistNameInput((current) => current.slice(0, -1));
      setPlaylistTitleRawInput((current) => current.slice(0, -1));
      return;
    }

    if (key === "空格") {
      setPlaylistNameInput((current) => (options.replacePrevious ? `${current.slice(0, -1)} ` : `${current} `));
      setPlaylistTitleRawInput("");
      return;
    }

    if (key === "清空") {
      setPlaylistNameInput("");
      setPlaylistTitleRawInput("");
      return;
    }

    if (key === "回车") {
      commitRawPlaylistTitleInput();
      return;
    }

    if (!/^[A-Z0-9]$/.test(key)) {
      return;
    }

    setPlaylistNameInput((current) => (options.replacePrevious ? `${current.slice(0, -1)}${key}` : `${current}${key}`));
    setPlaylistTitleRawInput("");
  };
  const applyPlaylistKeyboardFocusPreference = (focusKeyboard: boolean, index?: number) => {
    if (focusKeyboard) {
      setQueueFocusArea("keyboard");
      if (typeof index === "number") {
        setFocusIndex(index);
      }
      return;
    }

    setQueueFocusArea("title");
    queueTitleInputRef.current?.focus();
  };
  const playlistTitleKeyboardInput = useScreenKeyboardInputController({
    inputRef: queueTitleInputRef,
    onComposingKey: applyPlaylistTitleComposingKey,
    onFallbackKey: applyPlaylistTitleFallbackKey,
    onFocusPreference: applyPlaylistKeyboardFocusPreference,
    onKeyboardOpen: () => setIsPlaylistKeyboardOpen(true),
    onRawEnter: commitRawPlaylistTitleInput
  });
  const startPlaylistNameEditing = () => {
    setIsPlaylistNameEditing(true);
    setIsPlaylistKeyboardOpen(true);
    setQueueFocusArea("keyboard");
    setFocusIndex(0);
  };
  const finishPlaylistNameEditing = () => {
    commitRawPlaylistTitleInput();
    playlistTitleKeyboardInput.resetImeSelection();
    setPlaylistTitleRawInput("");
    setIsPlaylistKeyboardOpen(false);
    setIsPlaylistNameEditing(false);
    setQueueFocusArea("title");
    setFocusIndex(0);
  };
  const pressPlaylistKeyboardKey = (key: string, index: number, options?: { focusKeyboard?: boolean }) => {
    if (key === "完成") {
      finishPlaylistNameEditing();
      return;
    }

    playlistTitleKeyboardInput.pressScreenKeyboardKey(key, index, options);
  };
  const { favorites, history, isFavorite, playbackProgress, recordHistory, recordPlaybackProgress, removeHistoryItems, toggleFavorite } =
    useMediaLibraryState();
  const {
    error: sourceMatchError,
    isLoading: isLoadingSourceMatches,
    matches: detailSourceMatches
  } = useDetailSourceMatches(detail, sources, view === "detail" || view === "player");
  const { preResolveEpisode, preResolveFirstEpisode, resolveEpisodePlayUrl } = useResolvedPlayCache();

  const checkForUpdates = useCallback(async (manual: boolean) => {
    setIsCheckingUpdate(true);
    setUpdateCheckError(null);
    try {
      const result = await fetchLatestRelease({ refresh: manual });
      setReleaseUpdate(result);
      if (manual) {
        setSettingsMessage(result.updateAvailable ? `发现新版本 ${result.latestVersion}` : `当前已是最新版本 ${result.currentVersion}`);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "检查更新失败";
      setUpdateCheckError(message);
      if (manual) {
        setSettingsMessage(message);
      }
    } finally {
      setIsCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    clearMediaDetail();
  }, [clearMediaDetail, selectedSourceId]);

  useEffect(() => {
    let isMounted = true;
    fetchSettings()
      .then((settings) => {
        if (isMounted) {
          subscriptionDraftEditedRef.current = false;
          setSubscriptionDraft(settings.subscriptionUrl);
          setSubscriptionType(settings.subscriptionType);
          setSubscriptions(settings.subscriptions);
          playbackPreferencesRef.current = settings.playbackPreferences;
          setPlaybackPreferences(settings.playbackPreferences);
          playerVolumePercentRef.current = settings.playbackPreferences.volumePercent;
          setPlayerVolumePercent(settings.playbackPreferences.volumePercent);
          setTvUiPreferences(settings.tvUiPreferences);
          setUpdatePreferences(settings.updatePreferences ?? DEFAULT_UPDATE_PREFERENCES);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (isMounted) {
          setSettingsLoaded(true);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!settingsLoaded || !updatePreferences.checkForUpdates) {
      automaticUpdateCheckStartedRef.current = false;
      return;
    }
    if (automaticUpdateCheckStartedRef.current) {
      return;
    }

    automaticUpdateCheckStartedRef.current = true;
    void checkForUpdates(false);
  }, [checkForUpdates, settingsLoaded, updatePreferences.checkForUpdates]);

  useEffect(() => {
    let isMounted = true;
    fetchAppHealth()
      .then((health) => {
        if (isMounted) {
          setAppHealth(health);
        }
      })
      .catch(() => undefined);
    fetchSystemInfo()
      .then((info) => {
        if (isMounted) {
          setSystemInfo(info);
        }
      })
      .catch(() => undefined);

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const playlist = activePlaybackPlaylist(playbackPlaylists);
    setPlaylistNameInput(playlist.name);
    setPlaylistTitleRawInput("");
  }, [playbackPlaylists.currentPlaylistId, playbackPlaylists.playlists]);

  useEffect(() => {
    playbackSessionRef.current = playbackSession;
  }, [playbackSession]);

  useEffect(() => {
    const item = playbackSession?.item;
    if (!item?.title) {
      setPlaybackSkipRule(null);
      return;
    }

    let isMounted = true;
    fetchPlaybackSkipRule(item.title, {
      mediaId: item.id,
      sourceId: item.sourceId,
      subscriptionId: item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID
    })
      .then((rule) => {
        if (isMounted) {
          setPlaybackSkipRule(rule);
        }
      })
      .catch((error: unknown) => {
        if (isMounted) {
          setPlaybackSkipRule(null);
          setPlayerMessage(error instanceof Error ? error.message : "片头片尾读取失败");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [playbackSession?.item.id, playbackSession?.item.sourceId, playbackSession?.item.title]);

  useEffect(() => {
    playerStatusRef.current = playerStatus;
  }, [playerStatus]);

  useEffect(() => {
    playerVolumePercentRef.current = playerVolumePercent;
  }, [playerVolumePercent]);

  useEffect(() => {
    playbackPreferencesRef.current = playbackPreferences;
  }, [playbackPreferences]);

  useEffect(() => {
    if (activePlaybackTarget === "browser") {
      if (view !== "player") {
        return;
      }

      const inPageStreamUrl = livePlaybackChannel ? livePlaybackStreamUrl : browserPlaybackStreamUrl;
      if (inPageStreamUrl) {
        const browserStatus = {
          ...STOPPED_PLAYER_STATUS,
          positionSeconds: livePlaybackChannel ? 0 : browserPlaybackStartPositionSeconds,
          running: true,
          url: inPageStreamUrl
        };
        playerStatusRef.current = browserStatus;
        playerPausedRef.current = false;
        setPlayerStatus(browserStatus);
        return;
      }
      return;
    }

    if (view !== "player" && !livePlaybackChannel && !playbackSession) {
      return;
    }

    let isMounted = true;
    let isRequestPending = false;
    const refreshStatus = () => {
      if (isRequestPending) {
        return;
      }
      isRequestPending = true;
      const requestVersion = playerControlVersionRef.current;
      fetchPlayerStatus()
        .then((status) => {
          if (isMounted && requestVersion === playerControlVersionRef.current) {
            const previousStatus = playerStatusRef.current;
            playerStatusRef.current = status;
            playerPausedRef.current = status.paused;
            setPlayerStatus(status);
            const session = playbackSessionRef.current;
            if (session && status.running) {
              savePlaybackProgressSnapshotWhenNeeded(session, status);
            }
            if (status.running) {
              hasHandledDisplayPlaybackEndRef.current = false;
            }
            if (status.error && !status.running) {
              setPlayerFailure(
                createPlayerFailure({
                  detail: status.error,
                  errorCode: "playback_status_failed",
                  message: "播放器没有继续运行",
                  title: "播放失败"
                })
              );
              setPlayerMessage(status.error);
              return;
            }
            if (previousStatus.running && !status.running && status.endReason === "eof" && session && !hasHandledDisplayPlaybackEndRef.current) {
              hasHandledDisplayPlaybackEndRef.current = true;
              void continuePlaybackAfterEndRef.current();
              return;
            }
            setPlayerMessage(null);
          }
        })
        .catch((error: unknown) => {
          if (isMounted && requestVersion === playerControlVersionRef.current) {
            setPlayerMessage(error instanceof Error ? error.message : "播放器状态读取失败");
          }
        })
        .finally(() => {
          isRequestPending = false;
        });
    };

    refreshStatus();
    const timer = window.setInterval(refreshStatus, 1000);
    return () => {
      isMounted = false;
      window.clearInterval(timer);
    };
  }, [activePlaybackTarget, browserPlaybackStartPositionSeconds, browserPlaybackStreamUrl, livePlaybackChannel, livePlaybackStreamUrl, playbackSession, view]);

  useEffect(() => {
    const availableKeys = new Set(history.map(historyItemKey));
    setSelectedHistoryKeys((current) => current.filter((key) => availableKeys.has(key)));
  }, [history]);

  const readPlayerVideoElement = (): HTMLVideoElement | null =>
    typeof document === "undefined" ? null : document.querySelector<HTMLVideoElement>(".player-video");
  const dispatchPlaybackKeyboardEvent = (key: RemoteControlKey | "Enter") => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key
      })
    );
  };
  openEpisodeSelectorRef.current = () => {
    if (!playbackSessionRef.current) {
      return;
    }

    setView("player");
    // 选集抽屉状态属于 PlayerView，遥控事件用显式信号打开，避免跨视图模拟键盘事件丢失。
    setEpisodeSelectorRequestId((current) => current + 1);
  };

  const {
    activePlaybackQueueIndex,
    canPlayNextQueueItem,
    canPlayPreviousQueueItem,
    continuePlaybackAfterEnd,
    isPlaybackQueueActive,
    playEpisodeByNumber,
    playPlaybackQueueItem,
    playPlaybackQueueItemAt,
    playRelativePlaybackQueueItem,
    playbackEpisodeSelectorEpisodes,
    readBrowserResumePositionSeconds,
    saveCurrentPlaybackProgress,
    savePlaybackProgressSnapshot,
    savePlaybackProgressSnapshotWhenNeeded
  } = usePlaybackController({
    activePlaybackTarget,
    activeQueueItemIdRef,
    detail,
    dispatchKeyboardEvent: dispatchPlaybackKeyboardEvent,
    openEpisodeSelector: () => openEpisodeSelectorRef.current?.(),
    persistPlaybackQueue,
    playbackProgress,
    playbackProgressSaveRef,
    playbackIntentVersionRef,
    playbackQueue,
    playbackQueueRef,
    playbackSessionRef,
    playEpisodeRef,
    playerPausedRef,
    playerStatusRef,
    readPlayerVideoElement,
    recordPlaybackProgress,
    seekPlayer: (seconds) => seekPlayerRef.current?.(seconds),
    setDetail,
    setPlaybackStatus,
    setPlayerStatus,
    togglePlayerPaused: () => togglePlayerPausedRef.current?.()
  });
  continuePlaybackAfterEndRef.current = continuePlaybackAfterEnd;

  const canControlPlayerVideoElement = (): boolean => typeof navigator === "undefined" || !navigator.userAgent.toLowerCase().includes("jsdom");

  const applyBrowserPlayerStatus = (patch: Partial<PlayerStatus>) => {
    const currentStatus = playerStatusRef.current;
    const nextStatus = {
      ...currentStatus,
      ...patch,
      url: patch.url ?? (currentStatus.url || livePlaybackStreamUrl || browserPlaybackStreamUrl)
    };
    playerControlVersionRef.current += 1;
    playerPausedRef.current = nextStatus.paused;
    playerStatusRef.current = nextStatus;
    setPlayerStatus(nextStatus);
    setPlayerFailure(null);
    setPlayerMessage(null);
  };

  useEffect(() => {
    if (view !== "player") {
      return;
    }

    const timer = window.setInterval(saveCurrentPlaybackProgress, 5000);
    return () => window.clearInterval(timer);
  }, [view]);

  const loadPlaybackSettings = async () => {
    setIsLoadingPlaybackSettings(true);
    try {
      const [runtime, passthrough, display] = await Promise.all([fetchPlayerRuntimeInfo(), fetchDevicePassthrough(), fetchSystemDisplaySettings()]);
      setPlayerRuntime(runtime);
      setDevicePassthrough(passthrough);
      setSystemDisplay(display);
      setSystemDisplayDraft(display.settings);
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "播放设置加载失败");
    } finally {
      setIsLoadingPlaybackSettings(false);
    }
  };

  const refreshSystemLogs = async (showMessage = false) => {
    try {
      setSystemLogs(await fetchSystemLogs());
      if (showMessage) {
        setSettingsMessage("日志已刷新");
      }
    } catch {
      if (showMessage) {
        setSettingsMessage("日志刷新失败");
      }
    }
  };

  const loadDiagnosticsSettings = async () => {
    const [runtimeResult, passthroughResult, displayResult, infoResult, logsResult] = await Promise.allSettled([
      fetchPlayerRuntimeInfo(),
      fetchDevicePassthrough(),
      fetchSystemDisplaySettings(),
      fetchSystemInfo(),
      fetchSystemLogs()
    ]);
    let failed = false;

    if (runtimeResult.status === "fulfilled") {
      setPlayerRuntime(runtimeResult.value);
    } else {
      failed = true;
    }

    if (passthroughResult.status === "fulfilled") {
      setDevicePassthrough(passthroughResult.value);
    } else {
      failed = true;
    }

    if (displayResult.status === "fulfilled") {
      setSystemDisplay(displayResult.value);
      setSystemDisplayDraft(displayResult.value.settings);
    } else {
      failed = true;
    }

    if (infoResult.status === "fulfilled") {
      setSystemInfo(infoResult.value);
    } else {
      failed = true;
    }

    if (logsResult.status === "fulfilled") {
      setSystemLogs(logsResult.value);
    } else {
      failed = true;
    }

    if (failed) {
      setSettingsMessage("部分诊断信息加载失败");
    }
  };

  useEffect(() => {
    if (view === "settings" && settingsTab === "playback") {
      void loadPlaybackSettings();
    }
    if (view === "settings" && settingsTab === "diagnostics") {
      void loadDiagnosticsSettings();
    }
  }, [settingsTab, view]);

  useEffect(() => {
    if (view !== "live" || liveGroups.length > 0) {
      return;
    }

    let isMounted = true;
    setIsLoadingLive(true);
    setLiveError(null);
    fetchLiveGroups(liveGroupPassword || undefined)
      .then((groups) => {
        if (!isMounted) {
          return;
        }
        setLiveGroups(groups);
        setSelectedLiveGroupId((current) => (groups.some((group) => group.id === current) ? current : (groups[0]?.id ?? "")));
        if (groups.length === 0) {
          setLiveChannels([]);
          setPreviewLiveChannelId("");
        }
      })
      .catch((error: unknown) => {
        if (!isMounted) {
          return;
        }
        setLiveGroups([]);
        setLiveChannels([]);
        setPreviewLiveChannelId("");
        setLiveError(error instanceof Error ? error.message : "直播分组加载失败");
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingLive(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [liveGroupPassword, liveGroups.length, view]);

  useEffect(() => {
    if (view !== "live" || !selectedLiveGroupId) {
      return;
    }

    const selectedGroup = liveGroups.find((group) => group.id === selectedLiveGroupId);
    const groupName = selectedGroup?.name ?? selectedLiveGroupId;
    let isMounted = true;
    setIsLoadingLive(true);
    setLiveError(null);
    fetchLiveChannels(groupName, undefined, liveGroupPassword || undefined)
      .then((channels) => {
        if (!isMounted) {
          return;
        }
        setLiveChannels(channels);
        setFocusIndex((current) => Math.max(0, Math.min(current, Math.max(channels.length - 1, 0))));
        setPreviewLiveChannelId((current) => (channels.some((channel) => channel.id === current) ? current : (channels[0]?.id ?? "")));
      })
      .catch((error: unknown) => {
        if (!isMounted) {
          return;
        }
        setLiveChannels([]);
        setPreviewLiveChannelId("");
        setLiveError(error instanceof Error ? error.message : "直播频道加载失败");
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingLive(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [liveGroupPassword, liveGroups, selectedLiveGroupId, view]);

  // 页面导航属于用户的新意图。先使尚未完成的播放解析失效，避免迟到的失败结果把当前页面切回播放器。
  const invalidatePendingPlaybackIntent = () => {
    playbackIntentVersionRef.current += 1;
  };

  const openSettings = () => {
    invalidatePendingPlaybackIntent();
    setView("settings");
    setHomeFocusArea("tiles");
    setSettingsTab("subscription");
    // 订阅列表可能很长，入口先聚焦顶部分类标签，避免焦点落到页面底部的“单仓”并带动整页滚动。
    setSettingsFocusArea("tabs");
    setSettingsActionFocusIndex(0);
    setSubscriptionTypeFocusIndex(0);
    setSettingsMessage(null);
    setFocusIndex(0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    void fetchAppHealth()
      .then(setAppHealth)
      .catch(() => undefined);
    void fetchSystemInfo()
      .then(setSystemInfo)
      .catch(() => undefined);
  };

  const openSearch = (returnView: "home" | "library" = "home") => {
    invalidatePendingPlaybackIntent();
    void preloadPinyinSearchInputEngine().catch(() => undefined);
    resetSearchKeyboardImeSelection();
    setView("search");
    setSearchReturnView(returnView);
    setHomeFocusArea("tiles");
    setSearchFocusArea("input");
    setIsSearchKeyboardOpen(true);
    setIsSearchResultMode(false);
    setFocusIndex(0);
  };

  const openHistory = () => {
    invalidatePendingPlaybackIntent();
    setView("history");
    setHomeFocusArea("tiles");
    setSelectedHistoryKeys([]);
    setIsHistorySelectionMode(false);
    setHistoryMessage(null);
    setFocusIndex(0);
  };

  const openQueue = () => {
    invalidatePendingPlaybackIntent();
    setView("queue");
    setHomeFocusArea("tiles");
    setQueueFocusArea("title");
    setIsPlaylistNameEditing(false);
    setIsPlaylistKeyboardOpen(false);
    setPlaylistTitleRawInput("");
    setFocusIndex(0);
  };

  const toggleDetailEpisodeSelection = (episode: Episode) => {
    setIsDetailEpisodeSelectionMode(true);
    setSelectedDetailEpisodeIds((current) =>
      current.includes(episode.id) ? current.filter((episodeId) => episodeId !== episode.id) : [...current, episode.id]
    );
  };

  const buildPlaybackQueueItem = (targetDetail: MediaDetail, episode: Episode, addedAt: string): PlaybackQueueItem => ({
    id: `${targetDetail.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${targetDetail.sourceId}:${targetDetail.id}:${episode.id}`,
    subscriptionId: targetDetail.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID,
    sourceId: targetDetail.sourceId,
    mediaId: targetDetail.id,
    title: targetDetail.title,
    coverUrl: targetDetail.coverUrl,
    episodeId: episode.id,
    episodeTitle: episode.title,
    playUrl: episode.playUrl,
    playFrom: episode.playFrom,
    sourceName:
      sources.find((source) => source.id === targetDetail.sourceId && source.subscriptionId === targetDetail.subscriptionId)?.name ?? selectedSource?.name,
    addedAt
  });

  const clearPendingPlaylistSelection = (source: PendingPlaylistAdd["source"]) => {
    if (source === "detail") {
      setSelectedDetailEpisodeIds([]);
      setIsDetailEpisodeSelectionMode(false);
      return;
    }

    setSelectedSearchResultKeys([]);
    setIsSearchResultSelectionMode(false);
  };

  const confirmPlaylistAdd = async (playlistId: string, pendingAdd: PendingPlaylistAdd | null = pendingPlaylistAdd) => {
    const targetPlaylist = playbackPlaylists.playlists.find((playlist) => playlist.id === playlistId);
    if (!pendingAdd || !targetPlaylist) {
      setQueueMessage("播放列表不存在");
      return;
    }

    const updatedAt = new Date().toISOString();
    await persistPlaybackPlaylists(appendItemsToPlaylist(playbackPlaylists, playlistId, pendingAdd.items, updatedAt));
    clearPendingPlaylistSelection(pendingAdd.source);
    setPendingPlaylistAdd(null);
    setPlaylistPickerFocusIndex(0);
    setQueueMessage(`已加入播放列表 ${pendingAdd.count} 集 · ${targetPlaylist.name}`);
  };

  const requestAddItemsToPlaylist = async (pendingAdd: PendingPlaylistAdd) => {
    if (playbackPlaylists.playlists.length > 1) {
      const activePlaylistIndex = Math.max(
        0,
        playbackPlaylists.playlists.findIndex((playlist) => playlist.id === playbackPlaylists.currentPlaylistId)
      );
      setPendingPlaylistAdd(pendingAdd);
      setPlaylistPickerFocusIndex(activePlaylistIndex);
      return;
    }

    const playlistId = playbackPlaylists.playlists[0]?.id ?? playbackPlaylists.currentPlaylistId;
    await confirmPlaylistAdd(playlistId, pendingAdd);
  };

  const addSelectedDetailEpisodesToQueue = async () => {
    if (!detail) {
      return;
    }

    const selectedIdSet = new Set(selectedDetailEpisodeIds);
    const selectedEpisodes = detail.episodes.filter((episode) => selectedIdSet.has(episode.id));
    if (selectedEpisodes.length === 0) {
      setQueueMessage("请先选择剧集");
      return;
    }

    const addedAt = new Date().toISOString();
    await requestAddItemsToPlaylist({
      count: selectedEpisodes.length,
      items: selectedEpisodes.map((episode) => buildPlaybackQueueItem(detail, episode, addedAt)),
      source: "detail"
    });
  };

  const toggleSearchResultSelection = (item: MediaItem) => {
    const key = mediaItemKey(item);
    setIsSearchResultSelectionMode(true);
    setSelectedSearchResultKeys((current) => (current.includes(key) ? current.filter((itemKey) => itemKey !== key) : [...current, key]));
  };

  const addSelectedSearchResultsToQueue = async () => {
    const selectedKeySet = new Set(selectedSearchResultKeys);
    const selectedItems = visibleSearchResults.filter((item) => selectedKeySet.has(mediaItemKey(item)));
    if (selectedItems.length === 0) {
      setQueueMessage("请先选择搜索结果");
      return;
    }

    const addedAt = new Date().toISOString();
    const queueItems: PlaybackQueueItem[] = [];
    let addedCount = 0;
    for (const item of selectedItems) {
      try {
        const nextDetail = await fetchMediaDetail(item.sourceId, item.id, item.subscriptionId);
        for (const episode of nextDetail.episodes) {
          const queueItem = buildPlaybackQueueItem(nextDetail, episode, addedAt);
          queueItems.push(queueItem);
          addedCount += 1;
        }
      } catch (error: unknown) {
        setQueueMessage(readErrorMessage(error, "加入播放列表失败"));
      }
    }

    if (addedCount === 0) {
      return;
    }

    await requestAddItemsToPlaylist({
      count: addedCount,
      items: queueItems,
      source: "search"
    });
  };

  const cancelPendingPlaylistAdd = () => {
    setPendingPlaylistAdd(null);
    setPlaylistPickerFocusIndex(0);
  };

  useEffect(() => {
    if (!pendingPlaylistAdd) {
      return;
    }

    const maxIndex = Math.max(0, playbackPlaylists.playlists.length);
    setPlaylistPickerFocusIndex((current) => Math.min(current, maxIndex));
  }, [pendingPlaylistAdd, playbackPlaylists.playlists.length]);

  useEffect(() => {
    if (!pendingPlaylistAdd) {
      return;
    }

    playlistPickerRefs.current[playlistPickerFocusIndex]?.focus({ preventScroll: true });
  }, [pendingPlaylistAdd, playlistPickerFocusIndex]);

  useEffect(() => {
    if (!pendingPlaylistAdd) {
      return;
    }

    const handlePlaylistPickerKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowRight" &&
        event.key !== "Enter" &&
        event.key !== "Escape" &&
        event.key !== "Backspace"
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const maxIndex = Math.max(0, playbackPlaylists.playlists.length);
      if (event.key === "Escape" || event.key === "Backspace") {
        cancelPendingPlaylistAdd();
        return;
      }

      if (event.key === "Enter") {
        const playlist = playbackPlaylists.playlists[playlistPickerFocusIndex];
        if (playlist) {
          void confirmPlaylistAdd(playlist.id);
        } else {
          cancelPendingPlaylistAdd();
        }
        return;
      }

      const direction = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
      setPlaylistPickerFocusIndex((current) => (current + direction + maxIndex + 1) % (maxIndex + 1));
    };

    window.addEventListener("keydown", handlePlaylistPickerKeyDown, true);
    return () => window.removeEventListener("keydown", handlePlaylistPickerKeyDown, true);
  }, [pendingPlaylistAdd, playbackPlaylists.playlists, playlistPickerFocusIndex]);

  const changePlaybackQueueMode = async (mode: PlaybackQueueMode) => {
    await persistPlaybackQueue({
      ...playbackQueue,
      mode,
      updatedAt: new Date().toISOString()
    });
  };

  const clearPlaybackQueue = async () => {
    await persistPlaybackQueue({
      currentIndex: 0,
      items: [],
      mode: playbackQueue.mode,
      updatedAt: new Date().toISOString()
    });
  };

  const createPlaybackPlaylist = async (name: string) => {
    const playlistName = name.trim();
    if (!playlistName) {
      setQueueMessage("请输入播放列表名称");
      return;
    }

    const now = new Date().toISOString();
    const playlist: PlaybackPlaylist = {
      ...emptyPlaybackQueue(),
      createdAt: now,
      id: createPlaybackPlaylistId(),
      name: playlistName,
      updatedAt: now
    };
    activeQueueItemIdRef.current = null;
    await persistPlaybackPlaylists({
      currentPlaylistId: playlist.id,
      playlists: [...playbackPlaylists.playlists, playlist],
      updatedAt: now
    });
    setQueueMessage(`已新建播放列表 ${playlistName}`);
  };

  const renamePlaybackPlaylist = async (name: string) => {
    const playlistName = name.trim();
    if (!playlistName) {
      setQueueMessage("请输入播放列表名称");
      return;
    }

    const now = new Date().toISOString();
    await persistPlaybackPlaylists({
      currentPlaylistId: playbackPlaylists.currentPlaylistId,
      playlists: playbackPlaylists.playlists.map((playlist) =>
        playlist.id === playbackPlaylists.currentPlaylistId ? { ...playlist, name: playlistName, updatedAt: now } : playlist
      ),
      updatedAt: now
    });
    setQueueMessage(`已重命名为 ${playlistName}`);
  };

  const deletePlaybackPlaylist = async () => {
    if (playbackPlaylists.playlists.length <= 1) {
      setQueueMessage("至少保留一个播放列表");
      return;
    }

    const now = new Date().toISOString();
    const remainingPlaylists = playbackPlaylists.playlists.filter((playlist) => playlist.id !== playbackPlaylists.currentPlaylistId);
    const nextPlaylist = remainingPlaylists[0] ?? createDefaultPlaybackPlaylist();
    activeQueueItemIdRef.current = null;
    await persistPlaybackPlaylists({
      currentPlaylistId: nextPlaylist.id,
      playlists: remainingPlaylists.length > 0 ? remainingPlaylists : [nextPlaylist],
      updatedAt: now
    });
    setQueueMessage("已删除播放列表");
  };

  const switchPlaybackPlaylist = async (playlistId: string) => {
    if (playlistId === playbackPlaylists.currentPlaylistId || !playbackPlaylists.playlists.some((playlist) => playlist.id === playlistId)) {
      return;
    }

    activeQueueItemIdRef.current = null;
    await persistPlaybackPlaylists({
      ...playbackPlaylists,
      currentPlaylistId: playlistId,
      updatedAt: new Date().toISOString()
    });
  };

  const removePlaybackQueueItem = async (targetItem: PlaybackQueueItem) => {
    const nextItems = playbackQueue.items.filter((item) => item.id !== targetItem.id);
    await persistPlaybackQueue({
      currentIndex: nextItems.length === 0 ? 0 : Math.min(playbackQueue.currentIndex, nextItems.length - 1),
      items: nextItems,
      mode: playbackQueue.mode,
      updatedAt: new Date().toISOString()
    });
  };

  const movePlaybackQueueItem = async (targetItem: PlaybackQueueItem, direction: "down" | "up") => {
    const currentQueue = playbackQueueRef.current;
    const currentIndex = currentQueue.items.findIndex((item) => item.id === targetItem.id);
    const targetIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= currentQueue.items.length) {
      return;
    }

    const currentPlayingItem = currentQueue.items[currentQueue.currentIndex];
    const nextItems = [...currentQueue.items];
    const [movedItem] = nextItems.splice(currentIndex, 1);
    nextItems.splice(targetIndex, 0, movedItem);
    const nextCurrentIndex = currentPlayingItem ? nextItems.findIndex((item) => item.id === currentPlayingItem.id) : 0;
    await persistPlaybackQueue({
      currentIndex: Math.max(0, nextCurrentIndex),
      items: nextItems,
      mode: currentQueue.mode,
      updatedAt: new Date().toISOString()
    });
  };

  const updateQueueItemAfterSourceSwitch = async (input: {
    currentQueueItemId: string;
    detail: MediaDetail;
    episode: Episode;
  }): Promise<PlaybackQueueItem | null> => {
    const currentQueue = playbackQueueRef.current;
    const itemIndex = currentQueue.items.findIndex((item) => item.id === input.currentQueueItemId);
    if (itemIndex < 0) {
      return null;
    }

    const previousItem = currentQueue.items[itemIndex];
    const replacement = buildPlaybackQueueItem(input.detail, input.episode, previousItem.addedAt);
    const nextItems = [...currentQueue.items];
    nextItems[itemIndex] = replacement;
    await persistPlaybackQueue({
      currentIndex: itemIndex,
      items: nextItems,
      mode: currentQueue.mode,
      updatedAt: new Date().toISOString()
    });
    setQueueMessage(`已更新播放列表来源：${replacement.sourceName ?? replacement.sourceId}`);
    return replacement;
  };

  const closeSearch = () => {
    invalidatePendingPlaybackIntent();
    cancelSearchWork();
    resetSearchKeyboardImeSelection();
    if (searchReturnView === "library") {
      setView("library");
      setLibraryFocusArea("media");
    } else {
      setView("home");
      setHomeFocusArea("tiles");
    }
    setSearchFocusArea("input");
    setIsSearchKeyboardOpen(false);
    setIsSearchResultMode(false);
    setSelectedSearchResultKeys([]);
    setIsSearchResultSelectionMode(false);
    setFocusIndex(0);
  };

  const returnHome = () => {
    invalidatePendingPlaybackIntent();
    cancelSearchWork();
    resetSearchKeyboardImeSelection();
    setView("home");
    setHomeFocusArea("tiles");
    setLibraryFocusArea("media");
    setSearchFocusArea("input");
    setIsSearchKeyboardOpen(false);
    setIsSearchResultMode(false);
    setSelectedSearchResultKeys([]);
    setIsSearchResultSelectionMode(false);
    setLiveFocusArea("groups");
    setLiveSourceFocusIndex(0);
    setLiveProgramFocusIndex(0);
    setSettingsFocusArea("subscriptionType");
    setSelectedHistoryKeys([]);
    setIsHistorySelectionMode(false);
    setHistoryMessage(null);
    clearMediaDetail();
    setSelectedDetailEpisodeIds([]);
    setIsDetailEpisodeSelectionMode(false);
    setLivePlaybackChannel(null);
    setLivePlaybackStreamUrl("");
    setBrowserPlaybackStreamUrl("");
    setPlaybackProgressBaseSeconds(0);
    setFocusIndex(0);
  };

  const openLive = () => {
    invalidatePendingPlaybackIntent();
    setView("live");
    setHomeFocusArea("tiles");
    setLiveFocusArea("groups");
    setLiveGroupFocusIndex(0);
    setLiveSourceFocusIndex(0);
    setLiveProgramFocusIndex(0);
    setFocusIndex(0);
    setLiveError(null);
  };

  const selectLiveGroup = (group: LiveGroup, index: number) => {
    if (group.locked) {
      const password = window.prompt("请输入隐藏直播分组密码", "")?.trim();
      if (!password) return;
      setLiveGroupPassword(password);
      setLiveGroups([]);
      setLiveChannels([]);
      setSelectedLiveGroupId("");
      setPreviewLiveChannelId("");
      setPreviewLiveStream(null);
      setLiveError(null);
      return;
    }
    const isCurrentGroup = group.id === selectedLiveGroupId;
    setSelectedLiveGroupId(group.id);
    setLiveGroupFocusIndex(index);
    setLiveFocusArea("groups");
    setLiveSourceFocusIndex(0);
    setLiveProgramFocusIndex(0);
    setFocusIndex(0);
    if (!isCurrentGroup) {
      setLiveChannels([]);
      setPreviewLiveChannelId("");
      setPreviewLiveStream(null);
      setLivePreviewError(null);
    }
    setLiveError(null);
  };

  const selectLiveChannel = (channel: LiveChannel, index: number) => {
    setLiveFocusArea("channels");
    setFocusIndex(index);
    setLiveSourceFocusIndex(0);
    setPreviewLiveChannelId(channel.id);
    setLiveError(null);
    setLivePreviewError(null);
  };

  const resetPlaybackStreams = () => {
    setBrowserPlaybackStreamUrl("");
    setBrowserPlaybackStartPositionSeconds(0);
    setPlaybackProgressBaseSeconds(0);
    setLivePlaybackStreamUrl("");
    setBrowserPlaybackStreamType("hls");
    setLivePlaybackStreamType("hls");
    browserPlaybackRequestRef.current = null;
  };

  const {
    handlePreviewPlaybackError,
    liveSourceMessage,
    liveSourceStatusById,
    playLiveChannel,
    playLiveSource,
    previewLiveChannel,
    previewLiveChannelIndex,
    previewPlaybackChannel,
    previewLiveSourceId,
    previewLiveSources,
    previewLiveStreamType,
    previewLiveStreamUrl,
    selectLiveSource,
    stopLivePlayback
  } = useLivePlayback({
    activePlaybackPlanRef,
    activeQueueItemIdRef,
    liveChannels,
    livePreviewRequestRef,
    playbackIntentVersionRef,
    playbackSessionRef,
    playerControlVersionRef,
    playerPausedRef,
    playerStatusRef,
    playerVolumePercent,
    previewLiveChannelId,
    previewLiveStream,
    resetPlaybackStreams,
    saveCurrentPlaybackProgress,
    setActivePlaybackTarget,
    setFocusIndex,
    setIsPreparingLivePreview,
    setLiveFocusArea,
    setLivePlaybackChannel,
    setLivePlaybackStreamType,
    setLivePlaybackStreamUrl,
    setLivePreviewError,
    setPlaybackSession,
    setPlaybackSkipRule,
    setPlaybackStatus,
    setPlayerFailure,
    setPlayerMessage,
    setPlayerReturnView,
    setPlayerStatus,
    setPreviewLiveChannelId,
    setPreviewLiveStream,
    setView,
    surfaceMode,
    view
  });
  const selectedLiveSourceIndex = previewLiveSources.findIndex((source) => source.id === previewLiveSourceId);
  useEffect(() => {
    setLiveSourceFocusIndex(selectedLiveSourceIndex >= 0 ? selectedLiveSourceIndex : 0);
  }, [previewLiveChannelId, previewLiveSourceId, selectedLiveSourceIndex]);

  useEffect(() => {
    let active = true;
    setLiveProgramFocusIndex(0);
    setLivePrograms([]);
    setLiveProgramError(null);
    if (view !== "live" || !previewPlaybackChannel?.epgUrl) {
      setIsLoadingLivePrograms(false);
      return () => {
        active = false;
      };
    }

    setIsLoadingLivePrograms(true);
    fetchLivePrograms(previewPlaybackChannel)
      .then((programs) => {
        if (active) setLivePrograms(programs);
      })
      .catch((error: unknown) => {
        if (active) setLiveProgramError(readErrorMessage(error, "节目单加载失败"));
      })
      .finally(() => {
        if (active) setIsLoadingLivePrograms(false);
      });
    return () => {
      active = false;
    };
  }, [previewPlaybackChannel, view]);

  const liveCatchupPrograms = useMemo(() => livePrograms.filter((program) => Boolean(program.catchupUrl)), [livePrograms]);
  const liveVisibleCatchupPrograms = useMemo(() => liveCatchupPrograms.slice(-12), [liveCatchupPrograms]);

  const playLiveProgram = (program: LiveProgram) => {
    if (!previewPlaybackChannel || !program.catchupUrl || previewLiveChannelIndex < 0) return;
    const { lines: _lines, ...singleLineChannel } = previewPlaybackChannel;
    void playLiveChannel({ ...singleLineChannel, url: program.catchupUrl }, previewLiveChannelIndex, {
      message: `正在回看：${program.title}`
    });
  };

  const selectPreviewLiveSource = (source: LiveChannelSource, index: number) => {
    if (!previewLiveChannel) {
      return;
    }
    setLiveFocusArea("sources");
    setLiveSourceFocusIndex(index);
    selectLiveSource(previewLiveChannel, source.id);
  };

  const playPreviewLiveSource = (source: LiveChannelSource) => {
    if (!previewLiveChannel || previewLiveChannelIndex < 0) {
      return;
    }
    void playLiveSource(previewLiveChannel, source.id, previewLiveChannelIndex);
  };

  const { playEpisode, retryEpisodePlayback, switchEpisodeSource } = useEpisodePlayback({
    activePlaybackPlanRef,
    activeQueueItemIdRef,
    api: { resolveEpisodePlayUrl },
    browserPlaybackRequestRef,
    detail,
    playbackSession,
    playbackSessionRef,
    playbackIntentVersionRef,
    playerControlVersionRef,
    playerPausedRef,
    playerStatusRef,
    playerVolumePercent,
    readBrowserResumePositionSeconds,
    recordHistory,
    onSourceResolveSettled: reloadSources,
    onSourceSwitchQueueItem: updateQueueItemAfterSourceSwitch,
    resetPlaybackStreams,
    saveCurrentPlaybackProgress,
    savePlaybackProgressSnapshot,
    selectedSourceName: selectedSource?.name,
    setActivePlaybackTarget,
    setBrowserPlaybackStartPositionSeconds,
    setBrowserPlaybackStreamType,
    setBrowserPlaybackStreamUrl,
    setDetail,
    setIsLoadingLibrary,
    setLivePlaybackChannel,
    setPlaybackProgressBaseSeconds,
    setPlaybackSession,
    setPlaybackStatus,
    setPlayerFailure,
    setPlayerMessage,
    setPlayerReturnView,
    setPlayerStatus,
    setView,
    sources,
    surfaceMode,
    view
  });
  playEpisodeRef.current = playEpisode;

  const openDetail = async (item: MediaItem, returnView: DetailReturnView = "library", returnFocusIndex = 0) => {
    if (item.kind === "folder") {
      if (openLibraryFolder(item)) {
        setView("library");
        setLibraryFocusArea("media");
        setFocusIndex(0);
        setLibraryError(null);
      }
      return;
    }
    detailReturnViewRef.current = returnView;
    if (returnView === "search") {
      searchReturnFocusIndexRef.current = returnFocusIndex;
      setSearchError(null);
    } else if (returnView === "home") {
      homeReturnFocusIndexRef.current = returnFocusIndex;
      setLibraryError(null);
    } else {
      setLibraryError(null);
    }
    const result = await requestMediaDetail(item);
    if (result.status === "stale") {
      return;
    }
    if (result.status === "error") {
      const message = result.error ?? "详情加载失败";
      if (returnView === "search") {
        setSearchError(message);
      } else {
        setLibraryError(message);
      }
      return;
    }

    const nextDetail = result.detail;
    if (!nextDetail) {
      return;
    }
    preResolveFirstEpisode(nextDetail);
    setView("detail");
    setDetailFocusArea("episodes");
    setSelectedDetailLineId("");
    setDetailActionFocusIndex(0);
    setLibraryFocusArea("media");
    setFocusIndex(0);
  };

  const returnSearchInput = () => {
    cancelSearchWork();
    resetSearchKeyboardImeSelection();
    hideTitleSuggestions();
    setIsSearchResultMode(false);
    setSelectedSearchResultKeys([]);
    setIsSearchResultSelectionMode(false);
    setSearchFocusArea("input");
    setIsSearchKeyboardOpen(true);
    setFocusIndex(0);
  };

  const selectSearchHistory = (item: SearchHistoryItem, index: number) => {
    setSearchFocusArea("history");
    setFocusIndex(index);
    updateSearchKeyword(item.keyword);
    const historySourceKey = item.sourceId === SEARCH_ALL_SOURCE_ID ? SEARCH_ALL_SOURCE_ID : buildSourceScopeKey(item.sourceId, item.subscriptionId);
    if (item.sourceId !== SEARCH_ALL_SOURCE_ID && sources.some((source) => buildSourceScopeKey(source.id, source.subscriptionId) === historySourceKey)) {
      setSelectedSourceId(historySourceKey);
    }
    void submitSearch(item.keyword, historySourceKey);
  };

  const selectHomeRecentSearch = (item: SearchHistoryItem, index: number) => {
    setHomeFocusArea("recentSearches");
    setFocusIndex(index);
    openSearch("home");
    selectSearchHistory(item, index);
  };

  const selectSearchKeyword = (keyword: string) => {
    updateSearchKeyword(keyword);
    void submitSearch(keyword);
  };

  const selectSearchCommand = (index: number) => {
    if (isSearchResultMode) {
      if (index === 0) {
        returnSearchInput();
        return;
      }

      if (index === 1) {
        if (isSearchResultSelectionMode) {
          void addSelectedSearchResultsToQueue();
        } else {
          setIsSearchResultSelectionMode(true);
          setSearchFocusArea("results");
          setFocusIndex(0);
        }
        return;
      }

      if (isSearchResultSelectionMode) {
        setSelectedSearchResultKeys([]);
        setIsSearchResultSelectionMode(false);
      } else if (canLoadMoreSearchResults) {
        void loadMoreSearchResults();
      }
      return;
    }

    if (index === 0) {
      void submitSearch();
      return;
    }

    if (index === 1) {
      clearSearchKeyword();
      return;
    }

    deleteSearchKeyword();
  };

  const selectSearchSuggestion = (index: number) => {
    const historyItem = searchHistory[index];
    if (historyItem) {
      selectSearchHistory(historyItem, index);
      return;
    }

    const keyword = HOT_SEARCH_KEYWORDS[index];
    if (keyword) {
      selectSearchKeyword(keyword);
    }
  };

  const selectSearchSource = (index: number) => {
    const source = searchSourceBuckets[index - 1]?.source;
    const sourceId = index === 0 ? SEARCH_ALL_SOURCE_ID : source ? buildSourceScopeKey(source.id, source.subscriptionId) : undefined;
    if (!sourceId) {
      return;
    }

    setSelectedSearchSourceId(sourceId);
    setSearchFocusArea("sources");
    setFocusIndex(index);
  };

  const toggleHistorySelection = (item: WatchHistoryItem) => {
    const key = historyItemKey(item);
    setIsHistorySelectionMode(true);
    setSelectedHistoryKeys((current) => (current.includes(key) ? current.filter((itemKey) => itemKey !== key) : [...current, key]));
  };

  const selectAllHistoryItems = () => {
    setIsHistorySelectionMode(true);
    setSelectedHistoryKeys(history.map(historyItemKey));
  };

  const deleteSelectedHistoryItems = async () => {
    const selectedKeySet = new Set(selectedHistoryKeys);
    const selectedItems = history.filter((item) => selectedKeySet.has(historyItemKey(item)));
    if (selectedItems.length === 0) {
      return;
    }

    await removeHistoryItems(selectedItems);
    setSelectedHistoryKeys([]);
    setIsHistorySelectionMode(false);
  };

  const previousLibraryPage = () => {
    setLibraryPage((current) => Math.max(1, current - 1));
    setLibraryFocusArea("media");
    setFocusIndex(0);
  };

  const nextLibraryPage = () => {
    setLibraryPage((current) => current + 1);
    setLibraryFocusArea("media");
    setFocusIndex(0);
  };

  const resumeHistoryItem = async (item: WatchHistoryItem) => {
    playbackIntentVersionRef.current += 1;
    const intentVersion = playbackIntentVersionRef.current;
    const isCurrentIntent = () => playbackIntentVersionRef.current === intentVersion;
    activeQueueItemIdRef.current = null;
    setIsLoadingLibrary(true);
    setPlaybackStatus("解析中");
    setHistoryMessage("解析中");
    setPlayerMessage(null);
    setLivePlaybackChannel(null);
    try {
      const nextDetail = await fetchMediaDetail(item.sourceId, item.id, item.subscriptionId);
      if (!isCurrentIntent()) {
        return;
      }
      const episode =
        nextDetail.episodes.find((episode) => episode.id === item.episodeId) ?? nextDetail.episodes.find((episode) => episode.title === item.episodeTitle);
      if (!episode) {
        const message = nextDetail.episodes.length === 0 ? "该影片没有可播放剧集" : "历史集数已失效";
        setPlaybackStatus(message);
        setHistoryMessage(message);
        return;
      }

      setDetail(nextDetail);
      const savedProgress = playbackProgress.find(
        (progress) =>
          (progress.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) === (item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) &&
          (progress.sourceId ?? item.sourceId) === item.sourceId &&
          progress.mediaId === item.id &&
          progress.episodeId === episode.id
      );
      const result = await playEpisode(episode, {
        detail: nextDetail,
        intentVersion,
        startPositionSeconds: savedProgress?.positionSeconds ?? 0
      });
      if (!result.canceled) {
        setHistoryMessage(result.ok ? null : (result.message ?? "继续播放失败"));
      }
    } catch (error: unknown) {
      if (!isCurrentIntent()) {
        return;
      }
      const message = error instanceof Error ? error.message : "继续播放失败";
      setPlaybackStatus(message);
      setHistoryMessage(message);
    } finally {
      setIsLoadingLibrary(false);
    }
  };

  const closePlayer = () => {
    playbackIntentVersionRef.current += 1;
    saveCurrentPlaybackProgress();
    setPlayerFailure(null);
    setPlayerMessage(null);
    const activeBrowserStreamUrl = browserPlaybackStreamUrl || livePlaybackStreamUrl;
    if (activeBrowserStreamUrl) {
      void stopBrowserPlaybackStream(activeBrowserStreamUrl).catch(() => undefined);
    }
    if (playerReturnView === "live") {
      if (activePlaybackTarget === "browser") {
        setPreviewLiveStream(null);
      }
      setLivePlaybackChannel(null);
      setLivePlaybackStreamUrl("");
      setBrowserPlaybackStreamUrl("");
      setPlaybackProgressBaseSeconds(0);
      browserPlaybackRequestRef.current = null;
      setBrowserPlaybackStreamType("hls");
      setLivePlaybackStreamType("hls");
      setView("live");
      setLiveFocusArea("channels");
      return;
    }
    setBrowserPlaybackStreamUrl("");
    setPlaybackProgressBaseSeconds(0);
    browserPlaybackRequestRef.current = null;
    setBrowserPlaybackStreamType("hls");
    setView(playerReturnView === "detail" && detail ? "detail" : "home");
  };

  const fallbackBrowserPlaybackToTranscode = async (message: string) => {
    const intentVersion = playbackIntentVersionRef.current;
    const isCurrentIntent = () => playbackIntentVersionRef.current === intentVersion;
    const reason = message || "浏览器无法播放当前媒体";
    const markBrowserPlaybackFailure = (detailMessage: string) => {
      const failedStatus = {
        ...playerStatusRef.current,
        error: detailMessage,
        paused: false,
        running: false
      };
      playerStatusRef.current = failedStatus;
      playerPausedRef.current = false;
      setPlayerStatus(failedStatus);
      setPlayerFailure(
        createPlayerFailure({
          detail: detailMessage,
          errorCode: "browser_stream_failed",
          message: livePlaybackChannel ? "页面播放器没有拿到可播放直播流" : "页面播放器没有拿到可播放视频流",
          title: "页面播放失败"
        })
      );
    };

    if (browserPlaybackFallbackRef.current === intentVersion) {
      return;
    }
    const shouldTranscode = activePlaybackPlanRef.current?.transcodeOnBrowserFailure ?? playbackPreferencesRef.current.transcodeOnBrowserFailure;
    if (!shouldTranscode) {
      markBrowserPlaybackFailure(reason);
      setPlayerMessage(`页面播放失败：${reason}`);
      return;
    }

    if (livePlaybackChannel) {
      if (livePlaybackStreamType === "transcoded") {
        markBrowserPlaybackFailure(reason);
        setPlayerMessage(`页面播放失败：${reason}`);
        return;
      }

      browserPlaybackFallbackRef.current = intentVersion;
      setPlayerMessage(`页面直通失败，正在切换转码：${reason}`);
      try {
        const stream = await startLiveStream(livePlaybackChannel, { forceTranscode: true });
        if (!isCurrentIntent()) {
          void stopBrowserPlaybackStream(stream.playlistUrl).catch(() => undefined);
          return;
        }
        const nextStatus = {
          ...STOPPED_PLAYER_STATUS,
          running: true,
          url: stream.playlistUrl
        };
        setPreviewLiveStream(stream);
        setLivePlaybackStreamUrl(stream.playlistUrl);
        setLivePlaybackStreamType(stream.playbackType);
        playerStatusRef.current = nextStatus;
        setPlayerStatus(nextStatus);
        setPlaybackStatus(livePlaybackChannel.name);
        setPlayerMessage("已切换到转码播放");
      } catch (error: unknown) {
        if (!isCurrentIntent()) {
          return;
        }
        const detailMessage = readErrorMessage(error, "转码启动失败");
        setPlayerFailure(
          createPlayerFailure({
            detail: detailMessage,
            errorCode: "transcode_failed",
            message: "自动转码兜底没有启动成功",
            title: "转码失败"
          })
        );
        setPlayerMessage(`转码 fallback 失败：${detailMessage}`);
      } finally {
        if (browserPlaybackFallbackRef.current === intentVersion) {
          browserPlaybackFallbackRef.current = null;
        }
      }
      return;
    }

    const browserRequest = browserPlaybackRequestRef.current;
    if (!browserRequest) {
      markBrowserPlaybackFailure(reason);
      setPlayerMessage(`页面播放失败：${reason}`);
      return;
    }
    if (browserPlaybackStreamType === "transcoded") {
      markBrowserPlaybackFailure(reason);
      setPlayerMessage(`页面播放失败：${reason}`);
      return;
    }

    browserPlaybackFallbackRef.current = intentVersion;
    setPlayerMessage(`页面直通失败，正在切换转码：${reason}`);
    try {
      const resumePositionSeconds = readBrowserResumePositionSeconds();
      const stream = await startBrowserPlaybackStream(browserRequest.url, {
        ...browserRequest.options,
        forceTranscode: true
      });
      if (!isCurrentIntent()) {
        void stopBrowserPlaybackStream(stream.playlistUrl).catch(() => undefined);
        return;
      }
      const nextStatus = {
        ...playerStatusRef.current,
        positionSeconds: resumePositionSeconds,
        running: true,
        url: browserRequest.url
      };
      setBrowserPlaybackStartPositionSeconds(resumePositionSeconds);
      setBrowserPlaybackStreamUrl(stream.playlistUrl);
      setBrowserPlaybackStreamType(stream.playbackType);
      playerStatusRef.current = nextStatus;
      setPlayerStatus(nextStatus);
      setPlayerMessage("已切换到转码播放");
    } catch (error: unknown) {
      if (!isCurrentIntent()) {
        return;
      }
      const detailMessage = readErrorMessage(error, "转码启动失败");
      setPlayerFailure(
        createPlayerFailure({
          detail: detailMessage,
          errorCode: "transcode_failed",
          message: "自动转码兜底没有启动成功",
          title: "转码失败"
        })
      );
      setPlayerMessage(`转码 fallback 失败：${detailMessage}`);
    } finally {
      if (browserPlaybackFallbackRef.current === intentVersion) {
        browserPlaybackFallbackRef.current = null;
      }
    }
  };

  const refreshTranscodedBrowserStreamForResume = async (): Promise<string | undefined> => {
    if (livePlaybackChannel && livePlaybackStreamType === "transcoded") {
      const stream = await startLiveStream(livePlaybackChannel, { forceTranscode: true });
      setPreviewLiveStream(stream);
      setLivePlaybackStreamUrl(stream.playlistUrl);
      setLivePlaybackStreamType(stream.playbackType);
      return stream.playlistUrl;
    }

    const browserRequest = browserPlaybackRequestRef.current;
    if (browserRequest && browserPlaybackStreamType === "transcoded") {
      const resumePositionSeconds = readBrowserResumePositionSeconds();
      const stream = await startBrowserPlaybackStream(browserRequest.url, {
        ...browserRequest.options,
        forceTranscode: true
      });
      setBrowserPlaybackStartPositionSeconds(resumePositionSeconds);
      setBrowserPlaybackStreamUrl(stream.playlistUrl);
      setBrowserPlaybackStreamType(stream.playbackType);
      return browserRequest.url;
    }

    return undefined;
  };

  const shouldRefreshTranscodedBrowserStreamForResume = (): boolean =>
    Boolean(
      (livePlaybackChannel && livePlaybackStreamType === "transcoded") || (browserPlaybackRequestRef.current && browserPlaybackStreamType === "transcoded")
    );

  const togglePlayerPaused = async () => {
    if (activePlaybackTarget === "browser") {
      const nextPaused = !playerPausedRef.current;
      let refreshedUrl: string | undefined;
      const video = readPlayerVideoElement();
      if (nextPaused && canControlPlayerVideoElement()) {
        video?.pause();
      } else if (!nextPaused) {
        try {
          if (shouldRefreshTranscodedBrowserStreamForResume()) {
            refreshedUrl = await refreshTranscodedBrowserStreamForResume();
          }
          if (!refreshedUrl && canControlPlayerVideoElement() && video?.play) {
            await video.play();
          }
        } catch (error: unknown) {
          setPlayerMessage(readErrorMessage(error, "浏览器拦截了继续播放，请在画面上再点一次播放"));
          return;
        }
      }
      applyBrowserPlayerStatus({ paused: nextPaused, running: true, ...(refreshedUrl ? { url: refreshedUrl } : {}) });
      return;
    }

    try {
      playerControlVersionRef.current += 1;
      const currentStatus = playerStatusRef.current;
      const nextPaused = !playerPausedRef.current;
      playerPausedRef.current = nextPaused;
      if (!nextPaused) {
        await resumePlayback();
        const nextStatus = { ...currentStatus, paused: false, running: true };
        playerControlVersionRef.current += 1;
        playerStatusRef.current = nextStatus;
        setPlayerStatus(nextStatus);
      } else {
        await pausePlayback();
        const nextStatus = { ...currentStatus, paused: true, running: true };
        playerControlVersionRef.current += 1;
        playerStatusRef.current = nextStatus;
        setPlayerStatus(nextStatus);
      }
      setPlayerMessage(null);
      setPlayerFailure(null);
    } catch (error: unknown) {
      playerPausedRef.current = playerStatusRef.current.paused;
      setPlayerMessage(error instanceof Error ? error.message : "播放器控制失败");
    }
  };

  const seekPlayer = async (seconds: number) => {
    if (livePlaybackChannel) {
      return;
    }

    if (activePlaybackTarget === "browser") {
      const video = readPlayerVideoElement();
      const currentStatus = playerStatusRef.current;
      const durationSeconds = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : currentStatus.durationSeconds;
      const currentSeconds = video && Number.isFinite(video.currentTime) ? video.currentTime : currentStatus.positionSeconds;
      const nextSeconds = Math.max(0, Math.min(durationSeconds || Number.MAX_SAFE_INTEGER, currentSeconds + seconds));
      if (video) {
        video.currentTime = nextSeconds;
      }
      applyBrowserPlayerStatus({
        durationSeconds,
        positionSeconds: nextSeconds,
        running: true
      });
      return;
    }

    try {
      playerControlVersionRef.current += 1;
      await seekPlayback(seconds, "relative");
      const currentStatus = playerStatusRef.current;
      const nextStatus = {
        ...currentStatus,
        positionSeconds: Math.max(0, Math.min(currentStatus.durationSeconds || Number.MAX_SAFE_INTEGER, currentStatus.positionSeconds + seconds))
      };
      playerControlVersionRef.current += 1;
      playerStatusRef.current = nextStatus;
      setPlayerStatus(nextStatus);
      setPlayerMessage(null);
      setPlayerFailure(null);
    } catch (error: unknown) {
      setPlayerMessage(error instanceof Error ? error.message : "播放器跳转失败");
    }
  };
  togglePlayerPausedRef.current = togglePlayerPaused;
  seekPlayerRef.current = seekPlayer;

  const seekPlayerTo = async (seconds: number) => {
    if (livePlaybackChannel) {
      return;
    }

    if (activePlaybackTarget === "browser") {
      const video = readPlayerVideoElement();
      const durationSeconds = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : playerStatusRef.current.durationSeconds;
      const nextSeconds = Math.max(0, Math.min(durationSeconds || Number.MAX_SAFE_INTEGER, seconds));
      if (video) {
        video.currentTime = nextSeconds;
      }
      applyBrowserPlayerStatus({
        durationSeconds,
        positionSeconds: nextSeconds,
        running: true
      });
      return;
    }

    try {
      playerControlVersionRef.current += 1;
      await seekPlayback(seconds, "absolute");
      const currentStatus = playerStatusRef.current;
      const nextStatus = {
        ...currentStatus,
        positionSeconds: Math.max(0, Math.min(currentStatus.durationSeconds || Number.MAX_SAFE_INTEGER, seconds))
      };
      playerControlVersionRef.current += 1;
      playerStatusRef.current = nextStatus;
      setPlayerStatus(nextStatus);
      setPlayerMessage(null);
      setPlayerFailure(null);
    } catch (error: unknown) {
      setPlayerMessage(error instanceof Error ? error.message : "播放器跳转失败");
    }
  };

  const saveGlobalPlayerVolumePreference = (volumePercent: number) => {
    const saveVersion = volumePreferenceSaveVersionRef.current + 1;
    volumePreferenceSaveVersionRef.current = saveVersion;
    const nextPreferences = {
      ...playbackPreferencesRef.current,
      volumePercent
    };
    playbackPreferencesRef.current = nextPreferences;
    setPlaybackPreferences(nextPreferences);

    void savePlaybackPreferences(nextPreferences)
      .then((settings) => {
        if (volumePreferenceSaveVersionRef.current !== saveVersion) {
          return;
        }
        playbackPreferencesRef.current = settings.playbackPreferences;
        playerVolumePercentRef.current = settings.playbackPreferences.volumePercent;
      })
      .catch((error: unknown) => {
        if (volumePreferenceSaveVersionRef.current !== saveVersion) {
          return;
        }
        setPlayerMessage(error instanceof Error ? error.message : "全局音量保存失败");
      });
  };

  const changePlayerVolume = async (volumePercent: number) => {
    const nextVolumePercent = clampVolumePercent(volumePercent);
    if (activePlaybackTarget === "browser") {
      const video = readPlayerVideoElement();
      if (video) {
        video.volume = nextVolumePercent / 100;
      }
      playerVolumePercentRef.current = nextVolumePercent;
      setPlayerVolumePercent(nextVolumePercent);
      saveGlobalPlayerVolumePreference(nextVolumePercent);
      setPlayerMessage(null);
      return;
    }

    try {
      await setVolumePlayback(nextVolumePercent);
      playerVolumePercentRef.current = nextVolumePercent;
      setPlayerVolumePercent(nextVolumePercent);
      saveGlobalPlayerVolumePreference(nextVolumePercent);
      setPlayerMessage(null);
      setPlayerFailure(null);
    } catch (error: unknown) {
      setPlayerMessage(error instanceof Error ? error.message : "播放器音量设置失败");
    }
  };

  const saveSkipRulePatch = async (input: { introSeconds?: number | null; outroSeconds?: number | null }) => {
    const item = playbackSessionRef.current?.item;
    if (!item?.title) {
      return;
    }

    try {
      const nextIntroSeconds = Object.hasOwn(input, "introSeconds") ? (input.introSeconds ?? null) : (playbackSkipRule?.introSeconds ?? null);
      const nextOutroSeconds = Object.hasOwn(input, "outroSeconds") ? (input.outroSeconds ?? null) : (playbackSkipRule?.outroSeconds ?? null);
      const nextRule = await savePlaybackSkipRule({
        titleName: item.title,
        mediaId: item.id,
        sourceId: item.sourceId,
        subscriptionId: item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID,
        introSeconds: nextIntroSeconds,
        outroSeconds: nextOutroSeconds
      });
      setPlaybackSkipRule(nextRule);
      setPlayerMessage("片头片尾已保存");
    } catch (error: unknown) {
      setPlayerMessage(error instanceof Error ? error.message : "片头片尾保存失败");
    }
  };

  const stopPlayer = async () => {
    playbackIntentVersionRef.current += 1;
    if (activePlaybackTarget === "browser") {
      try {
        playerControlVersionRef.current += 1;
        saveCurrentPlaybackProgress();
        if (canControlPlayerVideoElement()) {
          readPlayerVideoElement()?.pause();
        }
        const activeBrowserStreamUrl = browserPlaybackStreamUrl || livePlaybackStreamUrl;
        if (activeBrowserStreamUrl) {
          await stopBrowserPlaybackStream(activeBrowserStreamUrl);
        }
        playbackSessionRef.current = null;
        playerStatusRef.current = STOPPED_PLAYER_STATUS;
        playerPausedRef.current = false;
        setPlaybackSession(null);
        stopLivePlayback();
        setBrowserPlaybackStreamUrl("");
        setPlaybackProgressBaseSeconds(0);
        browserPlaybackRequestRef.current = null;
        setBrowserPlaybackStreamType("hls");
        setPlayerStatus(STOPPED_PLAYER_STATUS);
        setPlaybackStatus("已停止");
        setPlayerFailure(null);
        setPlayerMessage(null);
      } catch (error: unknown) {
        setPlayerMessage(error instanceof Error ? error.message : "页面播放停止失败");
      }
      return;
    }

    try {
      playerControlVersionRef.current += 1;
      saveCurrentPlaybackProgress();
      await stopPlayback();
      setPlaybackSession(null);
      stopLivePlayback();
      setBrowserPlaybackStreamUrl("");
      setPlaybackProgressBaseSeconds(0);
      browserPlaybackRequestRef.current = null;
      setBrowserPlaybackStreamType("hls");
      setPlayerStatus(STOPPED_PLAYER_STATUS);
      playerPausedRef.current = false;
      setPlaybackStatus("已停止");
      setPlayerFailure(null);
      setPlayerMessage(null);
    } catch (error: unknown) {
      setPlayerMessage(error instanceof Error ? error.message : "播放器停止失败");
    }
  };

  const retryPlayer = async () => {
    if (livePlaybackChannel) {
      await playLiveChannel(livePlaybackChannel, Math.max(0, focusIndex));
      return;
    }

    await retryEpisodePlayback();
  };

  const toggleDetailFavorite = async () => {
    if (detail) {
      try {
        await toggleFavorite(detail);
        setPlaybackStatus(isFavorite(detail) ? "已取消收藏" : "已收藏");
      } catch {
        setPlaybackStatus("收藏保存失败");
      }
    }
  };

  const switchDetailSource = async (match: DetailSourceMatch) => {
    setIsLoadingLibrary(true);
    setPlaybackStatus("换源中");
    try {
      const nextDetail = await fetchMediaDetail(match.item.sourceId, match.item.id, match.sourceSubscriptionId ?? match.item.subscriptionId);
      setDetail(nextDetail);
      preResolveFirstEpisode(nextDetail);
      setDetailFocusArea("episodes");
      setSelectedDetailLineId("");
      setFocusIndex(0);
      setPlaybackStatus(`已切到 ${match.sourceName}`);
    } catch (error: unknown) {
      setPlaybackStatus(error instanceof Error ? error.message : "换源失败");
    } finally {
      setIsLoadingLibrary(false);
    }
  };

  function resetSubscriptionContent() {
    reloadSources();
    setLiveGroups([]);
    setLiveChannels([]);
    setSelectedLiveGroupId("");
    setLiveGroupPassword("");
    setPreviewLiveChannelId("");
    setPreviewLiveStream(null);
    setLiveError(null);
  }

  function applySubscriptionSettings(settings: Awaited<ReturnType<typeof fetchSettings>>) {
    // 后台同步订阅列表时不能覆盖用户正在编辑或刚添加的地址；未编辑状态仍跟随服务端主订阅。
    if (!subscriptionDraftEditedRef.current) {
      setSubscriptionDraft(settings.subscriptionUrl);
    }
    setSubscriptionType(settings.subscriptionType);
    setSubscriptions(settings.subscriptions);
    resetSubscriptionContent();
  }

  function refreshSubscriptionSettingsFromServer() {
    void fetchSettings()
      .then((settings) => {
        applySubscriptionSettings(settings);
      })
      .catch((error: unknown) => {
        setSettingsMessage(error instanceof Error ? `配置自动同步失败：${error.message}` : "配置自动同步失败");
      });
  }

  const saveSubscription = async (): Promise<SubscriptionConnectionResult | undefined> => {
    let requestUrl: string;
    let storedUrl: string;
    try {
      storedUrl = validateSubscriptionUrl(subscriptionDraft, subscriptionType);
      requestUrl = normalizeSubscriptionUrl(storedUrl, subscriptionType);
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "订阅地址无效");
      return undefined;
    }

    let draftProbe: SubscriptionConnectionResult | undefined;
    let detectedKind = subscriptionKind;
    if (requestUrl) {
      try {
        draftProbe = await probeSubscriptionDraft(requestUrl, subscriptionType);
        detectedKind = draftProbe.detectedKind ?? subscriptionKind;
        setSubscriptionKind(detectedKind);
        if (!draftProbe.ok) {
          setSettingsMessage(draftProbe.notice?.message ?? "订阅地址当前不可用");
          return draftProbe;
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "订阅检测失败";
        setSettingsMessage(message);
        throw error instanceof Error ? error : new Error(message);
      }
    }

    const testedHealthStatus = draftProbe?.ok ? ("healthy" as const) : ("unknown" as const);
    const defaultSubscription = {
      ...createDefaultSubscription({ kind: detectedKind, type: subscriptionType, url: storedUrl }),
      healthStatus: testedHealthStatus
    };
    // 默认项若原来是多仓，替换地址或用途时必须同时丢弃旧子仓，避免旧线路残留。
    const subscriptionsWithoutDefaultChildren = subscriptions.filter((subscription) => subscription.parentId !== DEFAULT_SUBSCRIPTION_ID);
    const nextSubscriptions = subscriptionsWithoutDefaultChildren.some((subscription) => subscription.id === DEFAULT_SUBSCRIPTION_ID)
      ? subscriptionsWithoutDefaultChildren.map((subscription) =>
          subscription.id === DEFAULT_SUBSCRIPTION_ID
            ? {
                ...subscription,
                enabled: true,
                healthStatus: testedHealthStatus,
                kind: detectedKind,
                lastSyncAt: "",
                parentId: undefined,
                type: subscriptionType,
                url: storedUrl
              }
            : subscription
        )
      : [defaultSubscription, ...subscriptionsWithoutDefaultChildren];

    try {
      const settings = await saveSubscriptionsSetting(nextSubscriptions);
      applySubscriptionSettings(settings);
      setSubscriptionDraft(storedUrl);
      subscriptionDraftEditedRef.current = false;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "订阅保存失败";
      setSettingsMessage(message);
      throw error instanceof Error ? error : new Error(message);
    }
    if (!requestUrl) {
      setSettingsMessage("已恢复默认订阅");
      return undefined;
    }
    try {
      if (detectedKind === "warehouse") {
        const result = await syncSubscription(DEFAULT_SUBSCRIPTION_ID);
        applySubscriptionSettings(await fetchSettings());
        const connectionResult: SubscriptionConnectionResult = {
          ...(result.androidSpider ? { androidSpider: result.androidSpider } : {}),
          detectedKind,
          ...(result.notice ? { notice: result.notice } : {}),
          ok: result.healthStatus === "healthy",
          scanComplete: draftProbe?.scanComplete,
          sourceCount: result.sourceCount,
          ...((result.sourceTypes ?? draftProbe?.sourceTypes) ? { sourceTypes: result.sourceTypes ?? draftProbe?.sourceTypes } : {})
        };
        if (result.notice) {
          setSettingsMessage(`多仓已保存，但上游地址需要处理：${result.notice.message}`);
          return connectionResult;
        }
        setSettingsMessage(`多仓已保存并展开 ${result.sourceCount} 个子仓${subscriptionProbeSuffix(connectionResult)}`);
        return connectionResult;
      }
      const result = draftProbe ?? (await testSubscriptionConnection(DEFAULT_SUBSCRIPTION_ID));
      setSettingsMessage(`${subscriptionKindLabel(detectedKind)}已保存${subscriptionProbeSuffix(result)}`);
      return result;
    } catch (error: unknown) {
      const message = `${subscriptionKindLabel(detectedKind)}已保存，但同步失败：${error instanceof Error ? error.message : "连接失败"}`;
      setSettingsMessage(message);
      throw new Error(message);
    }
  };

  const saveSubscriptionList = async (
    nextSubscriptions: Subscription[],
    successMessage: string
  ): Promise<Awaited<ReturnType<typeof fetchSettings>> | undefined> => {
    try {
      const settings = await saveSubscriptionsSetting(nextSubscriptions);
      applySubscriptionSettings(settings);
      setSettingsMessage(successMessage);
      return settings;
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "订阅列表保存失败");
      return undefined;
    }
  };

  const refreshSubscriptionHealth = async (): Promise<void> => {
    try {
      applySubscriptionSettings(await fetchSettings());
    } catch {
      // 测试结果本身仍需正常展示；若即时刷新失败，服务端 settingsChanged 事件会继续触发后续同步。
    }
  };

  const testSubscription = async (id: string) => {
    const subscription = subscriptions.find((item) => item.id === id);
    try {
      const result = await testSubscriptionConnection(id);
      await refreshSubscriptionHealth();
      setSettingsMessage(
        `${subscription?.name ?? "订阅"} ${result.ok ? "连接正常" : "需要更新地址"}，发现 ${result.sourceCount} ${subscriptionResultUnit(
          subscription?.kind ?? "single"
        )}${subscriptionProbeSuffix(result)}`
      );
      return result;
    } catch (error: unknown) {
      await refreshSubscriptionHealth();
      const message = error instanceof Error ? error.message : "订阅连接测试失败";
      setSettingsMessage(message);
      throw error instanceof Error ? error : new Error(message);
    }
  };

  const syncSubscriptionNow = (id: string) => {
    const subscription = subscriptions.find((item) => item.id === id);
    void syncSubscription(id)
      .then(async (result) => {
        try {
          applySubscriptionSettings(await fetchSettings());
        } catch {
          setSubscriptions((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    healthStatus: result.healthStatus,
                    lastSyncAt: result.lastSyncAt
                  }
                : item
            )
          );
          resetSubscriptionContent();
        }
        setSettingsMessage(
          result.notice
            ? `${subscription?.name ?? "订阅"} 未同步：${result.notice.message}`
            : `${subscription?.name ?? "订阅"} 已同步，发现 ${result.sourceCount} ${subscriptionResultUnit(subscription?.kind ?? "single")}`
        );
      })
      .catch(async (error: unknown) => {
        await refreshSubscriptionHealth();
        setSettingsMessage(error instanceof Error ? error.message : "订阅同步失败");
      });
  };

  const addSubscription = async (): Promise<SubscriptionConnectionResult | undefined> => {
    try {
      const storedUrl = validateSubscriptionUrl(subscriptionDraft, subscriptionType);
      const requestUrl = normalizeSubscriptionUrl(storedUrl, subscriptionType);
      const draftProbe = await probeSubscriptionDraft(requestUrl, subscriptionType);
      const detectedKind = draftProbe.detectedKind;
      setSubscriptionKind(detectedKind);
      if (!draftProbe.ok) {
        setSettingsMessage(draftProbe.notice?.message ?? "订阅地址当前不可用");
        return draftProbe;
      }
      if (
        subscriptions.some((subscription) => normalizeSubscriptionUrl(subscription.url, subscription.type) === requestUrl && subscription.kind === detectedKind)
      ) {
        setSettingsMessage("订阅已存在");
        return undefined;
      }
      const nextSubscription = {
        ...createSubscriptionDraft({
          index: subscriptions.length + 1,
          kind: detectedKind,
          type: subscriptionType,
          url: storedUrl
        }),
        // 添加前已经完成探测；只有真正未检测过的配置才应保持 unknown。
        healthStatus: "healthy" as const
      };
      const settings = await saveSubscriptionList([...subscriptions, nextSubscription], `${subscriptionKindLabel(detectedKind)}已添加`);
      if (!settings) {
        return undefined;
      }
      // 添加与“保存默认配置”语义不同：添加成功后继续保留用户刚输入的地址，便于核对和再次操作。
      subscriptionDraftEditedRef.current = true;
      setSubscriptionDraft(storedUrl);
      try {
        if (detectedKind === "warehouse") {
          const result = await syncSubscription(nextSubscription.id);
          applySubscriptionSettings(await fetchSettings());
          const connectionResult: SubscriptionConnectionResult = {
            ...(result.androidSpider ? { androidSpider: result.androidSpider } : {}),
            detectedKind,
            ...(result.notice ? { notice: result.notice } : {}),
            ok: result.healthStatus === "healthy",
            scanComplete: draftProbe.scanComplete,
            sourceCount: result.sourceCount,
            ...((result.sourceTypes ?? draftProbe.sourceTypes) ? { sourceTypes: result.sourceTypes ?? draftProbe.sourceTypes } : {})
          };
          if (result.notice) {
            setSettingsMessage(`多仓已添加，但上游地址需要处理：${result.notice.message}`);
            return connectionResult;
          }
          setSettingsMessage(`多仓已添加并展开 ${result.sourceCount} 个子仓${subscriptionProbeSuffix(connectionResult)}`);
          return connectionResult;
        }
        setSettingsMessage(`${subscriptionKindLabel(detectedKind)}已添加${subscriptionProbeSuffix(draftProbe)}`);
        return draftProbe;
      } catch (error: unknown) {
        const message = `${subscriptionKindLabel(detectedKind)}已添加，但同步失败：${error instanceof Error ? error.message : "连接失败"}`;
        setSettingsMessage(message);
        throw new Error(message);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "订阅地址无效";
      setSettingsMessage(message);
      throw error instanceof Error ? error : new Error(message);
    }
  };

  const changeSubscriptionEnabled = (id: string, enabled: boolean) => {
    const target = subscriptions.find((subscription) => subscription.id === id);
    void saveSubscriptionList(
      subscriptions.map((subscription) =>
        subscription.id === id || (target?.kind === "warehouse" && subscription.parentId === id) ? { ...subscription, enabled } : subscription
      ),
      enabled ? "订阅已启用" : "订阅已停用"
    );
  };

  const deleteSubscription = (id: string) => {
    void saveSubscriptionList(
      subscriptions.filter((subscription) => subscription.id !== id && subscription.parentId !== id),
      "订阅已删除"
    );
  };

  const saveUiPreferences = () => {
    void saveTvUiPreferences(tvUiPreferences)
      .then((settings) => {
        setTvUiPreferences(settings.tvUiPreferences);
        setSettingsMessage("界面设置已保存");
      })
      .catch((error: unknown) => {
        setSettingsMessage(error instanceof Error ? error.message : "界面设置保存失败");
      });
  };

  const changeUpdatePreferences = (enabled: boolean) => {
    setUpdateCheckError(null);
    void saveUpdatePreferences({ checkForUpdates: enabled })
      .then((settings) => {
        setUpdatePreferences(settings.updatePreferences ?? { checkForUpdates: enabled });
        setSettingsMessage(enabled ? "更新提示已开启" : "更新提示已关闭");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "更新提示设置保存失败";
        setUpdateCheckError(message);
        setSettingsMessage(message);
      });
  };

  const openLatestRelease = () => {
    const target = releaseUpdate?.downloadUrl ?? releaseUpdate?.releaseUrl;
    if (!target) {
      return;
    }
    window.open(target, "_blank", "noopener,noreferrer");
  };

  const updatePlaybackPreferences = (preferences: PlaybackPreferences) => {
    playbackPreferencesRef.current = preferences;
    setPlaybackPreferences(preferences);
  };

  const savePlaybackPreferenceSettings = () => {
    void savePlaybackPreferences(playbackPreferences)
      .then((settings) => {
        playbackPreferencesRef.current = settings.playbackPreferences;
        setPlaybackPreferences(settings.playbackPreferences);
        setSettingsMessage("播放方式已保存");
      })
      .catch((error: unknown) => {
        setSettingsMessage(error instanceof Error ? error.message : "播放方式保存失败");
      });
  };

  const saveSourcePreferenceFromSettings = (input: SourcePreferenceInput) => {
    void saveSourcePreference(input)
      .then(() => {
        if (input.enabled !== undefined) {
          invalidateSourceMediaItems(input.sourceId, input.subscriptionId);
        }
        reloadSources();
        setSettingsMessage("源设置已保存");
      })
      .catch((error: unknown) => {
        setSettingsMessage(error instanceof Error ? error.message : "源设置保存失败");
      });
  };

  const updateSourceSettingsActionCount = useCallback((count: number, layout: FocusLayoutItem[]) => {
    setSourceSettingsActionCount(count);
    setSourceSettingsFocusLayout(layout);
    setSettingsActionFocusIndex((current) => (count > 0 ? Math.min(current, count - 1) : 0));
  }, []);

  const selectSourceSettingsSection = (section: SourceSettingsSection) => {
    const sectionIndex = SOURCE_SETTINGS_SECTIONS.indexOf(section);
    setSourceSettingsSection(section);
    setSettingsFocusArea("sourceSections");
    setSettingsActionFocusIndex(Math.max(0, sectionIndex));
    setSettingsMessage(null);
    if (section === "homeShelves") {
      homeShelfSettings.ensureSource();
    }
  };

  const selectDiagnosticsSettingsSection = (section: DiagnosticsSettingsSection) => {
    const sectionIndex = DIAGNOSTICS_SETTINGS_SECTIONS.indexOf(section);
    setDiagnosticsSettingsSection(section);
    setSettingsFocusArea("diagnosticSections");
    setSettingsActionFocusIndex(Math.max(0, sectionIndex));
    setSettingsMessage(null);
  };

  const selectSettingsTab = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsMessage(null);
    if (tab === "subscription") {
      // 点击顶部“订阅”标签时保留顶部焦点，避免导航控制器把页面滚到末尾的添加类型选项。
      // 遥控器仍可通过向下键主动进入订阅类型区域。
      setSettingsFocusArea("tabs");
      setSettingsActionFocusIndex(0);
      setSubscriptionTypeFocusIndex(0);
      return;
    }
    if (tab === "sources") {
      setSourceSettingsSection("sources");
      setSettingsFocusArea("sourceSections");
      setSettingsActionFocusIndex(0);
      return;
    }
    if (tab === "diagnostics") {
      setDiagnosticsSettingsSection("diagnostics");
      setSettingsFocusArea("diagnosticSections");
      setSettingsActionFocusIndex(0);
      return;
    }
    if (tab === "about") {
      setSettingsFocusArea("tabs");
      setSettingsActionFocusIndex(0);
      return;
    }
    setSettingsFocusArea("playback");
    // 进入播放设置时直接聚焦“直播”内容的当前单选值，遥控器无需从“自动”重新找起。
    const selectedModeIndex = Math.max(
      0,
      PLAYBACK_POLICY_MODE_OPTIONS.findIndex((mode) => mode.id === playbackPreferences.console.live)
    );
    setSettingsActionFocusIndex(getPlaybackPolicyModeActionIndex(0, selectedModeIndex));
  };

  const selectUiSettingsAction = (index: number) => {
    settingsActionRefs.current[index]?.click();
  };

  const saveSystemDisplay = async () => {
    try {
      const report = await saveSystemDisplaySettings(systemDisplayDraft);
      setSystemDisplay(report);
      setSystemDisplayDraft(report.settings);
      setSettingsMessage("音频设置已保存");
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "音频设置保存失败");
    }
  };

  const playAudioTestFromSettings = async () => {
    if (isPlayingAudioTest) {
      return;
    }

    setIsPlayingAudioTest(true);
    setSettingsMessage(`正在通过 ${systemDisplayDraft.mpvAudioDevice || "自动设备"} 播放测试音`);
    try {
      const message = await playSystemAudioTest({
        mpvAudioDevice: systemDisplayDraft.mpvAudioDevice,
        mpvAudioDriver: systemDisplayDraft.mpvAudioDriver
      });
      setSettingsMessage(message);
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "测试音播放失败");
    } finally {
      setIsPlayingAudioTest(false);
    }
  };

  const selectPlaybackSettingsAction = (index: number) => {
    const action = settingsActionRefs.current[index];
    if (action) {
      action.click();
      return;
    }

    const audioIndex = index - PLAYBACK_POLICY_ACTION_COUNT;
    if (audioIndex === 0) {
      void playAudioTestFromSettings();
      return;
    }
    if (audioIndex === 1) {
      void saveSystemDisplay();
    }
  };

  const closeDetail = () => {
    invalidatePendingPlaybackIntent();
    const returnView = detailReturnViewRef.current;
    setView(returnView);
    clearMediaDetail();
    setSelectedDetailEpisodeIds([]);
    setIsDetailEpisodeSelectionMode(false);
    setDetailFocusArea("episodes");
    setSelectedDetailLineId("");
    setDetailActionFocusIndex(0);
    if (returnView === "library") {
      setLibraryFocusArea("media");
      setFocusIndex(0);
    } else if (returnView === "search") {
      setSearchFocusArea("results");
      setFocusIndex(searchReturnFocusIndexRef.current);
    } else {
      setHomeFocusArea("recommendations");
      setFocusIndex(homeReturnFocusIndexRef.current);
    }
  };

  const openMoviesHome = () => {
    invalidatePendingPlaybackIntent();
    setView("home");
    setSelectedHomeShelfIndex(0);
    if (homeShelves.length > 0) {
      setHomeFocusArea("shelfTabs");
      setFocusIndex(0);
      return;
    }

    setHomeFocusArea("tiles");
    setFocusIndex(0);
  };

  const homeTiles = createHomeTiles({
    onOpenMovies: openMoviesHome,
    onOpenSearch: () => openSearch("home"),
    onOpenLive: openLive,
    onOpenHistory: openHistory,
    onOpenQueue: openQueue,
    onOpenSettings: openSettings
  });
  const activeHomeShelf = homeShelves[Math.max(0, Math.min(selectedHomeShelfIndex, homeShelves.length - 1))];
  const homeShelfItems = useMemo(() => activeHomeShelf?.items ?? [], [activeHomeShelf]);
  const homeMediaItems = useMemo(() => [...homeShelfItems, ...favorites], [favorites, homeShelfItems]);
  // 首页不再展示最近搜索；保留空集合可让既有遥控导航直接跳过该区域，
  // 搜索历史本身仍由搜索页读取和使用。
  const homeRecentSearches = EMPTY_HOME_RECENT_SEARCHES;
  const homeSourceOptions = useMemo(() => sources.filter(isBrowsableMediaSource), [sources]);
  const selectedHomeSourceIndex = Math.max(
    0,
    homeSourceOptions.findIndex((source) => source.id === selectedSourceId && source.subscriptionId === selectedSubscriptionId)
  );
  const selectedHomeCategoryIndex = Math.max(
    0,
    categories.findIndex((category) => category.id === selectedCategoryId)
  );
  const activeGridSelector =
    view === "home" && homeFocusArea === "recommendations"
      ? ".home-view .recommendation-grid"
      : view === "library" && libraryFocusArea === "media"
        ? ".media-grid"
        : view === "history"
          ? ".history-card-grid"
          : view === "queue" && queueFocusArea === "items"
            ? ".queue-item-list"
            : view === "search" && isSearchResultMode
              ? ".search-result-grid"
              : null;

  useEffect(() => {
    let frameId: number | null = null;
    const updateColumns = () => {
      frameId = null;
      const fallbackColumns = view === "search" && isSearchResultMode ? getSearchResultColumnCount() : getColumnCount();
      const gridElement = activeGridSelector ? document.querySelector(activeGridSelector) : null;
      setColumns(getRenderedGridColumnCount(gridElement, fallbackColumns));
    };
    const scheduleUpdate = () => {
      if (typeof window.requestAnimationFrame === "function") {
        if (frameId !== null) {
          window.cancelAnimationFrame(frameId);
        }
        frameId = window.requestAnimationFrame(updateColumns);
        return;
      }
      updateColumns();
    };

    updateColumns();
    scheduleUpdate();
    window.addEventListener("resize", scheduleUpdate);
    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [
    activeGridSelector,
    history.length,
    homeMediaItems.length,
    isSearchResultMode,
    libraryFocusArea,
    mediaItems.length,
    playbackQueue.items.length,
    queueFocusArea,
    selectedHomeShelfIndex,
    view,
    visibleSearchResults.length
  ]);
  const tvUiPreferenceStyle = useMemo(() => createTvUiPreferenceStyle(tvUiPreferences, surfaceMode), [surfaceMode, tvUiPreferences]);
  const pageHeader =
    view === "home" || view === "player"
      ? null
      : view === "library"
        ? { title: "片库" }
        : view === "search"
          ? { title: "搜索" }
          : view === "history"
            ? { title: "历史" }
            : view === "queue"
              ? { title: "播放列表" }
              : view === "settings"
                ? { title: "设置" }
                : view === "live"
                  ? { title: "电视直播" }
                  : { title: detail?.title ?? "影片详情" };

  const playbackSettingsActionCount = getPlaybackSettingsActionCount();
  const playbackSettingsFocusLayout = getPlaybackSettingsFocusLayout();
  const aboutSettingsActionCount = releaseUpdate?.updateAvailable ? 3 : 2;
  const subscriptionActionCount = 2 + subscriptions.length * 4;
  const detailActionCount = isDetailEpisodeSelectionMode ? 5 : 4;
  const searchCommandCount = isSearchResultMode ? (isSearchResultSelectionMode ? 3 : canLoadMoreSearchResults ? 3 : 2) : 3;
  const visibleSearchSourceCount = searchSourceBuckets.filter((bucket) => !bucket.failed).length;
  const searchSourceFilterCount = isSearchResultMode && visibleSearchSourceCount > 0 ? visibleSearchSourceCount + 1 : 0;
  const searchSourceActionCount = searchSourceFilterCount;
  const focusableCount =
    view === "home"
      ? homeFocusableCount({
          homeCategoryCount: categories.length,
          homeFocusArea,
          homeMediaItemCount: homeMediaItems.length,
          homeRecentSearchCount: homeRecentSearches.length,
          homeSourceCount: homeSourceOptions.length,
          homeShelfCount: homeShelves.length,
          homeTileCount: homeTiles.length
        })
      : view === "player"
        ? 0
        : view === "history"
          ? history.length
          : view === "queue"
            ? queueFocusArea === "keyboard"
              ? playlistKeyboardKeys.length
              : queueFocusArea === "title"
                ? 1
                : playbackQueue.items.length
            : view === "live"
              ? liveFocusArea === "groups"
                ? liveGroups.length
                : liveFocusArea === "sources"
                  ? previewLiveSources.length
                  : liveChannels.length
              : view === "library"
                ? mediaItems.length
                : view === "search"
                  ? searchFocusArea === "commands"
                    ? searchCommandCount
                    : searchFocusArea === "candidates"
                      ? visibleTitleSuggestions.length
                      : searchFocusArea === "keyboard"
                        ? searchKeyboardKeys.length
                        : searchFocusArea === "history"
                          ? searchHistory.length || HOT_SEARCH_KEYWORDS.length
                          : searchFocusArea === "sources"
                            ? searchSourceActionCount
                            : searchFocusArea === "results"
                              ? visibleSearchResults.length
                              : 1
                  : view === "settings"
                    ? settingsFocusArea === "tabs"
                      ? SETTINGS_TABS.length
                      : settingsFocusArea === "sourceSections"
                        ? SOURCE_SETTINGS_SECTIONS.length
                        : settingsFocusArea === "diagnosticSections"
                          ? DIAGNOSTICS_SETTINGS_SECTIONS.length
                          : settingsFocusArea === "playback"
                            ? playbackSettingsActionCount
                            : settingsFocusArea === "homeShelves"
                              ? homeShelfSettings.actionCount
                              : settingsFocusArea === "sources"
                                ? sourceSettingsActionCount
                                : settingsFocusArea === "sourceTools"
                                  ? sourceSettingsActionCount
                                    : settingsFocusArea === "ui"
                                    ? TV_UI_SETTINGS_ACTION_COUNT
                                    : settingsFocusArea === "diagnostics"
                                        ? DIAGNOSTICS_SETTINGS_ACTION_COUNT
                                        : settingsFocusArea === "about"
                                          ? aboutSettingsActionCount
                                          : settingsFocusArea === "subscriptionType"
                                            ? SUPPORTED_SUBSCRIPTION_KINDS.length
                                            : settingsFocusArea === "subscription"
                                              ? subscriptionActionCount
                                              : 0
                    : detailFocusArea === "actions"
                      ? detailActionCount
                      : detailFocusArea === "sources"
                        ? detailSourceMatches.length
                        : detailFocusArea === "lines"
                          ? detailEpisodeLines.length
                          : detailEpisodeEntries.length;
  const activeColumns =
    view === "home"
      ? columns
      : view === "player"
        ? 1
        : view === "history"
          ? columns
          : view === "queue"
            ? queueFocusArea === "keyboard"
              ? getSearchKeyboardColumnCount(searchInputMode)
              : 1
            : view === "live"
              ? liveFocusArea === "groups"
                ? 1
                : 1
              : columns === 1
                ? 1
                : view === "detail" && detailFocusArea === "actions"
                  ? Math.min(4, detailActionCount)
                  : view === "detail" && detailFocusArea === "sources"
                    ? Math.max(1, Math.min(columns, detailSourceMatches.length || 1))
                    : view === "detail" && detailFocusArea === "lines"
                      ? Math.max(1, Math.min(columns, detailEpisodeLines.length || 1))
                      : view === "search" && searchFocusArea === "history"
                          ? 1
                          : view === "search" && searchFocusArea === "commands"
                            ? searchCommandCount
                            : view === "search" && searchFocusArea === "candidates"
                              ? 1
                              : view === "search" && searchFocusArea === "keyboard"
                                ? getSearchKeyboardColumnCount(searchInputMode)
                                : view === "search" && searchFocusArea === "sources"
                                  ? 1
                                  : view === "search"
                                    ? columns
                                    : view === "library"
                                      ? columns
                                      : 1;
  const focusLayout = useMemo(() => (view === "home" ? createHomeFocusLayout(homeTiles.length, columns) : undefined), [columns, homeTiles.length, view]);

  useEffect(() => {
    setFocusIndex((current) => Math.max(0, Math.min(current, Math.max(focusableCount - 1, 0))));
  }, [focusableCount]);

  useEffect(() => {
    setSelectedHomeShelfIndex((current) => Math.max(0, Math.min(current, Math.max(homeShelves.length - 1, 0))));
  }, [homeShelves.length]);

  useEffect(() => {
    setLiveGroupFocusIndex((current) => Math.max(0, Math.min(current, Math.max(liveGroups.length - 1, 0))));
  }, [liveGroups.length]);

  useEffect(() => {
    const selectedCategoryIndex = categories.findIndex((category) => category.id === selectedCategoryId);
    setCategoryFocusIndex(selectedCategoryIndex >= 0 ? selectedCategoryIndex : 0);
  }, [categories, selectedCategoryId]);

  useTvNavigationController({
    activeColumns,
    aboutSettingsActionCount,
    categories,
    categoryFocusIndex,
    categoryRefs,
    closeLibraryFolder,
    columns,
    closePlayer,
    closeDetail,
    closeSearch,
    detail,
    detailActionCount,
    detailActionFocusIndex,
    detailActionRefs,
    detailEpisodeEntries,
    detailEpisodeLines,
    detailFocusArea,
    detailLineRefs,
    detailSourceMatches,
    focusIndex,
    focusLayout,
    focusableCount,
    hasSearchKeyword: searchKeyword.trim().length > 0,
    homeFocusArea,
    homeMediaItems,
    homeRecentSearches,
    homeRecentSearchRefs,
    homeCategoryCount: categories.length,
    homeCategoryTabRefs,
    selectedHomeShelfIndex,
    selectedHomeSourceIndex,
    selectedHomeCategoryIndex,
    homeShelfTabRefs,
    homeShelves,
    homeSourceCount: homeSourceOptions.length,
    homeSourceTabRefs,
    homeTiles,
    homeShelfActionCount: homeShelfSettings.actionCount,
    historyItems: history,
    isHistorySelectionMode,
    isPlaylistNameEditing,
    isSearchResultMode,
    itemRefs,
    libraryFocusArea,
    libraryFilterCount: libraryFolderStack.length === 0 ? (categories.find((category) => category.id === selectedCategoryId)?.filters?.length ?? 0) : 0,
    libraryFilterFocusIndex,
    libraryFilterRefs,
    liveChannelRefs,
    liveChannels,
    liveFocusArea,
    liveGroupFocusIndex,
    liveGroupRefs,
    liveGroups,
    liveProgramFocusIndex,
    liveProgramRefs,
    livePrograms: liveVisibleCatchupPrograms,
    liveSourceFocusIndex,
    liveSourceRefs,
    liveSources: previewLiveSources,
    mediaItems,
    nextLibraryPage,
    openDetail,
    pagerFocusIndex,
    pagerRefs,
    playbackSettingsFocusLayout,
    playbackSettingsActionCount,
    playEpisode,
    playEpisodeByNumber,
    playLive: playLiveChannel,
    playLiveSource: playPreviewLiveSource,
    previousLibraryPage,
    queueFocusArea,
    queueItemCount: playbackQueue.items.length,
    queueKeyboardKeyCount: playlistKeyboardKeys.length,
    queueKeyboardRefs,
    queueTitleInputRef,
    queueTitleTriggerRef,
    returnSearchInput,
    searchFocusArea,
    searchCandidateCount: visibleTitleSuggestions.length,
    searchCandidateHasNextPage: titleSuggestionHasNextPage,
    searchCandidateHasPreviousPage: titleSuggestionHasPreviousPage,
    searchCandidateRefs,
    searchCommandRefs,
    searchCommandCount,
    searchHistory,
    searchHistoryRefs,
    searchInputRef,
    searchKeyboardInputMode: searchInputMode,
    searchKeyboardKeyCount: searchKeyboardKeys.length,
    searchKeyboardRefs,
    searchSuggestionCount: searchHistory.length || HOT_SEARCH_KEYWORDS.length,
    searchResults: visibleSearchResults,
    searchSourceCount: searchSourceActionCount,
    searchSourceFilterCount,
    searchSourceRefs,
    diagnosticsSettingsSection,
    selectedLiveGroupId,
    sourceSettingsSection,
    sourceSettingsActionRefs,
    sourceSettingsFocusLayout,
    settingsActionFocusIndex,
    settingsActionRefs,
    settingsFocusArea,
    settingsSectionTabRefs,
    settingsTab,
    settingsTabRefs,
    setDetailActionFocusIndex,
    setDetailFocusArea,
    setCategoryFocusIndex,
    setFocusIndex,
    setHomeFocusArea,
    setSelectedHomeShelfIndex,
    setLibraryFocusArea,
    setLibraryFilterFocusIndex,
    setLiveFocusArea,
    setLiveGroupFocusIndex,
    setLiveProgramFocusIndex,
    setLiveSourceFocusIndex,
    setLibraryPage,
    setPagerFocusIndex,
    setQueueFocusArea,
    setSearchFocusArea,
    setSettingsActionFocusIndex,
    setSettingsFocusArea,
    setSubscriptionTypeFocusIndex,
    setSelectedCategoryId,
    setSelectedSourceId,
    setView,
    sourceMatchRefs,
    subscriptionActionCount,
    subscriptionActionRefs,
    subscriptionTypeFocusIndex,
    subscriptionTypeRefs,
    subscriptionKinds: SUPPORTED_SUBSCRIPTION_KINDS,
    uiSettingsActionCount: TV_UI_SETTINGS_ACTION_COUNT,
    saveSubscription,
    selectUiSettingsAction,
    selectPlaybackSettingsAction,
    selectDetailLine: (line, index) => {
      setSelectedDetailLineId(line.id);
      setDetailFocusArea("lines");
      setFocusIndex(index);
    },
    selectHomeCategory: (index) => {
      const category = categories[index];
      if (!category) {
        return;
      }
      setSelectedCategoryId(category.id);
      setLibraryPage(1);
    },
    selectHomeShelfAction: homeShelfSettings.selectAction,
    selectHomeSource: (index) => {
      const source = homeSourceOptions[index];
      if (!source) {
        return;
      }
      browseHomeSource(source.id, source.subscriptionId);
    },
    resumeHistoryItem,
    selectLiveChannel,
    selectLiveGroup,
    selectLiveProgram: playLiveProgram,
    selectLiveSource: selectPreviewLiveSource,
    selectHomeRecentSearch,
    selectSearchHistory,
    selectSearchCandidate: selectTitleSuggestionByIndex,
    selectSearchCommand,
    selectSearchSource,
    selectSearchSuggestion,
    nextSearchCandidatePage: nextTitleSuggestionPage,
    previousSearchCandidatePage: previousTitleSuggestionPage,
    pressSearchKeyboardKey: (keyIndex) => {
      const key = searchKeyboardKeys[keyIndex];
      if (key) {
        pressSearchKeyboardKey(key, keyIndex);
      }
    },
    pressPlaylistKeyboardKey: (keyIndex) => {
      const key = playlistKeyboardKeys[keyIndex];
      if (key) {
        pressPlaylistKeyboardKey(key, keyIndex);
      }
    },
    selectSettingsTab,
    selectDiagnosticsSettingsSection,
    selectSourceSettingsSection,
    selectSourceMatch: switchDetailSource,
    selectSubscriptionKind: setSubscriptionKind,
    seekPlayer,
    closePlaylistKeyboard: finishPlaylistNameEditing,
    submitSearch,
    startPlaylistNameEditing,
    tileRefs,
    togglePlayerPaused,
    toggleDetailFavorite,
    toggleHistoryItem: toggleHistorySelection,
    view
  });

  useEffect(() => {
    if (view !== "queue" || !isPlaylistNameEditing) {
      return;
    }

    const focusPlaylistTitleInput = () => {
      const input = queueTitleInputRef.current;
      if (!input) {
        return;
      }

      input.focus();
      try {
        input.setSelectionRange(input.value.length, input.value.length);
      } catch {
        // 部分电视 WebView 对输入框选区支持不完整，聚焦本身仍可唤起输入逻辑。
      }
      document.dispatchEvent(new Event("selectionchange"));
    };

    focusPlaylistTitleInput();
    const frameId = window.requestAnimationFrame(focusPlaylistTitleInput);
    const timeoutId = window.setTimeout(focusPlaylistTitleInput, 0);

    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(timeoutId);
    };
  }, [isPlaylistNameEditing, view]);

  return (
    <>
      <main
        className="tv-shell"
        data-cover-fit={tvUiPreferences.coverFit}
        data-font-scale={tvUiPreferences.fontScalePercent[surfaceMode]}
        data-max-columns={tvUiPreferences.maxColumns}
        data-player-control-size={tvUiPreferences.playerControlSize}
        data-poster-size={tvUiPreferences.posterSize}
        data-ui-scale={tvUiPreferences.uiScale}
        data-view={view}
        style={tvUiPreferenceStyle}
      >
        {pageHeader ? <PageHeader title={pageHeader.title} onHome={returnHome} /> : null}
        {updatePreferences.checkForUpdates && releaseUpdate?.updateAvailable ? (
          <div className="release-update-banner" role="status">
            <strong>发现新版本 {releaseUpdate.latestVersion}</strong>
            <span>前往“设置 → 关于”查看 Release 或下载 FPK</span>
          </div>
        ) : null}

        {view === "home" ? (
          <HomeView
            categories={categories}
            favorites={favorites}
            focusIndex={focusIndex}
            homeFocusArea={homeFocusArea}
            homeCategoryTabRefs={homeCategoryTabRefs}
            homeShelves={homeShelves}
            homeSourceTabRefs={homeSourceTabRefs}
            homeShelfTabRefs={homeShelfTabRefs}
            itemRefs={itemRefs}
            isLoadingRecommendations={isLoadingHomeShelves}
            selectedCategoryId={selectedCategoryId}
            selectedHomeShelfIndex={selectedHomeShelfIndex}
            selectedSubscriptionId={selectedSubscriptionId}
            selectedSourceId={selectedSourceId}
            sources={homeSourceOptions}
            tileRefs={tileRefs}
            tiles={homeTiles}
            onFocusTile={(index) => {
              setHomeFocusArea("tiles");
              setFocusIndex(index);
            }}
            onOpenHomeItem={(item, index) => {
              setHomeFocusArea("recommendations");
              setFocusIndex(index);
              void openDetail(item, "home", index);
            }}
            onSelectHomeCategory={(categoryId, index) => {
              setSelectedHomeShelfIndex(0);
              setSelectedCategoryId(categoryId);
              setLibraryPage(1);
              setHomeFocusArea("shelfCategories");
              setFocusIndex(index);
            }}
            onSelectHomeShelf={(index) => {
              setSelectedHomeShelfIndex(index);
              setHomeFocusArea("shelfTabs");
              setFocusIndex(index);
            }}
            onSelectHomeSource={(source, index) => {
              setSelectedHomeShelfIndex(0);
              browseHomeSource(source.id, source.subscriptionId);
              setHomeFocusArea("shelfSources");
              setFocusIndex(index);
            }}
          />
        ) : view === "library" ? (
          <LibraryView
            categories={categories}
            categoryFocusIndex={categoryFocusIndex}
            categoryRefs={categoryRefs}
            error={libraryError}
            focusIndex={focusIndex}
            isCategoryFocusActive={libraryFocusArea === "categories"}
            isFilterFocusActive={libraryFocusArea === "filters"}
            isLoading={isLoadingLibrary || isOpeningDetail}
            isMediaFocusActive={libraryFocusArea === "media"}
            isPagerFocusActive={libraryFocusArea === "pager"}
            itemRefs={itemRefs}
            filterFocusIndex={libraryFilterFocusIndex}
            filterRefs={libraryFilterRefs}
            folderStack={libraryFolderStack}
            items={mediaItems}
            page={libraryPage}
            pagerFocusIndex={pagerFocusIndex}
            pagerRefs={pagerRefs}
            selectedCategoryId={selectedCategoryId}
            selectedFilters={selectedCategoryFilters}
            selectedSource={selectedSource}
            onBack={() => {
              if (closeLibraryFolder()) {
                setLibraryFocusArea("media");
                setFocusIndex(0);
                return;
              }
              setView("home");
              setHomeFocusArea("tiles");
              setLibraryFocusArea("media");
              setFocusIndex(0);
            }}
            onNextPage={nextLibraryPage}
            onOpenSearch={() => openSearch("library")}
            onOpenDetail={(item, index) => {
              setLibraryFocusArea("media");
              setFocusIndex(index);
              void openDetail(item, "library");
            }}
            onPreviousPage={previousLibraryPage}
            onSelectCategory={(categoryId, index) => {
              setLibraryFocusArea("categories");
              setCategoryFocusIndex(index);
              setSelectedCategoryId(categoryId);
              setLibraryPage(1);
              setFocusIndex(0);
            }}
            onSelectFilter={(key, value, index) => {
              setLibraryFocusArea("filters");
              setLibraryFilterFocusIndex(index);
              setCategoryFilter(key, value);
              setFocusIndex(0);
            }}
          />
        ) : view === "search" ? (
          <SearchView
            canLoadMore={canLoadMoreSearchResults}
            error={searchError}
            focusIndex={focusIndex}
            commandRefs={searchCommandRefs}
            history={searchHistory}
            historyRefs={searchHistoryRefs}
            inputRef={searchInputRef}
            isLoading={isLoadingSearch}
            isKeyboardOpen={isSearchKeyboardOpen}
            isResultMode={isSearchResultMode}
            isResultSelectionMode={isSearchResultSelectionMode}
            itemRefs={itemRefs}
            keyboardRefs={searchKeyboardRefs}
            keyword={searchKeyword}
            results={visibleSearchResults}
            searchFocusArea={searchFocusArea}
            searchInputMode={searchInputMode}
            selectedResultKeys={selectedSearchResultKeys}
            searchSourceRefs={searchSourceRefs}
            searchSources={searchSourceBuckets}
            searchedSourceCount={searchedSourceCount}
            selectedSearchSourceId={selectedSearchSourceId}
            sourceNamesById={sourceNamesById}
            selectedSourceName={selectedSource?.name}
            subscriptions={subscriptions}
            totalSearchSourceCount={totalSearchSourceCount}
            titleSuggestionPage={titleSuggestionPage}
            titleSuggestionPageCount={titleSuggestionPageCount}
            titleSuggestionRefs={searchCandidateRefs}
            titleSuggestions={visibleTitleSuggestions}
            onBack={closeSearch}
            onBackToInput={returnSearchInput}
            onAddSelectedResultsToQueue={() => {
              void addSelectedSearchResultsToQueue();
            }}
            onClearKeyword={clearSearchKeyword}
            onClearResultSelection={() => {
              setSelectedSearchResultKeys([]);
              setIsSearchResultSelectionMode(false);
            }}
            onCloseKeyboard={closeSearchKeyboard}
            onDeleteKeyword={deleteSearchKeyword}
            onEnterResultSelectionMode={() => {
              setIsSearchResultSelectionMode(true);
              setSearchFocusArea("results");
              setFocusIndex(0);
            }}
            onInputFocus={openSearchKeyboard}
            onSelectTitleSuggestion={selectTitleSuggestionByIndex}
            onKeyboardKey={pressSearchKeyboardKey}
            onKeywordChange={updateSearchKeyword}
            onLoadMore={() => {
              void loadMoreSearchResults();
            }}
            onSelectHistory={selectSearchHistory}
            onSelectKeyword={selectSearchKeyword}
            onOpenDetail={(item, index) => {
              setSearchFocusArea("results");
              setFocusIndex(index);
              void openDetail(item, "search", index);
            }}
            onRetrySearchSource={(sourceId) => {
              void retrySearchSource(sourceId);
            }}
            onSelectSearchSource={(sourceId, index) => {
              setSelectedSearchSourceId(sourceId);
              setSearchFocusArea("sources");
              setFocusIndex(index);
            }}
            onSubmit={() => {
              void submitSearch();
            }}
            onToggleResultSelection={toggleSearchResultSelection}
          />
        ) : view === "history" ? (
          <HistoryView
            focusIndex={focusIndex}
            items={history}
            itemRefs={itemRefs}
            isSelectionMode={isHistorySelectionMode}
            message={historyMessage}
            selectedKeys={selectedHistoryKeys}
            onClearSelection={() => {
              setSelectedHistoryKeys([]);
              setIsHistorySelectionMode(false);
            }}
            onDeleteSelected={() => {
              void deleteSelectedHistoryItems();
            }}
            onEnterSelectionMode={() => setIsHistorySelectionMode(true)}
            onSelectAll={selectAllHistoryItems}
            onToggleItem={toggleHistorySelection}
            onResume={(item) => {
              void resumeHistoryItem(item);
            }}
          />
        ) : view === "queue" ? (
          <QueueView
            focusIndex={focusIndex}
            isPlaylistKeyboardOpen={isPlaylistKeyboardOpen}
            isPlaylistNameEditing={isPlaylistNameEditing}
            itemRefs={itemRefs}
            keyboardRefs={queueKeyboardRefs}
            message={queueMessage}
            playlistNameInput={playlistNameInput}
            playlists={playbackPlaylists}
            queue={playbackQueue}
            queueFocusArea={queueFocusArea}
            titleInputRef={queueTitleInputRef}
            titleTriggerRef={queueTitleTriggerRef}
            onBack={() => {
              setView("home");
              setHomeFocusArea("tiles");
              setFocusIndex(0);
            }}
            onClear={() => {
              void clearPlaybackQueue();
            }}
            onClosePlaylistKeyboard={finishPlaylistNameEditing}
            onCreatePlaylist={(name) => {
              void createPlaybackPlaylist(name);
            }}
            onDeletePlaylist={() => {
              void deletePlaybackPlaylist();
            }}
            onModeChange={(mode) => {
              void changePlaybackQueueMode(mode);
            }}
            onMoveItem={(item, direction) => {
              void movePlaybackQueueItem(item, direction);
            }}
            onPlaylistKeyboardKey={pressPlaylistKeyboardKey}
            onPlaylistNameInputChange={updatePlaylistNameInput}
            onPlayItem={(item, index) => {
              void playPlaybackQueueItem(item, index);
            }}
            onRemoveItem={(item) => {
              void removePlaybackQueueItem(item);
            }}
            onRenamePlaylist={(name) => {
              void renamePlaybackPlaylist(name);
            }}
            onStartPlaylistNameEditing={startPlaylistNameEditing}
            onSwitchPlaylist={(playlistId) => {
              void switchPlaybackPlaylist(playlistId);
            }}
            sources={sources}
          />
        ) : view === "live" ? (
          <LiveView
            channels={liveChannels}
            channelFocusIndex={focusIndex}
            channelRefs={liveChannelRefs}
            error={liveError}
            groupFocusIndex={liveGroupFocusIndex}
            groupRefs={liveGroupRefs}
            groups={liveGroups}
            isLoading={isLoadingLive}
            isConsoleSurface={surfaceMode === "console"}
            isLoadingPrograms={isLoadingLivePrograms}
            isPreparingPreview={isPreparingLivePreview}
            programError={liveProgramError}
            programFocusIndex={liveProgramFocusIndex}
            programRefs={liveProgramRefs}
            programs={livePrograms}
            sourceFocusIndex={liveSourceFocusIndex}
            sourceMessage={liveSourceMessage}
            sourceRefs={liveSourceRefs}
            sources={previewLiveSources}
            sourceStatusById={liveSourceStatusById}
            liveFocusArea={liveFocusArea}
            previewError={livePreviewError}
            previewChannel={previewLiveChannel}
            previewChannelIndex={previewLiveChannelIndex}
            previewStreamUrl={previewLiveStreamUrl}
            previewStreamType={previewLiveStreamType}
            selectedGroupId={selectedLiveGroupId}
            selectedSourceId={previewLiveSourceId}
            onPlayChannel={(channel, index) => {
              void playLiveChannel(channel, index);
            }}
            onPlayProgram={playLiveProgram}
            onPreviewPlaybackError={handlePreviewPlaybackError}
            onSelectChannel={selectLiveChannel}
            onSelectGroup={selectLiveGroup}
            onSelectSource={selectPreviewLiveSource}
          />
        ) : view === "settings" ? (
          <SettingsView
            activeTab={settingsTab}
            activeSourceSection={sourceSettingsSection}
            activeDiagnosticsSection={diagnosticsSettingsSection}
            appHealth={appHealth}
            devicePassthrough={devicePassthrough}
            systemDisplay={systemDisplay}
            systemDisplayDraft={systemDisplayDraft}
            systemInfo={systemInfo}
            systemLogs={systemLogs}
            homeShelfCategories={homeShelfSettings.categories}
            homeShelfCategoryId={homeShelfSettings.categoryId}
            homeShelfEnabled={homeShelfSettings.enabled}
            homeShelfNameDraft={homeShelfSettings.nameDraft}
            homeShelfSelectedId={homeShelfSettings.selectedId}
            homeShelves={configuredHomeShelves}
            homeShelfSourceId={homeShelfSettings.sourceId}
            isDefaultHomeShelfSelected={homeShelfSettings.isDefaultShelfSelected}
            isLoadingHomeShelfCategories={homeShelfSettings.isLoadingCategories}
            isLoadingPlaybackSettings={isLoadingPlaybackSettings}
            isPlayingAudioTest={isPlayingAudioTest}
            isCheckingUpdate={isCheckingUpdate}
            message={settingsMessage}
            playbackPreferences={playbackPreferences}
            playerRuntime={playerRuntime}
            surfaceMode={surfaceMode}
            settingsActionFocusIndex={settingsActionFocusIndex}
            settingsActionRefs={settingsActionRefs}
            sourceSettingsActionRefs={sourceSettingsActionRefs}
            settingsFocusArea={settingsFocusArea}
            settingsSectionTabRefs={settingsSectionTabRefs}
            settingsTabRefs={settingsTabRefs}
            sources={sources}
            subscriptions={subscriptions}
            subscriptionActionRefs={subscriptionActionRefs}
            subscriptionDraft={subscriptionDraft}
            subscriptionKind={subscriptionKind}
            subscriptionTypeFocusIndex={subscriptionTypeFocusIndex}
            subscriptionTypeRefs={subscriptionTypeRefs}
            tvUiPreferences={tvUiPreferences}
            updateCheckError={updateCheckError}
            updatePreferences={updatePreferences}
            updateResult={releaseUpdate}
            onAddSubscription={addSubscription}
            onCreateHomeShelfDraft={homeShelfSettings.createDraft}
            onDeleteSubscription={deleteSubscription}
            onPlaybackPreferencesChange={updatePlaybackPreferences}
            onDeleteHomeShelf={() => {
              void homeShelfSettings.deleteConfig();
            }}
            onHomeShelfCategoryChange={homeShelfSettings.changeCategory}
            onHomeShelfEnabledChange={homeShelfSettings.setEnabled}
            onHomeShelfNameDraftChange={homeShelfSettings.setNameDraft}
            onHomeShelfSourceChange={homeShelfSettings.changeSource}
            onMoveHomeShelf={(direction) => {
              void homeShelfSettings.moveConfig(direction);
            }}
            onPlayAudioTest={() => {
              void playAudioTestFromSettings();
            }}
            onSaveHomeShelf={() => {
              void homeShelfSettings.saveConfig();
            }}
            onSaveSubscription={saveSubscription}
            onSavePlaybackPreferences={savePlaybackPreferenceSettings}
            onSourceActionCountChange={updateSourceSettingsActionCount}
            onSourcePreferenceChange={saveSourcePreferenceFromSettings}
            onSaveSystemDisplaySettings={() => {
              void saveSystemDisplay();
            }}
            onClearSourceCatalogCache={clearSourceCatalogCache}
            onRefreshSystemLogs={() => refreshSystemLogs(true)}
            onSelectDiagnosticsSection={selectDiagnosticsSettingsSection}
            onSelectHomeShelf={homeShelfSettings.selectShelf}
            onSelectSourceSection={selectSourceSettingsSection}
            onSelectTab={selectSettingsTab}
            onSystemDisplayDraftChange={setSystemDisplayDraft}
            onSubscriptionSync={syncSubscriptionNow}
            onSubscriptionDraftChange={(value) => {
              subscriptionDraftEditedRef.current = true;
              setSubscriptionDraft(value);
            }}
            onSubscriptionEnabledChange={changeSubscriptionEnabled}
            onSubscriptionKindChange={setSubscriptionKind}
            onSubscriptionTest={testSubscription}
            onTvUiPreferencesChange={setTvUiPreferences}
            onCheckForUpdates={() => {
              void checkForUpdates(true);
            }}
            onOpenLatestRelease={openLatestRelease}
            onUpdatePreferencesChange={changeUpdatePreferences}
            onSaveTvUiPreferences={saveUiPreferences}
          />
        ) : view === "player" ? (
          <PlayerView
            browserStreamUrl={browserPlaybackStreamUrl}
            browserStreamType={browserPlaybackStreamType}
            danmaku={browserPlaybackRequestRef.current?.options.danmaku}
            subtitles={browserPlaybackRequestRef.current?.options.subtitles}
            episodes={detail?.episodes}
            episodeSelectorRequestId={episodeSelectorRequestId}
            episodeSelectorCurrentIndex={isPlaybackQueueActive ? activePlaybackQueueIndex : undefined}
            episodeSelectorEpisodes={playbackEpisodeSelectorEpisodes}
            isLoadingSourceMatches={isLoadingSourceMatches}
            liveChannel={livePlaybackChannel}
            liveStreamUrl={livePlaybackStreamUrl}
            liveStreamType={livePlaybackStreamType}
            failure={playerFailure}
            isSkipEnabled={isPlaybackSkipEnabled}
            message={playerMessage}
            session={playbackSession}
            skipRule={playbackSkipRule}
            sourceMatchError={sourceMatchError}
            sourceMatches={detailSourceMatches}
            progressBaseSeconds={playbackProgressBaseSeconds}
            startPositionSeconds={browserPlaybackStartPositionSeconds}
            status={playerStatus}
            volumePercent={playerVolumePercent}
            canPlayNextEpisode={isPlaybackQueueActive ? canPlayNextQueueItem : undefined}
            canPlayPreviousEpisode={isPlaybackQueueActive ? canPlayPreviousQueueItem : undefined}
            onBack={closePlayer}
            onBrowserProgressChange={(progress) => {
              if (activePlaybackTarget !== "browser") {
                return;
              }

              applyBrowserPlayerStatus({
                durationSeconds: progress.durationSeconds,
                positionSeconds: progress.positionSeconds,
                running: true
              });
              const session = playbackSessionRef.current;
              if (session) {
                savePlaybackProgressSnapshotWhenNeeded(session, playerStatusRef.current);
              }
            }}
            onPlaybackEnded={() => {
              void continuePlaybackAfterEnd();
            }}
            onPlayEpisode={(episode) => {
              void playEpisode(episode);
            }}
            onPlayNextEpisode={isPlaybackQueueActive ? () => playRelativePlaybackQueueItem(1) : undefined}
            onPlayPreviousEpisode={isPlaybackQueueActive ? () => playRelativePlaybackQueueItem(-1) : undefined}
            onSelectEpisode={isPlaybackQueueActive ? (_episode, index) => playPlaybackQueueItemAt(index) : undefined}
            onRecordIntro={(seconds) => {
              void saveSkipRulePatch({ introSeconds: seconds });
            }}
            onRecordOutro={(seconds) => {
              void saveSkipRulePatch({ outroSeconds: seconds });
            }}
            onRetry={retryPlayer}
            onLivePlaybackError={(message) => {
              void fallbackBrowserPlaybackToTranscode(message);
            }}
            onSeek={seekPlayer}
            onSeekTo={(seconds) => {
              void seekPlayerTo(seconds);
            }}
            onSelectSourceMatch={(match) => {
              void switchEpisodeSource(match);
            }}
            onSkipIntro={(seconds) => {
              void seekPlayerTo(seconds);
            }}
            onSkipOutro={(seconds) => {
              void seekPlayerTo(seconds);
            }}
            onStop={stopPlayer}
            onToggleSkipEnabled={() => {
              setIsPlaybackSkipEnabled((current) => !current);
            }}
            onTogglePause={togglePlayerPaused}
            onVolumeChange={(volumePercent) => {
              void changePlayerVolume(volumePercent);
            }}
          />
        ) : (
          <DetailView
            actionFocusIndex={detailActionFocusIndex}
            actionRefs={detailActionRefs}
            backLabel="返回"
            detail={detail}
            detailFocusArea={detailFocusArea}
            episodeEntries={detailEpisodeEntries}
            episodeLines={detailEpisodeLines}
            focusIndex={focusIndex}
            isLoadingSourceMatches={isLoadingSourceMatches}
            isFavorite={isFavorite(detail)}
            isEpisodeSelectionMode={isDetailEpisodeSelectionMode}
            itemRefs={itemRefs}
            lineRefs={detailLineRefs}
            playbackProgress={playbackProgress}
            playbackStatus={playbackStatus}
            selectedEpisodeIds={selectedDetailEpisodeIds}
            selectedLineId={selectedDetailLine?.id}
            sourceMatchError={sourceMatchError}
            sourceMatchRefs={sourceMatchRefs}
            sourceMatches={detailSourceMatches}
            sources={sources}
            subscriptions={subscriptions}
            onBack={closeDetail}
            onAddSelectedToQueue={() => {
              void addSelectedDetailEpisodesToQueue();
            }}
            onClearEpisodeSelection={() => {
              setSelectedDetailEpisodeIds([]);
              setIsDetailEpisodeSelectionMode(false);
            }}
            onFocusAction={(index) => {
              setDetailFocusArea("actions");
              setDetailActionFocusIndex(index);
            }}
            onEnterEpisodeSelectionMode={() => {
              setIsDetailEpisodeSelectionMode(true);
              setDetailFocusArea("episodes");
              setFocusIndex(0);
            }}
            onOpenQueue={openQueue}
            onPreviewEpisode={(episode) => {
              if (detail) {
                preResolveEpisode(detail.sourceId, episode, { subscriptionId: detail.subscriptionId });
              }
            }}
            onPlayEpisode={(episode, index) => {
              setDetailFocusArea("episodes");
              setFocusIndex(index);
              void playEpisode(episode);
            }}
            onSelectLine={(line, index) => {
              setSelectedDetailLineId(line.id);
              setDetailFocusArea("lines");
              setFocusIndex(index);
            }}
            onSelectSourceMatch={(match) => {
              void switchDetailSource(match);
            }}
            onToggleEpisodeSelection={toggleDetailEpisodeSelection}
            onToggleFavorite={toggleDetailFavorite}
          />
        )}
      </main>
      {pendingPlaylistAdd ? (
        <section className="playlist-picker-backdrop" role="dialog" aria-modal="true" aria-label="选择播放列表">
          <div className="playlist-picker-panel">
            <div className="playlist-picker-heading">
              <span>选择播放列表</span>
              <strong>{pendingPlaylistAdd.count} 集</strong>
            </div>
            <div className="playlist-picker-options">
              {playbackPlaylists.playlists.map((playlist, index) => (
                <button
                  aria-label={`加入到 ${playlist.name}`}
                  className="playlist-picker-option"
                  data-focused={playlistPickerFocusIndex === index}
                  key={playlist.id}
                  ref={(element) => {
                    playlistPickerRefs.current[index] = element;
                  }}
                  type="button"
                  onClick={() => {
                    void confirmPlaylistAdd(playlist.id);
                  }}
                >
                  <span>{playlist.name}</span>
                  <small>{playlist.items.length > 0 ? `${playlist.items.length} 项` : "空列表"}</small>
                </button>
              ))}
              <button
                className="ghost-button playlist-picker-cancel"
                data-focused={playlistPickerFocusIndex === playbackPlaylists.playlists.length}
                ref={(element) => {
                  playlistPickerRefs.current[playbackPlaylists.playlists.length] = element;
                }}
                type="button"
                onClick={cancelPendingPlaylistAdd}
              >
                取消
              </button>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
