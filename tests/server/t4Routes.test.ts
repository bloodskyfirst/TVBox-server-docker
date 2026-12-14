import Fastify from "fastify";
import { createServer as createHttpServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { MediaDetail, MediaItem, ResolvedPlay, Source } from "../../src/shared/media";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";
import type { AdapterRequestContext } from "../../src/server/routeContracts";
import type { SourceAdapter } from "../../src/server/sourceAdapterRegistry";
import { registerT4Routes } from "../../src/server/t4Routes";
import { registerStreamRoutes } from "../../src/server/streamRoutes";
import {
  buildSourceDisplayNames,
  buildStreamProxyUrl,
  decodeAggregatePlayUrl,
  decodeT4CompositeId,
  decodeT4SiteKey,
  encodeAggregatePlayUrl,
  encodeT4CompositeId,
  isLgDirectMediaUrl,
  mediaDetailToT4Vod,
  mediaPageToT4List,
  normalizeT4EpisodeValue,
  normalizeT4MediaUrl,
  playRequiresStreamProxy,
  readStreamProxyHeaders
} from "../../src/server/t4Adapter";

function createSource(id: string, name: string): Source {
  return {
    id,
    name,
    type: "tvbox2",
    enabled: true,
    capabilities: { ...DEFAULT_SOURCE_CAPABILITIES, detail: true, play: true, search: true }
  };
}

function createItem(id: string, title: string, sourceId = "siteA"): MediaItem {
  return { id, sourceId, title, tags: ["电影"], subtitle: "HD", year: "2026", coverUrl: "https://img.example/a.jpg@Referer=https://img.example/" };
}

function createDetail(sourceId = "siteA"): MediaDetail {
  return {
    ...createItem("vod-1", "测试影片", sourceId),
    actor: "演员甲",
    director: "导演乙",
    area: "中国",
    description: "简介",
    episodes: [
      { id: "e1", mediaId: "vod-1", title: "第01集", playUrl: "https://play.example/1.m3u8", playFrom: "线路一" },
      { id: "e2", mediaId: "vod-1", title: "第02集", playUrl: "https://play.example/2.m3u8", playFrom: "线路一" },
      { id: "e3", mediaId: "vod-1", title: "第01集", playUrl: "https://other.example/1.mp4", playFrom: "线路二" },
      { id: "e4", mediaId: "vod-1", title: "磁力", playUrl: "magnet:?xt=urn:btih:abc", playFrom: "线路三" },
      { id: "e5", mediaId: "vod-1", title: "P2P", playUrl: "p2p://xxx", playFrom: "线路三" }
    ]
  };
}

interface MockAdapter extends SourceAdapter {
  listSources: ReturnType<typeof vi.fn>;
  listCategories: ReturnType<typeof vi.fn>;
  listMediaPage: ReturnType<typeof vi.fn>;
  searchMediaPage: ReturnType<typeof vi.fn>;
  getMediaDetail: ReturnType<typeof vi.fn>;
  resolvePlay: ReturnType<typeof vi.fn>;
}

function createMockAdapter(sourceId = "siteA"): MockAdapter {
  return {
    capabilities: { ...DEFAULT_SOURCE_CAPABILITIES, detail: true, play: true, search: true },
    listSources: vi.fn(async () => [createSource(sourceId, "测试源")]),
    listCategories: vi.fn(async () => [
      { id: "1", sourceId, name: "电影" },
      { id: "2", sourceId, name: "剧集" }
    ]),
    listMedia: vi.fn(async () => [createItem("vod-1", "测试影片", sourceId)]),
    listMediaPage: vi.fn(async (input: { page?: number }) => ({
      items: [createItem("vod-1", "测试影片", sourceId)],
      page: input.page ?? 1,
      pageCount: 3,
      total: 60
    })),
    searchMedia: vi.fn(async () => [createItem("vod-1", "测试影片", sourceId)]),
    searchMediaPage: vi.fn(async (input: { page?: number }) => ({
      items: [createItem("vod-1", "测试影片", sourceId)],
      page: input.page ?? 1,
      pageCount: 1
    })),
    getMediaDetail: vi.fn(async () => createDetail(sourceId)),
    resolvePlay: vi.fn(async (): Promise<ResolvedPlay> => ({ parse: 0, url: "https://media.example/index.m3u8" })),
    listLiveGroups: vi.fn(async () => []),
    listLiveChannels: vi.fn(async () => [])
  } as unknown as MockAdapter;
}

async function createT4App(adapter: MockAdapter, options: { aggregate?: boolean } = {}) {
  const app = Fastify({ logger: false });
  const context: AdapterRequestContext = { adapter, cacheScope: "sub-1:http://sub", kind: "single", subscriptionId: "sub-1" };
  const indirectPlayResolver = vi.fn(async () => ({ parse: 0 as const, url: "https://sniffed.example/video.mp4" }));
  registerT4Routes({
    app,
    adapterContextForRequest: async () => context,
    adapterContextsForSourceCatalog: async () => [context],
    indirectPlayResolver,
    port: 8088,
    remoteHost: "192.168.1.10"
  });
  await app.ready();
  return { app, context, indirectPlayResolver, ...(options.aggregate ? {} : {}) };
}

describe("t4Adapter 协议转换", () => {
  it("siteKey 编解码支持订阅后缀", () => {
    expect(decodeT4SiteKey("siteA")).toEqual({ sourceId: "siteA" });
    expect(decodeT4SiteKey("siteA@sub-2")).toEqual({ sourceId: "siteA", subscriptionId: "sub-2" });
  });

  it("复合编号可逆且 payload 允许包含 ::", () => {
    const encoded = encodeT4CompositeId("sub-1", "siteA", "https://x.example/a::b");
    expect(decodeT4CompositeId(encoded)).toEqual({ subscriptionId: "sub-1", sourceId: "siteA", payload: "https://x.example/a::b" });
    expect(decodeT4CompositeId("no-separator")).toBeUndefined();
  });

  it("聚合播放地址标记可逆", () => {
    const encoded = encodeAggregatePlayUrl("sub-1", "siteA", "https://play.example/1.m3u8");
    expect(encoded.startsWith("baotvbox:")).toBe(true);
    expect(decodeAggregatePlayUrl(encoded)).toEqual({ subscriptionId: "sub-1", sourceId: "siteA", payload: "https://play.example/1.m3u8" });
    expect(decodeAggregatePlayUrl("https://play.example/1.m3u8")).toBeUndefined();
  });

  it("URL 白名单与 LG DIRECT_RE 口径一致", () => {
    expect(isLgDirectMediaUrl("https://x/a.m3u8?token=1")).toBe(true);
    expect(isLgDirectMediaUrl("https://x/a.mp4#t=1")).toBe(true);
    expect(isLgDirectMediaUrl("https://x/m3u8/seg")).toBe(true);
    expect(isLgDirectMediaUrl("https://x/page.html")).toBe(false);
    expect(normalizeT4MediaUrl("p2p://abc")).toBeUndefined();
    expect(normalizeT4MediaUrl("thunder://abc")).toBeUndefined();
    expect(normalizeT4MediaUrl("magnet:?xt=1")).toBeUndefined();
    expect(normalizeT4MediaUrl("https://x/a.mp4")).toBe("https://x/a.mp4");
  });

  it("详情转换按线路 $$$、剧集 #、名址 $ 分隔并剔除非 HTTP 剧集", () => {
    const vod = mediaDetailToT4Vod(createDetail());
    expect(vod.vod_play_from).toBe("线路一$$$线路二");
    expect(vod.vod_play_url).toBe("第01集$https://play.example/1.m3u8#第02集$https://play.example/2.m3u8$$$第01集$https://other.example/1.mp4");
    expect(vod.vod_actor).toBe("演员甲");
    expect(vod.vod_pic).toBe("https://img.example/a.jpg");
  });

  it("剧集令牌（hg1dm:/pgc@）原样保留，只剔除电视端无解协议", () => {
    expect(normalizeT4EpisodeValue("hg1dm:eyJzZXJpZXNfaWQiOiI3NzEwIn0=")).toBe("hg1dm:eyJzZXJpZXNfaWQiOiI3NzEwIn0=");
    expect(normalizeT4EpisodeValue("pgc@323085+540491915+184593713+80")).toBe("pgc@323085+540491915+184593713+80");
    expect(normalizeT4EpisodeValue("  https://x/a.m3u8#t=1  ")).toBe("https://x/a.m3u8#t=1");
    expect(normalizeT4EpisodeValue("magnet:?xt=urn:btih:abc")).toBeUndefined();
    expect(normalizeT4EpisodeValue("p2p://abc")).toBeUndefined();
    expect(normalizeT4EpisodeValue("thunder://abc")).toBeUndefined();
    expect(normalizeT4EpisodeValue("   ")).toBeUndefined();
    // 令牌里混入分隔符会拆坏整条线路，必须丢弃而不是原样写入。
    expect(normalizeT4EpisodeValue("hg1dm:bad#token")).toBeUndefined();
  });

  it("详情含自定义令牌时不再产生空播放串", () => {
    const detail = createDetail();
    detail.episodes = [
      { id: "e1", mediaId: "vod-1", title: "第01集", playUrl: "hg1dm:eyJzZXJpZXNfaWQiOiI3NzEwIn0=", playFrom: "线路一" },
      { id: "e2", mediaId: "vod-1", title: "第02集", playUrl: "hg1dm:eyJzZXJpZXNfaWQiOiI3NzExIn0=", playFrom: "线路一" }
    ];
    const vod = mediaDetailToT4Vod(detail);
    expect(vod.vod_play_from).toBe("线路一");
    expect(vod.vod_play_url).toBe("第01集$hg1dm:eyJzZXJpZXNfaWQiOiI3NzEwIn0=#第02集$hg1dm:eyJzZXJpZXNfaWQiOiI3NzExIn0=");
  });

  it("分页缺 pagecount 时按本页非空推导下一页", () => {
    const withItems = mediaPageToT4List({ items: [createItem("a", "A")], page: 2 }, 2);
    expect(withItems.pagecount).toBe(3);
    const empty = mediaPageToT4List({ items: [], page: 4 }, 4);
    expect(empty.pagecount).toBe(4);
  });

  it("Referer/Cookie 判定需要反代，纯 UA 不需要", () => {
    expect(playRequiresStreamProxy({ headers: { Referer: "https://x/" } })).toBe(true);
    expect(playRequiresStreamProxy({ headers: { Cookie: "a=1" } })).toBe(true);
    expect(playRequiresStreamProxy({ headers: { "User-Agent": "Mozilla" } })).toBe(false);
    expect(playRequiresStreamProxy({})).toBe(false);
  });

  it("流反代 URL 只携带白名单请求头", () => {
    const url = buildStreamProxyUrl("http://192.168.1.10:8088", "https://x/a.mp4", {
      Referer: "https://x/",
      "User-Agent": "Mozilla",
      Authorization: "Bearer secret"
    });
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/stream");
    expect(parsed.searchParams.get("u")).toBe("https://x/a.mp4");
    expect(parsed.searchParams.get("h[referer]")).toBe("https://x/");
    expect(parsed.searchParams.get("h[authorization]")).toBeNull();
    expect(readStreamProxyHeaders({ "h[referer]": "https://x/", "h[authorization]": "secret", u: "https://x/a.mp4" })).toEqual({ referer: "https://x/" });
  });
});

describe("GET /t4/:siteKey 五类请求", () => {
  it("首页 filter=true 返回 class 与推荐 list", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA?filter=true" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.class).toEqual([
      { type_id: "1", type_name: "电影" },
      { type_id: "2", type_name: "剧集" }
    ]);
    expect(body.list[0].vod_id).toBe("vod-1");
    expect(body.list[0].vod_name).toBe("测试影片");
    await app.close();
  });

  it("首页结果命中内存缓存，第二次不再触发 Spider", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    await app.inject({ method: "GET", url: "/t4/siteA?filter=true" });
    await app.inject({ method: "GET", url: "/t4/siteA?filter=true" });
    expect(adapter.listCategories).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("搜索 wd 返回 page/list；即使客户端传 quick=0，也强制按 quick=true 搜索", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA?wd=%E6%B5%8B%E8%AF%95&quick=0&pg=1" });
    const body = response.json();
    expect(body.page).toBe(1);
    expect(body.list[0].vod_id).toBe("vod-1");
    // 对齐原生 /api/search：苹果CMS/drpy 源只有 quick=true 才返回搜索结果，
    // 不能相信客户端传来的 quick=0（否则「搜 100+ 源却 0 结果」）。
    expect(adapter.searchMediaPage).toHaveBeenCalledWith(expect.objectContaining({ keyword: "测试", quick: true, sourceId: "siteA" }));
    await app.close();
  });

  it("详情 ac=detail&ids= 返回 MacCMS 播放串", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA?ac=detail&ids=vod-1" });
    const body = response.json();
    expect(body.list).toHaveLength(1);
    expect(body.list[0].vod_play_from).toBe("线路一$$$线路二");
    await app.close();
  });

  it("分类 ac=detail&t=&pg= 返回分页列表并透传 extend 筛选", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const extend = encodeURIComponent(JSON.stringify({ filters: { area: "香港" } }));
    const response = await app.inject({ method: "GET", url: `/t4/siteA?ac=detail&t=1&pg=2&extend=${extend}` });
    const body = response.json();
    expect(body.page).toBe(2);
    expect(body.pagecount).toBe(3);
    expect(adapter.listMediaPage).toHaveBeenCalledWith(expect.objectContaining({ categoryId: "1", page: 2, filters: { area: "香港" } }), expect.anything());
    await app.close();
  });

  it("播放 flag+play 返回 parse:0 直链且不缓存", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const url = "/t4/siteA?flag=%E7%BA%BF%E8%B7%AF%E4%B8%80&play=https%3A%2F%2Fplay.example%2F1.m3u8";
    const first = await app.inject({ method: "GET", url });
    await app.inject({ method: "GET", url });
    expect(first.json().parse).toBe(0);
    expect(first.json().url).toBe("https://media.example/index.m3u8");
    expect(adapter.resolvePlay).toHaveBeenCalledTimes(2);
    expect(adapter.resolvePlay).toHaveBeenCalledWith(expect.objectContaining({ playFrom: "线路一", playUrl: "https://play.example/1.m3u8" }));
    await app.close();
  });

  it("需要 Referer 的播放结果返回 /stream 反代地址", async () => {
    const adapter = createMockAdapter();
    adapter.resolvePlay.mockResolvedValue({ parse: 0, url: "https://media.example/a.mp4", headers: { Referer: "https://site.example/" } });
    const { app } = await createT4App(adapter);
    const response = await app.inject({
      method: "GET",
      url: "/t4/siteA?flag=x&play=https%3A%2F%2Fplay.example%2F1",
      headers: { host: "192.168.1.10:8088" }
    });
    const body = response.json();
    expect(body.parse).toBe(0);
    const parsed = new URL(body.url);
    expect(parsed.pathname).toBe("/stream");
    expect(parsed.searchParams.get("u")).toBe("https://media.example/a.mp4");
    expect(parsed.searchParams.get("h[referer]")).toBe("https://site.example/");
    await app.close();
  });

  it("parse=1 的解析结果在服务端完成嗅探后返回 parse:0", async () => {
    const adapter = createMockAdapter();
    adapter.resolvePlay.mockResolvedValue({ parse: 1, url: "https://page.example/play.html" });
    const { app, indirectPlayResolver } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA?flag=x&play=https%3A%2F%2Fpage.example%2Fplay.html" });
    expect(indirectPlayResolver).toHaveBeenCalled();
    expect(response.json()).toMatchObject({ parse: 0, url: "https://sniffed.example/video.mp4" });
    await app.close();
  });

  it("非 HTTP 播放结果返回错误信息而不是 p2p 地址", async () => {
    const adapter = createMockAdapter();
    adapter.resolvePlay.mockResolvedValue({ parse: 0, url: "p2p://abcdef" });
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA?flag=x&play=p2p%3A%2F%2Fabcdef" });
    expect(response.json().code).toBe(-1);
    expect(JSON.stringify(response.json())).not.toContain('p2p://abcdef"');
    await app.close();
  });

  it("未知请求返回空列表 JSON", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/siteA" });
    expect(response.statusCode).toBe(200);
    expect(response.json().list).toEqual([]);
    await app.close();
  });
});

describe("聚合站点 /t4/main 与订阅输出", () => {
  it("/t4 只暴露一个 type=4 聚合站", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4", headers: { host: "192.168.1.10:8088" } });
    const body = response.json();
    expect(body.sites).toHaveLength(1);
    expect(body.sites[0]).toMatchObject({ key: "main", name: "server聚合", type: 4, searchable: 1, quickSearch: 1, filterable: 1 });
    expect(body.sites[0].api).toBe("http://192.168.1.10:8088/t4/main");
    await app.close();
  });

  it("/t4/sites 附带每个内部源的独立 T4 站，且 siteKey 携带订阅 ID", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/sites", headers: { host: "192.168.1.10:8088" } });
    const body = response.json();
    expect(body.sites).toHaveLength(2);
    expect(body.sites[1].key).toBe("siteA@sub-1");
    expect(body.sites[1].api).toBe("http://192.168.1.10:8088/t4/siteA%40sub-1");
    await app.close();
  });

  it("聚合首页分类与推荐带复合编号", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/main?filter=true" });
    const body = response.json();
    expect(body.class[0].type_id).toBe("sub-1::siteA::1");
    expect(body.class[0].type_name).toBe("测试源·电影");
    expect(body.list[0].vod_id).toBe("sub-1::siteA::vod-1");
    expect(body.list[0].type_name).toBe("测试源");
    await app.close();
  });

  it("聚合分类→详情→播放全链路可还原真实源", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const category = await app.inject({ method: "GET", url: `/t4/main?ac=detail&t=${encodeURIComponent("sub-1::siteA::1")}&pg=1` });
    const vodId = category.json().list[0].vod_id;
    expect(vodId).toBe("sub-1::siteA::vod-1");

    const detail = await app.inject({ method: "GET", url: `/t4/main?ac=detail&ids=${encodeURIComponent(vodId)}` });
    const playUrlField = detail.json().list[0].vod_play_url as string;
    const firstEpisode = playUrlField.split("$$$")[0].split("#")[0];
    const markedUrl = firstEpisode.slice(firstEpisode.indexOf("$") + 1);
    expect(markedUrl.startsWith("baotvbox:sub-1::siteA::")).toBe(true);

    const play = await app.inject({ method: "GET", url: `/t4/main?flag=${encodeURIComponent("线路一")}&play=${encodeURIComponent(markedUrl)}` });
    expect(play.json()).toMatchObject({ parse: 0, url: "https://media.example/index.m3u8" });
    expect(adapter.resolvePlay).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "siteA", playUrl: "https://play.example/1.m3u8" }));
    await app.close();
  });

  it("聚合播放地址缺少源标记时返回明确错误", async () => {
    const adapter = createMockAdapter();
    const { app } = await createT4App(adapter);
    const response = await app.inject({ method: "GET", url: "/t4/main?flag=x&play=https%3A%2F%2Fplay.example%2F1.m3u8" });
    expect(response.json().code).toBe(-1);
    await app.close();
  });
});

describe("跨订阅聚合与重名消歧", () => {
  /** 每个订阅用自己的 adapter，便于验证请求确实打到了对应订阅。 */
  async function createMultiContextApp(specs: Array<{ subscriptionId: string; kind: AdapterRequestContext["kind"]; parentId?: string; sources: Source[] }>) {
    const app = Fastify({ logger: false });
    const contexts: AdapterRequestContext[] = specs.map((spec) => {
      const adapter = createMockAdapter();
      adapter.listSources.mockResolvedValue(spec.sources);
      return {
        adapter,
        cacheScope: `${spec.subscriptionId}:http://${spec.subscriptionId}`,
        kind: spec.kind,
        parentId: spec.parentId,
        subscriptionId: spec.subscriptionId
      };
    });
    registerT4Routes({
      app,
      adapterContextForRequest: async (_request, _reply, subscriptionIdOverride?: string) =>
        contexts.find((context) => context.subscriptionId === subscriptionIdOverride),
      adapterContextsForSourceCatalog: async () => contexts,
      indirectPlayResolver: vi.fn(async () => ({ parse: 0 as const, url: "https://sniffed.example/video.mp4" })),
      port: 8088,
      remoteHost: "192.168.1.10"
    });
    await app.ready();
    return { app, contexts };
  }

  it("/t4/sites 跨订阅同名源生成不同 siteKey，并按订阅类型加标签", async () => {
    const { app } = await createMultiContextApp([
      { subscriptionId: "sub-a", kind: "single", sources: [createSource("csp_XiaoYi", "小易影视"), createSource("only-a", "独有源")] },
      { subscriptionId: "sub-b-child", kind: "single", parentId: "sub-b", sources: [createSource("csp_XiaoYi", "小易影视")] }
    ]);
    const response = await app.inject({ method: "GET", url: "/t4/sites", headers: { host: "192.168.1.10:8088" } });
    const sites = response.json().sites as Array<{ key: string; name: string; api: string }>;

    expect(sites).toHaveLength(4);
    // 同名源 key 必须不同，否则客户端本地去重会只剩一个。
    expect(sites[1].key).toBe("csp_XiaoYi@sub-a");
    expect(sites[2].key).toBe("only-a@sub-a");
    expect(sites[3].key).toBe("csp_XiaoYi@sub-b-child");
    // 单仓记「单」，多仓子仓记「多」，数字是各自订阅源列表里的序号。
    expect(sites[1].name).toBe("小易影视 单1");
    expect(sites[2].name).toBe("独有源");
    expect(sites[3].name).toBe("小易影视 多1");
    expect(sites[3].api).toBe("http://192.168.1.10:8088/t4/csp_XiaoYi%40sub-b-child");
    await app.close();
  });

  it("独立站请求按 siteKey 里的订阅 ID 路由到对应订阅", async () => {
    const { app, contexts } = await createMultiContextApp([
      { subscriptionId: "sub-a", kind: "single", sources: [createSource("csp_XiaoYi", "小易影视")] },
      { subscriptionId: "sub-b", kind: "single", sources: [createSource("csp_XiaoYi", "小易影视")] }
    ]);
    await app.inject({ method: "GET", url: "/t4/csp_XiaoYi%40sub-b?ac=detail&ids=vod-1" });
    expect(contexts[0].adapter.getMediaDetail).not.toHaveBeenCalled();
    expect(contexts[1].adapter.getMediaDetail).toHaveBeenCalledWith("csp_XiaoYi", "vod-1");
    await app.close();
  });

  it("聚合首页分类名在重名时把标签放在末尾", async () => {
    const { app } = await createMultiContextApp([
      { subscriptionId: "sub-a", kind: "single", sources: [createSource("dup", "同名源")] },
      { subscriptionId: "sub-b-child", kind: "single", parentId: "sub-b", sources: [createSource("dup", "同名源")] }
    ]);
    const response = await app.inject({ method: "GET", url: "/t4/main?filter=true" });
    const names = (response.json().class as Array<{ type_name: string }>).map((entry) => entry.type_name);
    expect(names).toContain("同名源·电影 单1");
    expect(names).toContain("同名源·电影 多1");
    await app.close();
  });

  it("buildSourceDisplayNames 只在重名时加标签且单仓/多仓可区分", () => {
    const result = buildSourceDisplayNames([
      { id: "a", name: "同名", subscriptionId: "sub-a", kind: "single", order: 2 },
      { id: "b", name: "同名", subscriptionId: "sub-b-child", kind: "single", parentId: "sub-b", order: 5 },
      { id: "c", name: "独名", subscriptionId: "sub-a", kind: "single", order: 1 }
    ]);
    expect(result[0]).toEqual({ displayName: "同名 单2", tag: "单2" });
    expect(result[1]).toEqual({ displayName: "同名 多5", tag: "多5" });
    expect(result[2]).toEqual({ displayName: "独名" });
  });

  it("聚合搜索遍历全部可搜索源，不截断到前 24 个", async () => {
    // 30 个源全部可搜索：旧实现只取前 24 个，第 25 个之后的源永远搜不到。
    const sources = Array.from({ length: 30 }, (_unused, index) => createSource(`src-${index}`, `源${index}`));
    const { app, contexts } = await createMultiContextApp([{ subscriptionId: "sub-a", kind: "single", sources }]);
    const response = await app.inject({ method: "GET", url: "/t4/main?wd=%E6%B5%8B%E8%AF%95&pg=1" });
    const body = response.json();
    // 每个 mock 源都返回 1 条结果，30 个源应全部参与搜索。
    expect(body.list).toHaveLength(30);
    expect(contexts[0].adapter.searchMediaPage).toHaveBeenCalledTimes(30);
    await app.close();
  });

  it("聚合搜索单源失败不影响其余源的结果", async () => {
    const sources = [createSource("fast-1", "快源一"), createSource("fast-2", "快源二"), createSource("broken", "坏源")];
    const { app, contexts } = await createMultiContextApp([{ subscriptionId: "sub-a", kind: "single", sources }]);
    // 坏源搜索直接抛错；快源正常返回。单源失败必须被跳过而不是拖垮整次搜索。
    const adapter = contexts[0]!.adapter as MockAdapter;
    adapter.searchMediaPage.mockImplementation(async (input: { sourceId: string }) => {
      if (input.sourceId === "broken") throw new Error("源接口不可用");
      return { items: [createItem(`vod-${input.sourceId}`, `结果-${input.sourceId}`, input.sourceId)], page: 1, pageCount: 1 };
    });
    const response = await app.inject({ method: "GET", url: "/t4/main?wd=%E6%B5%8B%E8%AF%95&pg=1" });
    const body = response.json();
    // 坏源失败被跳过，两个快源的结果照常返回。
    expect(body.list).toHaveLength(2);
    expect(body.list.map((vod: { type_name: string }) => vod.type_name)).toContain("快源一");
    expect(body.list.map((vod: { type_name: string }) => vod.type_name)).toContain("快源二");
    await app.close();
  });
});

describe("GET /stream 视频流反代", () => {
  async function createStreamApp(fetchImpl: typeof fetch) {
    const app = Fastify({ logger: false });
    registerStreamRoutes({ app, fetchImpl, port: 8088, remoteHost: "192.168.1.10" });
    await app.ready();
    return app;
  }

  it("补 UA/Referer 并透传 Range 与响应头（真实 HTTP 上游）", async () => {
    // light-my-request 模拟注入会剥掉 Range 等受限请求头，必须走真实 HTTP 链路验证。
    const seen: Array<{ headers: Record<string, string | string[] | undefined>; url: string }> = [];
    const upstreamServer = createHttpServer((request, response) => {
      seen.push({ headers: request.headers, url: request.url ?? "" });
      response.writeHead(206, {
        "content-type": "video/mp4",
        "content-range": "bytes 100-110/200",
        "content-length": "11"
      });
      response.end("video-bytes");
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
    const address = upstreamServer.address();
    if (!address || typeof address === "string") throw new Error("测试上游监听失败");
    const upstreamUrl = `http://127.0.0.1:${address.port}/a.mp4`;

    const app = Fastify({ logger: false });
    registerStreamRoutes({ app, port: 8088, remoteHost: "192.168.1.10" });
    const listenAddress = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(`${listenAddress}/stream?u=${encodeURIComponent(upstreamUrl)}&r=${encodeURIComponent("https://site.example/")}`, {
        headers: { Range: "bytes=100-" }
      });
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe("bytes 100-110/200");
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(await response.text()).toBe("video-bytes");
      expect(seen).toHaveLength(1);
      expect(seen[0].headers.referer).toBe("https://site.example/");
      expect(String(seen[0].headers["user-agent"])).toContain("Mozilla");
      expect(seen[0].headers.range).toBe("bytes=100-");
    } finally {
      await app.close();
      upstreamServer.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstreamServer.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("m3u8 清单内的分片地址被改写为继续走反代", async () => {
    const playlist = '#EXTM3U\n#EXTINF:6,\nseg0.ts\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\nhttps://cdn.example/seg1.ts';
    const fetchImpl = vi.fn(
      async () => new Response(playlist, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } })
    ) as unknown as typeof fetch;
    const app = await createStreamApp(fetchImpl);
    const response = await app.inject({
      method: "GET",
      url: `/stream?u=${encodeURIComponent("https://cdn.example/index.m3u8")}&h%5Breferer%5D=${encodeURIComponent("https://site.example/")}`,
      headers: { host: "192.168.1.10:8088" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(encodeURIComponent("https://cdn.example/seg0.ts"));
    expect(response.body).toContain(encodeURIComponent("https://cdn.example/seg1.ts"));
    expect(response.body).toContain(encodeURIComponent("https://cdn.example/key.bin"));
    expect(response.body).toContain("h%5Breferer%5D");
    await app.close();
  });

  it("非 HTTP 地址返回 400", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const app = await createStreamApp(fetchImpl);
    const response = await app.inject({ method: "GET", url: "/stream?u=p2p%3A%2F%2Fabc" });
    expect(response.statusCode).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
    await app.close();
  });

  it("上游失败返回 502", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("connect refused");
    }) as unknown as typeof fetch;
    const app = await createStreamApp(fetchImpl);
    const response = await app.inject({ method: "GET", url: `/stream?u=${encodeURIComponent("https://cdn.example/a.mp4")}` });
    expect(response.statusCode).toBe(502);
    await app.close();
  });
});
