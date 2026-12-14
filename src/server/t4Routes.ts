import type { FastifyReply, FastifyRequest } from "fastify";
import type { MediaDetail, MediaPage, ResolvedPlay, Source } from "../shared/media";
import { isSearchableMediaSource } from "../shared/media";
import type { AdapterRequestContext, T4RouteOptions } from "./routeContracts";
import { resolveSourcePlayWithFallback } from "./indirectPlayResolver";
import { buildRemoteAccessBaseUrl } from "./remoteAccess";
import { readString } from "./routeReaders";
import type { SourceAdapter } from "./sourceAdapterRegistry";
import {
  aggregateSourcesForT4,
  buildSourceDisplayNames,
  buildStreamProxyUrl,
  buildT4Subscription,
  decodeAggregatePlayUrl,
  decodeT4CompositeId,
  decodeT4SiteKey,
  encodeAggregatePlayUrl,
  encodeT4CompositeId,
  mediaCategoriesToT4Classes,
  mediaDetailToT4Vod,
  mediaPageToT4List,
  normalizeT4MediaUrl,
  playRequiresStreamProxy,
  T4_MAIN_SITE_KEY,
  wrapT4VodPlayUrls,
  type T4HomeResponse,
  type T4ListResponse,
  type T4PlayResponse,
  type T4Vod
} from "./t4Adapter";

/**
 * T4（TVBox type=4）协议端点。LG-TVbox 的全部请求打到同一个 GET /t4/:siteKey，
 * 靠 query 区分五类操作；必须支持裸 GET、不校验 User-Agent（LG 的 Http.get 不带 UA）。
 * 播放解析一律返回 parse:0——嗅探必须在服务端完成，LG 的 sniffPage 只认苹果CMS player_aaaa={}。
 */

/**
 * LG-TVbox 的 Http.get 默认超时 15000ms（app/js/http.js DEFAULT_TIMEOUT），
 * 服务端任何超过 ~12 秒的响应在电视上都会直接表现为“接口超时”，
 * 所以此处的时间预算以“必须小于 15 秒”为硬约束，而不是以“链路能跑完”为目标。
 */
const T4_CLIENT_TIMEOUT_BUDGET_MS = 12_000;
/** Spider 调用统一 10 秒超时，防止个别慢站拖死事件循环。 */
const T4_SPIDER_TIMEOUT_MS = 10_000;
/** 播放解析包含 HTML 探测与 yt-dlp 兜底；仍须留出余量，超时由客户端换线路。 */
const T4_PLAY_TIMEOUT_MS = T4_CLIENT_TIMEOUT_BUDGET_MS;
/** 首页/分类列表内存缓存 TTL；播放地址严禁缓存（动态 Token/时间戳）。 */
const T4_LIST_CACHE_TTL_MS = 15 * 60 * 1000;
const T4_LIST_CACHE_MAX_ENTRIES = 256;
/** 聚合站点单页最多并入的源数量与并发，避免一次首页请求打爆所有 Spider。 */
const T4_AGGREGATE_HOME_SOURCE_LIMIT = 6;
/**
 * 搜索不再截断源数量：截断会让排在后面的源永远搜不到，是「搜 100+ 源却 0 结果」的根因之一。
 * 与原生 /api/search 对齐，搜索全部可搜索源，只靠并发与单源超时控制压力。
 */
const T4_AGGREGATE_CONCURRENCY = 10;
/**
 * 搜索单源超时 15 秒：与原生 /api/search 的 AGGREGATE_SEARCH_SOURCE_TIMEOUT_MS 对齐。
 * 单站搜索（LG 逐站点请求走这条）此前只有 10 秒，慢网下大量源直接超时判空，是 0 结果的直接原因。
 */
const T4_SEARCH_SOURCE_TIMEOUT_MS = 15_000;
/** 聚合首页单项超时与总预算：超预算先返回已完成部分，绝不让 LG 硬超时。 */
const T4_AGGREGATE_HOME_ITEM_TIMEOUT_MS = 3_500;
const T4_AGGREGATE_HOME_BUDGET_MS = 8_500;
const T4_AGGREGATE_HOME_CONCURRENCY = 4;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

function createTtlCache(ttlMs: number, maxEntries: number) {
  const entries = new Map<string, CacheEntry<unknown>>();
  return {
    async get<T>(key: string, load: () => Promise<T>): Promise<T> {
      const cached = entries.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value as T;
      }
      const value = await load();
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value as string | undefined;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
      entries.set(key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    }
  };
}

function withTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(message)), timeoutMs);
  timer.unref?.();
  return operation(controller.signal).finally(() => clearTimeout(timer));
}

/**
 * 总预算到点即返回，但不取消在途任务：用于必须满足客户端硬超时的聚合场景，
 * 先交付已完成的部分，剩下的继续在后台跑（下次缓存刷新时自然补齐）。
 */
function withDeadline(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([
    operation.then(
      () => undefined,
      () => undefined
    ),
    deadline
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const run = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

function readPage(value: unknown): number {
  const parsed = Number.parseInt(readString(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** extend=site.ext 原样透传：对象形式的 ext 若声明 filters，则并入内部筛选参数。 */
function readExtendFilters(extend: string): Record<string, string> {
  if (!extend) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(extend);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const filters = (parsed as { filters?: unknown }).filters;
      if (filters && typeof filters === "object" && !Array.isArray(filters)) {
        return Object.fromEntries(
          Object.entries(filters as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string")
        );
      }
    }
  } catch {
    // ext 通常是 URL 或任意字符串；非 JSON 时不做筛选注入，仅保持透传语义。
  }
  return {};
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

interface ResolvedT4Site {
  context: AdapterRequestContext;
  sourceId: string;
}

interface AggregateSourceEntry {
  context: AdapterRequestContext;
  source: Source;
  /** 该源在所属订阅源列表里的原始序号（1 起），用于重名标签。 */
  order: number;
  /** 跨订阅重名消歧后的展示名；未重名时等于 source.name。 */
  displayName: string;
  /** 重名标签（如 `单3`）；未重名时为空。 */
  tag?: string;
}

export function registerT4Routes(options: T4RouteOptions): void {
  const { app, adapterContextForRequest, adapterContextsForSourceCatalog, indirectPlayResolver } = options;
  const listCache = createTtlCache(T4_LIST_CACHE_TTL_MS, T4_LIST_CACHE_MAX_ENTRIES);

  const baseUrlForRequest = (request: FastifyRequest): string =>
    buildRemoteAccessBaseUrl({ fallbackHost: options.remoteHost, fallbackPort: options.port, headers: request.headers });

  const resolveSite = async (request: FastifyRequest, reply: FastifyReply, siteKey: string): Promise<ResolvedT4Site | undefined> => {
    const { sourceId, subscriptionId } = decodeT4SiteKey(siteKey);
    const context = await adapterContextForRequest(request, reply, subscriptionId);
    if (!context) {
      reply.code(404).send({ code: -1, msg: "订阅不存在或不可用", list: [] });
      return undefined;
    }
    return { context, sourceId };
  };

  const aggregateSources = async (request: FastifyRequest, reply: FastifyReply, searchableOnly: boolean): Promise<AggregateSourceEntry[]> => {
    const contexts = await adapterContextsForSourceCatalog(request, reply);
    const groups = await mapWithConcurrency(contexts, T4_AGGREGATE_CONCURRENCY, async (context) => {
      try {
        const sources = await withTimeout((signal) => context.adapter.listSources(signal), T4_SPIDER_TIMEOUT_MS, "源列表加载超时");
        // 序号取该源在订阅源列表里的原始位置（过滤前），与后台看到的列表顺序一致。
        const orderById = new Map(sources.map((source, index) => [source.id, index + 1] as const));
        const usable = searchableOnly ? sources.filter(isSearchableMediaSource) : aggregateSourcesForT4(sources);
        return usable.map((source) => ({ context, source, order: orderById.get(source.id) ?? 0 }));
      } catch {
        return [];
      }
    });
    const entries = groups.flat();
    // 跨订阅重名消歧：同名源出现多次才追加标签，标签在全部订阅拍平后统一计算。
    const displayNames = buildSourceDisplayNames(
      entries.map((entry) => ({
        id: entry.source.id,
        name: entry.source.name,
        subscriptionId: entry.context.subscriptionId,
        kind: entry.context.kind,
        parentId: entry.context.parentId,
        order: entry.order
      }))
    );
    return entries.map((entry, index) => ({ ...entry, displayName: displayNames[index].displayName, tag: displayNames[index].tag }));
  };

  const listPage = async (adapter: SourceAdapter, sourceId: string, categoryId: string, page: number, filters: Record<string, string>): Promise<MediaPage> =>
    withTimeout(
      async (signal) =>
        adapter.listMediaPage
          ? adapter.listMediaPage({ sourceId, categoryId, page, filters }, signal)
          : { items: await adapter.listMedia({ sourceId, categoryId, page, filters }, signal), page },
      T4_SPIDER_TIMEOUT_MS,
      "分类列表加载超时"
    );

  /**
   * quick=true 与原生 /api/search 完全一致：很多源（苹果CMS/drpy）只有在 quick=1 时才返回搜索结果，
   * quick=0 要么返回空、要么返回无关推荐，是「搜 100+ 源却 0 结果」的核心根因。
   * 超时同样放宽到 15 秒，给慢源足够时间，避免慢网下被 10 秒硬掐断。
   */
  const searchPage = async (adapter: SourceAdapter, sourceId: string, keyword: string, page: number, timeoutMs = T4_SEARCH_SOURCE_TIMEOUT_MS): Promise<MediaPage> =>
    withTimeout(
      async (signal) =>
        adapter.searchMediaPage
          ? adapter.searchMediaPage({ sourceId, keyword, page, quick: true, signal })
          : { items: await adapter.searchMedia({ sourceId, keyword, page, quick: true, signal }), page },
      timeoutMs,
      "搜索超时"
    );

  const findAggregateEntry = async (
    request: FastifyRequest,
    reply: FastifyReply,
    subscriptionId: string,
    sourceId: string
  ): Promise<AggregateSourceEntry | undefined> => {
    const entries = await aggregateSources(request, reply, false);
    return (
      entries.find((entry) => entry.context.subscriptionId === subscriptionId && entry.source.id === sourceId) ??
      entries.find((entry) => entry.source.id === sourceId)
    );
  };

  const aggregateVod = (entry: AggregateSourceEntry, vod: T4Vod): T4Vod => ({
    ...vod,
    vod_id: encodeT4CompositeId(entry.context.subscriptionId, entry.source.id, vod.vod_id),
    type_name: entry.displayName
  });

  const aggregateDetailVod = (entry: AggregateSourceEntry, detail: MediaDetail, compositeVodId: string): T4Vod =>
    wrapT4VodPlayUrls({ ...mediaDetailToT4Vod(detail), vod_id: compositeVodId }, (playUrl) =>
      encodeAggregatePlayUrl(entry.context.subscriptionId, entry.source.id, playUrl)
    );

  const buildPlayResponse = (resolved: ResolvedPlay, baseUrl: string): T4PlayResponse => {
    const url = normalizeT4MediaUrl(resolved.url);
    if (!url) {
      // p2p:/thunder: 等非 HTTP 结果对 webOS 无意义，明确报错让客户端提示换线路。
      throw new Error("解析结果不是可播放的 HTTP 地址");
    }
    const headers = resolved.headers ?? {};
    if (playRequiresStreamProxy(resolved)) {
      // webOS <video> 无法注入 Referer/Cookie，必须经 /stream 反代补头。
      return { parse: 0, url: buildStreamProxyUrl(baseUrl, url, headers), header: headers };
    }
    // 直链（含 LG 白名单后缀与无扩展名地址）让电视直连源站，数据不过 BaoTvBox。
    return { parse: 0, url, header: headers };
  };

  // ---------- 对外订阅 ----------
  // /t4：文档口径，只暴露一个聚合 T4 站；/t4/sites：额外附带每个内部源的独立 T4 站。
  const sendSubscription = async (request: FastifyRequest, reply: FastifyReply, includePerSourceSites: boolean) => {
    const entries = await aggregateSources(request, reply, false);
    // 独立站必须携带订阅 ID：否则不同订阅里的同名源会生成完全相同的 key/api，客户端去重后只剩一个。
    return buildT4Subscription(
      baseUrlForRequest(request),
      entries.map((entry) => ({
        id: entry.source.id,
        name: entry.source.name,
        subscriptionId: entry.context.subscriptionId,
        displayName: entry.displayName
      })),
      includePerSourceSites
    );
  };
  app.get("/t4", async (request, reply) => sendSubscription(request, reply, false));
  app.get("/t4/sites", async (request, reply) => sendSubscription(request, reply, true));
  app.get("/t4/subscription", async (request, reply) => sendSubscription(request, reply, false));

  // WebSocket 加速链路的订阅入口：返回与 /t4/sites 相同的站点，但顶层带 socket 标记。
  // api 仍是 HTTP 地址作为回退；仅识别该标记的客户端（新版 LG-TVbox）才改用 WS 订阅。
  app.get("/t4/sites-socket", async (request, reply) => {
    const subscription = await sendSubscription(request, reply, true);
    const wsUrl = new URL("/socket", baseUrlForRequest(request));
    // new URL 会继承 http/https，WebSocket 必须显式换成 ws/wss，否则客户端连不上。
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    return { ...subscription, socket: { url: wsUrl.toString(), protocol: 1 } };
  });

  app.get<{ Params: { siteKey: string }; Querystring: Record<string, unknown> }>("/t4/:siteKey", async (request, reply) => {
    const query = request.query;
    const siteKey = readString(request.params.siteKey);
    const extend = readString(query.extend);
    const isAggregate = siteKey === T4_MAIN_SITE_KEY;

    reply.header("cache-control", "no-store");

    try {
      // 1) 首页：分类 + 推荐（filter=true，无 ac 参数）
      if (readString(query.filter) === "true") {
        if (isAggregate) {
          return await listCache.get<T4HomeResponse>(`home:${siteKey}`, async () => {
            const entries = (await aggregateSources(request, reply, false)).slice(0, T4_AGGREGATE_HOME_SOURCE_LIMIT);
            const home: T4HomeResponse = { class: [], list: [], page: 1, pagecount: 1 };
            // 先完成后先入池：预算到点时 async 任务仍在跑，但数组里已有可用的部分结果。
            const groups: Array<{ entry: AggregateSourceEntry; categories: Awaited<ReturnType<SourceAdapter["listCategories"]>>; recommend?: MediaPage }> = [];
            const loadGroups = mapWithConcurrency(entries, T4_AGGREGATE_HOME_CONCURRENCY, async (entry) => {
              try {
                const categories = await withTimeout(
                  (signal) => entry.context.adapter.listCategories(entry.source.id, signal),
                  T4_AGGREGATE_HOME_ITEM_TIMEOUT_MS,
                  "分类加载超时"
                );
                const first = categories.find((category) => category.id && category.name && !category.folder);
                const recommend = first ? await listPage(entry.context.adapter, entry.source.id, first.id, 1, {}).catch(() => undefined) : undefined;
                groups.push({ categories, entry, recommend });
              } catch {
                groups.push({ categories: [], entry, recommend: undefined });
              }
            });
            // LG 侧 15 秒硬超时：总预算到点就先出图，慢源下次缓存刷新再补齐。
            await withDeadline(loadGroups, T4_AGGREGATE_HOME_BUDGET_MS);
            for (const group of groups) {
              for (const category of mediaCategoriesToT4Classes(group.categories)) {
                home.class.push({
                  ...category,
                  type_id: encodeT4CompositeId(group.entry.context.subscriptionId, group.entry.source.id, category.type_id),
                  // 重名标签放在整串末尾，保持 `源名·分类名 单3` 的读法。
                  type_name: `${group.entry.source.name}·${category.type_name}${group.entry.tag ? ` ${group.entry.tag}` : ""}`
                });
              }
              if (group.recommend) {
                for (const vod of mediaPageToT4List(group.recommend, 1).list.slice(0, 6)) {
                  home.list.push(aggregateVod(group.entry, vod));
                }
              }
            }
            return home;
          });
        }
        const site = await resolveSite(request, reply, siteKey);
        if (!site) return reply;
        return await listCache.get<T4HomeResponse>(`home:${site.context.cacheScope}:${site.sourceId}`, async () => {
          const categories = await withTimeout((signal) => site.context.adapter.listCategories(site.sourceId, signal), T4_SPIDER_TIMEOUT_MS, "分类加载超时");
          const home: T4HomeResponse = { class: mediaCategoriesToT4Classes(categories), list: [], page: 1, pagecount: 1 };
          const first = categories.find((category) => category.id && category.name && !category.folder);
          if (first) {
            // 推荐位取第一个分类的第一页；失败不影响分类返回。
            const recommend = await listPage(site.context.adapter, site.sourceId, first.id, 1, {}).catch(() => undefined);
            if (recommend) {
              home.list = mediaPageToT4List(recommend, 1).list;
            }
          }
          return home;
        });
      }

      // 2) 搜索（wd，无 ac 参数）；搜索地址带动态结果，不做缓存。
      const keyword = readString(query.wd);
      if (keyword) {
        const page = readPage(query.pg);
        if (isAggregate) {
          // 搜索全部可搜索源（不再截断到前 24 个），单源超时各自独立，慢源失败不影响其余结果。
          const entries = await aggregateSources(request, reply, true);
          const groups = await mapWithConcurrency(entries, T4_AGGREGATE_CONCURRENCY, async (entry) => {
            try {
              return { entry, result: await searchPage(entry.context.adapter, entry.source.id, keyword, page, T4_SEARCH_SOURCE_TIMEOUT_MS) };
            } catch {
              return { entry, result: undefined };
            }
          });
          const response: T4ListResponse = { page, pagecount: page, list: [] };
          for (const group of groups) {
            if (!group.result) continue;
            const converted = mediaPageToT4List(group.result, page);
            response.pagecount = Math.max(response.pagecount, converted.pagecount);
            for (const vod of converted.list) {
              response.list.push(aggregateVod(group.entry, vod));
            }
          }
          return response;
        }
        const site = await resolveSite(request, reply, siteKey);
        if (!site) return reply;
        const result = await searchPage(site.context.adapter, site.sourceId, keyword, page);
        return mediaPageToT4List(result, page);
      }

      // 3) 详情（ac=detail&ids=，ids 优先于 t）
      const ids = readString(query.ids);
      if (ids) {
        const firstId = ids.split(",")[0].trim();
        if (isAggregate) {
          const decoded = decodeT4CompositeId(firstId);
          if (!decoded) {
            return reply.send({ list: [] });
          }
          const entry = await findAggregateEntry(request, reply, decoded.subscriptionId, decoded.sourceId);
          if (!entry) {
            return reply.send({ list: [] });
          }
          const detail = await withTimeout(() => entry.context.adapter.getMediaDetail(entry.source.id, decoded.payload), T4_SPIDER_TIMEOUT_MS, "详情加载超时");
          return reply.send({ list: detail ? [aggregateDetailVod(entry, detail, firstId)] : [] });
        }
        const site = await resolveSite(request, reply, siteKey);
        if (!site) return reply;
        const detail = await withTimeout(() => site.context.adapter.getMediaDetail(site.sourceId, firstId), T4_SPIDER_TIMEOUT_MS, "详情加载超时");
        return reply.send({ list: detail ? [mediaDetailToT4Vod(detail)] : [] });
      }

      // 4) 分类列表（ac=detail&t=&pg=；兼容 ac=videolist/ac=list）
      const ac = readString(query.ac);
      const categoryId = readString(query.t);
      if ((ac === "detail" || ac === "videolist" || ac === "list") && categoryId) {
        const page = readPage(query.pg);
        const filters = readExtendFilters(extend);
        if (isAggregate) {
          const decoded = decodeT4CompositeId(categoryId);
          if (!decoded) {
            return reply.send({ page, pagecount: page, list: [] });
          }
          const entry = await findAggregateEntry(request, reply, decoded.subscriptionId, decoded.sourceId);
          if (!entry) {
            return reply.send({ page, pagecount: page, list: [] });
          }
          const result = await listCache.get<MediaPage>(`cat:${entry.context.cacheScope}:${entry.source.id}:${decoded.payload}:${page}:${extend}`, () =>
            listPage(entry.context.adapter, entry.source.id, decoded.payload, page, filters)
          );
          const converted = mediaPageToT4List(result, page);
          converted.list = converted.list.map((vod) => aggregateVod(entry, vod));
          return converted;
        }
        const site = await resolveSite(request, reply, siteKey);
        if (!site) return reply;
        const result = await listCache.get<MediaPage>(`cat:${site.context.cacheScope}:${site.sourceId}:${categoryId}:${page}:${extend}`, () =>
          listPage(site.context.adapter, site.sourceId, categoryId, page, filters)
        );
        return mediaPageToT4List(result, page);
      }

      // 5) 播放地址（flag+play）。严禁缓存：播放地址多带动态 Token/时间戳。
      const play = readString(query.play);
      if (play) {
        const flag = readString(query.flag);
        let adapter: SourceAdapter;
        let sourceId: string;
        let playUrl = play;
        if (isAggregate) {
          // LG 播放请求只带 flag+play；聚合详情已把源定位编码进剧集地址。
          const decoded = decodeAggregatePlayUrl(play);
          if (!decoded) {
            reply.code(400);
            return { code: -1, msg: "聚合站点播放地址缺少源标记", parse: 0, url: "" };
          }
          const entry = await findAggregateEntry(request, reply, decoded.subscriptionId, decoded.sourceId);
          if (!entry) {
            reply.code(404);
            return { code: -1, msg: "播放源不存在", parse: 0, url: "" };
          }
          adapter = entry.context.adapter;
          sourceId = entry.source.id;
          playUrl = decoded.payload;
        } else {
          const site = await resolveSite(request, reply, siteKey);
          if (!site) return reply;
          adapter = site.context.adapter;
          sourceId = site.sourceId;
        }
        const resolved = await withTimeout(
          () => resolveSourcePlayWithFallback(adapter, { sourceId, playUrl, playFrom: flag }, indirectPlayResolver),
          T4_PLAY_TIMEOUT_MS,
          "播放解析超时"
        );
        return reply.send(buildPlayResponse(resolved, baseUrlForRequest(request)));
      }

      // T4 客户端只认 JSON；未知请求返回空列表而不是错误页，避免订阅拉取被中断。
      return reply.send({ code: 0, msg: "unsupported", list: [] });
    } catch (error: unknown) {
      request.log.warn({ err: error, siteKey }, "T4 request failed");
      reply.code(200);
      // T4 协议没有统一错误结构；返回空列表让客户端展示“没有更多”，而不是把错误页当 JSON 解析失败。
      return { code: -1, msg: errorMessage(error, "解析失败"), list: [], page: 1, pagecount: 1 };
    }
  });
}
