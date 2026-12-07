import {
  DEFAULT_TV_UI_PREFERENCES,
  DEFAULT_PLAYBACK_PREFERENCES,
  DEFAULT_UPDATE_PREFERENCES,
  normalizeSubscriptions,
  normalizePlaybackPreferences,
  normalizeUpdatePreferences,
  normalizeTvUiPreferences,
  type AppSettings,
  type AndroidSpiderRequirementReport,
  type AndroidSpiderRuntimeStatus,
  type PlaybackPreferences,
  type Subscription,
  type SubscriptionConfigProfile,
  type SubscriptionHealthStatus,
  type SubscriptionKind,
  type SubscriptionProbeNotice,
  type SubscriptionSourceTypeCounts,
  type SubscriptionType,
  type TvUiPreferences,
  type UpdatePreferences
} from "../shared/settings";
import type { ReleaseUpdateInfo } from "../shared/update";
import {
  isPlaybackExecutionPlan,
  isPlaybackExecutionResult,
  type PlaybackExecutionPlan,
  type PlaybackExecutionResult,
  type PlaybackIntent
} from "../shared/playbackPolicy";
import type { SystemLogEntry, SystemLogLevel } from "../shared/logs";
import {
  DEFAULT_RUNTIME_DISPLAY_SETTINGS,
  type AudioOutputDeviceInfo,
  type HardwareProfile,
  type RuntimeDisplaySettings,
  type SystemDisplayReport
} from "../shared/system";
import { DEFAULT_SYSTEM_RUNTIME_INFO, type SystemRuntimeInfo, type SystemRuntimeMode } from "../shared/systemInfo";
import type {
  AggregatedSearchResult,
  BrowserPlaybackType,
  CloudDriveLoginChallenge,
  CloudDriveProvider,
  DanmakuComment,
  Episode,
  HomeShelf,
  HomeShelfInput,
  LiveChannel,
  LiveGroup,
  LiveProgram,
  LiveStream,
  MediaCategory,
  MediaDetail,
  MediaItem,
  MediaPage,
  PlaybackPlaylist,
  PlaybackPlaylistState,
  PlaybackQueue,
  PlaybackQueueItem,
  PlaybackQueueMode,
  PlaybackProgress,
  PlaybackDanmaku,
  PlaybackSubtitle,
  PlaybackSkipRule,
  PlaybackSkipRuleScope,
  PlaybackSession,
  PlayerStatus,
  ResolvedPlay,
  SearchHistoryItem,
  SearchResultItem,
  SearchSourceBucket,
  Source,
  SourceActionInteractionCommand,
  SourceActionResult,
  SourceCapabilities,
  SourcePreference,
  SourcePreferenceInput,
  TitleSuggestion,
  TitleSuggestionResult,
  TvBoxDrm,
  WatchHistoryItem
} from "../shared/media";

interface SourcesResponse {
  sources?: unknown;
}

interface SourcePreferenceResponse {
  preference?: unknown;
}

interface SettingsResponse {
  settings?: unknown;
}

interface ReleaseUpdateResponse {
  checkedAt?: unknown;
  currentVersion?: unknown;
  downloadUrl?: unknown;
  latestVersion?: unknown;
  notes?: unknown;
  publishedAt?: unknown;
  releaseName?: unknown;
  releaseUrl?: unknown;
  updateAvailable?: unknown;
}

interface SubscriptionProbeResponse {
  alternateUrl?: unknown;
  androidSpider?: unknown;
  configProfile?: unknown;
  detectedKind?: unknown;
  error?: unknown;
  healthStatus?: unknown;
  lastSyncAt?: unknown;
  notice?: unknown;
  ok?: unknown;
  scanComplete?: unknown;
  sourceCount?: unknown;
  sourceTypes?: unknown;
}

interface AppHealthResponse {
  ok?: unknown;
}

interface DiagnosticArchiveShareResponse {
  fileName?: unknown;
  password?: unknown;
  provider?: unknown;
  shareUrl?: unknown;
}

export interface DiagnosticArchiveShare {
  fileName: string;
  password: string;
  provider: "GoFile" | "tmpfile.link";
  shareUrl: string;
}

export interface DiagnosticArchiveDownload {
  blob: Blob;
  fileName: string;
  password: string;
}

interface CategoriesResponse {
  categories?: unknown;
}

interface MediaItemsResponse {
  items?: unknown;
  page?: unknown;
  pageCount?: unknown;
  total?: unknown;
}

interface SourceActionResponse {
  result?: unknown;
}

interface SearchResponse {
  failedSourceCount?: unknown;
  items?: unknown;
  keyword?: unknown;
  searchedSourceCount?: unknown;
  sources?: unknown;
}

interface HomeShelvesResponse {
  items?: unknown;
}

interface HomeShelfResponse {
  shelf?: unknown;
}

interface LiveGroupsResponse {
  groups?: unknown;
}

interface LiveChannelsResponse {
  channels?: unknown;
}

interface LiveStreamResponse {
  stream?: unknown;
}

interface LiveProgramsResponse {
  programs?: unknown;
}

interface DanmakuResponse {
  comments?: unknown;
}

interface LibraryItemsResponse {
  items?: unknown;
}

interface SearchHistoryResponse {
  items?: unknown;
}

interface TitleSuggestionsResponse {
  candidates?: unknown;
  hasNextPage?: unknown;
  hasPreviousPage?: unknown;
  page?: unknown;
  pageCount?: unknown;
  pageSize?: unknown;
  total?: unknown;
}

interface MediaDetailResponse {
  detail?: unknown;
}

interface ResolvePlayResponse {
  error?: unknown;
  errorCode?: unknown;
  loginChallenge?: unknown;
  message?: unknown;
  resolved?: unknown;
}

interface PlayerStatusResponse {
  ipcSocket?: unknown;
  status?: unknown;
}

interface PlaybackSessionResponse {
  session?: unknown;
  status?: unknown;
}

interface PlaybackExecutionPlanResponse {
  plan?: unknown;
  result?: unknown;
}

interface PlaybackProgressResponse {
  items?: unknown;
}

interface PlaybackPlaylistsResponse {
  playlists?: unknown;
}

interface PlaybackSkipRuleResponse {
  rule?: unknown;
}

interface PlaybackSkipRulesResponse {
  items?: unknown;
}

interface DevicePassthroughResponse {
  items?: unknown;
  ok?: unknown;
  profile?: unknown;
}

interface SystemDisplayResponse {
  audioDeviceProbeError?: unknown;
  audioDevices?: unknown;
  audioDriverOptions?: unknown;
  runtimeFile?: unknown;
  settings?: unknown;
}

interface SystemRuntimeInfoResponse {
  architecture?: unknown;
  cpuCores?: unknown;
  cpuModel?: unknown;
  dataDir?: unknown;
  hostname?: unknown;
  nodeArch?: unknown;
  nodePlatform?: unknown;
  nodeVersion?: unknown;
  runtimeLabel?: unknown;
  runtimeMode?: unknown;
  totalMemoryBytes?: unknown;
  uptimeSeconds?: unknown;
}

interface SystemLogsResponse {
  items?: unknown;
}

export type PlayerSeekMode = "absolute" | "relative";

export interface DevicePassthroughItem {
  id: "input" | "snd" | "udev";
  label: string;
  path: string;
  available: boolean;
  readable: boolean;
  reason: string;
  suggestion: string;
}

export interface DevicePassthroughReport {
  ok: boolean;
  profile: HardwareProfile;
  items: DevicePassthroughItem[];
}

export interface PlayUrlOptions {
  danmaku?: PlaybackDanmaku[];
  drm?: TvBoxDrm;
  format?: string;
  headers?: Record<string, string>;
  item?: MediaItem;
  episode?: Episode;
  sourceName?: string;
  lineName?: string;
  forceTranscode?: boolean;
  isLive?: boolean;
  preferDirect?: boolean;
  subtitles?: PlaybackSubtitle[];
  volumePercent?: number;
}

export interface LiveStreamOptions {
  forceTranscode?: boolean;
}

export interface PlaybackSkipRuleInput {
  introSeconds?: number | null;
  mediaId?: string;
  outroSeconds?: number | null;
  sourceId?: string;
  subscriptionId?: string;
  titleName: string;
}

export interface PlayerRuntimeInfo {
  ipcSocket: string;
  status: PlayerStatus;
}

export interface AppHealthReport {
  ok: boolean;
}

export interface SubscriptionConnectionResult {
  androidSpider?: AndroidSpiderRequirementReport;
  configProfile?: SubscriptionConfigProfile;
  detectedKind?: SubscriptionKind;
  notice?: SubscriptionProbeNotice;
  ok: boolean;
  scanComplete?: boolean;
  sourceCount: number;
  sourceTypes?: SubscriptionSourceTypeCounts;
}

export interface SubscriptionDraftProbeResult extends SubscriptionConnectionResult {
  detectedKind: SubscriptionKind;
}

export interface SubscriptionSyncResult {
  androidSpider?: AndroidSpiderRequirementReport;
  configProfile?: SubscriptionConfigProfile;
  healthStatus: SubscriptionHealthStatus;
  lastSyncAt: string;
  notice?: SubscriptionProbeNotice;
  sourceCount: number;
  sourceTypes?: SubscriptionSourceTypeCounts;
}

export class SubscriptionProbeRequestError extends Error {
  readonly alternateUrl?: string;

  constructor(message: string, alternateUrl?: string) {
    super(message);
    this.name = "SubscriptionProbeRequestError";
    this.alternateUrl = alternateUrl;
  }
}

export class CloudDriveLoginRequiredError extends Error {
  readonly challenge: CloudDriveLoginChallenge;

  constructor(message: string, challenge: CloudDriveLoginChallenge) {
    super(message);
    this.name = "CloudDriveLoginRequiredError";
    this.challenge = challenge;
  }
}

export type { RuntimeDisplaySettings, SystemDisplayReport, SystemRuntimeInfo };
export type { SystemLogEntry };

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function readResponseError(response: Response, fallback: string): Promise<string> {
  const body = (await parseJson(response)) as { error?: unknown; message?: unknown } | undefined;
  return readResponseErrorBody(body, fallback);
}

function readResponseErrorBody(body: { error?: unknown; message?: unknown } | undefined, fallback: string): string {
  const error = typeof body?.error === "string" ? body.error.trim() : "";
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  // Fastify 的 error 字段通常只是 HTTP 标准短语，真正可排障的信息在 message 中。
  const genericError =
    /^(?:Bad Request|Unauthorized|Forbidden|Not Found|Conflict|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)$/i;
  if (message && (!error || genericError.test(error))) return message;
  return error || message || fallback;
}

function parseCloudDriveLoginChallenge(value: unknown): CloudDriveLoginChallenge | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const challenge = value as Partial<CloudDriveLoginChallenge>;
  const providers: CloudDriveProvider[] = ["ali", "baidu", "mobile", "pan123", "quark", "tianyi", "uc", "xunlei"];
  if (
    !providers.includes(challenge.provider as CloudDriveProvider) ||
    (challenge.mode !== "credential" && challenge.mode !== "qr") ||
    typeof challenge.providerName !== "string" ||
    !challenge.providerName.trim() ||
    typeof challenge.action !== "string" ||
    challenge.action !== `baotvbox-cloud-login:${challenge.provider}`
  ) {
    return undefined;
  }
  return {
    action: challenge.action,
    mode: challenge.mode,
    provider: challenge.provider as CloudDriveProvider,
    providerName: challenge.providerName.trim()
  };
}

function appendSubscriptionId(params: URLSearchParams, subscriptionId?: string): URLSearchParams {
  if (subscriptionId) {
    params.set("subscriptionId", subscriptionId);
  }
  return params;
}

function isSource(value: unknown): value is Source {
  if (!value || typeof value !== "object") {
    return false;
  }

  const source = value as Partial<Source>;
  return (
    typeof source.id === "string" &&
    typeof source.name === "string" &&
    (source.type === "tvbox2" || source.type === "cms" || source.type === "unsupported") &&
    typeof source.enabled === "boolean" &&
    (source.subscriptionId === undefined || typeof source.subscriptionId === "string") &&
    (source.capabilities === undefined || isSourceCapabilities(source.capabilities)) &&
    (source.qualityScore === undefined || typeof source.qualityScore === "number") &&
    (source.originalEnabled === undefined || typeof source.originalEnabled === "boolean") &&
    (source.pinned === undefined || typeof source.pinned === "boolean") &&
    (source.favorite === undefined || typeof source.favorite === "boolean") &&
    (source.group === undefined || typeof source.group === "string") &&
    (source.lastResolveAt === undefined || typeof source.lastResolveAt === "string") &&
    (source.lastResolveError === undefined || typeof source.lastResolveError === "string") &&
    (source.preferenceUpdatedAt === undefined || typeof source.preferenceUpdatedAt === "string") &&
    (source.resolveFailureCount === undefined || typeof source.resolveFailureCount === "number") &&
    (source.resolveSuccessCount === undefined || typeof source.resolveSuccessCount === "number")
  );
}

function normalizeSource(value: Source): Source {
  const { sourceId: _legacySourceId, ...source } = value as Source & { sourceId?: unknown };
  return source;
}

function isSourceCapabilities(value: unknown): value is SourceCapabilities {
  if (!value || typeof value !== "object") {
    return false;
  }

  const capabilities = value as Partial<SourceCapabilities>;
  return (
    typeof capabilities.audiobook === "boolean" &&
    typeof capabilities.detail === "boolean" &&
    typeof capabilities.headers === "boolean" &&
    typeof capabilities.live === "boolean" &&
    typeof capabilities.music === "boolean" &&
    typeof capabilities.play === "boolean" &&
    typeof capabilities.requiresProxy === "boolean" &&
    typeof capabilities.search === "boolean"
  );
}

function isSourcePreference(value: unknown): value is SourcePreference {
  if (!value || typeof value !== "object") {
    return false;
  }

  const preference = value as Partial<SourcePreference>;
  return (
    typeof preference.sourceId === "string" &&
    (preference.subscriptionId === undefined || typeof preference.subscriptionId === "string") &&
    typeof preference.enabled === "boolean" &&
    typeof preference.pinned === "boolean" &&
    typeof preference.favorite === "boolean" &&
    typeof preference.group === "string" &&
    (preference.lastResolveAt === undefined || typeof preference.lastResolveAt === "string") &&
    (preference.lastResolveError === undefined || typeof preference.lastResolveError === "string") &&
    typeof preference.resolveFailureCount === "number" &&
    typeof preference.resolveSuccessCount === "number" &&
    typeof preference.updatedAt === "string"
  );
}

function isCategory(value: unknown): value is MediaCategory {
  if (!value || typeof value !== "object") {
    return false;
  }

  const category = value as Partial<MediaCategory>;
  return typeof category.id === "string" && typeof category.sourceId === "string" && typeof category.name === "string";
}

function isMediaItem(value: unknown): value is MediaItem {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<MediaItem>;
  return (
    typeof item.id === "string" &&
    (item.action === undefined || typeof item.action === "string") &&
    (item.subscriptionId === undefined || typeof item.subscriptionId === "string") &&
    typeof item.sourceId === "string" &&
    typeof item.title === "string" &&
    Array.isArray(item.tags)
  );
}

function parseSourceActionResult(value: unknown): SourceActionResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = value as Partial<SourceActionResult>;
  if (typeof result.message !== "string" || !result.message.trim()) return undefined;
  if (result.interaction === undefined) return { message: result.message };
  const interaction = result.interaction;
  if (!interaction || typeof interaction !== "object" || typeof interaction.sessionId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(interaction.sessionId)) {
    return undefined;
  }
  const kind = interaction.kind === "credential" || interaction.kind === "qr" || interaction.kind === "screen" ? interaction.kind : "screen";
  if (kind === "credential") {
    if (
      (interaction.inputLabel !== undefined && typeof interaction.inputLabel !== "string") ||
      (interaction.inputPlaceholder !== undefined && typeof interaction.inputPlaceholder !== "string") ||
      (interaction.inputSecret !== undefined && typeof interaction.inputSecret !== "boolean")
    ) {
      return undefined;
    }
    return {
      interaction: {
        inputLabel: interaction.inputLabel,
        inputPlaceholder: interaction.inputPlaceholder,
        inputSecret: interaction.inputSecret,
        kind,
        sessionId: interaction.sessionId,
        viewportHeight: 0,
        viewportWidth: 0
      },
      message: result.message
    };
  }
  if (
    typeof interaction.imageDataUrl !== "string" ||
    !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(interaction.imageDataUrl) ||
    interaction.imageDataUrl.length > 3 * 1024 * 1024 ||
    !Number.isInteger(interaction.viewportWidth) ||
    !Number.isInteger(interaction.viewportHeight) ||
    interaction.viewportWidth < 1 ||
    interaction.viewportWidth > 4096 ||
    interaction.viewportHeight < 1 ||
    interaction.viewportHeight > 4096
  ) {
    return undefined;
  }
  return {
    interaction: {
      imageDataUrl: interaction.imageDataUrl,
      kind,
      sessionId: interaction.sessionId,
      viewportHeight: interaction.viewportHeight,
      viewportWidth: interaction.viewportWidth
    },
    message: result.message
  };
}

function isSearchResultItem(value: unknown): value is SearchResultItem {
  if (!isMediaItem(value)) {
    return false;
  }

  const item = value as Partial<SearchResultItem>;
  return typeof item.sourceName === "string" && typeof item.matchScore === "number" && typeof item.matchKind === "string";
}

function isSearchSourceBucket(value: unknown): value is SearchSourceBucket {
  if (!value || typeof value !== "object") {
    return false;
  }

  const bucket = value as Partial<SearchSourceBucket>;
  return isSource(bucket.source) && typeof bucket.count === "number" && typeof bucket.exactCount === "number" && typeof bucket.score === "number";
}

function isHomeShelf(value: unknown): value is HomeShelf {
  if (!value || typeof value !== "object") {
    return false;
  }

  const shelf = value as Partial<HomeShelf>;
  return (
    typeof shelf.id === "string" &&
    typeof shelf.name === "string" &&
    (shelf.subscriptionId === undefined || typeof shelf.subscriptionId === "string") &&
    typeof shelf.sourceId === "string" &&
    typeof shelf.categoryId === "string" &&
    typeof shelf.categoryName === "string" &&
    typeof shelf.enabled === "boolean" &&
    typeof shelf.sortOrder === "number" &&
    typeof shelf.createdAt === "string" &&
    typeof shelf.updatedAt === "string"
  );
}

function isLiveGroup(value: unknown): value is LiveGroup {
  if (!value || typeof value !== "object") {
    return false;
  }

  const group = value as Partial<LiveGroup>;
  return typeof group.id === "string" && typeof group.name === "string" && typeof group.channelCount === "number";
}

function isLiveChannel(value: unknown): value is LiveChannel {
  if (!value || typeof value !== "object") {
    return false;
  }

  const channel = value as Partial<LiveChannel>;
  return typeof channel.id === "string" && typeof channel.name === "string" && typeof channel.group === "string" && typeof channel.url === "string";
}

function isLiveStream(value: unknown): value is LiveStream {
  if (!value || typeof value !== "object") {
    return false;
  }

  const stream = value as Partial<LiveStream>;
  return (
    typeof stream.id === "string" &&
    isBrowserPlaybackType(stream.playbackType) &&
    typeof stream.playlistUrl === "string" &&
    typeof stream.startedAt === "string" &&
    isLiveChannel(stream.channel)
  );
}

function isLiveProgram(value: unknown): value is LiveProgram {
  if (!value || typeof value !== "object") return false;
  const program = value as Partial<LiveProgram>;
  return (
    typeof program.id === "string" &&
    typeof program.title === "string" &&
    typeof program.startAt === "string" &&
    typeof program.endAt === "string" &&
    (program.catchupUrl === undefined || typeof program.catchupUrl === "string") &&
    (program.description === undefined || typeof program.description === "string")
  );
}

function isDanmakuComment(value: unknown): value is DanmakuComment {
  if (!value || typeof value !== "object") return false;
  const comment = value as Partial<DanmakuComment>;
  return (
    typeof comment.id === "string" &&
    typeof comment.text === "string" &&
    typeof comment.timeSeconds === "number" &&
    Number.isFinite(comment.timeSeconds) &&
    (comment.color === undefined || typeof comment.color === "string") &&
    (comment.mode === undefined || comment.mode === "scroll" || comment.mode === "top" || comment.mode === "bottom")
  );
}

function isBrowserPlaybackType(value: unknown): value is BrowserPlaybackType {
  return value === "hls" || value === "flv" || value === "mp4" || value === "transcoded";
}

function isWatchHistoryItem(value: unknown): value is WatchHistoryItem {
  return (
    isMediaItem(value) &&
    typeof (value as Partial<WatchHistoryItem>).episodeId === "string" &&
    typeof (value as Partial<WatchHistoryItem>).episodeTitle === "string" &&
    typeof (value as Partial<WatchHistoryItem>).watchedAt === "string"
  );
}

function isSearchHistoryItem(value: unknown): value is SearchHistoryItem {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<SearchHistoryItem>;
  return (
    typeof item.keyword === "string" &&
    typeof item.sourceId === "string" &&
    (item.subscriptionId === undefined || typeof item.subscriptionId === "string") &&
    typeof item.searchedAt === "string"
  );
}

function isTitleSuggestion(value: unknown): value is TitleSuggestion {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<TitleSuggestion>;
  return (
    typeof item.input === "string" &&
    (item.matchedBy === "compact" || item.matchedBy === "initials" || item.matchedBy === "pinyin" || item.matchedBy === "text") &&
    typeof item.source === "string" &&
    typeof item.text === "string" &&
    typeof item.weight === "number"
  );
}

function isMediaDetail(value: unknown): value is MediaDetail {
  return isMediaItem(value) && Array.isArray((value as Partial<MediaDetail>).episodes);
}

function isResolvedPlay(value: unknown): value is ResolvedPlay {
  return Boolean(value) && typeof value === "object" && typeof (value as Partial<ResolvedPlay>).url === "string";
}

function isEpisode(value: unknown): value is Episode {
  if (!value || typeof value !== "object") {
    return false;
  }

  const episode = value as Partial<Episode>;
  return typeof episode.id === "string" && typeof episode.mediaId === "string" && typeof episode.title === "string";
}

function isPlayerStatus(value: unknown): value is PlayerStatus {
  if (!value || typeof value !== "object") {
    return false;
  }

  const status = value as Partial<PlayerStatus>;
  return (
    typeof status.durationSeconds === "number" &&
    typeof status.paused === "boolean" &&
    typeof status.positionSeconds === "number" &&
    typeof status.running === "boolean" &&
    typeof status.url === "string"
  );
}

function stoppedStatus(): PlayerStatus {
  return {
    durationSeconds: 0,
    paused: false,
    positionSeconds: 0,
    running: false,
    url: ""
  };
}

function isPlaybackSession(value: unknown): value is PlaybackSession {
  if (!value || typeof value !== "object") {
    return false;
  }

  const session = value as Partial<PlaybackSession>;
  return isMediaItem(session.item) && isEpisode(session.episode) && typeof session.startedAt === "string";
}

function isPlaybackProgress(value: unknown): value is PlaybackProgress {
  if (!value || typeof value !== "object") {
    return false;
  }

  const progress = value as Partial<PlaybackProgress>;
  return (
    typeof progress.mediaId === "string" &&
    (progress.subscriptionId === undefined || typeof progress.subscriptionId === "string") &&
    (progress.sourceId === undefined || typeof progress.sourceId === "string") &&
    typeof progress.episodeId === "string" &&
    typeof progress.positionSeconds === "number" &&
    typeof progress.durationSeconds === "number" &&
    typeof progress.updatedAt === "string"
  );
}

function isPlaybackQueueMode(value: unknown): value is PlaybackQueueMode {
  return value === "loop" || value === "sequence" || value === "shuffle";
}

function isPlaybackQueueItem(value: unknown): value is PlaybackQueueItem {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<PlaybackQueueItem>;
  return (
    typeof item.id === "string" &&
    (item.subscriptionId === undefined || typeof item.subscriptionId === "string") &&
    typeof item.sourceId === "string" &&
    typeof item.mediaId === "string" &&
    typeof item.title === "string" &&
    typeof item.episodeId === "string" &&
    typeof item.episodeTitle === "string" &&
    typeof item.playUrl === "string" &&
    item.playUrl.trim().length > 0 &&
    typeof item.addedAt === "string"
  );
}

function isPlaybackQueue(value: unknown): value is PlaybackQueue {
  if (!value || typeof value !== "object") {
    return false;
  }

  const queue = value as Partial<PlaybackQueue>;
  return (
    Number.isInteger(queue.currentIndex) &&
    typeof queue.currentIndex === "number" &&
    queue.currentIndex >= 0 &&
    Array.isArray(queue.items) &&
    queue.items.every(isPlaybackQueueItem) &&
    (queue.items.length === 0 ? queue.currentIndex === 0 : queue.currentIndex < queue.items.length) &&
    isPlaybackQueueMode(queue.mode) &&
    typeof queue.updatedAt === "string"
  );
}

function isPlaybackPlaylist(value: unknown): value is PlaybackPlaylist {
  if (!isPlaybackQueue(value)) {
    return false;
  }

  const playlist = value as Partial<PlaybackPlaylist>;
  return typeof playlist.id === "string" && typeof playlist.name === "string" && typeof playlist.createdAt === "string";
}

function isPlaybackPlaylistState(value: unknown): value is PlaybackPlaylistState {
  if (!value || typeof value !== "object") {
    return false;
  }

  const state = value as Partial<PlaybackPlaylistState>;
  if (typeof state.currentPlaylistId !== "string" || typeof state.updatedAt !== "string" || !Array.isArray(state.playlists)) {
    return false;
  }

  const ids = new Set<string>();
  for (const playlist of state.playlists) {
    if (!isPlaybackPlaylist(playlist) || ids.has(playlist.id)) {
      return false;
    }
    ids.add(playlist.id);
  }
  return ids.has(state.currentPlaylistId);
}

function isPlaybackSkipRule(value: unknown): value is PlaybackSkipRule {
  if (!value || typeof value !== "object") {
    return false;
  }

  const rule = value as Partial<PlaybackSkipRule>;
  return (
    typeof rule.titleKey === "string" &&
    typeof rule.titleName === "string" &&
    typeof rule.updatedAt === "string" &&
    (rule.subscriptionId === undefined || typeof rule.subscriptionId === "string") &&
    (rule.mediaId === undefined || typeof rule.mediaId === "string") &&
    (rule.sourceId === undefined || typeof rule.sourceId === "string")
  );
}

function isDevicePassthroughItem(value: unknown): value is DevicePassthroughItem {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<DevicePassthroughItem>;
  return (
    (item.id === "snd" || item.id === "input" || item.id === "udev") &&
    typeof item.label === "string" &&
    typeof item.path === "string" &&
    typeof item.available === "boolean" &&
    typeof item.readable === "boolean" &&
    typeof item.reason === "string" &&
    typeof item.suggestion === "string"
  );
}

function isAudioOutputDeviceInfo(value: unknown): value is AudioOutputDeviceInfo {
  if (!value || typeof value !== "object") {
    return false;
  }

  const device = value as Partial<AudioOutputDeviceInfo>;
  return (
    typeof device.description === "string" &&
    typeof device.id === "string" &&
    (device.kind === "analog" || device.kind === "auto" || device.kind === "hdmi" || device.kind === "other")
  );
}

function isRuntimeDisplaySettings(value: unknown): value is RuntimeDisplaySettings {
  if (!value || typeof value !== "object") {
    return false;
  }

  const settings = value as Partial<RuntimeDisplaySettings>;
  return typeof settings.mpvAudioDevice === "string" && typeof settings.mpvAudioDriver === "string";
}

function isSystemLogLevel(value: unknown): value is SystemLogLevel {
  return value === "debug" || value === "error" || value === "info" || value === "warn";
}

function isSystemLogEntry(value: unknown): value is SystemLogEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<SystemLogEntry>;
  return (
    typeof item.createdAt === "string" &&
    typeof item.id === "number" &&
    isSystemLogLevel(item.level) &&
    typeof item.message === "string" &&
    (item.durationMs === undefined || typeof item.durationMs === "number") &&
    (item.method === undefined || typeof item.method === "string") &&
    (item.path === undefined || typeof item.path === "string") &&
    (item.statusCode === undefined || typeof item.statusCode === "number")
  );
}

function parseStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function parseSystemDisplayReport(body: SystemDisplayResponse): SystemDisplayReport {
  const audioDevices = Array.isArray(body.audioDevices) ? body.audioDevices.filter(isAudioOutputDeviceInfo) : [];
  return {
    audioDeviceProbeError: typeof body.audioDeviceProbeError === "string" ? body.audioDeviceProbeError : "",
    audioDevices: audioDevices.length > 0 ? audioDevices : [{ description: "自动选择", id: DEFAULT_RUNTIME_DISPLAY_SETTINGS.mpvAudioDevice, kind: "auto" }],
    audioDriverOptions: parseStringList(body.audioDriverOptions),
    runtimeFile: typeof body.runtimeFile === "string" ? body.runtimeFile : "",
    settings: isRuntimeDisplaySettings(body.settings) ? body.settings : DEFAULT_RUNTIME_DISPLAY_SETTINGS
  };
}

function parseSystemRuntimeInfo(body: SystemRuntimeInfoResponse): SystemRuntimeInfo {
  const runtimeMode = parseSystemRuntimeMode(body?.runtimeMode);
  return {
    architecture: typeof body?.architecture === "string" ? body.architecture : DEFAULT_SYSTEM_RUNTIME_INFO.architecture,
    cpuCores: typeof body?.cpuCores === "number" ? body.cpuCores : DEFAULT_SYSTEM_RUNTIME_INFO.cpuCores,
    cpuModel: typeof body?.cpuModel === "string" ? body.cpuModel : DEFAULT_SYSTEM_RUNTIME_INFO.cpuModel,
    dataDir: typeof body?.dataDir === "string" ? body.dataDir : DEFAULT_SYSTEM_RUNTIME_INFO.dataDir,
    hostname: typeof body?.hostname === "string" ? body.hostname : DEFAULT_SYSTEM_RUNTIME_INFO.hostname,
    nodeArch: typeof body?.nodeArch === "string" ? body.nodeArch : DEFAULT_SYSTEM_RUNTIME_INFO.nodeArch,
    nodePlatform: typeof body?.nodePlatform === "string" ? body.nodePlatform : DEFAULT_SYSTEM_RUNTIME_INFO.nodePlatform,
    nodeVersion: typeof body?.nodeVersion === "string" ? body.nodeVersion : DEFAULT_SYSTEM_RUNTIME_INFO.nodeVersion,
    runtimeLabel: typeof body?.runtimeLabel === "string" ? body.runtimeLabel : DEFAULT_SYSTEM_RUNTIME_INFO.runtimeLabel,
    runtimeMode,
    totalMemoryBytes: typeof body?.totalMemoryBytes === "number" ? body.totalMemoryBytes : DEFAULT_SYSTEM_RUNTIME_INFO.totalMemoryBytes,
    uptimeSeconds: typeof body?.uptimeSeconds === "number" ? body.uptimeSeconds : DEFAULT_SYSTEM_RUNTIME_INFO.uptimeSeconds
  };
}

function parseSystemRuntimeMode(value: unknown): SystemRuntimeMode {
  if (value === "docker" || value === "fnos-fpk" || value === "local") {
    return value;
  }
  return DEFAULT_SYSTEM_RUNTIME_INFO.runtimeMode;
}

function parseAppSettings(value: unknown): AppSettings {
  if (!value || typeof value !== "object") {
    return fallbackSettings();
  }

  const settings = value as Partial<AppSettings>;
  if (typeof settings.homeSourceId !== "string" || settings.subscriptionType !== "tvbox2" || typeof settings.subscriptionUrl !== "string") {
    return fallbackSettings();
  }

  const homeSubscriptionId = typeof settings.homeSubscriptionId === "string" ? settings.homeSubscriptionId : "";
  return {
    homeCategoryId: typeof settings.homeCategoryId === "string" ? settings.homeCategoryId : "",
    ...(homeSubscriptionId ? { homeSubscriptionId } : {}),
    homeSourceId: settings.homeSourceId,
    playbackPreferences: normalizePlaybackPreferences(settings.playbackPreferences),
    subscriptions: normalizeSubscriptions(settings.subscriptions, {
      legacyType: settings.subscriptionType,
      legacyUrl: settings.subscriptionUrl
    }),
    subscriptionType: settings.subscriptionType,
    subscriptionUrl: settings.subscriptionUrl,
    tvUiPreferences: normalizeTvUiPreferences(settings.tvUiPreferences),
    updatePreferences: normalizeUpdatePreferences(settings.updatePreferences)
  };
}

function parseReleaseUpdateInfo(value: unknown): ReleaseUpdateInfo {
  const release = value && typeof value === "object" ? (value as ReleaseUpdateResponse) : undefined;
  if (
    typeof release?.checkedAt !== "string" ||
    typeof release.currentVersion !== "string" ||
    typeof release.latestVersion !== "string" ||
    typeof release.releaseName !== "string" ||
    typeof release.releaseUrl !== "string" ||
    typeof release.updateAvailable !== "boolean"
  ) {
    throw new Error("检查更新失败：服务返回了无效数据");
  }

  return {
    checkedAt: release.checkedAt,
    currentVersion: release.currentVersion,
    ...(typeof release.downloadUrl === "string" ? { downloadUrl: release.downloadUrl } : {}),
    latestVersion: release.latestVersion,
    ...(typeof release.notes === "string" ? { notes: release.notes } : {}),
    ...(typeof release.publishedAt === "string" ? { publishedAt: release.publishedAt } : {}),
    releaseName: release.releaseName,
    releaseUrl: release.releaseUrl,
    updateAvailable: release.updateAvailable
  };
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `${url} failed with status ${response.status}`));
  }

  return (await parseJson(response)) as T;
}

async function putJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `${url} failed with status ${response.status}`));
  }

  return (await parseJson(response)) as T;
}

async function postEmpty(url: string): Promise<void> {
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `${url} failed with status ${response.status}`));
  }
}

function isPlayUrlOptions(value: Record<string, string> | PlayUrlOptions): value is PlayUrlOptions {
  return (
    "headers" in value ||
    "item" in value ||
    "episode" in value ||
    "sourceName" in value ||
    "lineName" in value ||
    "forceTranscode" in value ||
    "isLive" in value ||
    "preferDirect" in value ||
    "subtitles" in value ||
    "danmaku" in value ||
    "drm" in value ||
    "format" in value ||
    "volumePercent" in value
  );
}

function fallbackSettings(): AppSettings {
  return {
    homeCategoryId: "",
    homeSourceId: "",
    playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
    subscriptions: [],
    subscriptionType: "tvbox2",
    subscriptionUrl: "",
    tvUiPreferences: DEFAULT_TV_UI_PREFERENCES,
    updatePreferences: DEFAULT_UPDATE_PREFERENCES
  };
}

export async function fetchSettings(): Promise<AppSettings> {
  const response = await fetch("/api/settings");
  if (!response.ok) {
    throw new Error(`/api/settings failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as SettingsResponse;
  return parseAppSettings(body?.settings);
}

export async function fetchLatestRelease(options: { refresh?: boolean } = {}): Promise<ReleaseUpdateInfo> {
  const response = await fetch(`/api/releases/latest${options.refresh ? "?refresh=1" : ""}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `检查更新失败：HTTP ${response.status}`));
  }
  return parseReleaseUpdateInfo(await parseJson(response));
}

export async function fetchAppHealth(): Promise<AppHealthReport> {
  const response = await fetch("/api/health");
  if (!response.ok) {
    throw new Error(`/api/health failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as AppHealthResponse;
  return {
    ok: body?.ok === true
  };
}

export async function clearSourceCatalogCache(): Promise<void> {
  const response = await fetch("/api/system/cache/source-catalog", { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`/api/system/cache/source-catalog failed with status ${response.status}`);
  }
}

export async function fetchSystemLogs(): Promise<SystemLogEntry[]> {
  const response = await fetch("/api/system/logs");
  if (!response.ok) {
    throw new Error(`/api/system/logs failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as SystemLogsResponse;
  return Array.isArray(body?.items) ? body.items.filter(isSystemLogEntry) : [];
}

async function requestDiagnosticAuthorization(): Promise<string> {
  const response = await fetch("/api/system/diagnostics/authorize", { method: "POST" });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `诊断包授权失败：HTTP ${response.status}`));
  }
  const body = (await parseJson(response)) as { authorization?: unknown };
  const authorization = typeof body.authorization === "string" ? body.authorization.trim() : "";
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(authorization)) {
    throw new Error("诊断包授权响应无效");
  }
  return authorization;
}

export async function createDiagnosticArchiveShare(diagnosticsText: string): Promise<DiagnosticArchiveShare> {
  const authorization = await requestDiagnosticAuthorization();
  const response = await fetch("/api/system/diagnostics/share", {
    body: JSON.stringify({ diagnosticsText }),
    headers: {
      "content-type": "application/json",
      "x-baotvbox-diagnostic-authorization": authorization
    },
    method: "POST"
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `诊断包上传失败：HTTP ${response.status}`));
  }
  const body = (await parseJson(response)) as DiagnosticArchiveShareResponse;
  const fileName = typeof body?.fileName === "string" ? body.fileName.trim() : "";
  const password = typeof body?.password === "string" ? body.password.trim() : "";
  const provider = body?.provider === "GoFile" || body?.provider === "tmpfile.link" ? body.provider : undefined;
  const shareUrl = typeof body?.shareUrl === "string" ? body.shareUrl.trim() : "";
  if (!fileName || !password || !provider || !shareUrl.startsWith("https://")) {
    throw new Error("诊断包上传响应无效");
  }
  return { fileName, password, provider, shareUrl };
}

function readAttachmentFileName(value: string | null): string {
  const match = value?.match(/filename="?([^";]+)"?/i);
  return match?.[1]?.trim() || "baotvbox-diagnostics.zip";
}

export async function createDiagnosticArchiveDownload(diagnosticsText: string): Promise<DiagnosticArchiveDownload> {
  const authorization = await requestDiagnosticAuthorization();
  const response = await fetch("/api/system/diagnostics/archive", {
    body: JSON.stringify({ diagnosticsText }),
    headers: {
      "content-type": "application/json",
      "x-baotvbox-diagnostic-authorization": authorization
    },
    method: "POST"
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `诊断包生成失败：HTTP ${response.status}`));
  }
  const password = response.headers.get("x-baotvbox-archive-password")?.trim() ?? "";
  if (!password) {
    throw new Error("诊断包响应缺少解压密码");
  }
  return {
    blob: await response.blob(),
    fileName: readAttachmentFileName(response.headers.get("content-disposition")),
    password
  };
}

export async function fetchDevicePassthrough(): Promise<DevicePassthroughReport> {
  const response = await fetch("/api/device/passthrough");
  if (!response.ok) {
    throw new Error(`/api/device/passthrough failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as DevicePassthroughResponse;
  return {
    ok: body?.ok === true,
    profile: "web-only",
    items: Array.isArray(body?.items) ? body.items.filter(isDevicePassthroughItem) : []
  };
}

export async function fetchSystemInfo(): Promise<SystemRuntimeInfo> {
  const response = await fetch("/api/system/info");
  if (!response.ok) {
    throw new Error(`/api/system/info failed with status ${response.status}`);
  }

  return parseSystemRuntimeInfo((await parseJson(response)) as SystemRuntimeInfoResponse);
}

export async function fetchSystemDisplaySettings(): Promise<SystemDisplayReport> {
  const response = await fetch("/api/system/display");
  if (!response.ok) {
    throw new Error(`/api/system/display failed with status ${response.status}`);
  }

  return parseSystemDisplayReport((await parseJson(response)) as SystemDisplayResponse);
}

export async function saveSystemDisplaySettings(settings: RuntimeDisplaySettings): Promise<SystemDisplayReport> {
  const body = await putJson<SystemDisplayResponse>("/api/system/display", settings);
  return parseSystemDisplayReport(body);
}

export async function playSystemAudioTest(settings: Pick<RuntimeDisplaySettings, "mpvAudioDevice" | "mpvAudioDriver">): Promise<string> {
  const body = await postJson<{ message?: unknown }>("/api/system/display/test-audio", settings);
  return typeof body.message === "string" && body.message.trim() ? body.message.trim() : "测试音播放完成";
}

export async function fetchPlaybackExecutionPlan(intent: PlaybackIntent): Promise<{ plan: PlaybackExecutionPlan; result: PlaybackExecutionResult }> {
  const body = await postJson<PlaybackExecutionPlanResponse>("/api/player/playback-plan", { intent });
  if (!isPlaybackExecutionPlan(body.plan) || !isPlaybackExecutionResult(body.result)) {
    throw new Error("playback plan response is invalid");
  }

  return {
    plan: body.plan,
    result: body.result
  };
}

export async function saveSubscriptionsSetting(subscriptions: Subscription[]): Promise<AppSettings> {
  const body = await putJson<SettingsResponse>("/api/settings/subscriptions", { subscriptions });
  return parseAppSettings(body.settings);
}

function parseAndroidSpiderRequirement(value: unknown): AndroidSpiderRequirementReport | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const input = value as Partial<AndroidSpiderRequirementReport>;
  const state = input.state;
  if (
    typeof input.configured !== "boolean" ||
    typeof input.ready !== "boolean" ||
    typeof input.scanComplete !== "boolean" ||
    typeof input.sourceCount !== "number" ||
    !Number.isFinite(input.sourceCount) ||
    input.sourceCount <= 0 ||
    (state !== undefined && state !== "disabled" && state !== "downloading" && state !== "starting" && state !== "ready" && state !== "unhealthy")
  ) {
    return undefined;
  }
  return {
    configured: input.configured,
    ready: input.ready,
    scanComplete: input.scanComplete,
    ...(state ? { state } : {}),
    sourceCount: Math.floor(input.sourceCount)
  };
}

function parseSourceTypeCounts(value: unknown): SubscriptionSourceTypeCounts | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const input = value as Partial<Record<keyof SubscriptionSourceTypeCounts, unknown>>;
  const keys: Array<keyof SubscriptionSourceTypeCounts> = ["androidSpider", "cms", "drpy", "httpSpider", "live", "unsupported"];
  if (keys.some((key) => typeof input[key] !== "number" || !Number.isFinite(input[key]) || Number(input[key]) < 0)) {
    return undefined;
  }
  return Object.fromEntries(keys.map((key) => [key, Math.floor(Number(input[key]))])) as unknown as SubscriptionSourceTypeCounts;
}

function parseDetectedSubscriptionKind(value: unknown): SubscriptionKind | undefined {
  return value === "single" || value === "warehouse" || value === "live" ? value : undefined;
}

function parseAlternateSubscriptionUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname === "www.xn--sss604efuw.net" && url.pathname === "/tv"
      ? value.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

async function readSubscriptionProbeRequestError(response: Response, fallback: string): Promise<SubscriptionProbeRequestError> {
  const body = (await parseJson(response)) as SubscriptionProbeResponse | undefined;
  const message = typeof body?.error === "string" && body.error.trim() ? body.error.trim() : fallback;
  return new SubscriptionProbeRequestError(message, parseAlternateSubscriptionUrl(body?.alternateUrl));
}

function parseSubscriptionProbeNotice(value: unknown): SubscriptionProbeNotice | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const input = value as Partial<SubscriptionProbeNotice>;
  if (input.kind !== "wechat" || typeof input.message !== "string" || !input.message.trim()) {
    return undefined;
  }
  let actionUrl: string | undefined;
  if (typeof input.actionUrl === "string") {
    try {
      const candidate = new URL(input.actionUrl);
      if (candidate.protocol === "https:" && candidate.hostname === "mp.weixin.qq.com" && candidate.pathname.startsWith("/s/")) {
        actionUrl = candidate.toString();
      }
    } catch {
      actionUrl = undefined;
    }
  }
  return {
    ...(actionUrl ? { actionUrl } : {}),
    kind: "wechat",
    message: input.message.trim().slice(0, 160),
    // 二维码内容由已校验的微信文章地址生成，不接受接口返回的任意文本或远端二维码图片。
    ...(actionUrl && input.qrContent === input.actionUrl ? { qrContent: actionUrl } : {})
  };
}

function parseSubscriptionConfigProfile(value: unknown): SubscriptionConfigProfile | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Partial<SubscriptionConfigProfile>;
  const safeUrl = (candidate: unknown, preserveTemplate = false): string | undefined => {
    if (typeof candidate !== "string" || !candidate.trim() || candidate.length > 4_096) return undefined;
    try {
      const url = new URL(candidate);
      if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
      return preserveTemplate ? candidate.trim() : url.toString();
    } catch {
      return undefined;
    }
  };
  const ignoredFields = Array.isArray(input.ignoredFields)
    ? input.ignoredFields.filter((field): field is string => ["headers", "hosts", "proxy", "doh", "ads", "rules"].includes(String(field)))
    : [];
  const profile: SubscriptionConfigProfile = {
    ...(safeUrl(input.danmakuUrl, true) ? { danmakuUrl: safeUrl(input.danmakuUrl, true) } : {}),
    ignoredFields: [...new Set(ignoredFields)],
    ...(safeUrl(input.logoUrl) ? { logoUrl: safeUrl(input.logoUrl) } : {}),
    ...(typeof input.notice === "string" && input.notice.trim() ? { notice: input.notice.trim().slice(0, 2_000) } : {}),
    ...(safeUrl(input.wallpaperUrl) ? { wallpaperUrl: safeUrl(input.wallpaperUrl) } : {})
  };
  return profile.notice || profile.logoUrl || profile.wallpaperUrl || profile.danmakuUrl || profile.ignoredFields.length > 0 ? profile : undefined;
}

export async function testSubscriptionConnection(subscriptionId: string): Promise<SubscriptionConnectionResult> {
  const response = await fetch(`/api/settings/subscriptions/${encodeURIComponent(subscriptionId)}/test`, { method: "POST" });
  if (!response.ok) {
    throw await readSubscriptionProbeRequestError(response, `subscription test failed with HTTP ${response.status}`);
  }

  const body = (await parseJson(response)) as SubscriptionProbeResponse;
  const androidSpider = parseAndroidSpiderRequirement(body?.androidSpider);
  const configProfile = parseSubscriptionConfigProfile(body?.configProfile);
  const notice = parseSubscriptionProbeNotice(body?.notice);
  const sourceTypes = parseSourceTypeCounts(body?.sourceTypes);
  return {
    ...(androidSpider ? { androidSpider } : {}),
    ...(configProfile ? { configProfile } : {}),
    ...(notice ? { notice } : {}),
    ok: body?.ok === true,
    ...(typeof body?.scanComplete === "boolean" ? { scanComplete: body.scanComplete } : {}),
    sourceCount: typeof body?.sourceCount === "number" ? body.sourceCount : 0,
    ...(sourceTypes ? { sourceTypes } : {})
  };
}

export async function probeSubscriptionDraft(url: string, type: SubscriptionType): Promise<SubscriptionDraftProbeResult> {
  const response = await fetch("/api/settings/subscriptions/probe", {
    body: JSON.stringify({ type, url }),
    headers: { "content-type": "application/json" },
    method: "POST"
  });
  if (!response.ok) {
    throw await readSubscriptionProbeRequestError(response, `subscription probe failed with HTTP ${response.status}`);
  }

  const body = (await parseJson(response)) as SubscriptionProbeResponse;
  const detectedKind = parseDetectedSubscriptionKind(body?.detectedKind);
  if (!detectedKind) {
    throw new Error("订阅检测结果缺少有效类型");
  }
  const androidSpider = parseAndroidSpiderRequirement(body?.androidSpider);
  const configProfile = parseSubscriptionConfigProfile(body?.configProfile);
  const notice = parseSubscriptionProbeNotice(body?.notice);
  const sourceTypes = parseSourceTypeCounts(body?.sourceTypes);
  return {
    ...(androidSpider ? { androidSpider } : {}),
    ...(configProfile ? { configProfile } : {}),
    detectedKind,
    ...(notice ? { notice } : {}),
    ok: body?.ok === true,
    ...(typeof body?.scanComplete === "boolean" ? { scanComplete: body.scanComplete } : {}),
    sourceCount: typeof body?.sourceCount === "number" ? body.sourceCount : 0,
    ...(sourceTypes ? { sourceTypes } : {})
  };
}

export async function fetchAndroidSpiderStatus(): Promise<AndroidSpiderRuntimeStatus> {
  const response = await fetch("/api/settings/android-spider");
  if (!response.ok) {
    throw new Error(await readResponseError(response, `android spider status failed with HTTP ${response.status}`));
  }
  const body = (await parseJson(response)) as Partial<AndroidSpiderRuntimeStatus> | undefined;
  const state = body?.state;
  if (
    typeof body?.configured !== "boolean" ||
    typeof body.ready !== "boolean" ||
    (state !== "disabled" && state !== "downloading" && state !== "starting" && state !== "ready" && state !== "unhealthy")
  ) {
    throw new Error("Android Spider 状态响应无效");
  }
  return { configured: body.configured, ready: body.ready, state };
}

export async function syncSubscription(subscriptionId: string): Promise<SubscriptionSyncResult> {
  const response = await fetch(`/api/settings/subscriptions/${encodeURIComponent(subscriptionId)}/sync`, { method: "POST" });
  if (!response.ok) {
    throw await readSubscriptionProbeRequestError(response, `subscription sync failed with HTTP ${response.status}`);
  }

  const body = (await parseJson(response)) as SubscriptionProbeResponse;
  const healthStatus: SubscriptionHealthStatus = body?.healthStatus === "healthy" || body?.healthStatus === "error" ? body.healthStatus : "unknown";
  const androidSpider = parseAndroidSpiderRequirement(body?.androidSpider);
  const configProfile = parseSubscriptionConfigProfile(body?.configProfile);
  const notice = parseSubscriptionProbeNotice(body?.notice);
  const sourceTypes = parseSourceTypeCounts(body?.sourceTypes);
  return {
    ...(androidSpider ? { androidSpider } : {}),
    ...(configProfile ? { configProfile } : {}),
    healthStatus,
    lastSyncAt: typeof body?.lastSyncAt === "string" ? body.lastSyncAt : "",
    ...(notice ? { notice } : {}),
    sourceCount: typeof body?.sourceCount === "number" ? body.sourceCount : 0,
    ...(sourceTypes ? { sourceTypes } : {})
  };
}

export async function saveHomeSourceSetting(sourceId: string, categoryId = "", subscriptionId?: string): Promise<AppSettings> {
  const body = await putJson<SettingsResponse>("/api/settings/home-source", { categoryId, sourceId, subscriptionId });
  return parseAppSettings(body.settings);
}

export async function saveTvUiPreferences(preferences: TvUiPreferences): Promise<AppSettings> {
  const body = await putJson<SettingsResponse>("/api/settings/ui", preferences);
  return parseAppSettings(body.settings);
}

export async function savePlaybackPreferences(preferences: PlaybackPreferences): Promise<AppSettings> {
  const body = await putJson<SettingsResponse>("/api/settings/playback", preferences);
  return parseAppSettings(body.settings);
}

export async function saveUpdatePreferences(preferences: UpdatePreferences): Promise<AppSettings> {
  const body = await putJson<SettingsResponse>("/api/settings/update", preferences);
  return parseAppSettings(body.settings);
}

export async function fetchHomeShelves(): Promise<HomeShelf[]> {
  const response = await fetch("/api/home/shelves");
  if (!response.ok) {
    throw new Error(`/api/home/shelves failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as HomeShelvesResponse;
  return Array.isArray(body?.items) ? body.items.filter(isHomeShelf) : [];
}

export async function saveHomeShelf(input: HomeShelfInput): Promise<HomeShelf> {
  const body = await postJson<HomeShelfResponse>("/api/home/shelves", input);
  if (!isHomeShelf(body.shelf)) {
    throw new Error("home shelf response is invalid");
  }

  return body.shelf;
}

export async function updateHomeShelf(id: string, input: HomeShelfInput): Promise<HomeShelf> {
  const body = await putJson<HomeShelfResponse>(`/api/home/shelves/${encodeURIComponent(id)}`, input);
  if (!isHomeShelf(body.shelf)) {
    throw new Error("home shelf response is invalid");
  }

  return body.shelf;
}

export async function deleteHomeShelf(id: string): Promise<void> {
  const response = await fetch(`/api/home/shelves/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`/api/home/shelves delete failed with status ${response.status}`);
  }
}

export async function moveHomeShelf(id: string, direction: "down" | "up"): Promise<HomeShelf[]> {
  const body = await postJson<HomeShelvesResponse>(`/api/home/shelves/${encodeURIComponent(id)}/move`, { direction });
  return Array.isArray(body?.items) ? body.items.filter(isHomeShelf) : [];
}

export async function fetchLiveGroups(password?: string): Promise<LiveGroup[]> {
  const response = await fetch("/api/live/groups", password ? { headers: { "X-BaoTvBox-Live-Password": password } } : undefined);
  if (!response.ok) {
    throw new Error(`/api/live/groups failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as LiveGroupsResponse;
  return Array.isArray(body?.groups) ? body.groups.filter(isLiveGroup) : [];
}

export async function fetchLiveChannels(group?: string, keyword?: string, password?: string): Promise<LiveChannel[]> {
  const params = new URLSearchParams();
  if (group) {
    params.set("group", group);
  }
  if (keyword) {
    params.set("keyword", keyword);
  }
  const suffix = params.toString();
  const response = await fetch(`/api/live/channels${suffix ? `?${suffix}` : ""}`, password ? { headers: { "X-BaoTvBox-Live-Password": password } } : undefined);
  if (!response.ok) {
    throw new Error(`/api/live/channels failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as LiveChannelsResponse;
  return Array.isArray(body?.channels) ? body.channels.filter(isLiveChannel) : [];
}

export async function fetchLivePrograms(channel: LiveChannel, date?: string): Promise<LiveProgram[]> {
  const body = await postJson<LiveProgramsResponse>("/api/live/epg", { channel, ...(date ? { date } : {}) });
  return Array.isArray(body?.programs) ? body.programs.filter(isLiveProgram) : [];
}

export async function fetchDanmakuComments(sources: PlaybackDanmaku[]): Promise<DanmakuComment[]> {
  const results = await Promise.allSettled(
    sources.slice(0, 8).map(async (source, sourceIndex) => {
      const response = await fetch(`/api/player/danmaku?url=${encodeURIComponent(source.url)}`);
      if (!response.ok) throw new Error(await readResponseError(response, `弹幕 ${source.name} 加载失败`));
      const body = (await parseJson(response)) as DanmakuResponse;
      return Array.isArray(body?.comments) ? body.comments.filter(isDanmakuComment).map((comment) => ({ ...comment, id: `${sourceIndex}:${comment.id}` })) : [];
    })
  );
  const comments = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  return comments.sort((left, right) => left.timeSeconds - right.timeSeconds).slice(0, 100_000);
}

export async function startLiveStream(channel: LiveChannel, options: LiveStreamOptions = {}): Promise<LiveStream> {
  const response = await fetch("/api/live/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(options.forceTranscode ? { channel, forceTranscode: true } : { channel })
  });

  if (!response.ok) {
    throw new Error(await readResponseError(response, `/api/live/stream failed with status ${response.status}`));
  }

  const body = (await parseJson(response)) as LiveStreamResponse;
  if (!isLiveStream(body?.stream)) {
    throw new Error("live stream response is invalid");
  }

  return body.stream;
}

export async function fetchSources(): Promise<Source[]> {
  const response = await fetch("/api/sources");

  if (!response.ok) {
    throw new Error(`/api/sources failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as SourcesResponse;
  if (!Array.isArray(body?.sources)) {
    return [];
  }

  return body.sources.filter(isSource).map(normalizeSource);
}

export async function saveSourcePreference(input: SourcePreferenceInput): Promise<SourcePreference> {
  const params = appendSubscriptionId(new URLSearchParams(), input.subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/sources/${encodeURIComponent(input.sourceId)}/preference${query}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      enabled: input.enabled,
      favorite: input.favorite,
      group: input.group,
      pinned: input.pinned
    })
  });

  if (!response.ok) {
    throw new Error(await readResponseError(response, `source preference request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as SourcePreferenceResponse;
  if (!isSourcePreference(body?.preference)) {
    throw new Error("source preference response is invalid");
  }

  return body.preference;
}

export async function fetchCategories(sourceId: string, subscriptionId?: string): Promise<MediaCategory[]> {
  const params = appendSubscriptionId(new URLSearchParams(), subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/categories${query}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `categories request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as CategoriesResponse;
  return Array.isArray(body?.categories) ? body.categories.filter(isCategory) : [];
}

export async function fetchMediaItems(
  sourceId: string,
  categoryId?: string,
  page = 1,
  subscriptionId?: string,
  filters?: Record<string, string>
): Promise<MediaItem[]> {
  const params = new URLSearchParams();
  if (categoryId) {
    params.set("categoryId", categoryId);
  }
  params.set("page", String(page));
  if (filters && Object.keys(filters).length > 0) {
    params.set("filters", JSON.stringify(filters));
  }
  appendSubscriptionId(params, subscriptionId);

  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/media?${params.toString()}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `media request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as MediaItemsResponse;
  return Array.isArray(body?.items) ? body.items.filter(isMediaItem) : [];
}

export async function fetchSourceActions(sourceId: string, categoryId?: string, subscriptionId?: string): Promise<MediaItem[]> {
  const params = new URLSearchParams();
  if (categoryId) params.set("categoryId", categoryId);
  appendSubscriptionId(params, subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/actions${query}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `source actions request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as MediaItemsResponse;
  return Array.isArray(body?.items) ? body.items.filter((item): item is MediaItem => isMediaItem(item) && Boolean(item.action)) : [];
}

export async function executeSourceAction(sourceId: string, action: string, subscriptionId?: string): Promise<SourceActionResult> {
  const params = appendSubscriptionId(new URLSearchParams(), subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/actions/execute${query}`, {
    body: JSON.stringify({ action }),
    headers: { "Content-Type": "application/json" },
    method: "POST"
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `source action request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as SourceActionResponse;
  const result = parseSourceActionResult(body?.result);
  if (!result) {
    throw new Error("source action response is invalid");
  }
  return result;
}

export async function interactSourceAction(
  sourceId: string,
  sessionId: string,
  command: SourceActionInteractionCommand,
  subscriptionId?: string
): Promise<SourceActionResult> {
  const params = appendSubscriptionId(new URLSearchParams(), subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/actions/interact${query}`, {
    body: JSON.stringify({ command, sessionId }),
    headers: { "Content-Type": "application/json" },
    method: "POST"
  });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `source action interaction failed with HTTP ${response.status}`));
  }
  const body = (await parseJson(response)) as SourceActionResponse;
  const result = parseSourceActionResult(body?.result);
  if (!result) throw new Error("source action interaction response is invalid");
  return result;
}

export async function searchMediaItems(
  sourceId: string,
  keyword: string,
  options?: { page?: number; quick?: boolean; signal?: AbortSignal; subscriptionId?: string }
): Promise<MediaPage> {
  const params = new URLSearchParams({ keyword });
  if (options?.page && options.page > 1) params.set("page", String(Math.floor(options.page)));
  if (options?.quick === true) params.set("quick", "true");
  appendSubscriptionId(params, options?.subscriptionId);
  const url = `/api/sources/${encodeURIComponent(sourceId)}/search?${params.toString()}`;
  const response = options?.signal ? await fetch(url, { signal: options.signal }) : await fetch(url);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `search request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as MediaItemsResponse;
  const requestedPage = options?.page && options.page > 0 ? Math.floor(options.page) : 1;
  const responsePage = typeof body?.page === "number" && Number.isFinite(body.page) && body.page > 0 ? Math.floor(body.page) : requestedPage;
  const pageCount = typeof body?.pageCount === "number" && Number.isFinite(body.pageCount) && body.pageCount > 0 ? Math.floor(body.pageCount) : undefined;
  const total = typeof body?.total === "number" && Number.isFinite(body.total) && body.total >= 0 ? Math.floor(body.total) : undefined;
  return {
    items: Array.isArray(body?.items) ? body.items.filter(isMediaItem) : [],
    page: responsePage,
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(total !== undefined ? { total } : {})
  };
}

export async function searchAllMediaItems(keyword: string, options?: { sourceId?: string }): Promise<AggregatedSearchResult> {
  const params = new URLSearchParams({ keyword });
  if (options?.sourceId) {
    params.set("sourceId", options.sourceId);
  }
  const response = await fetch(`/api/search?${params.toString()}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `search request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as SearchResponse;
  return {
    failedSourceCount: typeof body?.failedSourceCount === "number" ? body.failedSourceCount : 0,
    items: Array.isArray(body?.items) ? body.items.filter(isSearchResultItem) : [],
    keyword: typeof body?.keyword === "string" ? body.keyword : keyword,
    searchedSourceCount: typeof body?.searchedSourceCount === "number" ? body.searchedSourceCount : 0,
    sources: Array.isArray(body?.sources) ? body.sources.filter(isSearchSourceBucket) : []
  };
}

export async function fetchMediaDetail(sourceId: string, mediaId: string, subscriptionId?: string): Promise<MediaDetail> {
  const params = appendSubscriptionId(new URLSearchParams({ mediaId }), subscriptionId);
  const response = await fetch(`/api/sources/${encodeURIComponent(sourceId)}/detail?${params.toString()}`);
  if (!response.ok) {
    throw new Error(await readResponseError(response, `detail request failed with HTTP ${response.status}`));
  }

  const body = (await parseJson(response)) as MediaDetailResponse;
  if (!isMediaDetail(body?.detail)) {
    throw new Error("detail response is invalid");
  }

  return body.detail;
}

export async function resolvePlayUrl(sourceId: string, playUrl: string, playFrom?: string, subscriptionId?: string): Promise<ResolvedPlay> {
  const params = appendSubscriptionId(new URLSearchParams(), subscriptionId);
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`/api/player/resolve${query}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ sourceId, playUrl, playFrom })
  });
  if (!response.ok) {
    const body = (await parseJson(response)) as ResolvePlayResponse | undefined;
    const message = readResponseErrorBody(body, `resolve request failed with HTTP ${response.status}`);
    const challenge = parseCloudDriveLoginChallenge(body?.loginChallenge);
    if (challenge) {
      throw new CloudDriveLoginRequiredError(message, challenge);
    }
    throw new Error(message);
  }

  const body = (await parseJson(response)) as ResolvePlayResponse;
  if (!isResolvedPlay(body?.resolved)) {
    throw new Error("resolve response is invalid");
  }

  return body.resolved;
}

export async function fetchFavorites(): Promise<MediaItem[]> {
  const response = await fetch("/api/library/favorites");
  if (!response.ok) {
    throw new Error(`/api/library/favorites failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as LibraryItemsResponse;
  return Array.isArray(body?.items) ? body.items.filter(isMediaItem) : [];
}

export async function saveFavoriteItem(item: MediaItem): Promise<void> {
  await postJson("/api/library/favorites", { item });
}

export async function removeFavoriteItem(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void> {
  const query = subscriptionId ? `?subscriptionId=${encodeURIComponent(subscriptionId)}` : "";
  const response = await fetch(`/api/library/favorites/${encodeURIComponent(sourceId)}/${encodeURIComponent(mediaId)}${query}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    throw new Error(`/api/library/favorites delete failed with status ${response.status}`);
  }
}

export async function fetchWatchHistory(): Promise<WatchHistoryItem[]> {
  const response = await fetch("/api/library/history");
  if (!response.ok) {
    throw new Error(`/api/library/history failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as LibraryItemsResponse;
  return Array.isArray(body?.items) ? body.items.filter(isWatchHistoryItem) : [];
}

export async function saveWatchHistory(item: MediaItem, episode: Episode): Promise<void> {
  await postJson("/api/library/history", { item, episode });
}

export async function removeWatchHistoryItem(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void> {
  const query = subscriptionId ? `?subscriptionId=${encodeURIComponent(subscriptionId)}` : "";
  const response = await fetch(`/api/library/history/${encodeURIComponent(sourceId)}/${encodeURIComponent(mediaId)}${query}`, {
    method: "DELETE"
  });
  if (!response.ok) {
    throw new Error(`/api/library/history delete failed with status ${response.status}`);
  }
}

export async function fetchSearchHistory(): Promise<SearchHistoryItem[]> {
  const response = await fetch("/api/search/history");
  if (!response.ok) {
    throw new Error(`/api/search/history failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as SearchHistoryResponse;
  return Array.isArray(body?.items) ? body.items.filter(isSearchHistoryItem) : [];
}

export async function fetchTitleSuggestions(
  input: string,
  options: { limit?: number; page?: number; signal?: AbortSignal } = {}
): Promise<TitleSuggestionResult> {
  const params = new URLSearchParams({
    input,
    limit: String(options.limit ?? 9),
    page: String(options.page ?? 1)
  });
  const url = `/api/search/title-suggestions?${params.toString()}`;
  const response = options.signal ? await fetch(url, { signal: options.signal }) : await fetch(url);
  if (!response.ok) {
    throw new Error(`/api/search/title-suggestions failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as TitleSuggestionsResponse;
  return {
    candidates: Array.isArray(body?.candidates) ? body.candidates.filter(isTitleSuggestion) : [],
    hasNextPage: body?.hasNextPage === true,
    hasPreviousPage: body?.hasPreviousPage === true,
    page: typeof body?.page === "number" ? body.page : 1,
    pageCount: typeof body?.pageCount === "number" ? body.pageCount : 1,
    pageSize: typeof body?.pageSize === "number" ? body.pageSize : (options.limit ?? 9),
    total: typeof body?.total === "number" ? body.total : 0
  };
}

export async function saveSearchHistory(keyword: string, sourceId: string, subscriptionId?: string): Promise<void> {
  await postJson("/api/search/history", { keyword, sourceId, subscriptionId });
}

export async function playUrl(url: string, headers?: Record<string, string>): Promise<void>;
export async function playUrl(url: string, options?: PlayUrlOptions): Promise<void>;
export async function playUrl(url: string, input?: Record<string, string> | PlayUrlOptions): Promise<void> {
  const payload = input ? (isPlayUrlOptions(input) ? { url, ...input } : { url, headers: input }) : { url };
  const response = await fetch("/api/player/play", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error(await readResponseError(response, `/api/player/play failed with status ${response.status}`));
  }
}

export async function startBrowserPlaybackStream(url: string, input?: PlayUrlOptions): Promise<LiveStream> {
  const response = await fetch("/api/player/browser-stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(input ? { url, ...input } : { url })
  });

  if (!response.ok) {
    throw new Error(await readResponseError(response, `/api/player/browser-stream failed with status ${response.status}`));
  }

  const body = (await parseJson(response)) as LiveStreamResponse;
  if (!isLiveStream(body?.stream)) {
    throw new Error("browser stream response is invalid");
  }

  return body.stream;
}

export async function stopBrowserPlaybackStream(playlistUrl?: string): Promise<void> {
  const query = playlistUrl ? `?playlistUrl=${encodeURIComponent(playlistUrl)}` : "";
  const response = await fetch(`/api/player/browser-stream${query}`, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(await readResponseError(response, `/api/player/browser-stream failed with status ${response.status}`));
  }
}

export async function fetchPlayerStatus(): Promise<PlayerStatus> {
  const response = await fetch("/api/player/status");
  if (!response.ok) {
    throw new Error(`/api/player/status failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlayerStatusResponse;
  return isPlayerStatus(body?.status) ? body.status : stoppedStatus();
}

export async function fetchPlayerRuntimeInfo(): Promise<PlayerRuntimeInfo> {
  const response = await fetch("/api/player/status");
  if (!response.ok) {
    throw new Error(`/api/player/status failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlayerStatusResponse;
  return {
    ipcSocket: typeof body?.ipcSocket === "string" ? body.ipcSocket : "",
    status: isPlayerStatus(body?.status) ? body.status : stoppedStatus()
  };
}

export async function fetchPlaybackSession(): Promise<{ session: PlaybackSession | null; status: PlayerStatus }> {
  const response = await fetch("/api/player/session");
  if (!response.ok) {
    throw new Error(`/api/player/session failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlaybackSessionResponse;
  return {
    session: isPlaybackSession(body?.session) ? body.session : null,
    status: isPlayerStatus(body?.status) ? body.status : stoppedStatus()
  };
}

export async function pausePlayback(): Promise<void> {
  await postEmpty("/api/player/pause");
}

export async function resumePlayback(): Promise<void> {
  await postEmpty("/api/player/resume");
}

export async function stopPlayback(): Promise<void> {
  await postEmpty("/api/player/stop");
}

export async function seekPlayback(seconds: number, mode: PlayerSeekMode = "relative"): Promise<void> {
  await postJson("/api/player/seek", { seconds, mode });
}

export async function setVolumePlayback(volumePercent: number): Promise<void> {
  await postJson("/api/player/volume", { volumePercent });
}

export async function savePlaybackProgress(progress: PlaybackProgress): Promise<void> {
  await postJson("/api/progress", { progress });
}

export async function fetchPlaybackProgress(): Promise<PlaybackProgress[]> {
  const response = await fetch("/api/progress");
  if (!response.ok) {
    throw new Error(`/api/progress failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlaybackProgressResponse;
  return Array.isArray(body?.items) ? body.items.filter(isPlaybackProgress) : [];
}

export async function fetchPlaybackPlaylists(): Promise<PlaybackPlaylistState> {
  const response = await fetch("/api/playback/playlists");
  if (!response.ok) {
    throw new Error(`/api/playback/playlists failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlaybackPlaylistsResponse;
  if (!isPlaybackPlaylistState(body?.playlists)) {
    throw new Error("playback playlists response is invalid");
  }

  return body.playlists;
}

export async function savePlaybackPlaylists(playlists: PlaybackPlaylistState): Promise<PlaybackPlaylistState> {
  const body = await putJson<PlaybackPlaylistsResponse>("/api/playback/playlists", { playlists });
  if (!isPlaybackPlaylistState(body.playlists)) {
    throw new Error("playback playlists response is invalid");
  }

  return body.playlists;
}

export async function fetchPlaybackSkipRule(titleName: string, scope: PlaybackSkipRuleScope = {}): Promise<PlaybackSkipRule | null> {
  const params = new URLSearchParams({ title: titleName });
  if (scope.subscriptionId) {
    params.set("subscriptionId", scope.subscriptionId);
  }
  if (scope.sourceId) {
    params.set("sourceId", scope.sourceId);
  }
  if (scope.mediaId) {
    params.set("mediaId", scope.mediaId);
  }
  const response = await fetch(`/api/playback/skip-rules?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`/api/playback/skip-rules failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlaybackSkipRuleResponse;
  return isPlaybackSkipRule(body?.rule) ? body.rule : null;
}

export async function fetchPlaybackSkipRules(): Promise<PlaybackSkipRule[]> {
  const response = await fetch("/api/playback/skip-rules");
  if (!response.ok) {
    throw new Error(`/api/playback/skip-rules failed with status ${response.status}`);
  }

  const body = (await parseJson(response)) as PlaybackSkipRulesResponse;
  return Array.isArray(body?.items) ? body.items.filter(isPlaybackSkipRule) : [];
}

export async function savePlaybackSkipRule(input: PlaybackSkipRuleInput): Promise<PlaybackSkipRule> {
  const body = await putJson<PlaybackSkipRuleResponse>("/api/playback/skip-rules", input);
  if (!isPlaybackSkipRule(body.rule)) {
    throw new Error("skip rule response is invalid");
  }

  return body.rule;
}

export async function deletePlaybackSkipRule(titleName: string, scope: PlaybackSkipRuleScope = {}): Promise<void> {
  const params = new URLSearchParams({ title: titleName });
  if (scope.subscriptionId) {
    params.set("subscriptionId", scope.subscriptionId);
  }
  if (scope.sourceId) {
    params.set("sourceId", scope.sourceId);
  }
  if (scope.mediaId) {
    params.set("mediaId", scope.mediaId);
  }
  const response = await fetch(`/api/playback/skip-rules?${params.toString()}`, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`/api/playback/skip-rules failed with status ${response.status}`);
  }
}

export async function clearPlaybackSkipRules(): Promise<void> {
  const response = await fetch("/api/playback/skip-rules", { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`/api/playback/skip-rules failed with status ${response.status}`);
  }
}
