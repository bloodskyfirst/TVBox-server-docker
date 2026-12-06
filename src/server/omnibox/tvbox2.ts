import { createHash } from "node:crypto";
import {
  DEFAULT_SOURCE_CAPABILITIES,
  type Episode,
  type LiveChannel,
  type LiveGroup,
  type MediaCategory,
  type MediaCardStyle,
  type MediaFilter,
  type MediaDetail,
  type MediaItem,
  type MediaPage,
  type PlaybackDanmaku,
  type PlaybackSubtitle,
  type ResolvedPlay,
  type Source,
  type SourceActionInteractionCommand,
  type SourceActionResult,
  type SourceCapabilities,
  type SourceContentKind
} from "../../shared/media";
import { DEFAULT_SUBSCRIPTION_ID, type SubscriptionConfigProfile, type SubscriptionKind, type SubscriptionSourceTypeCounts } from "../../shared/settings";
import type { DrpyOperation } from "../../drpy/protocol";
import type { AndroidSpiderExecutor, AndroidSpiderOperation, AndroidSpiderSourceDescriptor } from "../androidSpiderExecutor";
import type { CloudDriveResolver } from "../cloudDriveService";
import type { DrpyExecutor } from "../drpyExecutor";
import { MissingSourcePlayUrlError } from "../indirectPlayResolver";
import type { SourceProxyResponse } from "../sourceAdapterRegistry";
import { parseTvBoxConfigText, readTvBoxConfigResponse } from "./tvboxConfig";
import { tryDecryptSubscription } from "../subscriptionDecrypt";
import { createAndroidSpiderSourceKey, normalizeAndroidSpiderProxyPlay, resolveTvBox2AndroidSpiderSite } from "./tvbox2AndroidSpider";
import {
  isTvBox2LiveSource,
  liveGroupsFromChannels,
  liveParseDefaultsFromSource,
  matchesLiveChannelFilter,
  parseInlineLiveGroups,
  parseLiveChannels,
  parseLiveSourceContent
} from "./tvbox2Live";
import { parseLegacyCmsXml } from "./tvbox2Xml";

export { resolveTvBox2AndroidSpiderSite, type TvBox2AndroidSpiderSiteDefinition } from "./tvbox2AndroidSpider";
export { parseLiveChannelsFromM3u, parseLiveChannelsFromText } from "./tvbox2Live";

export const TVBOX2_ADAPTER_CAPABILITIES: SourceCapabilities = {
  ...DEFAULT_SOURCE_CAPABILITIES,
  detail: true,
  headers: true,
  live: true,
  play: true,
  search: true
};

const DEFAULT_SUBSCRIPTION_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_LIVE_SOURCE_TIMEOUT_MS = 8_000;
const DIRECT_MEDIA_PATH_PATTERN = /\.(?:flv|m3u8|m4v|mov|mp4)$/i;
const PUSH_AGENT_SOURCE_ID = "push_agent";

function abortReason(signal: AbortSignal, fallbackMessage: string): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(fallbackMessage);
}

function waitForAbort<T>(operation: Promise<T>, signal: AbortSignal, fallbackMessage: string): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal, fallbackMessage));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => settle(() => reject(abortReason(signal, fallbackMessage)));

    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    );
  });
}

interface TvBox2Site {
  key?: string;
  name?: string;
  type?: number;
  api?: string;
  ext?: unknown;
  jar?: unknown;
  searchable?: number;
  categories?: unknown;
  changeable?: unknown;
  header?: unknown;
  hide?: unknown;
  indexs?: unknown;
  quickSearch?: unknown;
  playUrl?: unknown;
  click?: unknown;
  style?: unknown;
  timeout?: unknown;
}

interface TvBox2Config {
  ads?: unknown;
  danmaku?: unknown;
  doh?: unknown;
  flags?: unknown[];
  headers?: unknown;
  hosts?: unknown;
  lives?: unknown[];
  logo?: unknown;
  notice?: unknown;
  parses?: unknown[];
  proxy?: unknown;
  rules?: unknown[];
  sites?: unknown[];
  spider?: unknown;
  wallpaper?: unknown;
}

interface TvBox2Parse {
  ext?: unknown;
  header?: unknown;
  name?: unknown;
  type?: unknown;
  url?: unknown;
}

interface TvBox2Class {
  circle?: unknown;
  filters?: unknown;
  land?: unknown;
  ratio?: unknown;
  style?: unknown;
  type_flag?: unknown;
  type_id?: unknown;
  type_name?: unknown;
}

interface TvBox2Vod {
  action?: unknown;
  cate?: unknown;
  circle?: unknown;
  land?: unknown;
  ratio?: unknown;
  style?: unknown;
  vod_id?: unknown;
  vod_name?: unknown;
  vod_pic?: unknown;
  vod_content?: unknown;
  vod_actor?: unknown;
  vod_area?: unknown;
  vod_director?: unknown;
  vod_year?: unknown;
  vod_remarks?: unknown;
  type_name?: unknown;
  vod_class?: unknown;
  vod_tag?: unknown;
  vod_play_url?: unknown;
  vod_play_from?: unknown;
}

interface TvBox2ListResponse {
  class?: unknown[];
  filters?: unknown;
  list?: unknown[];
  page?: unknown;
  pagecount?: unknown;
  total?: unknown;
}

/**
 * TVBox 会把根配置中的 flags 传给 Spider.playerContent，供规则判断优酷、腾讯等会员线路。
 * 这里只接受非空字符串并去重，避免把远端配置中的任意结构原样送进 Android 进程。
 */
function parseTvBoxVipFlags(config: TvBox2Config): string[] {
  if (!Array.isArray(config.flags)) {
    return [];
  }
  return [
    ...new Set(
      config.flags
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean)
    )
  ];
}

function isTvBox2Parse(value: unknown): value is TvBox2Parse {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parserFlags(value: unknown): string[] {
  const ext = recordValue(value);
  const flags = ext?.flag ?? ext?.flags ?? value;
  return stringArrayValue(flags);
}

export interface TvBox2AdapterOptions {
  androidSpiderExecutor?: AndroidSpiderExecutor;
  baseUrl: string;
  cloudDriveResolver?: CloudDriveResolver;
  subscriptionId: string;
  subscriptionKind?: SubscriptionKind;
  subscriptionUrl?: string;
  token: string;
  fetchImpl?: typeof fetch;
  liveSourceTimeoutMs?: number;
  now?: () => number;
  subscriptionCacheTtlMs?: number;
  drpyExecutor?: DrpyExecutor;
}

export interface OmniboxSubscriptionSettings {
  baseUrl: string;
  subscriptionId: string;
  subscriptionUrl?: string;
  token: string;
}

interface PendingSubscriptionLoad {
  consumers: number;
  controller: AbortController;
  promise: Promise<TvBox2Config>;
  settled: boolean;
}

interface HttpSourceExt {
  remoteUrl?: string;
  value: string;
}

async function readTvBox2ConfigResponse(response: Response): Promise<TvBox2Config> {
  if (typeof response.text === "function") {
    return (await readTvBoxConfigResponse(response)) as TvBox2Config;
  }

  // 部分单元测试和旧适配调用只提供 json()；保留该兼容入口，真实 Fetch Response 始终走文本解码。
  const value = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("TVBox 配置根节点必须是对象");
  }
  return value as TvBox2Config;
}

export interface ListMediaInput {
  sourceId: string;
  categoryId?: string;
  filters?: Record<string, string>;
  page?: number;
}

export interface SearchMediaInput {
  sourceId: string;
  keyword: string;
  /** TVBox 搜索页码从 1 开始；第二页起会调用 Spider 的分页重载。 */
  page?: number;
  /** 聚合快搜传 true，用户明确进入单源搜索时传 false。 */
  quick?: boolean;
  signal?: AbortSignal;
}

export interface ListLiveChannelsInput {
  group?: string;
  keyword?: string;
}

export interface ResolvePlayInput {
  sourceId: string;
  playUrl: string;
  playFrom?: string;
}

function uniqueLiveChannelId(id: string, usedIds: Set<string>, sourceIndex: number): string {
  if (!usedIds.has(id)) {
    usedIds.add(id);
    return id;
  }

  let counter = 1;
  let nextId = `${id}:source-${sourceIndex}`;
  while (usedIds.has(nextId)) {
    counter += 1;
    nextId = `${id}:source-${sourceIndex}-${counter}`;
  }
  usedIds.add(nextId);
  return nextId;
}

function isTvBox2Site(site: unknown): site is TvBox2Site {
  return Boolean(site) && typeof site === "object";
}

function stringValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseFloat(stringValue(value));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function booleanFlag(value: unknown): boolean {
  return value === true || value === 1 || stringValue(value) === "1";
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringArrayValue(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，]/) : [];
  return [
    ...new Set(
      values
        .map(stringValue)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ];
}

function sourceTimeoutMs(value: unknown): number {
  const parsed = finiteNumber(value);
  if (!parsed || parsed <= 0) return 15_000;
  // 历史配置通常使用秒，新版配置也可能直接填写毫秒；两种写法均限制在 1~60 秒。
  const milliseconds = parsed <= 120 ? parsed * 1000 : parsed;
  return Math.max(1_000, Math.min(60_000, Math.round(milliseconds)));
}

function parseMediaCardStyle(value: unknown, fallback?: Record<string, unknown>): MediaCardStyle | undefined {
  const style = recordValue(value);
  const typeValue = stringValue(style?.type).toLowerCase();
  const explicitType = typeValue === "list" || typeValue === "oval" || typeValue === "rect" ? typeValue : undefined;
  const land = booleanFlag(fallback?.land);
  const circle = booleanFlag(fallback?.circle);
  const type = explicitType ?? (land ? "rect" : circle ? "oval" : undefined);
  if (!type) {
    return undefined;
  }
  const rawRatio = finiteNumber(style?.ratio ?? fallback?.ratio);
  const defaultRatio = type === "oval" ? 1 : type === "rect" && land ? 1.33 : type === "rect" ? 0.75 : 1;
  return {
    ratio: rawRatio && rawRatio > 0 ? Math.min(4, rawRatio) : defaultRatio,
    type
  };
}

function parseFilterOptions(value: unknown): MediaFilter["options"] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      const option = recordValue(item);
      const label = stringValue(option?.n ?? option?.name ?? option?.label);
      const optionValue = stringValue(option?.v ?? option?.value);
      return label ? { label, value: optionValue } : undefined;
    })
    .filter((item): item is MediaFilter["options"][number] => Boolean(item));
}

function parseMediaFilters(value: unknown): MediaFilter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      const filter = recordValue(item);
      const key = stringValue(filter?.key);
      const name = stringValue(filter?.name) || key;
      const options = parseFilterOptions(filter?.value ?? filter?.options);
      if (!key || !name || options.length === 0) {
        return undefined;
      }
      const initialValue = stringValue(filter?.init ?? filter?.initialValue);
      return {
        ...(initialValue ? { initialValue } : {}),
        key,
        name,
        options
      };
    })
    .filter((item): item is MediaFilter => Boolean(item));
}

function listFromResponse(input: unknown): unknown[] {
  if (!input || typeof input !== "object") {
    return [];
  }

  const response = input as TvBox2ListResponse;
  return Array.isArray(response.list) ? response.list : [];
}

function tagsFromVod(vod: TvBox2Vod): string[] {
  return [vod.type_name, vod.vod_class, vod.vod_tag]
    .flatMap((value) => stringValue(value).split(/[,，/]/))
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//.test(value);
}

function directMediaPreference(value: string): number {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return 0;
    }
    if (/\.m3u8$/i.test(url.pathname)) {
      return 2;
    }
    return DIRECT_MEDIA_PATH_PATTERN.test(url.pathname) ? 1 : 0;
  } catch {
    return 0;
  }
}

function isDirectHttpMediaUrl(value: string): boolean {
  return directMediaPreference(value) > 0;
}

export interface TvBox2DrpySiteDefinition {
  engineUrl: string;
  ext: string | Record<string, unknown>;
}

interface ParseTvBox2SourcesOptions {
  androidSpiderEnabled?: boolean;
  drpyEnabled?: boolean;
  subscriptionUrl?: string;
}

function resolveHttpUrl(value: string, baseUrl: string): string {
  try {
    const url = baseUrl ? new URL(value, baseUrl) : new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function safeConfigUrl(value: unknown, baseUrl: string, preserveTemplate = false): string | undefined {
  const raw = stringValue(value).trim();
  if (!raw || raw.length > 4_096 || /[\u0000-\u001f\u007f]/.test(raw)) return undefined;
  const resolved = resolveHttpUrl(raw, baseUrl);
  if (!resolved) return undefined;
  // 弹幕 API 的 {name}/{episode} 是协议占位符，不能被 URL 序列化成百分号编码。
  return preserveTemplate && /^https?:\/\//i.test(raw) ? raw : resolved;
}

function hasConfigValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return Boolean(value.trim());
  return Boolean(value && typeof value === "object" && Object.keys(value as Record<string, unknown>).length > 0);
}

/**
 * 只读取根配置中无执行语义的展示字段。第三方网络改写和过滤规则仅报告存在，
 * 不注入 Node、DRPY 或 Android Spider 的全局网络栈。
 */
export function parseTvBox2ConfigProfile(input: unknown, subscriptionUrl: string): SubscriptionConfigProfile {
  const config = recordValue(input) ?? {};
  const ignoredFields = ["headers", "hosts", "proxy", "doh", "ads", "rules"].filter((field) => hasConfigValue(config[field]));
  const notice = stringValue(config.notice)
    .replace(/\u0000/g, "")
    .trim()
    .slice(0, 2_000);
  return {
    ...(safeConfigUrl(config.danmaku, subscriptionUrl, true) ? { danmakuUrl: safeConfigUrl(config.danmaku, subscriptionUrl, true) } : {}),
    ignoredFields,
    ...(safeConfigUrl(config.logo, subscriptionUrl) ? { logoUrl: safeConfigUrl(config.logo, subscriptionUrl) } : {}),
    ...(notice ? { notice } : {}),
    ...(safeConfigUrl(config.wallpaper, subscriptionUrl) ? { wallpaperUrl: safeConfigUrl(config.wallpaper, subscriptionUrl) } : {})
  };
}

/**
 * TVBox 的 ExtAdapter 会把对象/数组序列化成 JSON 字符串，并把相对文件地址转换为订阅地址下的绝对 URL。
 * HTTP type=4 还会读取远程 ext 内容，因此同时保留 remoteUrl 供请求阶段按需拉取。
 */
function normalizeHttpSourceExt(value: unknown, subscriptionUrl: string): HttpSourceExt | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "object") {
    try {
      return { value: JSON.stringify(value) };
    } catch {
      return undefined;
    }
  }
  const raw = String(value).trim();
  if (!raw) return undefined;
  const looksLikeRelativeFile = /^(?:\.{0,2}\/|\/)/.test(raw) || (!/\s/.test(raw) && /\.(?:json|txt)(?:$|[?#])/i.test(raw));
  if (isHttpUrl(raw) || looksLikeRelativeFile) {
    const remoteUrl = resolveHttpUrl(raw, subscriptionUrl);
    if (remoteUrl) return { remoteUrl, value: remoteUrl };
  }
  return { value: raw };
}

function isDrpy2Engine(value: string): boolean {
  return /(?:^|\/)drpy2(?:-fast)?(?:\.min)?\.js(?:$|[?#])/i.test(value);
}

function createDrpySourceKey(subscriptionUrl: string, sourceId: string): string {
  // 不同订阅经常复用相同的 site.key；使用订阅地址和源 ID 的摘要隔离 DRPY local 状态，同时避免把带签名的订阅地址传给 worker。
  return createHash("sha256").update(subscriptionUrl).update("\u0000").update(sourceId).digest("hex");
}

export function resolveTvBox2DrpySite(input: unknown, subscriptionUrl: string): TvBox2DrpySiteDefinition | undefined {
  if (!isTvBox2Site(input) || input.type !== 3 || typeof input.api !== "string" || !isDrpy2Engine(input.api)) {
    return undefined;
  }
  const engineUrl = resolveHttpUrl(input.api, subscriptionUrl) || input.api;
  if (!input.ext || (typeof input.ext !== "string" && (typeof input.ext !== "object" || Array.isArray(input.ext)))) {
    return undefined;
  }
  if (typeof input.ext === "object") {
    return { engineUrl, ext: input.ext as Record<string, unknown> };
  }

  const ext = input.ext.trim();
  if (!ext) {
    return undefined;
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(ext) && !isHttpUrl(ext)) {
    return undefined;
  }
  const looksLikeRelativeFile = /^(?:\.{0,2}\/|\/)/.test(ext) || (!/\s/.test(ext) && /\.(?:js|txt)(?:$|[?#])/i.test(ext));
  if (isHttpUrl(ext) || looksLikeRelativeFile) {
    const resolvedExt = resolveHttpUrl(ext, subscriptionUrl);
    return resolvedExt ? { engineUrl, ext: resolvedExt } : undefined;
  }
  // 加密规则或直接内联的 var rule 代码交给固定 DRPY2 运行时解码，不允许替换运行时引擎。
  return { engineUrl, ext };
}

export function buildOmniboxSubscriptionUrl(options: OmniboxSubscriptionSettings): string {
  if (!options.subscriptionId) {
    return "";
  }

  const url = new URL(`/api/subscription/${encodeURIComponent(options.subscriptionId)}/tvbox2`, `${options.baseUrl.replace(/\/+$/, "")}/`);
  if (options.token) {
    url.searchParams.set("token", options.token);
  }
  return url.toString();
}

export function parseOmniboxSubscriptionUrl(input: string): OmniboxSubscriptionSettings {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("OmniBox subscription URL is empty.");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("OmniBox subscription URL is invalid.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("OmniBox subscription URL must use HTTP or HTTPS.");
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const isOmniboxSubscription = parts.length === 4 && parts[0] === "api" && parts[1] === "subscription" && (parts[3] === "tvbox" || parts[3] === "tvbox2");
  const subscriptionId = isOmniboxSubscription ? decodeURIComponent(parts[2]) : "";

  return {
    baseUrl: url.origin,
    subscriptionId,
    subscriptionUrl: url.toString(),
    token: url.searchParams.get("token") ?? ""
  };
}

export function parseTvBox2Sources(input: unknown, options: ParseTvBox2SourcesOptions = {}): Source[] {
  if (!input || typeof input !== "object") {
    return [];
  }

  const config = input as TvBox2Config;
  const sites = Array.isArray(config.sites) ? config.sites : [];

  return sites
    .filter((site): site is TvBox2Site => isTvBox2Site(site) && Boolean(site.key && site.name))
    .map((site) => {
      const api = site.api ?? "";
      const isHttpCms = (site.type === 0 || site.type === 1 || site.type === 2) && /^https?:\/\//.test(api);
      const isHttpSpider = site.type === 4 && /^https?:\/\//.test(api);
      const isDrpy = Boolean(options.drpyEnabled && resolveTvBox2DrpySite(site, options.subscriptionUrl ?? ""));
      const androidSpiderDefinition = resolveTvBox2AndroidSpiderSite(site, options.subscriptionUrl ?? "", config.spider);
      const isAndroidSpider = Boolean(options.androidSpiderEnabled && androidSpiderDefinition);
      const enabled = isHttpCms || isHttpSpider || isDrpy || isAndroidSpider;
      const sourceId = String(site.key);
      const runtime = androidSpiderDefinition ? "android-spider" : isDrpy ? "drpy" : isHttpCms || isHttpSpider ? "http" : undefined;
      return {
        id: sourceId,
        subscriptionId: DEFAULT_SUBSCRIPTION_ID,
        name: String(site.name),
        type: isHttpSpider || isDrpy || isAndroidSpider ? "tvbox2" : isHttpCms ? "cms" : "unsupported",
        enabled,
        capabilities: tvBox2SourceCapabilities(site, enabled),
        contentKind: tvBox2SourceContentKind(site),
        ...(booleanFlag(site.hide) ? { hidden: true } : {}),
        ...(site.changeable !== undefined ? { changeable: site.changeable !== 0 } : {}),
        ...(site.indexs !== undefined ? { indexable: site.indexs !== 0 } : {}),
        ...(site.quickSearch !== undefined ? { quickSearch: site.quickSearch !== 0 } : {}),
        ...(parseMediaCardStyle(site.style) ? { style: parseMediaCardStyle(site.style) } : {}),
        ...(runtime ? { runtime } : {}),
        qualityScore: 0
      };
    });
}

/**
 * TVBox 配置没有统一的“源用途”字段，只能根据稳定的 csp 类名、key 和展示名做保守标注。
 * 标注只用于界面说明，不改变源的执行方式；未命中特殊类型时仍按普通点播源处理。
 */
function tvBox2SourceContentKind(site: TvBox2Site): SourceContentKind {
  const signature = [site.api, site.key, site.name].map((value) => String(value ?? "").toLowerCase()).join(" ");
  if (/(?:点我切源|switchsource|switch_source|mydriveguard|我的云盘.*我配置|云盘配置|mdrive.*config)/i.test(signature)) return "utility";
  if (/(?:csp_push|push_agent|\bpush\b|推送)/i.test(signature)) return "push";
  if (/(?:ypanso|bpanso|zpan|jpan|kkss|uuss|s_zps|抠搜|云盘搜索|盘搜)/i.test(signature)) return "search";
  if (/(?:csp_sixv|new6v|\bsixv\b|\bseed\b|新6v|磁力)/i.test(signature)) return "magnet";
  if (/(?:alllive|livegz|kanqiu|doubao|\blive\b|直播|看球)/i.test(signature)) return "live";
  if (/(?:mydrive|mdrive|cloud|云盘)/i.test(signature)) return "cloud";
  return "vod";
}

/**
 * 只按配置声明统计源类型，不执行远端规则。
 * Android 与 DRPY 必须能解析出完整运行描述；缺少 JAR、ext 或协议不受支持的站点归入 unsupported。
 */
export function inspectTvBox2SourceTypes(input: unknown, subscriptionUrl: string): SubscriptionSourceTypeCounts {
  const counts: SubscriptionSourceTypeCounts = {
    androidSpider: 0,
    cms: 0,
    drpy: 0,
    httpSpider: 0,
    live: 0,
    unsupported: 0
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return counts;
  }

  const config = input as TvBox2Config;
  const sites = Array.isArray(config.sites) ? config.sites : [];
  for (const site of sites) {
    if (!isTvBox2Site(site) || !site.key || !site.name) {
      continue;
    }
    const api = site.api ?? "";
    if (resolveTvBox2AndroidSpiderSite(site, subscriptionUrl, config.spider)) {
      counts.androidSpider += 1;
    } else if (resolveTvBox2DrpySite(site, subscriptionUrl)) {
      counts.drpy += 1;
    } else if ((site.type === 0 || site.type === 1 || site.type === 2) && isHttpUrl(api)) {
      counts.cms += 1;
    } else if (site.type === 4 && isHttpUrl(api)) {
      counts.httpSpider += 1;
    } else {
      counts.unsupported += 1;
    }
  }
  return counts;
}

function tvBox2SourceCapabilities(site: TvBox2Site, enabled: boolean): SourceCapabilities {
  if (!enabled) {
    return { ...DEFAULT_SOURCE_CAPABILITIES };
  }

  return {
    ...DEFAULT_SOURCE_CAPABILITIES,
    detail: true,
    headers: true,
    play: true,
    search: site.searchable !== 0
  };
}

export function parseTvBox2Categories(input: unknown, sourceId: string): MediaCategory[] {
  if (!input || typeof input !== "object") {
    return [];
  }

  const response = input as TvBox2ListResponse;
  const classes = Array.isArray(response.class) ? response.class : [];
  const responseFilters = recordValue(response.filters);
  return classes
    .filter((item): item is TvBox2Class => Boolean(item) && typeof item === "object")
    .map((item) => {
      const id = stringValue(item.type_id);
      const filters = parseMediaFilters(item.filters ?? responseFilters?.[id]);
      const style = parseMediaCardStyle(item.style, item as Record<string, unknown>);
      return {
        ...(filters.length > 0 ? { filters } : {}),
        ...(booleanFlag(item.type_flag) ? { folder: true } : {}),
        id,
        name: stringValue(item.type_name),
        sourceId,
        ...(style ? { style } : {})
      };
    })
    .filter((item) => item.id && item.name);
}

export function parseTvBox2MediaItems(input: unknown, sourceId: string): MediaItem[] {
  return listFromResponse(input)
    .filter((item): item is TvBox2Vod => Boolean(item) && typeof item === "object")
    .map((vod) => {
      const category = recordValue(vod.cate);
      const style = parseMediaCardStyle(vod.style, category ?? (vod as Record<string, unknown>));
      // FongMi 同时兼容 vod_tag=folder 与 cate 对象；后者还能携带下一层卡片样式。
      const isFolder = stringValue(vod.vod_tag).toLowerCase() === "folder" || Boolean(category);
      return {
        ...(stringValue(vod.action) ? { action: stringValue(vod.action) } : {}),
        id: stringValue(vod.vod_id),
        sourceId,
        title: stringValue(vod.vod_name),
        subtitle: stringValue(vod.vod_remarks) || undefined,
        coverUrl: stringValue(vod.vod_pic) || undefined,
        description: stringValue(vod.vod_content),
        ...(isFolder ? { kind: "folder" as const } : {}),
        ...(style ? { style } : {}),
        tags: tagsFromVod(vod),
        year: stringValue(vod.vod_year) || undefined
      };
    })
    .filter((item) => item.id && item.title);
}

export function parseTvBox2MediaPage(input: unknown, sourceId: string, requestedPage = 1): MediaPage {
  const response = recordValue(input);
  const parsedPage = finiteNumber(response?.page);
  const parsedPageCount = finiteNumber(response?.pagecount);
  const parsedTotal = finiteNumber(response?.total);
  const page = parsedPage && parsedPage > 0 ? Math.floor(parsedPage) : Math.max(1, Math.floor(requestedPage));
  return {
    items: parseTvBox2MediaItems(input, sourceId),
    page,
    ...(parsedPageCount && parsedPageCount > 0 ? { pageCount: Math.floor(parsedPageCount) } : {}),
    ...(parsedTotal !== undefined && parsedTotal >= 0 ? { total: Math.floor(parsedTotal) } : {})
  };
}

/**
 * 首页动作可能同时由 homeContent 与 homeVideoContent 返回。合并时只保留真正带 action 的条目，
 * 并按“条目标识 + 动作参数”去重，避免同一配置按钮在两个响应中重复显示。
 */
function mergeTvBox2ActionItems(sourceId: string, ...responses: unknown[]): MediaItem[] {
  const seen = new Set<string>();
  return responses
    .flatMap((response) => parseTvBox2MediaItems(response, sourceId))
    .filter((item) => {
      if (!item.action) return false;
      const key = `${item.id}\u0000${item.action}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * TVBox 的 Spider.action 返回 Result JSON，原生客户端只展示 msg。
 * 部分旧 JAR 会直接返回字符串，因此这里同时兼容 JSON 字符串和普通文本。
 */
export function parseTvBox2ActionResponse(input: unknown): SourceActionResult {
  if (typeof input === "string") {
    const text = input.trim();
    if (!text) throw new Error("TVBox 源动作没有返回结果。");
    if (text.startsWith("{") || text.startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { message: text };
      }
      return parseTvBox2ActionResponse(parsed);
    }
    if (/(?:unable to resolve host|no address associated|\benotfound\b|\bdns\b.*(?:fail|error)|域名.*(?:失败|无法解析))/i.test(text)) {
      throw new Error(`TVBox 源动作域名解析失败：${text}`);
    }
    if (/(?:certificate|ssl|tls).*(?:fail|error|invalid)|证书.*(?:失败|无效)/i.test(text)) {
      throw new Error(`TVBox 源动作 TLS 连接失败：${text}`);
    }
    return { message: text };
  }

  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    const action = recordValue(record.baotvboxAction);
    if (action) {
      const status = stringValue(action.status);
      const message = stringValue(action.message) || "请完成 Android 登录操作";
      if (status === "complete") return { message };
      if (status !== "interaction") throw new Error("Android Spider 返回了未知的登录交互状态。");

      const sessionId = stringValue(action.sessionId);
      const imageDataUrl = stringValue(action.imageDataUrl);
      const viewportWidth = finiteNumber(action.viewportWidth);
      const viewportHeight = finiteNumber(action.viewportHeight);
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(sessionId)) throw new Error("Android Spider 登录会话标识无效。");
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl) || imageDataUrl.length > 3 * 1024 * 1024) {
        throw new Error("Android Spider 登录画面格式无效。");
      }
      if (
        !Number.isInteger(viewportWidth) ||
        !Number.isInteger(viewportHeight) ||
        Number(viewportWidth) < 1 ||
        Number(viewportHeight) < 1 ||
        Number(viewportWidth) > 4096 ||
        Number(viewportHeight) > 4096
      ) {
        throw new Error("Android Spider 登录画面尺寸无效。");
      }
      return {
        interaction: {
          imageDataUrl,
          sessionId,
          viewportHeight: Number(viewportHeight),
          viewportWidth: Number(viewportWidth)
        },
        message
      };
    }

    const error = stringValue(record.error);
    if (error) throw new Error(error);
    const message = [record.msg, record.message].map(stringValue).find(Boolean);
    if (message) return { message };
    throw new Error("TVBox 源动作没有返回结果。");
  }

  throw new Error("TVBox 源动作没有返回结果。");
}

/**
 * DRPY proxy_rule 约定返回 [状态码, MIME, 响应体, 响应头]。
 * 这里只接受可安全经 HTTP 转发的文本响应，避免把任意对象隐式执行或写入宿主机。
 */
export function parseTvBox2ProxyResponse(input: unknown): SourceProxyResponse {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error("DRPY 本地代理返回格式无效。");
    }
  }
  if (!Array.isArray(value) || value.length < 3) {
    throw new Error("DRPY 本地代理没有返回标准响应。");
  }

  const parsedStatus = Number.parseInt(stringValue(value[0]), 10);
  const statusCode = Number.isInteger(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599 ? parsedStatus : 502;
  const contentType = stringValue(value[1]) || "application/octet-stream";
  const bodyValue = value[2];
  const body = typeof bodyValue === "string" ? bodyValue : bodyValue === undefined || bodyValue === null ? "" : JSON.stringify(bodyValue);
  const rawHeaders = recordValue(value[3]);
  const headers = rawHeaders
    ? Object.fromEntries(
        Object.entries(rawHeaders)
          .map(([key, headerValue]) => [key.trim().toLowerCase(), stringValue(headerValue)] as const)
          .filter(([key, headerValue]) => Boolean(key && headerValue))
      )
    : undefined;
  return { body, contentType, ...(headers && Object.keys(headers).length > 0 ? { headers } : {}), statusCode };
}

function parseEpisodes(vod: TvBox2Vod, mediaId: string): Episode[] {
  const playGroups = stringValue(vod.vod_play_url).split("$$$");
  const playFromGroups = stringValue(vod.vod_play_from).split("$$$");

  return playGroups
    .map((group, groupIndex) => {
      const playFrom = playFromGroups[groupIndex] || playFromGroups[0] || undefined;
      const episodes = group
        .split("#")
        .map((entry, episodeIndex) => {
          const separatorIndex = entry.indexOf("$");
          if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
            return undefined;
          }

          const title = entry.slice(0, separatorIndex).trim();
          const playUrl = entry.slice(separatorIndex + 1).trim();
          if (!title || !playUrl) {
            return undefined;
          }

          const episode: Episode = {
            id: `${mediaId}:${groupIndex}:${episodeIndex}`,
            mediaId,
            title,
            playUrl,
            playFrom
          };
          return episode;
        })
        .filter((episode): episode is Episode => Boolean(episode));
      return {
        episodes,
        groupIndex,
        // 同一影片存在分享页和直链线路时优先 HLS，其次是其它媒体直链；保持原 groupIndex 以免历史记录失效。
        preference: episodes.reduce((score, episode) => Math.max(score, directMediaPreference(episode.playUrl)), 0)
      };
    })
    .sort((left, right) => right.preference - left.preference || left.groupIndex - right.groupIndex)
    .flatMap((group) => group.episodes);
}

export function parseTvBox2MediaDetail(input: unknown, sourceId: string): MediaDetail | undefined {
  const vod = listFromResponse(input).find((item): item is TvBox2Vod => Boolean(item) && typeof item === "object");
  if (!vod) {
    return undefined;
  }

  const id = stringValue(vod.vod_id);
  const title = stringValue(vod.vod_name);
  if (!id || !title) {
    return undefined;
  }

  return {
    ...(stringValue(vod.vod_actor).trim() ? { actor: stringValue(vod.vod_actor).trim() } : {}),
    ...(stringValue(vod.vod_area).trim() ? { area: stringValue(vod.vod_area).trim() } : {}),
    id,
    sourceId,
    title,
    subtitle: stringValue(vod.vod_remarks) || undefined,
    coverUrl: stringValue(vod.vod_pic) || undefined,
    description: stringValue(vod.vod_content),
    ...(stringValue(vod.vod_director).trim() ? { director: stringValue(vod.vod_director).trim() } : {}),
    tags: tagsFromVod(vod),
    year: stringValue(vod.vod_year) || undefined,
    episodes: parseEpisodes(vod, id)
  };
}

export function parseTvBox2PlayResponse(input: unknown): ResolvedPlay {
  if (typeof input === "string") {
    const text = input.trim();
    if (!text) throw new MissingSourcePlayUrlError();
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return parseTvBox2PlayResponse(JSON.parse(text));
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error("TVBox 源解析响应格式无效。");
        throw error;
      }
    }
    return { url: validateSourcePlayUrl(text) };
  }

  if (Array.isArray(input)) {
    let lastError: unknown;
    for (const candidate of input) {
      if (candidate === undefined || candidate === null || candidate === "") continue;
      try {
        return parseTvBox2PlayResponse(candidate);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    throw new MissingSourcePlayUrlError();
  }

  if (!input || typeof input !== "object") {
    throw new Error("TVBox 源解析响应格式无效。");
  }

  const response = input as Record<string, unknown>;
  // playUrl 在新版 Result 中表示解析器前缀，只有 url/play_url 均缺失时才按旧响应的播放地址处理。
  const url = playUrlValue(response.url ?? response.play_url ?? response.playUrl);
  if (!url) {
    // 单仓 CMS 的 ac=play 可能对分享页返回空对象；保留专用错误码，让上层探测原始剧集地址。
    throw new MissingSourcePlayUrlError();
  }

  const headers = playHeadersValue(response.header ?? response.headers);
  const click = stringValue(response.click);
  const artworkUrl = stringValue(response.artwork).trim();
  const description = stringValue(response.desc).trim();
  const danmaku = parsePlaybackDanmaku(response.danmaku);
  const drm = parsePlaybackDrm(response.drm);
  const format = stringValue(response.format);
  const parserName = stringValue(response.jxFrom);
  const parserUrl = response.url !== undefined || response.play_url !== undefined ? stringValue(response.playUrl) : "";
  const positionMilliseconds = finiteNumber(response.position);
  const subtitles = parsePlaybackSubtitles(response.subs ?? response.subtitles);

  return {
    url: validateSourcePlayUrl(url),
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(description ? { description } : {}),
    ...(positionMilliseconds !== undefined && positionMilliseconds >= 0 ? { positionSeconds: positionMilliseconds / 1_000 } : {}),
    ...(finiteNumber(response.parse) !== undefined ? { parse: finiteNumber(response.parse) } : {}),
    ...(headers ? { headers } : {}),
    ...(click ? { click } : {}),
    ...(danmaku.length > 0 ? { danmaku } : {}),
    ...(drm ? { drm } : {}),
    ...(format ? { format } : {}),
    ...(parserName ? { parserName } : {}),
    ...(parserUrl ? { parserUrl } : {}),
    ...(subtitles.length > 0 ? { subtitles } : {})
  };
}

function parsePlaybackSubtitles(value: unknown): PlaybackSubtitle[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values
    .map((item, index) => {
      if (typeof item === "string") {
        const url = item.trim();
        return url ? { name: `字幕 ${index + 1}`, url } : undefined;
      }
      const subtitle = recordValue(item);
      const url = stringValue(subtitle?.url);
      if (!url) return undefined;
      return {
        ...(booleanFlag(subtitle?.flag ?? subtitle?.default) ? { default: true } : {}),
        ...(stringValue(subtitle?.format) ? { format: stringValue(subtitle?.format) } : {}),
        ...(stringValue(subtitle?.lang ?? subtitle?.language) ? { language: stringValue(subtitle?.lang ?? subtitle?.language) } : {}),
        name: stringValue(subtitle?.name) || `字幕 ${index + 1}`,
        url
      };
    })
    .filter((item): item is PlaybackSubtitle => Boolean(item));
}

function parsePlaybackDanmaku(value: unknown): PlaybackDanmaku[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values
    .map((item, index) => {
      if (typeof item === "string") {
        const url = item.trim();
        return url ? { name: `弹幕 ${index + 1}`, url } : undefined;
      }
      const danmaku = recordValue(item);
      const url = stringValue(danmaku?.url);
      return url ? { name: stringValue(danmaku?.name) || `弹幕 ${index + 1}`, url } : undefined;
    })
    .filter((item): item is PlaybackDanmaku => Boolean(item));
}

function parsePlaybackDrm(value: unknown): ResolvedPlay["drm"] {
  const drm = recordValue(value);
  if (!drm) return undefined;
  const key = stringValue(drm.key ?? drm.license ?? drm.licenseUrl);
  const type = stringValue(drm.type).toLowerCase();
  if (!key || !type) return undefined;
  const headers = playHeadersValue(drm.header ?? drm.headers);
  return {
    ...(booleanFlag(drm.forceKey) ? { forceKey: true } : {}),
    ...(headers ? { headers } : {}),
    key,
    type
  };
}

function playUrlValue(value: unknown): string {
  if (Array.isArray(value)) {
    let fallback = "";
    for (const candidate of value) {
      const normalized = playUrlValue(candidate);
      if (!normalized) continue;
      // TVBox 多清晰度响应通常是 [名称, URL, 名称, URL]，必须跳过“清晰 480P”等展示文字。
      if (/^[a-z][a-z\d+.-]*:/i.test(normalized)) return normalized;
      fallback ||= normalized;
    }
    return fallback;
  }
  return typeof value === "string" ? value.trim() : "";
}

function playHeadersValue(value: unknown): Record<string, string> | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return undefined;
    try {
      return playHeadersValue(JSON.parse(text));
    } catch {
      // 第三方 JAR 偶尔返回非 JSON 的 header 文本；无法安全拆分时忽略请求头，不让播放地址本身失效。
      return undefined;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function validateSourcePlayUrl(value: string): string {
  const url = value.trim();
  if (/^magnet:/i.test(url)) {
    throw new Error("当前线路返回磁力链接，BaoTvBox 暂不支持磁力播放。");
  }
  if (/^(?:ed2k|thunder):/i.test(url)) {
    throw new Error("当前线路返回下载协议地址，BaoTvBox 暂不支持直接播放。");
  }
  // playerContent 已结束解析，返回值必须带协议；纯数字通常只是剧集 ID，不能继续交给播放器误报。
  if (!/^[a-z][a-z\d+.-]*:/i.test(url)) {
    throw new Error("TVBox 源返回的内容不是可播放地址。");
  }
  return url;
}

export class TvBox2Adapter {
  readonly capabilities = TVBOX2_ADAPTER_CAPABILITIES;

  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly subscriptionId: string;
  private readonly subscriptionKind: SubscriptionKind;
  private readonly subscriptionUrl: string;
  private readonly token: string;
  private readonly liveSourceTimeoutMs: number;
  private readonly now: () => number;
  private readonly subscriptionCacheTtlMs: number;
  private readonly androidSpiderExecutor?: AndroidSpiderExecutor;
  private readonly cloudDriveResolver?: CloudDriveResolver;
  private readonly drpyExecutor?: DrpyExecutor;
  private readonly httpExtCache = new Map<string, { expiresAtMs: number; value: string }>();
  private subscriptionCache?: { expiresAtMs: number; value: TvBox2Config };
  private pendingSubscription?: PendingSubscriptionLoad;

  constructor(options: TvBox2AdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.subscriptionId = options.subscriptionId;
    this.subscriptionKind = options.subscriptionKind ?? "single";
    this.subscriptionUrl = options.subscriptionUrl?.trim() ?? "";
    this.token = options.token;
    this.liveSourceTimeoutMs =
      Number.isFinite(options.liveSourceTimeoutMs) && Number(options.liveSourceTimeoutMs) > 0
        ? Number(options.liveSourceTimeoutMs)
        : DEFAULT_LIVE_SOURCE_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
    this.subscriptionCacheTtlMs =
      Number.isFinite(options.subscriptionCacheTtlMs) && Number(options.subscriptionCacheTtlMs) > 0
        ? Number(options.subscriptionCacheTtlMs)
        : DEFAULT_SUBSCRIPTION_CACHE_TTL_MS;
    this.androidSpiderExecutor = options.androidSpiderExecutor;
    this.cloudDriveResolver = options.cloudDriveResolver;
    this.drpyExecutor = options.drpyExecutor;
  }

  private buildSubscriptionUrl(): string {
    if (this.subscriptionUrl) {
      return this.subscriptionUrl;
    }

    return buildOmniboxSubscriptionUrl({
      baseUrl: this.baseUrl,
      subscriptionId: this.subscriptionId,
      token: this.token
    });
  }

  private async fetchSubscription(signal?: AbortSignal): Promise<TvBox2Config> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("subscription request aborted");
    }

    const cached = this.subscriptionCache;
    if (cached && cached.expiresAtMs > this.now()) {
      return cached.value;
    }

    // 同一个 adapter 内只允许一个订阅请求在途，避免聚合搜索并发读取时重复拉取配置。
    let pending = this.pendingSubscription;
    if (!pending) {
      const subscriptionUrl = this.buildSubscriptionUrl();
      if (!subscriptionUrl) {
        throw new Error("OmniBox subscription id is not configured.");
      }

      const controller = new AbortController();
      pending = {
        consumers: 0,
        controller,
        promise: Promise.resolve({}),
        settled: false
      };
      this.pendingSubscription = pending;
      const currentPending = pending;
      pending.promise = (async () => {
        const response = await this.fetchImpl(subscriptionUrl, {
          headers: { accept: "application/json" },
          signal: controller.signal
        });
        if (!response.ok) {
          throw new Error(`OmniBox TVBox2 subscription failed with HTTP ${response.status}`);
        }
        let value: TvBox2Config;
        try {
          value = await readTvBox2ConfigResponse(response);
        } catch (error: unknown) {
          // 明文解析失败（加密/导航类接口）时，自动交给上游解码服务拿明文再解析一次。
          const plaintext = await tryDecryptSubscription(subscriptionUrl, this.fetchImpl);
          if (!plaintext) {
            throw error;
          }
          value = parseTvBoxConfigText(plaintext) as TvBox2Config;
        }
        // 被全部调用方取消的旧请求即使迟到返回，也不能污染后续请求的缓存。
        if (this.pendingSubscription === currentPending && !controller.signal.aborted) {
          this.subscriptionCache = {
            expiresAtMs: this.now() + this.subscriptionCacheTtlMs,
            value
          };
        }
        return value;
      })().finally(() => {
        currentPending.settled = true;
        if (this.pendingSubscription === currentPending) {
          this.pendingSubscription = undefined;
        }
      });
    }

    pending.consumers += 1;
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      pending.consumers = Math.max(0, pending.consumers - 1);
      if (pending.consumers === 0 && !pending.settled) {
        if (this.pendingSubscription === pending) {
          this.pendingSubscription = undefined;
        }
        pending.controller.abort(new Error("subscription request abandoned"));
      }
    };

    try {
      if (!signal) {
        return await pending.promise;
      }

      return await new Promise<TvBox2Config>((resolve, reject) => {
        let settled = false;
        const settle = (callback: () => void) => {
          if (settled) {
            return;
          }
          settled = true;
          signal.removeEventListener("abort", onAbort);
          callback();
        };
        const onAbort = () => {
          settle(() => reject(signal.reason ?? new Error("subscription request aborted")));
        };

        signal.addEventListener("abort", onAbort, { once: true });
        pending.promise.then(
          (value) => settle(() => resolve(value)),
          (error: unknown) => settle(() => reject(error))
        );
        if (signal.aborted) {
          onAbort();
        }
      });
    } finally {
      release();
    }
  }

  private async getSourceDefinition(
    sourceId: string,
    signal?: AbortSignal
  ): Promise<
    | {
        api: string;
        categories: string[];
        ext?: HttpSourceExt;
        headers?: Record<string, string>;
        kind: "http";
        playUrl?: string;
        siteType: 0 | 1 | 2 | 4;
        timeoutMs: number;
      }
    | ({ kind: "drpy" } & TvBox2DrpySiteDefinition)
    | ({ kind: "android" } & AndroidSpiderSourceDescriptor)
  > {
    const config = await this.fetchSubscription(signal);
    const sites = Array.isArray(config.sites) ? config.sites : [];
    const site = sites.find((item): item is TvBox2Site => isTvBox2Site(item) && item.key === sourceId);
    const api = site?.api ?? "";
    if (!site) {
      throw new Error(`TVBox2 source ${sourceId} is not available.`);
    }
    if ((site.type === 0 || site.type === 1 || site.type === 2 || site.type === 4) && isHttpUrl(api)) {
      return {
        api,
        categories: stringArrayValue(site.categories),
        ext: normalizeHttpSourceExt(site.ext, this.buildSubscriptionUrl()),
        headers: playHeadersValue(site.header),
        kind: "http",
        ...(stringValue(site.playUrl).trim() ? { playUrl: stringValue(site.playUrl).trim() } : {}),
        siteType: site.type,
        timeoutMs: sourceTimeoutMs(site.timeout)
      };
    }
    const drpySite = resolveTvBox2DrpySite(site, this.buildSubscriptionUrl());
    if (drpySite && this.drpyExecutor) {
      return { ...drpySite, kind: "drpy" };
    }
    const androidSite = resolveTvBox2AndroidSpiderSite(site, this.buildSubscriptionUrl(), config.spider);
    if (androidSite && this.androidSpiderExecutor) {
      return {
        ...androidSite,
        kind: "android",
        sourceKey: createAndroidSpiderSourceKey(this.buildSubscriptionUrl(), sourceId)
      };
    }
    if (site.type === 3 && typeof api === "string" && api.startsWith("csp_")) {
      if (!androidSite) {
        throw new Error(`TVBox2 source ${sourceId} 缺少可用的 Android Spider JAR。`);
      }
      throw new Error("Android Spider Docker worker is not configured.");
    }
    if (site.type === 3 && drpySite && !this.drpyExecutor) {
      throw new Error("DRPY Docker worker is not configured.");
    }
    if (!isHttpUrl(api)) {
      throw new Error(`TVBox2 source ${sourceId} is not available.`);
    }
    if (site.type !== 0 && site.type !== 1 && site.type !== 2 && site.type !== 4) {
      throw new Error(`TVBox2 source ${sourceId} is not supported.`);
    }
    return {
      api,
      categories: stringArrayValue(site.categories),
      ext: normalizeHttpSourceExt(site.ext, this.buildSubscriptionUrl()),
      headers: playHeadersValue(site.header),
      kind: "http",
      ...(stringValue(site.playUrl).trim() ? { playUrl: stringValue(site.playUrl).trim() } : {}),
      siteType: site.type,
      timeoutMs: sourceTimeoutMs(site.timeout)
    };
  }

  /**
   * T4 的远程 ext 是规则正文而不是 URL 参数本身。读取失败时保留原 URL 作为 extend，
   * 与原生 TVBox 的降级行为一致；成功内容按订阅缓存周期复用，避免每次翻页重复下载。
   */
  private async resolveHttpExtend(definition: { ext?: HttpSourceExt; siteType: 0 | 1 | 2 | 4; timeoutMs: number }, signal?: AbortSignal): Promise<string> {
    const ext = definition.ext;
    if (!ext) return "";
    if (definition.siteType !== 4 || !ext.remoteUrl) return ext.value;

    const cached = this.httpExtCache.get(ext.remoteUrl);
    if (cached && cached.expiresAtMs > this.now()) return cached.value;

    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason ?? new Error("TVBox ext 请求已取消"));
    if (signal?.aborted) forwardAbort();
    else signal?.addEventListener("abort", forwardAbort, { once: true });
    const timeoutId = setTimeout(() => controller.abort(new Error("TVBox ext 连接超时")), definition.timeoutMs);
    timeoutId.unref?.();
    try {
      const response = await this.fetchImpl(ext.remoteUrl, {
        headers: { accept: "application/json,text/plain,*/*" },
        signal: controller.signal
      });
      if (!response.ok) return ext.value;
      const text = await response.text();
      if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error("TVBox ext 响应过大");
      if (!text) return ext.value;
      this.httpExtCache.set(ext.remoteUrl, { expiresAtMs: this.now() + this.subscriptionCacheTtlMs, value: text });
      return text;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", forwardAbort);
    }
  }

  private async fetchSourceJson(
    sourceId: string,
    params: Record<string, string | number | undefined> = {},
    signal?: AbortSignal,
    filters?: Record<string, string>,
    operation?: "category" | "detail" | "home" | "play" | "search"
  ): Promise<unknown> {
    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind !== "http") {
      throw new Error(`TVBox2 source ${sourceId} is not an HTTP CMS source.`);
    }
    const url = new URL(definition.api);
    const requestParams = { ...params };
    if (definition.siteType === 0) {
      if (operation === "home") requestParams.ac = "list";
      if (operation === "category" || operation === "detail" || operation === "search") requestParams.ac = "videolist";
    }
    if (definition.siteType === 4 && operation === "home") {
      // FongMi 的 HTTP Spider 首页调用固定携带 filter=true，部分 T4 服务依赖它返回筛选和动作条目。
      requestParams.filter = "true";
    }
    const normalizedFilters = Object.fromEntries(
      Object.entries(filters ?? {})
        .map(([key, value]) => [key.trim(), value.trim()] as const)
        .filter(([key]) => Boolean(key))
        .slice(0, 32)
    );
    if (Object.keys(normalizedFilters).length > 0) {
      // FongMi HTTP type=1 沿用 f=JSON，type=4 则使用无填充 Base64URL 的 ext 参数。
      if (definition.siteType === 4) {
        requestParams.ext = Buffer.from(JSON.stringify(normalizedFilters), "utf8").toString("base64url");
      } else {
        requestParams.f = JSON.stringify(normalizedFilters);
      }
    }
    const extend = await this.resolveHttpExtend(definition, signal);
    if (extend) requestParams.extend = extend;
    const requestEntries = Object.entries(requestParams).filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== "");
    const useFormPost = Buffer.byteLength(extend, "utf8") > 1_000;
    let requestBody: URLSearchParams | undefined;
    if (useFormPost) {
      // 原生 TVBox 在 ext 超过 1000 字符时切换为表单 POST，避免规则正文让 URL 超过代理或服务器限制。
      requestBody = new URLSearchParams();
      for (const [key, value] of requestEntries) requestBody.set(key, String(value));
    } else {
      for (const [key, value] of requestEntries) url.searchParams.set(key, String(value));
    }

    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason ?? new Error("TVBox 源请求已取消"));
    if (signal?.aborted) forwardAbort();
    else signal?.addEventListener("abort", forwardAbort, { once: true });
    const timeoutId = setTimeout(() => controller.abort(new Error("TVBox 源连接超时")), definition.timeoutMs);
    timeoutId.unref?.();
    try {
      const response = await this.fetchImpl(url.toString(), {
        ...(requestBody ? { body: requestBody.toString(), method: "POST" } : {}),
        headers: {
          accept: "application/json,application/xml,text/xml,*/*",
          ...(requestBody ? { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
          ...definition.headers
        },
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`TVBox2 source request failed with HTTP ${response.status}`);
      }
      if (typeof response.text !== "function") {
        return response.json();
      }
      const text = await response.text();
      if (Buffer.byteLength(text) > 8 * 1024 * 1024) {
        throw new Error("TVBox 源响应过大");
      }
      const contentType = response.headers?.get?.("content-type")?.toLowerCase() ?? "";
      if (definition.siteType === 0 || contentType.includes("xml") || text.trimStart().startsWith("<")) {
        return parseLegacyCmsXml(text);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("TVBox 源返回了无效 JSON");
      }
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", forwardAbort);
    }
  }

  private selectJsonParser(
    config: TvBox2Config,
    sourceId: string,
    resolved: ResolvedPlay,
    playFrom?: string
  ): { name: string; url: string; headers?: Record<string, string> } | undefined {
    const site = (Array.isArray(config.sites) ? config.sites : []).find((item): item is TvBox2Site => isTvBox2Site(item) && stringValue(item.key) === sourceId);
    const hint = (resolved.parserUrl || stringValue(site?.playUrl)).trim();
    const hintMatch = hint.match(/^(json|parse):(https?:\/\/.*)$/i);
    if (hintMatch?.[2]) {
      return { name: resolved.parserName || stringValue(site?.name) || "线路解析", url: hintMatch[2] };
    }
    if (/^https?:\/\//i.test(hint)) {
      return { name: resolved.parserName || stringValue(site?.name) || "线路解析", url: hint };
    }

    const parses = (Array.isArray(config.parses) ? config.parses : []).filter(isTvBox2Parse);
    const namedHint = hint.replace(/^parse:/i, "").trim() || resolved.parserName;
    const named = namedHint ? parses.find((parser) => stringValue(parser.name) === namedHint && finiteNumber(parser.type) === 1) : undefined;
    const flag = (playFrom ?? "").trim().toLowerCase();
    const matchedByFlag = flag
      ? parses.find((parser) => finiteNumber(parser.type) === 1 && parserFlags(parser.ext).some((item) => item.toLowerCase() === flag))
      : undefined;
    const parser = named ?? matchedByFlag ?? parses.find((item) => finiteNumber(item.type) === 1);
    const url = stringValue(parser?.url);
    if (!parser || !isHttpUrl(url)) return undefined;
    return {
      headers: playHeadersValue(parser.header),
      name: stringValue(parser.name) || "线路解析",
      url
    };
  }

  private async executeJsonParser(parser: { headers?: Record<string, string>; name: string; url: string }, targetUrl: string): Promise<ResolvedPlay> {
    const requestUrl = parser.url.includes("{url}") ? parser.url.replaceAll("{url}", encodeURIComponent(targetUrl)) : `${parser.url}${targetUrl}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error("TVBox JSON 解析器连接超时")), 15_000);
    timeoutId.unref?.();
    try {
      const response = await this.fetchImpl(requestUrl, {
        headers: { accept: "application/json,text/plain,*/*", ...parser.headers },
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`TVBox JSON 解析器返回 HTTP ${response.status}`);
      const text = await response.text();
      if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error("TVBox JSON 解析器响应过大");
      let payload: unknown = text;
      try {
        payload = JSON.parse(text);
      } catch {
        // 少数解析器成功时直接返回 URL 字符串，继续交给统一播放响应解析。
      }
      const payloadRecord = recordValue(payload);
      const dataRecord = recordValue(payloadRecord?.data);
      const normalizedPayload = dataRecord?.url ? { ...dataRecord, header: dataRecord.header ?? payloadRecord?.header, parse: 0 } : payload;
      const parsed = parseTvBox2PlayResponse(normalizedPayload);
      return { ...parsed, parse: 0, parserName: parser.name, parserUrl: parser.url };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async executeDrpy(sourceId: string, operation: DrpyOperation, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind !== "drpy" || !this.drpyExecutor) {
      throw new Error(`TVBox2 source ${sourceId} is not a DRPY source.`);
    }
    return this.drpyExecutor.execute(
      {
        args,
        ext: definition.ext,
        operation,
        sourceKey: createDrpySourceKey(this.buildSubscriptionUrl(), sourceId)
      },
      signal
    );
  }

  private async executeAndroidSpider(sourceId: string, operation: AndroidSpiderOperation, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind !== "android" || !this.androidSpiderExecutor) {
      throw new Error(`TVBox2 source ${sourceId} is not an Android Spider source.`);
    }
    const { kind: _kind, ...source } = definition;
    return this.androidSpiderExecutor.execute({ args, operation, source }, signal);
  }

  private async isDrpySource(sourceId: string, signal?: AbortSignal): Promise<boolean> {
    return (await this.getSourceDefinition(sourceId, signal)).kind === "drpy";
  }

  private async isAndroidSpiderSource(sourceId: string, signal?: AbortSignal): Promise<boolean> {
    return (await this.getSourceDefinition(sourceId, signal)).kind === "android";
  }

  async listSources(signal?: AbortSignal): Promise<Source[]> {
    if (this.subscriptionKind !== "single") {
      // 直播订阅没有点播站点；多仓父项由同步流程展开为单仓子项，不能重复进入内容源目录。
      return [];
    }
    return parseTvBox2Sources(await this.fetchSubscription(signal), {
      androidSpiderEnabled: Boolean(this.androidSpiderExecutor),
      drpyEnabled: Boolean(this.drpyExecutor),
      subscriptionUrl: this.buildSubscriptionUrl()
    });
  }

  async inspectSubscription(
    signal?: AbortSignal
  ): Promise<{ androidSpiderSourceCount: number; configProfile?: SubscriptionConfigProfile; sourceTypes: SubscriptionSourceTypeCounts }> {
    if (this.subscriptionKind !== "single") {
      return {
        androidSpiderSourceCount: 0,
        sourceTypes: { androidSpider: 0, cms: 0, drpy: 0, httpSpider: 0, live: 0, unsupported: 0 }
      };
    }
    const config = await this.fetchSubscription(signal);
    const subscriptionUrl = this.buildSubscriptionUrl();
    const sourceTypes = inspectTvBox2SourceTypes(config, subscriptionUrl);
    const configProfile = parseTvBox2ConfigProfile(config, subscriptionUrl);
    return {
      androidSpiderSourceCount: sourceTypes.androidSpider,
      ...(configProfile.notice || configProfile.logoUrl || configProfile.wallpaperUrl || configProfile.danmakuUrl || configProfile.ignoredFields.length > 0
        ? { configProfile }
        : {}),
      sourceTypes
    };
  }

  private async fetchStandaloneLiveChannels(): Promise<LiveChannel[]> {
    const url = this.buildSubscriptionUrl();
    if (!url) {
      throw new Error("直播订阅地址未配置");
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort(new Error("直播订阅连接超时"));
    }, this.liveSourceTimeoutMs);
    timeoutId.unref?.();
    try {
      const response = await waitForAbort(
        this.fetchImpl(url, {
          headers: { accept: "application/vnd.apple.mpegurl,text/plain,*/*" },
          signal: controller.signal
        }),
        controller.signal,
        "直播订阅连接超时"
      );
      if (!response.ok) {
        throw new Error(`直播订阅请求失败，HTTP ${response.status}`);
      }

      const text = await waitForAbort(response.text(), controller.signal, "直播订阅读取超时");
      const channels = parseLiveChannels(text);
      if (channels.length === 0) {
        throw new Error("直播订阅未解析出频道");
      }
      return channels.map((channel) => ({ ...channel, sourceName: "独立直播" }));
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async fetchLiveChannels(): Promise<LiveChannel[]> {
    if (this.subscriptionKind === "live") {
      return this.fetchStandaloneLiveChannels();
    }
    if (this.subscriptionKind === "warehouse") {
      return [];
    }

    const config = await this.fetchSubscription();
    const liveSources = Array.isArray(config.lives) ? config.lives : [];
    const channels: LiveChannel[] = [];
    const usedIds = new Set<string>();

    const sourceResults = await Promise.all(
      liveSources.filter(isTvBox2LiveSource).map(async (source, sourceIndex) => {
        const url = stringValue(source.url);
        const sourceName = stringValue(source.name) || "直播源";
        const defaults = liveParseDefaultsFromSource(source);
        const inlineChannels = parseInlineLiveGroups(source.groups, defaults);
        if (inlineChannels.length > 0) {
          return { channels: inlineChannels, sourceIndex, sourceName };
        }

        const dynamicDefinition = this.androidSpiderExecutor
          ? resolveTvBox2AndroidSpiderSite({ ...source, type: 3 }, this.buildSubscriptionUrl(), config.spider)
          : undefined;
        if (dynamicDefinition && this.androidSpiderExecutor) {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(new Error("动态直播源连接超时")), this.liveSourceTimeoutMs);
          timeoutId.unref?.();
          try {
            const sourceKey = createAndroidSpiderSourceKey(this.buildSubscriptionUrl(), `live:${sourceIndex}:${sourceName}`);
            const content = await waitForAbort(
              this.androidSpiderExecutor.execute(
                {
                  args: [url],
                  operation: "live",
                  source: { ...dynamicDefinition, sourceKey }
                },
                controller.signal
              ),
              controller.signal,
              "动态直播源连接超时"
            );
            return { channels: parseLiveSourceContent(content, defaults), sourceIndex, sourceName };
          } catch {
            // 动态直播由第三方 JAR 生成；单个 JAR 失败时隔离该源，不能阻塞其他直播源聚合。
            return { channels: [] as LiveChannel[], sourceIndex, sourceName };
          } finally {
            clearTimeout(timeoutId);
          }
        }
        if (!isHttpUrl(url)) {
          return { channels: [] as LiveChannel[], sourceIndex, sourceName };
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => {
          controller.abort(new Error("直播源连接超时"));
        }, this.liveSourceTimeoutMs);
        timeoutId.unref?.();
        try {
          const response = await waitForAbort(
            this.fetchImpl(url, {
              headers: { accept: "application/vnd.apple.mpegurl,text/plain,*/*", ...defaults.headers },
              signal: controller.signal
            }),
            controller.signal,
            "直播源连接超时"
          );
          if (!response.ok) {
            return { channels: [] as LiveChannel[], sourceIndex, sourceName };
          }

          const text = await waitForAbort(response.text(), controller.signal, "直播源读取超时");
          return { channels: parseLiveChannels(text, defaults), sourceIndex, sourceName };
        } catch {
          // 每个直播地址并行且独立限时，单个上游失败或挂起不能阻塞其他健康地址。
          return { channels: [] as LiveChannel[], sourceIndex, sourceName };
        } finally {
          clearTimeout(timeoutId);
        }
      })
    );

    for (const result of sourceResults) {
      channels.push(
        ...result.channels.map((channel) => ({
          ...channel,
          id: uniqueLiveChannelId(channel.id, usedIds, result.sourceIndex),
          sourceName: result.sourceName
        }))
      );
    }

    return channels;
  }

  async listLiveGroups(): Promise<LiveGroup[]> {
    return liveGroupsFromChannels(await this.fetchLiveChannels());
  }

  async listLiveChannels(input: ListLiveChannelsInput = {}): Promise<LiveChannel[]> {
    return (await this.fetchLiveChannels()).filter((channel) => matchesLiveChannelFilter(channel, input));
  }

  async listCategories(sourceId: string, signal?: AbortSignal): Promise<MediaCategory[]> {
    const isAndroidSpider = await this.isAndroidSpiderSource(sourceId, signal);
    const definition = isAndroidSpider ? undefined : await this.getSourceDefinition(sourceId, signal);
    const response = isAndroidSpider
      ? await this.executeAndroidSpider(sourceId, "home", [true], signal)
      : definition?.kind === "drpy"
        ? await this.executeDrpy(sourceId, "home", [true], signal)
        : await this.fetchSourceJson(sourceId, {}, signal, undefined, "home");
    const categories = parseTvBox2Categories(response, sourceId);
    const config = await this.fetchSubscription(signal);
    const site = (Array.isArray(config.sites) ? config.sites : []).find((item): item is TvBox2Site => isTvBox2Site(item) && stringValue(item.key) === sourceId);
    const categoryAllowList = stringArrayValue(site?.categories);
    if (categoryAllowList.length === 0) return categories;
    const allowed = new Set(categoryAllowList);
    return categories.filter((category) => allowed.has(category.id) || allowed.has(category.name));
  }

  async listMediaPage(input: ListMediaInput, signal?: AbortSignal): Promise<MediaPage> {
    const page = Number.isFinite(input.page) && (input.page ?? 0) > 0 ? Math.floor(input.page ?? 1) : 1;
    const isAndroidSpider = await this.isAndroidSpiderSource(input.sourceId, signal);
    const response = isAndroidSpider
      ? await this.executeAndroidSpider(input.sourceId, "category", [input.categoryId ?? "", String(input.page ?? 1), true, input.filters ?? {}], signal)
      : (await this.isDrpySource(input.sourceId, signal))
        ? await this.executeDrpy(input.sourceId, "category", [input.categoryId ?? "", String(input.page ?? 1), true, input.filters ?? {}], signal)
        : await this.fetchSourceJson(
            input.sourceId,
            {
              // 苹果 CMS 的默认列表响应通常只含标题和更新时间；ac=detail 才会返回 vod_pic 等完整卡片字段。
              ac: "detail",
              t: input.categoryId,
              pg: input.page ?? 1
            },
            signal,
            input.filters,
            "category"
          );
    return parseTvBox2MediaPage(response, input.sourceId, page);
  }

  async listMedia(input: ListMediaInput, signal?: AbortSignal): Promise<MediaItem[]> {
    return (await this.listMediaPage(input, signal)).items;
  }

  /**
   * 读取 TVBox 工具条目。存在分类时沿用 categoryContent；无分类时合并 homeContent 与
   * homeVideoContent，与原生 TVBox 首页动作条目的来源保持一致。动作列表不进入普通片库缓存。
   */
  async listActions(sourceId: string, categoryId?: string, signal?: AbortSignal): Promise<MediaItem[]> {
    const definition = await this.getSourceDefinition(sourceId, signal);
    let responses: unknown[];
    if (definition.kind === "android") {
      responses = categoryId
        ? [await this.executeAndroidSpider(sourceId, "category", [categoryId, "1", true, {}], signal)]
        : await Promise.all([this.executeAndroidSpider(sourceId, "home", [true], signal), this.executeAndroidSpider(sourceId, "homeVideo", [], signal)]);
    } else if (definition.kind === "drpy") {
      responses = categoryId
        ? [await this.executeDrpy(sourceId, "category", [categoryId, "1", true, {}], signal)]
        : await Promise.all([this.executeDrpy(sourceId, "home", [true], signal), this.executeDrpy(sourceId, "homeVod", [], signal)]);
    } else {
      responses = [
        categoryId
          ? await this.fetchSourceJson(sourceId, { ac: "detail", pg: 1, t: categoryId }, signal, undefined, "category")
          : await this.fetchSourceJson(sourceId, {}, signal, undefined, "home")
      ];
    }
    const sourceActions = mergeTvBox2ActionItems(sourceId, ...responses);
    if (!this.cloudDriveResolver) return sourceActions;
    const cloudActions = await this.cloudDriveResolver.listActions(sourceId);
    const existingActions = new Set(sourceActions.map((item) => item.action).filter(Boolean));
    return [...sourceActions, ...cloudActions.filter((item) => !existingActions.has(item.action))];
  }

  /**
   * 执行 TVBox Vod.action。Android JAR 调用 Spider.action；HTTP type=4 按 FongMi 语义请求动作 URL。
   * DRPY 仅在规则引擎实际暴露 action 方法时调用；缺失时 worker 明确报错，不能退回 detailContent 造成误操作。
   */
  async executeAction(sourceId: string, action: string, signal?: AbortSignal): Promise<SourceActionResult> {
    const normalizedAction = action.trim();
    if (!normalizedAction || normalizedAction.length > 8_192) {
      throw new Error("TVBox 源动作参数无效。");
    }

    const cloudResult = await this.cloudDriveResolver?.executeAction(normalizedAction, signal);
    if (cloudResult) return cloudResult;

    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind === "android") {
      return parseTvBox2ActionResponse(await this.executeAndroidSpider(sourceId, "action", [normalizedAction], signal));
    }
    if (definition.kind === "http" && definition.siteType === 4) {
      if (!isHttpUrl(normalizedAction)) {
        throw new Error("TVBox HTTP 动作地址无效。");
      }
      const response = await this.fetchImpl(normalizedAction, {
        headers: { accept: "application/json,text/plain,*/*" },
        ...(signal ? { signal } : {})
      });
      if (!response.ok) {
        throw new Error(`TVBox HTTP 动作执行失败，HTTP ${response.status}`);
      }
      const text = await response.text();
      if (Buffer.byteLength(text) > 1024 * 1024) {
        throw new Error("TVBox HTTP 动作响应过大。");
      }
      return parseTvBox2ActionResponse(text);
    }
    if (definition.kind === "drpy") {
      // action 不是 DRPY2 必选方法；自定义运行时实现时可以调用，缺失时 worker 会返回明确的不支持错误。
      return parseTvBox2ActionResponse(await this.executeDrpy(sourceId, "action", [normalizedAction], signal));
    }

    throw new Error("当前 TVBox 源运行时不支持 action 操作。");
  }

  async interactAction(sourceId: string, sessionId: string, command: SourceActionInteractionCommand, signal?: AbortSignal): Promise<SourceActionResult> {
    const cloudResult = await this.cloudDriveResolver?.interactAction(sessionId, command, signal);
    if (cloudResult) return cloudResult;

    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind !== "android" || !this.androidSpiderExecutor?.interact) {
      throw new Error("当前 TVBox 源不支持 Android 登录交互。");
    }
    const { kind: _kind, ...source } = definition;
    return parseTvBox2ActionResponse(await this.androidSpiderExecutor.interact({ command, sessionId, source }, signal));
  }

  async executeProxy(sourceId: string, params: Record<string, string>, signal?: AbortSignal): Promise<SourceProxyResponse> {
    const entries = Object.entries(params)
      .map(([key, value]) => [key.trim().slice(0, 128), value.slice(0, 8_192)] as const)
      .filter(([key]) => Boolean(key))
      .slice(0, 64);
    if (entries.length === 0) {
      throw new Error("DRPY 本地代理参数为空。");
    }
    const definition = await this.getSourceDefinition(sourceId, signal);
    if (definition.kind !== "drpy") {
      throw new Error("当前 TVBox 源不是 DRPY 源，不能执行本地代理。");
    }
    return parseTvBox2ProxyResponse(await this.executeDrpy(sourceId, "proxy", [Object.fromEntries(entries)], signal));
  }

  async searchMediaPage(input: SearchMediaInput): Promise<MediaPage> {
    const page = Number.isFinite(input.page) && (input.page ?? 0) > 0 ? Math.floor(input.page ?? 1) : 1;
    const quick = input.quick === true;
    const isAndroidSpider = await this.isAndroidSpiderSource(input.sourceId, input.signal);
    const response = isAndroidSpider
      ? await this.executeAndroidSpider(input.sourceId, "search", page > 1 ? [input.keyword, quick, String(page)] : [input.keyword, quick], input.signal)
      : (await this.isDrpySource(input.sourceId, input.signal))
        ? await this.executeDrpy(input.sourceId, "search", [input.keyword, quick, page], input.signal)
        : await this.fetchSourceJson(
            input.sourceId,
            {
              // 搜索结果同样请求完整记录，避免上游省略 vod_pic 后首页或搜索页只能显示占位图。
              ac: "detail",
              ...(page > 1 ? { pg: page } : {}),
              quick: String(quick),
              wd: input.keyword
            },
            input.signal,
            undefined,
            "search"
          );
    return parseTvBox2MediaPage(response, input.sourceId, page);
  }

  async searchMedia(input: SearchMediaInput): Promise<MediaItem[]> {
    return (await this.searchMediaPage(input)).items;
  }

  async getMediaDetail(sourceId: string, mediaId: string): Promise<MediaDetail | undefined> {
    if (sourceId === PUSH_AGENT_SOURCE_ID) {
      const pushUrl = resolveHttpUrl(mediaId.trim(), "");
      if (!pushUrl) throw new Error("推送地址必须使用 HTTP 或 HTTPS。");
      return {
        id: pushUrl,
        sourceId,
        title: pushUrl,
        description: "外部设备推送的播放地址",
        tags: ["推送"],
        episodes: [
          {
            id: `push:${createHash("sha256").update(pushUrl).digest("hex").slice(0, 16)}`,
            mediaId: pushUrl,
            playFrom: "推送",
            playUrl: pushUrl,
            title: "推送播放"
          }
        ]
      };
    }
    const isAndroidSpider = await this.isAndroidSpiderSource(sourceId);
    const response = isAndroidSpider
      ? await this.executeAndroidSpider(sourceId, "detail", [[mediaId]])
      : (await this.isDrpySource(sourceId))
        ? await this.executeDrpy(sourceId, "detail", [mediaId])
        : await this.fetchSourceJson(
            sourceId,
            {
              ac: "detail",
              ids: mediaId
            },
            undefined,
            undefined,
            "detail"
          );
    return parseTvBox2MediaDetail(response, sourceId);
  }

  async resolvePlay(input: ResolvePlayInput): Promise<ResolvedPlay> {
    if (input.sourceId === PUSH_AGENT_SOURCE_ID) {
      const pushUrl = resolveHttpUrl(input.playUrl.trim(), "");
      if (!pushUrl) throw new Error("推送地址必须使用 HTTP 或 HTTPS。");
      return { parse: isDirectHttpMediaUrl(pushUrl) ? 0 : 1, url: pushUrl };
    }
    const definition = await this.getSourceDefinition(input.sourceId);
    const isAndroidSpider = definition.kind === "android";
    const isDrpy = definition.kind === "drpy";
    // 部分 Android Spider 在详情阶段已经返回完整的网盘文件 JSON。
    // 这类数据无需再次调用 playerContent；直接交给主服务执行登录校验、转存和直链解析，
    // 也避免第三方 JAR 登录控制器异常时阻断本来已经足够完整的播放信息。
    const directCloudDrivePlay = await this.cloudDriveResolver?.resolve(input.playUrl);
    if (directCloudDrivePlay) {
      return directCloudDrivePlay;
    }
    const isDirectMedia = isDirectHttpMediaUrl(input.playUrl);
    let resolved: ResolvedPlay;

    if (definition.kind === "http" && definition.siteType !== 4) {
      // TVBox 的 type=0/1/2 是 CMS：详情中的剧集值就是直链或待解析页面，不存在 ac=play 协议。
      // 非直链保留 parse=1，后续继续匹配站点 playUrl 或全局 JSON 解析器；源请求头随目标一起传给播放层。
      resolved = {
        ...(definition.headers ? { headers: definition.headers } : {}),
        parse: isDirectMedia ? 0 : 1,
        url: input.playUrl
      };
    } else if (!isDrpy && isDirectMedia) {
      // T4 与 Android Spider 详情中已经给出的媒体直链可以直接播放；DRPY 仍需执行 play 钩子补充请求头。
      resolved = {
        ...(definition.kind === "http" && definition.headers ? { headers: definition.headers } : {}),
        parse: 0,
        url: input.playUrl
      };
    } else {
      // Android Spider 的第三个参数必须使用订阅根配置中的 flags；部分 JAR 会据此选择站点解析策略。
      const vipFlags = isAndroidSpider ? parseTvBoxVipFlags(await this.fetchSubscription()) : [];
      const response = isAndroidSpider
        ? await this.executeAndroidSpider(input.sourceId, "play", [input.playFrom ?? "", input.playUrl, vipFlags])
        : isDrpy
          ? await this.executeDrpy(input.sourceId, "play", [input.playFrom ?? "", input.playUrl, []])
          : await this.fetchSourceJson(
              input.sourceId,
              {
                ac: "play",
                play: input.playUrl,
                flag: input.playFrom
              },
              undefined,
              undefined,
              "play"
            );
      // Android 网盘 Spider 返回的是分享文件 JSON，不是普通播放响应。先交给主服务完成
      // “账号转存 → 任务完成 → 取直链”，未命中网盘协议时再按标准 TVBox 响应解析。
      resolved = (await this.cloudDriveResolver?.resolve(response)) ?? parseTvBox2PlayResponse(response);
    }
    if (resolved.parse !== 0 && isHttpUrl(resolved.url)) {
      const config = await this.fetchSubscription();
      const site = (Array.isArray(config.sites) ? config.sites : []).find(
        (item): item is TvBox2Site => isTvBox2Site(item) && stringValue(item.key) === input.sourceId
      );
      if (!resolved.click && stringValue(site?.click)) {
        resolved = { ...resolved, click: stringValue(site?.click) };
      }
      const parser = this.selectJsonParser(config, input.sourceId, resolved, input.playFrom);
      if (parser) {
        resolved = await this.executeJsonParser(parser, resolved.url);
      }
    }
    if (!isAndroidSpider || !this.androidSpiderExecutor) return resolved;
    return normalizeAndroidSpiderProxyPlay(resolved, this.androidSpiderExecutor, createAndroidSpiderSourceKey(this.buildSubscriptionUrl(), input.sourceId));
  }
}
