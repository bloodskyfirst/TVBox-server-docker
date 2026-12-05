export interface SourceCapabilities {
  audiobook: boolean;
  detail: boolean;
  headers: boolean;
  live: boolean;
  music: boolean;
  play: boolean;
  requiresProxy: boolean;
  search: boolean;
}

export const DEFAULT_SOURCE_CAPABILITIES: SourceCapabilities = {
  audiobook: false,
  detail: false,
  headers: false,
  live: false,
  music: false,
  play: false,
  requiresProxy: false,
  search: false
};

export type SourceRuntime = "android-spider" | "drpy" | "http";
export type SourceContentKind = "cloud" | "live" | "magnet" | "push" | "search" | "utility" | "vod";
export type SearchRuntimeLane = SourceRuntime | "default";

/**
 * 搜索调度必须服从各运行时的真实执行能力：Android Spider 的第三方 JAR 只能串行，
 * DRPY 默认有两个工作进程；HTTP 源没有额外限制，仍由搜索全局并发上限统一约束。
 */
export function getSearchRuntimeLane(source: Pick<Source, "runtime">): SearchRuntimeLane {
  return source.runtime ?? "default";
}

export function getSearchRuntimeConcurrency(lane: SearchRuntimeLane): number {
  if (lane === "android-spider") return 1;
  if (lane === "drpy") return 2;
  return 10;
}

/**
 * 普通片库只展示可浏览的影视内容源。搜索专用、直播、推送和工具源仍保留在源管理中，
 * 但不能混入首页分类，否则 TVBox 的配置按钮会被误当成影片。
 */
export function isBrowsableMediaSource(source: Pick<Source, "contentKind" | "enabled" | "hidden">): boolean {
  return (
    source.enabled &&
    !source.hidden &&
    source.contentKind !== "live" &&
    source.contentKind !== "push" &&
    source.contentKind !== "search" &&
    source.contentKind !== "utility"
  );
}

/** 搜索允许普通影视、云盘、磁力和搜索专用源，但排除没有影片语义的工具、推送与直播源。 */
export function isSearchableMediaSource(source: Pick<Source, "capabilities" | "contentKind" | "enabled" | "hidden">): boolean {
  return (
    source.enabled &&
    !source.hidden &&
    source.capabilities?.search !== false &&
    source.contentKind !== "live" &&
    source.contentKind !== "push" &&
    source.contentKind !== "utility"
  );
}

/** TVBox quickSearch=0 只退出聚合快搜；用户明确选择该源时仍可按 searchable 执行普通搜索。 */
export function isQuickSearchableMediaSource(source: Pick<Source, "capabilities" | "contentKind" | "enabled" | "hidden" | "quickSearch">): boolean {
  return isSearchableMediaSource(source) && source.quickSearch !== false;
}

export interface Source {
  id: string;
  subscriptionId?: string;
  name: string;
  type: "tvbox2" | "cms" | "unsupported";
  enabled: boolean;
  capabilities?: SourceCapabilities;
  contentKind?: SourceContentKind;
  favorite?: boolean;
  group?: string;
  originalEnabled?: boolean;
  pinned?: boolean;
  preferenceUpdatedAt?: string;
  qualityScore?: number;
  lastResolveAt?: string;
  lastResolveError?: string;
  resolveFailureCount?: number;
  resolveSuccessCount?: number;
  runtime?: SourceRuntime;
  /** TVBox hide=1 的站点保留在源管理中，但不参与片库和聚合搜索。 */
  hidden?: boolean;
  /** 是否允许在原生客户端切换此源；BaoTvBox 仅展示该声明，不覆盖用户自己的启停设置。 */
  changeable?: boolean;
  /** indexs=0 时不参与首页索引预热。 */
  indexable?: boolean;
  quickSearch?: boolean;
  style?: MediaCardStyle;
}

export function buildSourceScopeKey(sourceId: string, subscriptionId?: string): string {
  return !subscriptionId || subscriptionId === "default" ? sourceId : `${subscriptionId}\n${sourceId}`;
}

export interface SourcePreferenceInput {
  subscriptionId?: string;
  sourceId: string;
  enabled?: boolean;
  favorite?: boolean;
  group?: string;
  pinned?: boolean;
}

export interface SourcePreference {
  subscriptionId?: string;
  sourceId: string;
  enabled: boolean;
  favorite: boolean;
  group: string;
  lastResolveAt?: string;
  lastResolveError?: string;
  pinned: boolean;
  resolveFailureCount: number;
  resolveSuccessCount: number;
  updatedAt: string;
}

export interface SourceResolveResultInput {
  error?: string;
  subscriptionId?: string;
  sourceId: string;
  succeeded: boolean;
}

export interface LiveGroup {
  id: string;
  name: string;
  channelCount: number;
  /** 密码分组只暴露占位状态，不向客户端返回真实密码。 */
  locked?: boolean;
}

export interface LiveChannelLine {
  id: string;
  name: string;
  sourceName: string;
  url: string;
  headers?: Record<string, string>;
  catchup?: TvBoxCatchup;
  click?: string;
  drm?: TvBoxDrm;
  epgId?: string;
  epgName?: string;
  epgUrl?: string;
  format?: string;
  logoUrl?: string;
  number?: string;
  parse?: number;
  timeZone?: string;
}

export interface TvBoxCatchup {
  days?: number;
  regex?: string;
  replace?: string;
  source: string;
  type?: "append" | "default";
}

export interface TvBoxDrm {
  forceKey?: boolean;
  headers?: Record<string, string>;
  key: string;
  type: string;
}

export interface LiveChannel {
  id: string;
  name: string;
  group: string;
  url: string;
  sourceName?: string;
  lines?: LiveChannelLine[];
  catchup?: TvBoxCatchup;
  click?: string;
  drm?: TvBoxDrm;
  epgId?: string;
  epgName?: string;
  epgUrl?: string;
  format?: string;
  headers?: Record<string, string>;
  logoUrl?: string;
  number?: string;
  parse?: number;
  timeZone?: string;
  /** 仅供服务端过滤隐藏分组；返回 API 响应前必须移除。 */
  groupPassword?: string;
}

export interface LiveProgram {
  catchupUrl?: string;
  description?: string;
  endAt: string;
  id: string;
  startAt: string;
  title: string;
}

export type BrowserPlaybackType = "flv" | "hls" | "mp4" | "transcoded";

export type CloudDriveProvider = "ali" | "baidu" | "mobile" | "pan123" | "quark" | "tianyi" | "uc" | "xunlei";

/** 播放解析发现网盘登录态缺失时，服务端返回给各播放端的统一交互契约。 */
export interface CloudDriveLoginChallenge {
  action: string;
  mode: "credential" | "qr";
  provider: CloudDriveProvider;
  providerName: string;
}

export interface LiveStream {
  id: string;
  channel: LiveChannel;
  playbackType: BrowserPlaybackType;
  playlistUrl: string;
  startedAt: string;
}

export type MediaCardStyleType = "list" | "oval" | "rect";

export interface MediaCardStyle {
  ratio: number;
  type: MediaCardStyleType;
}

export interface MediaFilterOption {
  label: string;
  value: string;
}

export interface MediaFilter {
  initialValue?: string;
  key: string;
  name: string;
  options: MediaFilterOption[];
}

export interface MediaCategory {
  filters?: MediaFilter[];
  folder?: boolean;
  id: string;
  sourceId: string;
  name: string;
  style?: MediaCardStyle;
}

export const DEFAULT_HOME_SHELF_ID = "system:movies";
export const DEFAULT_HOME_SHELF_NAME = "影视";

export interface MediaItem {
  /** TVBox Vod.action；存在时必须调用源动作接口，不能继续请求影片详情。 */
  action?: string;
  id: string;
  subscriptionId?: string;
  sourceId: string;
  title: string;
  subtitle?: string;
  coverUrl?: string;
  description?: string;
  kind?: "folder" | "media";
  style?: MediaCardStyle;
  tags: string[];
  year?: string;
  rating?: number;
}

export interface MediaPage {
  items: MediaItem[];
  page: number;
  pageCount?: number;
  total?: number;
}

export type SourceActionInteractionCommand =
  | { type: "refresh" }
  | { type: "tap"; x: number; y: number }
  | { type: "text"; text: string }
  | { key: "back" | "down" | "enter" | "left" | "right" | "up"; type: "key" };

export interface SourceActionInteraction {
  /** PNG data URL 只来自隔离 Android 虚拟屏幕或 BaoTvBox 本地二维码，不接受第三方 HTML 或脚本。 */
  imageDataUrl?: string;
  inputLabel?: string;
  inputPlaceholder?: string;
  inputSecret?: boolean;
  kind?: "credential" | "qr" | "screen";
  sessionId: string;
  viewportHeight: number;
  viewportWidth: number;
}

export interface SourceActionResult {
  interaction?: SourceActionInteraction;
  message: string;
}

export type SearchMatchKind = "alias" | "contains" | "exact" | "prefix" | "weak";

export interface SearchResultItem extends MediaItem {
  matchKind: SearchMatchKind;
  matchScore: number;
  sourceQualityScore?: number;
  sourceName: string;
}

export type SourceQualityLevel = "failed" | "fast" | "normal" | "slow";

export interface SearchSourceBucket {
  count: number;
  error?: string;
  exactCount: number;
  failed?: boolean;
  qualityLevel?: SourceQualityLevel;
  qualityScore?: number;
  responseTimeMs?: number;
  score: number;
  source: Source;
}

export interface AggregatedSearchResult {
  failedSourceCount: number;
  items: SearchResultItem[];
  keyword: string;
  searchedSourceCount: number;
  sources: SearchSourceBucket[];
}

export interface HomeShelfInput {
  name: string;
  subscriptionId?: string;
  sourceId: string;
  categoryId: string;
  categoryName: string;
  enabled: boolean;
}

export interface HomeShelf extends HomeShelfInput {
  id: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Episode {
  id: string;
  mediaId: string;
  title: string;
  season?: number;
  episode?: number;
  playUrl: string;
  playFrom?: string;
}

export interface PlaybackProgress {
  subscriptionId?: string;
  sourceId?: string;
  mediaId: string;
  episodeId: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: string;
}

export interface PlaybackSkipRuleScope {
  mediaId?: string;
  sourceId?: string;
  subscriptionId?: string;
}

export interface PlaybackSkipRuleLookup extends PlaybackSkipRuleScope {
  titleName: string;
}

export interface PlaybackSkipRule {
  mediaId?: string;
  sourceId?: string;
  subscriptionId?: string;
  titleKey: string;
  titleName: string;
  introSeconds?: number;
  outroSeconds?: number;
  updatedAt: string;
}

export interface PlayerStatus {
  durationSeconds: number;
  endReason?: "eof" | "error" | "unknown" | "user-stop";
  error?: string;
  paused: boolean;
  positionSeconds: number;
  running: boolean;
  url: string;
}

export interface PlaybackSession {
  item: MediaItem;
  episode: Episode;
  startedAt: string;
  sourceName?: string;
  lineName?: string;
  error?: string;
}

export type PlaybackQueueMode = "loop" | "sequence" | "shuffle";

export interface PlaybackQueueItem {
  id: string;
  subscriptionId?: string;
  sourceId: string;
  mediaId: string;
  title: string;
  coverUrl?: string;
  episodeId: string;
  episodeTitle: string;
  playUrl: string;
  playFrom?: string;
  sourceName?: string;
  addedAt: string;
}

export interface PlaybackQueue {
  currentIndex: number;
  items: PlaybackQueueItem[];
  mode: PlaybackQueueMode;
  updatedAt: string;
}

export const DEFAULT_PLAYBACK_PLAYLIST_ID = "default";
export const DEFAULT_PLAYBACK_PLAYLIST_NAME = "默认播放列表";

export interface PlaybackPlaylist extends PlaybackQueue {
  createdAt: string;
  id: string;
  name: string;
}

export interface PlaybackPlaylistState {
  currentPlaylistId: string;
  playlists: PlaybackPlaylist[];
  updatedAt: string;
}

export interface WatchHistoryItem extends MediaItem {
  episodeId: string;
  episodeTitle: string;
  watchedAt: string;
}

export interface SearchHistoryItem {
  keyword: string;
  sourceId: string;
  subscriptionId?: string;
  searchedAt: string;
}

export type TitleSuggestionMatchedBy = "compact" | "initials" | "pinyin" | "text";

export interface TitleSuggestion {
  input: string;
  matchedBy: TitleSuggestionMatchedBy;
  source: string;
  text: string;
  weight: number;
}

export interface TitleSuggestionResult {
  candidates: TitleSuggestion[];
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
}

export interface MediaDetail extends MediaItem {
  actor?: string;
  area?: string;
  director?: string;
  episodes: Episode[];
}

export interface ResolvedPlay {
  url: string;
  artworkUrl?: string;
  description?: string;
  /** TVBox Result.position 使用毫秒；适配层统一转换为前端使用的秒。 */
  positionSeconds?: number;
  parse?: number;
  headers?: Record<string, string>;
  click?: string;
  danmaku?: PlaybackDanmaku[];
  drm?: TvBoxDrm;
  format?: string;
  parserName?: string;
  parserUrl?: string;
  subtitles?: PlaybackSubtitle[];
}

export interface PlaybackSubtitle {
  default?: boolean;
  format?: string;
  language?: string;
  name: string;
  url: string;
}

export interface PlaybackDanmaku {
  name: string;
  url: string;
}

export interface DanmakuComment {
  color?: string;
  id: string;
  mode?: "bottom" | "scroll" | "top";
  text: string;
  timeSeconds: number;
}
