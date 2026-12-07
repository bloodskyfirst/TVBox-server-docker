import type { MediaCategory, MediaDetail, MediaItem, MediaPage, ResolvedPlay, Source } from "../shared/media";
import { isBrowsableMediaSource } from "../shared/media";
import type { MediaFilter } from "../shared/media";
import type { SubscriptionKind } from "../shared/settings";

/**
 * T4（TVBox type=4）协议适配层：只做“内部数据结构 → MacCMS 风格 JSON”的协议翻译，
 * 不触碰任何 Spider 解析逻辑。字段口径以 LG-TVbox（otter2002/LG-TVbox）app/js/source.js 为准：
 * - 列表条目必须有非空 vod_id，否则客户端直接过滤；
 * - 线路用 $$$ 分隔、剧集用 # 分隔、剧集名与地址用第一个 $ 分隔；
 * - 分页只读取 page/pagecount；首页分类读取 class[].type_id/type_name；
 * - 播放请求只携带 flag+play，不带 vod_id，聚合站点必须把源信息编码进剧集地址。
 */

/** LG-TVbox source.js DIRECT_RE 的等价实现：客户端只认这些媒体后缀。 */
const LG_DIRECT_MEDIA_PATTERN = /\.(m3u8|mp4|m4v|flv|mkv|mov|webm|ts|mpd)(\?|#|$)|\/m3u8(\?|\/|$)/i;

/** webOS <video> 无法注入请求头，只有这些头会决定源站是否放行，需要走 /stream 反代补头。 */
const HEADER_GATED_NAMES = new Set(["referer", "cookie", "origin"]);

/** 反代上游允许携带的请求头，与既有播放代理白名单保持一致。 */
const STREAM_HEADER_ALLOWLIST = new Set(["accept", "cookie", "origin", "referer", "user-agent"]);

export interface T4Category {
  type_id: string;
  type_name: string;
  filters?: MediaFilter[];
}

export interface T4Vod {
  vod_id: string;
  vod_name: string;
  type_id?: string;
  type_name?: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_year?: string;
  vod_area?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_content?: string;
  vod_play_from?: string;
  vod_play_url?: string;
}

export interface T4ListResponse {
  page: number;
  pagecount: number;
  total?: number;
  list: T4Vod[];
}

export interface T4HomeResponse extends T4ListResponse {
  class: T4Category[];
}

export interface T4PlayResponse {
  parse: 0;
  url: string;
  header: Record<string, string>;
}

/** siteKey 形如 `<sourceId>@<subscriptionId>`；不带 @ 时走默认订阅。 */
export function decodeT4SiteKey(siteKey: string): { sourceId: string; subscriptionId?: string } {
  const separatorIndex = siteKey.lastIndexOf("@");
  if (separatorIndex <= 0 || separatorIndex === siteKey.length - 1) {
    return { sourceId: siteKey };
  }
  return { sourceId: siteKey.slice(0, separatorIndex), subscriptionId: siteKey.slice(separatorIndex + 1) };
}

export function encodeT4SiteKey(sourceId: string, subscriptionId?: string): string {
  return subscriptionId ? `${sourceId}@${subscriptionId}` : sourceId;
}

export function isLgDirectMediaUrl(url: string): boolean {
  return LG_DIRECT_MEDIA_PATTERN.test(url);
}

/** 只保留 http/https 直链；p2p:、thunder:、magnet: 等非 HTTP 协议一律丢弃。 */
export function normalizeT4MediaUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** 电视端确定无法播放的剧集协议：只有这些才从播放串里剔除。 */
const T4_UNPLAYABLE_EPISODE_PROTOCOLS = new Set(["p2p:", "thunder:", "magnet:", "ed2k:", "ftp:", "sftp:", "file:", "data:"]);

/**
 * 剧集列表的保留规则。与 normalizeT4MediaUrl 不同，这里不要求 HTTP：
 * 第三方 JAR 常用 `hg1dm:`、`pgc@...` 这类只有它自己才能解析的令牌，
 * 无差别丢弃会让整个详情页变成空列表，因此除确定无解的协议外一律原样交给客户端。
 */
export function normalizeT4EpisodeValue(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  const protocol = scheme ? `${scheme[1].toLowerCase()}:` : undefined;
  if (protocol === "http:" || protocol === "https:") {
    return trimmed;
  }
  if (protocol && T4_UNPLAYABLE_EPISODE_PROTOCOLS.has(protocol)) {
    return undefined;
  }
  // 播放串以 $ 分隔集名与地址、以 # 分集，令牌里出现这两个字符或空白会把整条线路拆坏。
  return /[#$]/.test(trimmed) || /\s/.test(trimmed) ? undefined : trimmed;
}

/** 播放结果是否需要走 /stream 反代：源站要求 Referer/Cookie/Origin 时 webOS 无法直连。 */
export function playRequiresStreamProxy(play: Pick<ResolvedPlay, "headers">): boolean {
  return Object.entries(play.headers ?? {}).some(([name, value]) => HEADER_GATED_NAMES.has(name.toLowerCase()) && Boolean(value.trim()));
}

export function buildStreamProxyUrl(baseUrl: string, targetUrl: string, headers?: Record<string, string>): string {
  const url = new URL("/stream", baseUrl);
  url.searchParams.set("u", targetUrl);
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!value.trim() || !STREAM_HEADER_ALLOWLIST.has(name.toLowerCase())) {
      continue;
    }
    url.searchParams.set(`h[${name.toLowerCase()}]`, value);
  }
  return url.toString();
}

/** 从 /stream 查询参数还原上游请求头；键名形如 h[referer]，值只接受字符串。 */
export function readStreamProxyHeaders(query: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    const match = /^h\[([a-z-]+)\]$/i.exec(key);
    if (!match || typeof value !== "string" || !value.trim()) {
      continue;
    }
    const name = match[1].toLowerCase();
    if (STREAM_HEADER_ALLOWLIST.has(name)) {
      headers[name] = value;
    }
  }
  return headers;
}

/** LG 客户端会剥掉图片地址上的 @Referer= 等后缀，这里提前剥离，避免脏字符进入 URL。 */
function stripCoverHeaderSuffix(value: string): string {
  return value.replace(/@(Referer|User-Agent|Headers|Cookie)=.*$/i, "");
}

function sanitizeVodText(value: string): string {
  // $$$/#/$ 是播放串分隔符，出现在剧集名或线路名里会破坏客户端拆分。
  return value
    .replace(/\$\$\$/g, "／")
    .replace(/[$#]/g, " ")
    .trim();
}

export function mediaItemToT4Vod(item: MediaItem): T4Vod {
  const vod: T4Vod = {
    vod_id: item.id,
    vod_name: item.title
  };
  const coverUrl = item.coverUrl ? stripCoverHeaderSuffix(item.coverUrl) : "";
  if (coverUrl) vod.vod_pic = coverUrl;
  if (item.subtitle) vod.vod_remarks = item.subtitle;
  if (item.year) vod.vod_year = item.year;
  if (item.tags.length > 0) vod.type_name = item.tags.join("/");
  if (item.description) vod.vod_content = item.description;
  return vod;
}

export function mediaDetailToT4Vod(detail: MediaDetail): T4Vod {
  const vod = mediaItemToT4Vod(detail);
  if (detail.actor) vod.vod_actor = detail.actor;
  if (detail.director) vod.vod_director = detail.director;
  if (detail.area) vod.vod_area = detail.area;

  const lineNames: string[] = [];
  const lineEpisodes: string[][] = [];
  const lineIndexByName = new Map<string, number>();
  for (const episode of detail.episodes) {
    const playUrl = normalizeT4EpisodeValue(episode.playUrl);
    // 只剔除 p2p:/thunder:/magnet: 这类电视端无解的地址；自定义令牌必须保留，否则详情页会空。
    if (!playUrl) {
      continue;
    }
    const lineName = sanitizeVodText(episode.playFrom || "") || `线路${lineNames.length + 1}`;
    let lineIndex = lineIndexByName.get(lineName);
    if (lineIndex === undefined) {
      lineIndex = lineNames.length;
      lineIndexByName.set(lineName, lineIndex);
      lineNames.push(lineName);
      lineEpisodes.push([]);
    }
    const episodeName = sanitizeVodText(episode.title) || `第${lineEpisodes[lineIndex].length + 1}集`;
    lineEpisodes[lineIndex].push(`${episodeName}$${playUrl}`);
  }
  const playableLineIndexes = lineNames.map((_name, index) => index).filter((index) => lineEpisodes[index].length > 0);
  if (playableLineIndexes.length > 0) {
    vod.vod_play_from = playableLineIndexes.map((index) => lineNames[index]).join("$$$");
    vod.vod_play_url = playableLineIndexes.map((index) => lineEpisodes[index].join("#")).join("$$$");
  }
  return vod;
}

export function mediaCategoriesToT4Classes(categories: MediaCategory[]): T4Category[] {
  return categories
    .filter((category) => category.id && category.name)
    .map((category) => ({
      type_id: category.id,
      type_name: category.name,
      ...(category.filters && category.filters.length > 0 ? { filters: category.filters } : {})
    }));
}

export function mediaPageToT4List(page: MediaPage, requestedPage: number): T4ListResponse {
  const list = page.items.filter((item) => item.kind !== "folder" && !item.action).map(mediaItemToT4Vod);
  // LG 只读 page/pagecount；上游未给总页数时按“本页非空=还有下一页”推导，空页即终止。
  const pagecount = page.pageCount && page.pageCount > 0 ? page.pageCount : list.length > 0 ? requestedPage + 1 : requestedPage;
  return {
    page: page.page > 0 ? page.page : requestedPage,
    pagecount: Math.max(pagecount, requestedPage),
    ...(page.total !== undefined ? { total: page.total } : {}),
    list
  };
}

/** 对外订阅里“main”聚合站点的固定 key；LG 客户端仅放行 type=4 站点。 */
export const T4_MAIN_SITE_KEY = "main";

export interface T4SubscriptionSite {
  key: string;
  name: string;
  type: 4;
  api: string;
  searchable: 1;
  quickSearch: 1;
  filterable: 1;
  ext: string;
}

/** /t4/sites 里每个独立站需要的源身份：订阅 ID 必须随 siteKey 一起下发，否则跨订阅撞 key。 */
export interface T4SubscriptionSource {
  id: string;
  name: string;
  subscriptionId: string;
  /** 重名消歧后的展示名；缺省时回退到源名。 */
  displayName?: string;
}

export function buildT4Subscription(baseUrl: string, sources: T4SubscriptionSource[], includePerSourceSites: boolean): { sites: T4SubscriptionSite[] } {
  const sites: T4SubscriptionSite[] = [
    {
      key: T4_MAIN_SITE_KEY,
      name: "server聚合",
      type: 4,
      api: new URL(`/t4/${T4_MAIN_SITE_KEY}`, baseUrl).toString(),
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      ext: ""
    }
  ];
  if (includePerSourceSites) {
    for (const source of sources) {
      // siteKey 必须带订阅 ID：不同订阅里的同名源（如 csp_XiaoYi）否则会生成完全相同的 key 与 api，
      // 客户端去重后只剩一个，且请求会回落到主订阅。
      const siteKey = encodeT4SiteKey(source.id, source.subscriptionId);
      sites.push({
        key: siteKey,
        name: source.displayName ?? source.name,
        type: 4,
        api: new URL(`/t4/${encodeURIComponent(siteKey)}`, baseUrl).toString(),
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: ""
      });
    }
  }
  return { sites };
}

/** 参与展示名计算的源身份；order 是该源在所属订阅源列表里的原始序号（1 起）。 */
export interface T4SourceDisplayEntry {
  id: string;
  name: string;
  subscriptionId: string;
  kind: SubscriptionKind;
  parentId?: string;
  order: number;
}

export interface T4SourceDisplayName {
  /** 展示名：跨订阅重名时为 `源名 单3` / `源名 多12`，未重名时与源名一致。 */
  displayName: string;
  /** 仅在重名时存在，供需要把标签放到整串末尾的场景（如 `源名·分类名 单3`）使用。 */
  tag?: string;
}

/**
 * 跨订阅重名消歧：只有同名源出现多次时才追加标签，标签首字区分单仓/多仓子仓，数字是该源在
 * 所属订阅源列表中的序号。直播源不会进入 /t4/sites，因此不设「直」标签。
 * 纯函数：只依赖入参，不读任何全局状态。
 */
export function buildSourceDisplayNames(entries: readonly T4SourceDisplayEntry[]): T4SourceDisplayName[] {
  const nameCounts = new Map<string, number>();
  for (const entry of entries) {
    nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
  }
  return entries.map((entry) => {
    if ((nameCounts.get(entry.name) ?? 0) <= 1) {
      return { displayName: entry.name };
    }
    const tag = `${entry.kind === "single" && entry.parentId ? "多" : "单"}${entry.order}`;
    return { displayName: `${entry.name} ${tag}`, tag };
  });
}

/**
 * 聚合站点的复合编号：`subscriptionId::sourceId::payload`。
 * LG 的播放请求只带 flag+play，分类/详情编号与剧集地址都必须自带源定位信息。
 * payload 内部允许再出现 ::（例如 URL），只按前两个分隔符拆分。
 */
export interface T4CompositeId {
  subscriptionId: string;
  sourceId: string;
  payload: string;
}

export function encodeT4CompositeId(subscriptionId: string, sourceId: string, payload: string): string {
  return `${subscriptionId}::${sourceId}::${payload}`;
}

export function decodeT4CompositeId(value: string): T4CompositeId | undefined {
  const first = value.indexOf("::");
  if (first <= 0) {
    return undefined;
  }
  const second = value.indexOf("::", first + 2);
  if (second <= first + 2 || second === value.length - 2) {
    return undefined;
  }
  return {
    subscriptionId: value.slice(0, first),
    sourceId: value.slice(first + 2, second),
    payload: value.slice(second + 2)
  };
}

/**
 * 聚合详情里的剧集地址前缀。LG 会把 play 参数原样回传，服务端据此还原真实源；
 * 客户端播放前会先调用 T4 播放接口，因此该标记不会进入 <video>。
 */
export const T4_AGGREGATE_PLAY_MARKER = "baotvbox:";

export function encodeAggregatePlayUrl(subscriptionId: string, sourceId: string, playUrl: string): string {
  return `${T4_AGGREGATE_PLAY_MARKER}${encodeT4CompositeId(subscriptionId, sourceId, playUrl)}`;
}

export function decodeAggregatePlayUrl(value: string): T4CompositeId | undefined {
  if (!value.startsWith(T4_AGGREGATE_PLAY_MARKER)) {
    return undefined;
  }
  return decodeT4CompositeId(value.slice(T4_AGGREGATE_PLAY_MARKER.length));
}

/** 把 vod 播放串里的每个剧集地址交给 wrap 处理（聚合站点用于附加源定位标记）。 */
export function wrapT4VodPlayUrls(vod: T4Vod, wrap: (playUrl: string) => string): T4Vod {
  if (!vod.vod_play_url) {
    return vod;
  }
  const lines = vod.vod_play_url.split("$$$").map((line) =>
    line
      .split("#")
      .map((episode) => {
        const separator = episode.indexOf("$");
        if (separator < 0) {
          return wrap(episode);
        }
        return `${episode.slice(0, separator)}$${wrap(episode.slice(separator + 1))}`;
      })
      .join("#")
  );
  return { ...vod, vod_play_url: lines.join("$$$") };
}

export function aggregateSourcesForT4(sources: Source[]): Source[] {
  return sources.filter(isBrowsableMediaSource);
}
