import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  HomeShelf,
  HomeShelfInput,
  MediaItem,
  PlaybackPlaylistState,
  PlaybackProgress,
  PlaybackQueue,
  PlaybackSkipRule,
  PlaybackSkipRuleLookup,
  SearchHistoryItem,
  SourcePreference,
  SourcePreferenceInput,
  SourceResolveResultInput,
  WatchHistoryItem
} from "../shared/media";
import type {
  AndroidSpiderRequirementReport,
  AndroidSpiderRuntimeStatus,
  AppSettings,
  PlaybackPreferences,
  Subscription,
  SubscriptionHealthStatus,
  SubscriptionKind,
  SubscriptionProbeNotice,
  SubscriptionConfigProfile,
  SubscriptionSourceTypeCounts,
  SubscriptionType,
  TvUiPreferences,
  UpdatePreferences
} from "../shared/settings";
import type { BaoTvBoxConfig } from "./config";
import type { TitleSuggestionService } from "./titleSuggestionSync";
import type { BrowserStreamTranscoderController, PlayerController } from "./playbackRuntime";
import type { SourceCatalogCache, SourceCatalogWarmupInput } from "./sourceCatalogCache";
import type { SourceAdapter, SourceAdapterRegistry } from "./sourceAdapterRegistry";
import type { TvBoxWarehouseEntry } from "./omnibox/tvboxWarehouse";
import type { SystemLogBuffer } from "./systemLogs";
import type { DrpyExecutor } from "./drpyExecutor";
import type { AndroidSpiderExecutor } from "./androidSpiderExecutor";
import type { IndirectPlayResolver } from "./indirectPlayResolver";
import type { AudioDeviceProbe } from "./audioDiagnostics";
import type { AudioTestPlayer } from "./audioTest";
import type { DiagnosticArchiveService } from "./diagnosticArchive";

export interface ProgressStore {
  list(): Promise<PlaybackProgress[]>;
  save(progress: PlaybackProgress): Promise<void>;
}

// 路由层只依赖业务存储契约，具体 SQLite 生命周期仍由 registerRoutes 统一组装和关闭。
export interface AppStore {
  clearPlaybackSkipRules(): Promise<void>;
  close?(): void;
  deleteHomeShelf(id: string): Promise<void>;
  deletePlaybackSkipRule(input: string | PlaybackSkipRuleLookup): Promise<void>;
  getPlaybackSkipRule(input: string | PlaybackSkipRuleLookup): Promise<PlaybackSkipRule | null>;
  listFavorites(): Promise<MediaItem[]>;
  listHomeShelves(): Promise<HomeShelf[]>;
  listHistory(): Promise<WatchHistoryItem[]>;
  listPlaybackProgress(): Promise<PlaybackProgress[]>;
  listPlaybackSkipRules(): Promise<PlaybackSkipRule[]>;
  listSearchHistory(): Promise<SearchHistoryItem[]>;
  listSourcePreferences(): Promise<SourcePreference[]>;
  recordSourceResolveResult(input: SourceResolveResultInput): Promise<SourcePreference>;
  readPlaybackQueue(): Promise<PlaybackQueue>;
  readPlaybackPlaylists(): Promise<PlaybackPlaylistState>;
  readSettings(): Promise<AppSettings>;
  removeFavorite(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void>;
  removeHistory(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void>;
  saveFavorite(item: MediaItem): Promise<void>;
  saveHomeShelf(input: HomeShelfInput): Promise<HomeShelf>;
  saveHistory(item: WatchHistoryItem): Promise<void>;
  saveHomeSourceId(sourceId: string, categoryId?: string, subscriptionId?: string): Promise<AppSettings>;
  savePlaybackProgress(progress: PlaybackProgress): Promise<void>;
  savePlaybackQueue(queue: PlaybackQueue): Promise<PlaybackQueue>;
  savePlaybackPlaylists(playlists: PlaybackPlaylistState): Promise<PlaybackPlaylistState>;
  saveSourcePreference(input: SourcePreferenceInput): Promise<SourcePreference>;
  saveSubscriptions(subscriptions: Subscription[]): Promise<AppSettings>;
  savePlaybackSkipRule(input: {
    introSeconds?: number | null;
    mediaId?: string;
    outroSeconds?: number | null;
    sourceId?: string;
    titleName: string;
  }): Promise<PlaybackSkipRule>;
  saveSearchKeyword(item: SearchHistoryItem): Promise<void>;
  saveSubscriptionUrl(url: string, type?: SubscriptionType): Promise<AppSettings>;
  savePlaybackPreferences(input: PlaybackPreferences): Promise<AppSettings>;
  saveTvUiPreferences(input: TvUiPreferences): Promise<AppSettings>;
  saveUpdatePreferences(input: UpdatePreferences): Promise<AppSettings>;
  updateHomeShelf(id: string, input: HomeShelfInput): Promise<HomeShelf | null>;
  moveHomeShelf(id: string, direction: "down" | "up"): Promise<HomeShelf[]>;
}

export interface RouteDependencies {
  adapter?: SourceAdapter;
  androidSpiderExecutor?: AndroidSpiderExecutor;
  audioDeviceProbe?: AudioDeviceProbe;
  audioTestPlayer?: AudioTestPlayer;
  appStore?: AppStore;
  diagnosticArchiveService?: DiagnosticArchiveService;
  disableSourceCatalogPrewarm?: boolean;
  /** 关闭 Android Spider 冷启动预热；测试与离线环境可跳过。 */
  disableAndroidSpiderWarmup?: boolean;
  drpyExecutor?: DrpyExecutor;
  indirectPlayResolver?: IndirectPlayResolver;
  liveTranscoder?: BrowserStreamTranscoderController;
  player?: PlayerController;
  progressStore?: ProgressStore;
  sourceCatalogCache?: SourceCatalogCache;
  sourceAdapterRegistry?: Pick<SourceAdapterRegistry, "create">;
  subscriptionProbeFetch?: typeof fetch;
  releaseFetch?: typeof fetch;
  systemLogBuffer?: SystemLogBuffer;
  titleSuggestionService?: TitleSuggestionService;
}

export interface AdapterRequestContext {
  adapter: SourceAdapter;
  cacheScope: string;
  /** 订阅类型：多仓子仓为 single 且带 parentId，直播订阅为 live。 */
  kind: SubscriptionKind;
  /** 多仓展开出的子仓指向父多仓的 id；普通单仓没有该字段。 */
  parentId?: string;
  subscriptionId: string;
}

export interface DiagnosticsRouteOptions {
  app: FastifyInstance;
  audioDeviceProbe?: AudioDeviceProbe;
  audioTestPlayer?: AudioTestPlayer;
  config: BaoTvBoxConfig;
  diagnosticArchiveService?: DiagnosticArchiveService;
  player: PlayerController;
  sourceCatalogCache: SourceCatalogCache;
  systemLogBuffer: SystemLogBuffer;
}

export interface SettingsRouteOptions {
  app: FastifyInstance;
  appStore: AppStore;
  clearSubscriptionAdapterCache: () => void;
  probeSubscription: (subscription: Subscription) => Promise<{
    androidSpider?: AndroidSpiderRequirementReport;
    configProfile?: SubscriptionConfigProfile;
    notice?: SubscriptionProbeNotice;
    scanComplete: boolean;
    sourceCount: number;
    sourceTypes?: SubscriptionSourceTypeCounts;
    warehouseEntries?: TvBoxWarehouseEntry[];
  }>;
  probeSubscriptionDraft: (
    url: string,
    type: SubscriptionType
  ) => Promise<{
    androidSpider?: AndroidSpiderRequirementReport;
    configProfile?: SubscriptionConfigProfile;
    detectedKind: Subscription["kind"];
    notice?: SubscriptionProbeNotice;
    scanComplete: boolean;
    sourceCount: number;
    sourceTypes?: SubscriptionSourceTypeCounts;
  }>;
  readAndroidSpiderStatus: () => Promise<AndroidSpiderRuntimeStatus>;
  readEffectiveSettings: () => Promise<AppSettings>;
  runSubscriptionMutation: <T>(operation: () => Promise<T>) => Promise<T>;
  saveSubscriptionHealthIfCurrent: (
    expected: Subscription,
    healthStatus: SubscriptionHealthStatus,
    lastSyncAt: string,
    warehouseEntries?: TvBoxWarehouseEntry[]
  ) => Promise<boolean>;
  sourceCatalogCache: SourceCatalogCache;
  toEffectiveSettings: (settings: AppSettings) => AppSettings;
}

export interface ContentSourceRouteOptions {
  adapterContextForRequest: (request: FastifyRequest, reply: FastifyReply, subscriptionIdOverride?: string) => Promise<AdapterRequestContext | undefined>;
  adapterContextsForSourceCatalog: (request: FastifyRequest, reply: FastifyReply) => Promise<AdapterRequestContext[]>;
  app: FastifyInstance;
  appStore: AppStore;
  enqueueSourceCatalogWarmup: (input: SourceCatalogWarmupInput) => void;
  readEffectiveSettings: () => Promise<AppSettings>;
  readRequestSubscriptionId: (request: FastifyRequest) => string;
  sourceCatalogCache: SourceCatalogCache;
  titleSuggestionService: TitleSuggestionService;
}

export interface LibraryStateRouteOptions {
  app: FastifyInstance;
  appStore: AppStore;
  progressStore: ProgressStore;
}

export interface T4RouteOptions {
  adapterContextForRequest: (request: FastifyRequest, reply: FastifyReply, subscriptionIdOverride?: string) => Promise<AdapterRequestContext | undefined>;
  adapterContextsForSourceCatalog: (request: FastifyRequest, reply: FastifyReply) => Promise<AdapterRequestContext[]>;
  app: FastifyInstance;
  indirectPlayResolver: IndirectPlayResolver;
  port: number;
  remoteHost?: string;
}

export interface StreamRouteOptions {
  app: FastifyInstance;
  fetchImpl?: typeof fetch;
  port: number;
  remoteHost?: string;
}
