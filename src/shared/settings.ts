export const SUBSCRIPTION_URL_HEADER = "x-baotvbox-subscription-url";
export const SUBSCRIPTION_ID_HEADER = "x-baotvbox-subscription-id";

export type SubscriptionType = "tvbox2";
export type SubscriptionKind = "live" | "single" | "warehouse";
export type SubscriptionHealthStatus = "error" | "healthy" | "unknown";
export type TvUiScale = "compact" | "standard" | "comfortable" | "large";
export type TvPosterSize = "auto" | "small" | "standard" | "large";
export type TvMaxColumns = "auto" | "6" | "7" | "8";
export type TvCoverFit = "cover" | "contain";
export type TvPlayerControlSize = "follow" | "standard" | "large";
export type PlaybackContentType = "audiobook" | "live" | "music" | "video";
export type PlaybackEnginePreference = "auto" | "browser";
/** display 表面已退役，仅保留类型维度兼容旧配置里的 fontScalePercent 数据。 */
export type PlaybackSurface = "console" | "display";

export const TV_FONT_SCALE_MIN_PERCENT = 80;
export const TV_FONT_SCALE_MAX_PERCENT = 300;
export const TV_FONT_SCALE_STEP_PERCENT = 10;
export const TV_FONT_SCALE_DEFAULT_PERCENT = 150;

export interface TvUiPreferences {
  coverFit: TvCoverFit;
  fontScalePercent: Record<PlaybackSurface, number>;
  maxColumns: TvMaxColumns;
  playerControlSize: TvPlayerControlSize;
  posterSize: TvPosterSize;
  uiScale: TvUiScale;
}

export interface UpdatePreferences {
  checkForUpdates: boolean;
}

export type PlaybackPreferenceMap = Record<PlaybackContentType, PlaybackEnginePreference>;

export interface PlaybackPreferences {
  console: PlaybackPreferenceMap;
  transcodeOnBrowserFailure: boolean;
  volumePercent: number;
}

export interface Subscription {
  enabled: boolean;
  healthStatus: SubscriptionHealthStatus;
  id: string;
  kind: SubscriptionKind;
  lastSyncAt: string;
  name: string;
  parentId?: string;
  type: SubscriptionType;
  url: string;
}

/** 订阅探测到的可选 Android Spider 运行要求。 */
export interface AndroidSpiderRequirementReport {
  configured: boolean;
  ready: boolean;
  scanComplete: boolean;
  state?: AndroidSpiderRuntimeState;
  sourceCount: number;
}

export type AndroidSpiderRuntimeState = "disabled" | "downloading" | "ready" | "starting" | "unhealthy";

/** Android Spider 可选运行时的真实可观测状态；下载阶段不提供虚假的百分比。 */
export interface AndroidSpiderRuntimeStatus {
  configured: boolean;
  ready: boolean;
  state: AndroidSpiderRuntimeState;
}

/** 订阅内不同实现类型的数量，用于保存前说明将启用哪些解析能力。 */
export interface SubscriptionSourceTypeCounts {
  androidSpider: number;
  cms: number;
  drpy: number;
  httpSpider: number;
  live: number;
  unsupported: number;
}

/**
 * TVBox 根配置中不执行代码的展示信息。网络改写类字段只记录名称并明确忽略，
 * 避免第三方仓库静默接管 BaoTvBox 主容器的 DNS、代理或请求头。
 */
export interface SubscriptionConfigProfile {
  danmakuUrl?: string;
  ignoredFields: string[];
  logoUrl?: string;
  notice?: string;
  wallpaperUrl?: string;
}

/** 上游地址失效时可能返回的安全提示；前端只把 qrContent 编码成二维码，不执行远端页面。 */
export interface SubscriptionProbeNotice {
  actionUrl?: string;
  kind: "wechat";
  message: string;
  qrContent?: string;
}

export const DEFAULT_SUBSCRIPTION_ID = "default";
export const DEFAULT_SUBSCRIPTION_NAME = "默认订阅";

const BUILT_IN_BOX_FAN_SINGLE_URL = "https://盒子迷.top/禁止贩卖";
const BUILT_IN_BOX_FAN_LIVE_URL = "https://盒子迷.top/ZB";
const BUILT_IN_NOIMANK_WAREHOUSE_URL = "https://gh-proxy.com/https://raw.githubusercontent.com/noimank/tvbox/master/tvboxmuti.json";
const BUILT_IN_NOIMANK_FONGMI_URL = "https://gh-proxy.com/raw.githubusercontent.com//gaotianliuyun/gao/master/0827.json";
const BUILT_IN_NOIMANK_GAO_JS_URL = "https://gh-proxy.com/raw.githubusercontent.com/gaotianliuyun/gao/master/js.json";

export const DEFAULT_TV_UI_PREFERENCES: TvUiPreferences = {
  coverFit: "cover",
  fontScalePercent: {
    console: TV_FONT_SCALE_DEFAULT_PERCENT,
    display: TV_FONT_SCALE_DEFAULT_PERCENT
  },
  maxColumns: "auto",
  playerControlSize: "follow",
  posterSize: "auto",
  uiScale: "standard"
};

const DEFAULT_PLAYBACK_PREFERENCE_MAP: PlaybackPreferenceMap = {
  audiobook: "browser",
  live: "browser",
  music: "browser",
  video: "browser"
};

export const DEFAULT_PLAYBACK_PREFERENCES: PlaybackPreferences = {
  console: { ...DEFAULT_PLAYBACK_PREFERENCE_MAP },
  transcodeOnBrowserFailure: true,
  volumePercent: 100
};

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  checkForUpdates: false
};

export interface AppSettings {
  homeCategoryId: string;
  homeSubscriptionId?: string;
  homeSourceId: string;
  playbackPreferences: PlaybackPreferences;
  subscriptions: Subscription[];
  subscriptionType: SubscriptionType;
  subscriptionUrl: string;
  tvUiPreferences: TvUiPreferences;
  updatePreferences?: UpdatePreferences;
}

function normalizeOption<T extends string>(input: unknown, allowed: readonly T[], fallback: T): T {
  return typeof input === "string" && allowed.includes(input as T) ? (input as T) : fallback;
}

export function normalizeTvUiPreferences(input: unknown): TvUiPreferences {
  const value = input && typeof input === "object" ? (input as Partial<TvUiPreferences>) : {};
  const uiScale = normalizeOption(value.uiScale, ["compact", "standard", "comfortable", "large"] as const, DEFAULT_TV_UI_PREFERENCES.uiScale);
  const legacyFontScalePercent: Record<TvUiScale, number> = {
    compact: 90,
    standard: 100,
    comfortable: 110,
    large: 120
  };
  const fontScaleInput =
    value.fontScalePercent && typeof value.fontScalePercent === "object" ? (value.fontScalePercent as Partial<Record<PlaybackSurface, number>>) : {};
  const hasLegacyUiScale = Object.prototype.hasOwnProperty.call(value, "uiScale") && !Object.prototype.hasOwnProperty.call(value, "fontScalePercent");
  const normalizeFontScalePercent = (surface: PlaybackSurface): number => {
    const candidate = fontScaleInput[surface];
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
      // 旧版本把字体大小包含在 uiScale 中；首次升级时按原档位迁移，避免用户界面突然变小。
      return hasLegacyUiScale ? legacyFontScalePercent[uiScale] : DEFAULT_TV_UI_PREFERENCES.fontScalePercent[surface];
    }

    const stepped = Math.round(candidate / TV_FONT_SCALE_STEP_PERCENT) * TV_FONT_SCALE_STEP_PERCENT;
    return Math.min(TV_FONT_SCALE_MAX_PERCENT, Math.max(TV_FONT_SCALE_MIN_PERCENT, stepped));
  };

  return {
    coverFit: normalizeOption(value.coverFit, ["cover", "contain"] as const, DEFAULT_TV_UI_PREFERENCES.coverFit),
    fontScalePercent: {
      console: normalizeFontScalePercent("console"),
      display: normalizeFontScalePercent("display")
    },
    maxColumns: normalizeOption(value.maxColumns, ["auto", "6", "7", "8"] as const, DEFAULT_TV_UI_PREFERENCES.maxColumns),
    playerControlSize: normalizeOption(value.playerControlSize, ["follow", "standard", "large"] as const, DEFAULT_TV_UI_PREFERENCES.playerControlSize),
    posterSize: normalizeOption(value.posterSize, ["auto", "small", "standard", "large"] as const, DEFAULT_TV_UI_PREFERENCES.posterSize),
    uiScale
  };
}

export function normalizeUpdatePreferences(input: unknown): UpdatePreferences {
  const value = input && typeof input === "object" ? (input as Partial<UpdatePreferences>) : {};
  return {
    checkForUpdates: typeof value.checkForUpdates === "boolean" ? value.checkForUpdates : DEFAULT_UPDATE_PREFERENCES.checkForUpdates
  };
}

function normalizePlaybackPreferenceMap(input: unknown): PlaybackPreferenceMap {
  const value = input && typeof input === "object" ? (input as Partial<PlaybackPreferenceMap>) : {};
  // 旧版本的 "mpv" 选项已退役；normalizeOption 会把残留值优雅回退为默认 browser。
  return {
    audiobook: normalizeOption(value.audiobook, ["auto", "browser"] as const, DEFAULT_PLAYBACK_PREFERENCES.console.audiobook),
    live: normalizeOption(value.live, ["auto", "browser"] as const, DEFAULT_PLAYBACK_PREFERENCES.console.live),
    music: normalizeOption(value.music, ["auto", "browser"] as const, DEFAULT_PLAYBACK_PREFERENCES.console.music),
    video: normalizeOption(value.video, ["auto", "browser"] as const, DEFAULT_PLAYBACK_PREFERENCES.console.video)
  };
}

function normalizeVolumePercent(input: unknown): number {
  return typeof input === "number" && Number.isFinite(input) && input >= 0 && input <= 100 ? Math.round(input) : DEFAULT_PLAYBACK_PREFERENCES.volumePercent;
}

export function normalizePlaybackPreferences(input: unknown): PlaybackPreferences {
  const value = input && typeof input === "object" ? (input as Partial<PlaybackPreferences>) : {};
  return {
    console: normalizePlaybackPreferenceMap(value.console),
    transcodeOnBrowserFailure:
      typeof value.transcodeOnBrowserFailure === "boolean" ? value.transcodeOnBrowserFailure : DEFAULT_PLAYBACK_PREFERENCES.transcodeOnBrowserFailure,
    volumePercent: normalizeVolumePercent(value.volumePercent)
  };
}

export function normalizeSubscriptionType(input: unknown, options: { fallback?: boolean } = {}): SubscriptionType {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (!trimmed || trimmed === "tvbox2") {
    return "tvbox2";
  }

  if (options.fallback) {
    return "tvbox2";
  }

  throw new Error("当前仅支持 TVBox2 订阅");
}

export function normalizeSubscriptionKind(input: unknown, options: { fallback?: boolean } = {}): SubscriptionKind {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (!trimmed || trimmed === "single") {
    // 0.2.76 及更早版本没有 kind 字段，已有 TVBox/TVBox2 配置都等价于单仓。
    return "single";
  }
  if (trimmed === "warehouse" || trimmed === "live") {
    return trimmed;
  }

  if (options.fallback) {
    return "single";
  }

  throw new Error("订阅用途无效，仅支持单仓、多仓或直播");
}

/** 校验订阅地址但保留用户输入的可读形式，供数据库和界面展示使用。 */
export function validateSubscriptionUrl(input: string, type: SubscriptionType = "tvbox2"): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }

  if (type !== "tvbox2") {
    throw new Error("当前仅支持 TVBox2 订阅");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("订阅地址不是有效 URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("订阅地址必须是 HTTP 或 HTTPS");
  }

  return trimmed;
}

/** 生成请求和判重使用的标准 URL；国际化域名会在这里转换为运行时兼容的 ASCII 形式。 */
export function normalizeSubscriptionUrl(input: string, type: SubscriptionType = "tvbox2"): string {
  const validated = validateSubscriptionUrl(input, type);
  return validated ? new URL(validated).toString() : "";
}

function normalizeSubscriptionHealthStatus(input: unknown): SubscriptionHealthStatus {
  return normalizeOption(input, ["error", "healthy", "unknown"] as const, "unknown");
}

export function createDefaultSubscription(input: { kind?: SubscriptionKind; type?: SubscriptionType; url: string }): Subscription {
  return {
    enabled: true,
    healthStatus: "unknown",
    id: DEFAULT_SUBSCRIPTION_ID,
    kind: input.kind ?? "single",
    lastSyncAt: "",
    name: DEFAULT_SUBSCRIPTION_NAME,
    type: input.type ?? "tvbox2",
    url: input.url
  };
}

export function createBuiltInSubscriptions(): Subscription[] {
  return [
    {
      enabled: true,
      healthStatus: "unknown",
      id: "builtin-box-fan-single",
      kind: "single",
      lastSyncAt: "",
      name: "盒子迷 · 单仓",
      type: "tvbox2",
      url: normalizeSubscriptionUrl(BUILT_IN_BOX_FAN_SINGLE_URL)
    },
    {
      enabled: true,
      healthStatus: "unknown",
      id: "builtin-noimank-warehouse",
      kind: "warehouse",
      lastSyncAt: "",
      name: "Noimank · 多仓",
      type: "tvbox2",
      url: BUILT_IN_NOIMANK_WAREHOUSE_URL
    },
    {
      enabled: true,
      healthStatus: "unknown",
      id: "builtin-noimank-fongmi",
      kind: "single",
      lastSyncAt: "",
      name: "FongMI 线路",
      parentId: "builtin-noimank-warehouse",
      type: "tvbox2",
      url: BUILT_IN_NOIMANK_FONGMI_URL
    },
    {
      enabled: true,
      healthStatus: "unknown",
      id: "builtin-noimank-gao-js",
      kind: "single",
      lastSyncAt: "",
      name: "高天流云 JS",
      parentId: "builtin-noimank-warehouse",
      type: "tvbox2",
      url: BUILT_IN_NOIMANK_GAO_JS_URL
    },
    {
      enabled: true,
      healthStatus: "unknown",
      id: "builtin-box-fan-live",
      kind: "live",
      lastSyncAt: "",
      name: "盒子迷 · 直播",
      type: "tvbox2",
      url: normalizeSubscriptionUrl(BUILT_IN_BOX_FAN_LIVE_URL)
    }
  ];
}

export function normalizeSubscriptions(input: unknown, fallback: { legacyType?: SubscriptionType; legacyUrl?: string } = {}): Subscription[] {
  const subscriptions = Array.isArray(input) ? input : [];
  const normalized: Subscription[] = [];
  const seenIds = new Set<string>();

  for (const item of subscriptions) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const subscription = item as Partial<Subscription>;
    const id = typeof subscription.id === "string" ? subscription.id.trim() : "";
    const name = typeof subscription.name === "string" ? subscription.name.trim() : "";
    // 早期版本注入的内置第三方订阅（builtin-*）已不再分发；读取时统一过滤，避免旧数据库继续展示。
    if (!id || id.startsWith("builtin-") || seenIds.has(id)) {
      continue;
    }

    let type: SubscriptionType;
    let kind: SubscriptionKind;
    let url: string;
    try {
      type = normalizeSubscriptionType(subscription.type, { fallback: true });
      kind = normalizeSubscriptionKind(subscription.kind, { fallback: true });
      url = validateSubscriptionUrl(typeof subscription.url === "string" ? subscription.url : "", type);
    } catch {
      continue;
    }
    if (!url) {
      continue;
    }

    seenIds.add(id);
    const parentId = typeof subscription.parentId === "string" ? subscription.parentId.trim() : "";
    normalized.push({
      enabled: typeof subscription.enabled === "boolean" ? subscription.enabled : true,
      healthStatus: normalizeSubscriptionHealthStatus(subscription.healthStatus),
      id,
      kind,
      lastSyncAt: typeof subscription.lastSyncAt === "string" ? subscription.lastSyncAt : "",
      name: name || DEFAULT_SUBSCRIPTION_NAME,
      ...(kind === "single" && parentId && parentId !== id ? { parentId } : {}),
      type,
      url
    });
  }

  if (normalized.length > 0) {
    const warehouseIds = new Set(normalized.filter((subscription) => subscription.kind === "warehouse").map((subscription) => subscription.id));
    return normalized.map((subscription) => {
      if (!subscription.parentId || warehouseIds.has(subscription.parentId)) {
        return subscription;
      }

      // 孤立或指向非多仓项的 parentId 不能影响启停、删除和内容聚合，读取时降级为普通单仓。
      const { parentId: _invalidParentId, ...standaloneSubscription } = subscription;
      return standaloneSubscription;
    });
  }

  const legacyUrl = fallback.legacyUrl ?? "";
  if (!legacyUrl) {
    return [];
  }

  try {
    return [
      createDefaultSubscription({
        type: fallback.legacyType ?? "tvbox2",
        url: validateSubscriptionUrl(legacyUrl, fallback.legacyType ?? "tvbox2")
      })
    ];
  } catch {
    return [];
  }
}
