import { describe, expect, it, vi } from "vitest";
import { MissingSourcePlayUrlError } from "../../src/server/indirectPlayResolver";
import {
  parseTvBox2Categories,
  parseTvBox2MediaDetail,
  parseTvBox2MediaPage,
  parseTvBox2MediaItems,
  parseTvBox2PlayResponse,
  parseTvBox2Sources,
  parseTvBox2ConfigProfile,
  TvBox2Adapter,
  type TvBox2AdapterOptions
} from "../../src/server/omnibox/tvbox2";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";

const sourceApi = "http://omnibox.local/api/tvbox/source/demo?conv=2&token=secret-token";

const subscription = {
  sites: [
    {
      key: "spider_demo",
      name: "影视大全",
      type: 4,
      api: sourceApi,
      searchable: 1
    }
  ]
};

describe("TVBox2 content adapter", () => {
  it("reuses the subscription config until its TTL expires", async () => {
    let nowMs = 1_000;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => subscription
    })) as unknown as typeof fetch;
    const options: TvBox2AdapterOptions & { now: () => number; subscriptionCacheTtlMs: number } = {
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl,
      now: () => nowMs,
      subscriptionCacheTtlMs: 1_000
    };
    const adapter = new TvBox2Adapter(options);

    await adapter.listSources();
    await adapter.listSources();
    nowMs += 1_001;
    await adapter.listSources();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent subscription config loads", async () => {
    let resolveSubscription: ((value: Response) => void) | undefined;
    const subscriptionResponse = new Promise<Response>((resolve) => {
      resolveSubscription = resolve;
    });
    const fetchImpl = vi.fn(() => subscriptionResponse) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    const firstRequest = adapter.listSources();
    const secondRequest = adapter.listSources();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    resolveSubscription?.(
      new Response(JSON.stringify(subscription), {
        headers: { "content-type": "application/json" },
        status: 200
      })
    );
    await expect(Promise.all([firstRequest, secondRequest])).resolves.toHaveLength(2);
  });

  it("keeps a shared subscription load alive while another caller still needs it", async () => {
    let upstreamSignal: AbortSignal | undefined;
    let resolveSubscription: ((value: Response) => void) | undefined;
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      upstreamSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve, reject) => {
        resolveSubscription = resolve;
        const rejectAsAborted = () => reject(upstreamSignal?.reason);
        if (upstreamSignal?.aborted) {
          rejectAsAborted();
        } else {
          upstreamSignal?.addEventListener("abort", rejectAsAborted, { once: true });
        }
      });
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });
    const firstController = new AbortController();
    const secondController = new AbortController();

    const firstRequest = adapter.listSources(firstController.signal);
    const secondRequest = adapter.listSources(secondController.signal);
    firstController.abort(new Error("first request closed"));

    await expect(firstRequest).rejects.toThrow("first request closed");
    expect(upstreamSignal?.aborted).toBe(false);
    resolveSubscription?.(
      new Response(JSON.stringify(subscription), {
        headers: { "content-type": "application/json" },
        status: 200
      })
    );
    await expect(secondRequest).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a failed subscription load without caching the failure", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("subscription unavailable"))
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => subscription
      }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    await expect(adapter.listSources()).rejects.toThrow("subscription unavailable");
    await expect(adapter.listSources()).resolves.toHaveLength(1);
    await expect(adapter.listSources()).resolves.toHaveLength(1);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("enables OmniBox HTTP spider sources without exposing their API URL", () => {
    expect(parseTvBox2Sources(subscription)).toEqual([
      {
        id: "spider_demo",
        subscriptionId: "default",
        name: "影视大全",
        type: "tvbox2",
        enabled: true,
        capabilities: {
          ...DEFAULT_SOURCE_CAPABILITIES,
          detail: true,
          headers: true,
          play: true,
          search: true
        },
        contentKind: "vod",
        runtime: "http",
        qualityScore: 0
      }
    ]);
  });

  it("parses categories and media list items", () => {
    expect(
      parseTvBox2Categories(
        {
          class: [
            { type_id: "1", type_name: "电影" },
            { type_id: "2", type_name: "电视剧" }
          ]
        },
        "spider_demo"
      )
    ).toEqual([
      { id: "1", sourceId: "spider_demo", name: "电影" },
      { id: "2", sourceId: "spider_demo", name: "电视剧" }
    ]);

    expect(
      parseTvBox2MediaItems(
        {
          list: [
            {
              vod_id: "v1",
              vod_name: "光明大押",
              vod_pic: "https://img.example/poster.jpg",
              vod_remarks: "更新至 04",
              vod_year: "2026",
              type_name: "港剧"
            }
          ]
        },
        "spider_demo"
      )
    ).toEqual([
      {
        id: "v1",
        sourceId: "spider_demo",
        title: "光明大押",
        subtitle: "更新至 04",
        coverUrl: "https://img.example/poster.jpg",
        description: "",
        tags: ["港剧"],
        year: "2026"
      }
    ]);
  });

  it("preserves TVBox category filters, folder flags, and card styles", () => {
    expect(
      parseTvBox2Categories(
        {
          class: [
            {
              circle: 1,
              filters: [
                {
                  init: "2026",
                  key: "year",
                  name: "年份",
                  value: [
                    { n: "全部", v: "" },
                    { n: "2026", v: "2026" }
                  ]
                }
              ],
              ratio: 1.2,
              type_flag: "1",
              type_id: "cloud",
              type_name: "云盘目录"
            }
          ]
        },
        "spider_demo"
      )
    ).toEqual([
      {
        filters: [
          {
            initialValue: "2026",
            key: "year",
            name: "年份",
            options: [
              { label: "全部", value: "" },
              { label: "2026", value: "2026" }
            ]
          }
        ],
        folder: true,
        id: "cloud",
        name: "云盘目录",
        sourceId: "spider_demo",
        style: { ratio: 1.2, type: "oval" }
      }
    ]);

    expect(
      parseTvBox2MediaItems(
        {
          list: [
            {
              cate: { land: 1, ratio: 1.6 },
              vod_id: "folder-1",
              vod_name: "电视剧目录",
              vod_tag: "folder"
            },
            {
              circle: 1,
              ratio: 1,
              style: { ratio: 1.8, type: "rect" },
              vod_id: "v2",
              vod_name: "横版影片"
            }
          ]
        },
        "spider_demo"
      )
    ).toMatchObject([
      {
        id: "folder-1",
        kind: "folder",
        style: { ratio: 1.6, type: "rect" },
        title: "电视剧目录"
      },
      {
        id: "v2",
        style: { ratio: 1.8, type: "rect" },
        title: "横版影片"
      }
    ]);
  });

  it("keeps TVBox action fields so tool entries are not opened as media details", () => {
    expect(
      parseTvBox2MediaItems(
        {
          list: [
            {
              action: "clear-quark-cookie",
              vod_id: "2222",
              vod_name: "清除夸父 Cookie"
            }
          ]
        },
        "MDrive"
      )
    ).toEqual([
      {
        action: "clear-quark-cookie",
        coverUrl: undefined,
        description: "",
        id: "2222",
        sourceId: "MDrive",
        subtitle: undefined,
        tags: [],
        title: "清除夸父 Cookie",
        year: undefined
      }
    ]);
  });

  it("keeps numeric category and media identifiers from TVBox sources", () => {
    expect(
      parseTvBox2Categories(
        {
          class: [{ type_id: 1, type_name: "电影" }]
        },
        "spider_demo"
      )
    ).toEqual([{ id: "1", sourceId: "spider_demo", name: "电影" }]);

    expect(
      parseTvBox2MediaItems(
        {
          list: [{ vod_id: 169213, vod_name: "激情邀约" }]
        },
        "spider_demo"
      )
    ).toEqual([
      {
        id: "169213",
        sourceId: "spider_demo",
        title: "激情邀约",
        subtitle: undefined,
        coverUrl: undefined,
        description: "",
        tags: [],
        year: undefined
      }
    ]);
  });

  it("parses media detail episodes across play groups", () => {
    const detail = parseTvBox2MediaDetail(
      {
        list: [
          {
            vod_id: "v1",
            vod_name: "光明大押",
            vod_content: "当铺故事",
            vod_actor: "陈家乐 / 张曦雯",
            vod_area: "中国香港",
            vod_director: "陈维冠",
            vod_pic: "https://img.example/poster.jpg",
            vod_remarks: "更新至 04",
            vod_play_from: "线路一$$$线路二",
            vod_play_url: "第01集$https://page.example/1#第02集$https://page.example/2$$$正片$https://page.example/main"
          }
        ]
      },
      "spider_demo"
    );

    expect(detail).toEqual({
      id: "v1",
      sourceId: "spider_demo",
      title: "光明大押",
      subtitle: "更新至 04",
      coverUrl: "https://img.example/poster.jpg",
      description: "当铺故事",
      actor: "陈家乐 / 张曦雯",
      area: "中国香港",
      director: "陈维冠",
      tags: [],
      year: undefined,
      episodes: [
        {
          id: "v1:0:0",
          mediaId: "v1",
          title: "第01集",
          playUrl: "https://page.example/1",
          playFrom: "线路一"
        },
        {
          id: "v1:0:1",
          mediaId: "v1",
          title: "第02集",
          playUrl: "https://page.example/2",
          playFrom: "线路一"
        },
        {
          id: "v1:1:0",
          mediaId: "v1",
          title: "正片",
          playUrl: "https://page.example/main",
          playFrom: "线路二"
        }
      ]
    });
  });

  it("prefers HLS play groups over share-page groups while keeping episode ids stable", () => {
    const detail = parseTvBox2MediaDetail(
      {
        list: [
          {
            vod_id: "v1",
            vod_name: "我的后半生",
            vod_play_from: "liangzi$$$lzm3u8",
            vod_play_url:
              "第01集$https://v.example/share/episode-1#第02集$https://v.example/share/episode-2$$$第01集$https://v.example/episode-1/index.m3u8#第02集$https://v.example/episode-2/index.m3u8"
          }
        ]
      },
      "spider_demo"
    );

    expect(detail?.episodes.map(({ id, playFrom, playUrl, title }) => ({ id, playFrom, playUrl, title }))).toEqual([
      {
        id: "v1:1:0",
        playFrom: "lzm3u8",
        playUrl: "https://v.example/episode-1/index.m3u8",
        title: "第01集"
      },
      {
        id: "v1:1:1",
        playFrom: "lzm3u8",
        playUrl: "https://v.example/episode-2/index.m3u8",
        title: "第02集"
      },
      {
        id: "v1:0:0",
        playFrom: "liangzi",
        playUrl: "https://v.example/share/episode-1",
        title: "第01集"
      },
      {
        id: "v1:0:1",
        playFrom: "liangzi",
        playUrl: "https://v.example/share/episode-2",
        title: "第02集"
      }
    ]);
  });

  it("parses resolved play responses", () => {
    expect(
      parseTvBox2PlayResponse({
        url: "https://media.example/index.m3u8",
        parse: 0,
        header: {
          Referer: "https://site.example/"
        }
      })
    ).toEqual({
      url: "https://media.example/index.m3u8",
      parse: 0,
      headers: {
        Referer: "https://site.example/"
      }
    });
  });

  it("preserves TVBox subtitles, danmaku, DRM, format, and parser metadata", () => {
    expect(
      parseTvBox2PlayResponse({
        click: "#player",
        artwork: "https://img.example/player-art.jpg",
        desc: "本集简介",
        danmaku: [{ name: "默认弹幕", url: "https://media.example/danmaku.xml" }],
        drm: {
          forceKey: true,
          header: { Authorization: "Bearer license-token" },
          key: "https://license.example/widevine",
          type: "widevine"
        },
        format: "application/dash+xml",
        jxFrom: "线路解析",
        parse: 1,
        position: 125_500,
        playUrl: "json:https://parser.example/?url=",
        subs: [{ flag: 1, format: "text/vtt", lang: "zh", name: "中文", url: "https://media.example/sub.vtt" }],
        url: "https://page.example/watch/1"
      })
    ).toEqual({
      click: "#player",
      artworkUrl: "https://img.example/player-art.jpg",
      description: "本集简介",
      danmaku: [{ name: "默认弹幕", url: "https://media.example/danmaku.xml" }],
      drm: {
        forceKey: true,
        headers: { Authorization: "Bearer license-token" },
        key: "https://license.example/widevine",
        type: "widevine"
      },
      format: "application/dash+xml",
      parse: 1,
      positionSeconds: 125.5,
      parserName: "线路解析",
      parserUrl: "json:https://parser.example/?url=",
      subtitles: [{ default: true, format: "text/vtt", language: "zh", name: "中文", url: "https://media.example/sub.vtt" }],
      url: "https://page.example/watch/1"
    });
  });

  it("parses pagecount and total without inventing pagination metadata", () => {
    expect(
      parseTvBox2MediaPage(
        {
          list: [{ vod_id: "v1", vod_name: "第一页" }],
          page: "2",
          pagecount: "8",
          total: "73"
        },
        "spider_demo",
        1
      )
    ).toMatchObject({ page: 2, pageCount: 8, total: 73, items: [{ id: "v1", title: "第一页" }] });

    expect(parseTvBox2MediaPage({ list: [] }, "spider_demo", 3)).toEqual({ items: [], page: 3 });
  });

  it("recognizes safe root presentation fields and reports ignored network overrides", () => {
    expect(
      parseTvBox2ConfigProfile(
        {
          ads: ["ad.example"],
          danmaku: "https://danmaku.example/search?name={name}&episode={episode}",
          doh: [{ url: "https://dns.example/query" }],
          headers: [{ host: "example.test" }],
          hosts: ["example.test=203.0.113.1"],
          logo: "./assets/logo.png",
          notice: "欢迎使用\n请勿贩卖",
          proxy: [{ host: "proxy.example" }],
          rules: [{ name: "广告规则" }],
          wallpaper: "https://img.example/wall.jpg"
        },
        "https://config.example/path/tv.json"
      )
    ).toEqual({
      danmakuUrl: "https://danmaku.example/search?name={name}&episode={episode}",
      ignoredFields: ["headers", "hosts", "proxy", "doh", "ads", "rules"],
      logoUrl: "https://config.example/path/assets/logo.png",
      notice: "欢迎使用\n请勿贩卖",
      wallpaperUrl: "https://img.example/wall.jpg"
    });
  });

  it("supports the virtual push_agent detail and play flow", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ sites: [] }), { headers: { "content-type": "application/json" } })
    ) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "https://config.example",
      fetchImpl,
      subscriptionId: "push-test",
      subscriptionUrl: "https://config.example/tv.json",
      token: ""
    });

    await expect(adapter.getMediaDetail("push_agent", "https://media.example/movie.m3u8")).resolves.toMatchObject({
      id: "https://media.example/movie.m3u8",
      sourceId: "push_agent",
      title: "https://media.example/movie.m3u8",
      episodes: [{ playFrom: "推送", playUrl: "https://media.example/movie.m3u8" }]
    });
    await expect(adapter.resolvePlay({ sourceId: "push_agent", playFrom: "推送", playUrl: "https://media.example/movie.m3u8" })).resolves.toEqual({
      parse: 0,
      url: "https://media.example/movie.m3u8"
    });
    await expect(adapter.resolvePlay({ sourceId: "push_agent", playFrom: "推送", playUrl: "https://page.example/watch/1" })).resolves.toEqual({
      parse: 1,
      url: "https://page.example/watch/1"
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("normalizes URL strings, serialized objects, arrays, and array-valued URLs returned by playerContent", () => {
    expect(parseTvBox2PlayResponse("https://media.example/string.m3u8")).toEqual({
      url: "https://media.example/string.m3u8"
    });
    expect(parseTvBox2PlayResponse('{"parse":0,"url":"https://media.example/json.m3u8"}')).toEqual({
      parse: 0,
      url: "https://media.example/json.m3u8"
    });
    expect(parseTvBox2PlayResponse([null, { parse: 0, url: "proxy://do=csp&id=1" }])).toEqual({
      parse: 0,
      url: "proxy://do=csp&id=1"
    });
    expect(parseTvBox2PlayResponse({ url: ["", "https://media.example/array.mp4"] })).toEqual({
      url: "https://media.example/array.mp4"
    });
    expect(
      parseTvBox2PlayResponse({
        header: '{"Origin":"https://www.bilibili.com","Referer":"https://www.bilibili.com/"}',
        parse: 0,
        url: [
          "清晰 480P",
          "http://127.0.0.1:9978/proxy?do=bili&aid=1&cid=2&qn=32&type=mpd",
          "流畅 360P",
          "http://127.0.0.1:9978/proxy?do=bili&aid=1&cid=2&qn=16&type=mpd"
        ]
      })
    ).toEqual({
      headers: {
        Origin: "https://www.bilibili.com",
        Referer: "https://www.bilibili.com/"
      },
      parse: 0,
      url: "http://127.0.0.1:9978/proxy?do=bili&aid=1&cid=2&qn=32&type=mpd"
    });
  });

  it("reports unsupported magnet and identifier-only playerContent responses accurately", () => {
    expect(() => parseTvBox2PlayResponse("magnet:?xt=urn:btih:0123456789abcdef")).toThrow("当前线路返回磁力链接");
    expect(() => parseTvBox2PlayResponse({ url: "123456" })).toThrow("TVBox 源返回的内容不是可播放地址");
  });

  it("requests detailed CMS records for category and search posters", async () => {
    const sourceRequestUrls: URL[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => subscription };
      }

      const sourceUrl = new URL(url);
      sourceRequestUrls.push(sourceUrl);
      const coverUrl = sourceUrl.searchParams.get("ac") === "detail" ? "https://img.example/poster.jpg" : undefined;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          list: [
            {
              vod_id: "v1",
              vod_name: "我的后半生",
              vod_pic: coverUrl
            }
          ]
        })
      };
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    const categoryItems = await adapter.listMedia({ sourceId: "spider_demo", categoryId: "2", page: 1 });
    const searchItems = await adapter.searchMedia({ sourceId: "spider_demo", keyword: "我的后半生", page: 3, quick: true });

    expect(categoryItems[0]?.coverUrl).toBe("https://img.example/poster.jpg");
    expect(searchItems[0]?.coverUrl).toBe("https://img.example/poster.jpg");
    expect(sourceRequestUrls).toHaveLength(2);
    expect(sourceRequestUrls.every((url) => url.searchParams.get("ac") === "detail")).toBe(true);
    expect(sourceRequestUrls[1]?.searchParams.get("pg")).toBe("3");
    expect(sourceRequestUrls[1]?.searchParams.get("quick")).toBe("true");
  });

  it("passes category filters using the protocol-specific HTTP parameter", async () => {
    const requestUrls: URL[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => subscription };
      }
      requestUrls.push(new URL(url));
      return { ok: true, status: 200, json: async () => ({ list: [] }) };
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      fetchImpl,
      subscriptionId: "sub-id",
      token: "secret-token"
    });

    await adapter.listMedia({ categoryId: "2", filters: { area: "内地", year: "2026" }, page: 1, sourceId: "spider_demo" });

    const encoded = requestUrls[0]?.searchParams.get("ext");
    expect(encoded).toBeTruthy();
    expect(JSON.parse(Buffer.from(encoded ?? "", "base64url").toString("utf8"))).toEqual({ area: "内地", year: "2026" });
  });

  it("loads T4 home actions with filter=true and executes their action URL", async () => {
    const actionUrl = "https://action.example/cloud/login";
    const requestUrls: URL[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      requestUrls.push(new URL(url));
      if (url.includes("/subscription/")) {
        return new Response(JSON.stringify(subscription), { headers: { "content-type": "application/json" }, status: 200 });
      }
      if (url.startsWith(actionUrl)) {
        return new Response(JSON.stringify({ msg: "授权已更新" }), { status: 200 });
      }
      return new Response(JSON.stringify({ list: [{ action: actionUrl, vod_id: "cloud-login", vod_name: "登录云盘" }] }), {
        headers: { "content-type": "application/json" },
        status: 200
      });
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      fetchImpl,
      subscriptionId: "sub-id",
      token: "secret-token"
    });

    await expect(adapter.listActions("spider_demo")).resolves.toMatchObject([{ action: actionUrl, id: "cloud-login", title: "登录云盘" }]);
    await expect(adapter.executeAction("spider_demo", actionUrl)).resolves.toEqual({ message: "授权已更新" });

    const homeRequest = requestUrls.find((url) => url.pathname === "/api/tvbox/source/demo");
    expect(homeRequest?.searchParams.get("filter")).toBe("true");
  });

  it("reads legacy type=0 XML CMS with site headers, timeout, and category allow-list", async () => {
    const legacySubscription = {
      sites: [
        {
          api: "https://legacy.example/api.php/provide/vod/",
          categories: ["电影"],
          header: { Referer: "https://legacy.example/" },
          key: "legacy",
          name: "旧 CMS",
          timeout: 5,
          type: 0
        }
      ]
    };
    const requests: Array<{ init?: RequestInit; url: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => legacySubscription };
      }
      requests.push({ init, url });
      return new Response(`<rss><class><ty id="1">电影</ty><ty id="2">电视剧</ty></class><list /></rss>`, {
        headers: { "content-type": "application/xml" },
        status: 200
      });
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({ baseUrl: "http://omnibox.local", fetchImpl, subscriptionId: "sub-id", token: "" });

    await expect(adapter.listCategories("legacy")).resolves.toEqual([{ id: "1", name: "电影", sourceId: "legacy" }]);
    expect(new URL(requests[0]?.url ?? "https://invalid/").searchParams.get("ac")).toBe("list");
    expect(new Headers(requests[0]?.init?.headers).get("referer")).toBe("https://legacy.example/");
  });

  it("reports source play response failures without mislabeling them as OmniBox failures", () => {
    expect(() => parseTvBox2PlayResponse(null)).toThrow("TVBox 源解析响应格式无效。");
    expect(() => parseTvBox2PlayResponse({})).toThrow(MissingSourcePlayUrlError);
    try {
      parseTvBox2PlayResponse({});
    } catch (error: unknown) {
      expect(error).toMatchObject({
        code: "source_play_url_missing",
        message: "TVBox 源解析器未返回播放地址。"
      });
    }
  });

  it("returns direct HTTP media URLs without calling the source play API", async () => {
    const directUrls = [
      "https://v13.wsyzym3u8.com/202607/13/VX2uLyipur27/video/index.m3u8",
      "https://media.example/movie.mp4?token=secret",
      "https://media.example/live/stream.flv#player"
    ];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => subscription };
      }
      throw new Error(`不应请求源播放接口：${url}`);
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    for (const playUrl of directUrls) {
      await expect(
        adapter.resolvePlay({
          sourceId: "spider_demo",
          playUrl,
          playFrom: "线路一"
        })
      ).resolves.toEqual({ parse: 0, url: playUrl });
    }

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats type=1 CMS page URLs as parse targets instead of calling ac=play", async () => {
    const cmsSubscription = {
      sites: [
        {
          api: "https://cms.example/api.php/provide/vod/",
          header: { Referer: "https://cms.example/" },
          key: "cms_v1",
          name: "JSON CMS",
          type: 1
        }
      ]
    };
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === "https://config.example/tv.json") {
        return new Response(JSON.stringify(cmsSubscription), { headers: { "content-type": "application/json" }, status: 200 });
      }
      throw new Error(`type=1 CMS 不应请求播放接口：${url}`);
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "https://config.example",
      fetchImpl,
      subscriptionId: "",
      subscriptionUrl: "https://config.example/tv.json",
      token: ""
    });

    await expect(
      adapter.resolvePlay({
        playFrom: "线路一",
        playUrl: "https://page.example/watch/episode-1",
        sourceId: "cms_v1"
      })
    ).resolves.toEqual({
      headers: { Referer: "https://cms.example/" },
      parse: 1,
      url: "https://page.example/watch/episode-1"
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("passes inline HTTP ext through the extend parameter", async () => {
    const requestUrls: URL[] = [];
    const cmsSubscription = {
      sites: [
        {
          api: "https://cms.example/api.php/provide/vod/",
          ext: { token: "subscription-token", vendor: "demo" },
          key: "cms_ext",
          name: "扩展 CMS",
          type: 1
        }
      ]
    };
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === "https://config.example/tv.json") {
        return new Response(JSON.stringify(cmsSubscription), { headers: { "content-type": "application/json" }, status: 200 });
      }
      requestUrls.push(new URL(url));
      return new Response(JSON.stringify({ list: [] }), { headers: { "content-type": "application/json" }, status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "https://config.example",
      fetchImpl,
      subscriptionId: "",
      subscriptionUrl: "https://config.example/tv.json",
      token: ""
    });

    await adapter.listMedia({ categoryId: "movie", page: 1, sourceId: "cms_ext" });

    expect(requestUrls).toHaveLength(1);
    expect(JSON.parse(requestUrls[0]?.searchParams.get("extend") ?? "null")).toEqual({ token: "subscription-token", vendor: "demo" });
  });

  it("fetches remote T4 ext and uses form POST when extend is too large for a query string", async () => {
    const largeExt = JSON.stringify({ rule: "x".repeat(1_200) });
    const sourceRequests: Array<{ init?: RequestInit; url: string }> = [];
    const t4Subscription = {
      sites: [
        {
          api: "https://t4.example/api",
          ext: "./rules/t4.json",
          key: "t4_ext",
          name: "扩展 T4",
          type: 4
        }
      ]
    };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "https://config.example/tv.json") {
        return new Response(JSON.stringify(t4Subscription), { headers: { "content-type": "application/json" }, status: 200 });
      }
      if (url === "https://config.example/rules/t4.json") {
        return new Response(largeExt, { status: 200 });
      }
      sourceRequests.push({ init, url });
      return new Response(JSON.stringify({ class: [] }), { headers: { "content-type": "application/json" }, status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "https://config.example",
      fetchImpl,
      subscriptionId: "",
      subscriptionUrl: "https://config.example/tv.json",
      token: ""
    });

    await adapter.listCategories("t4_ext");

    expect(sourceRequests).toHaveLength(1);
    expect(sourceRequests[0]?.init?.method).toBe("POST");
    expect(new Headers(sourceRequests[0]?.init?.headers).get("content-type")).toContain("application/x-www-form-urlencoded");
    const body = new URLSearchParams(String(sourceRequests[0]?.init?.body));
    expect(body.get("filter")).toBe("true");
    expect(body.get("extend")).toBe(largeExt);
  });

  it("calls the selected OmniBox source API for list, search, detail, and play", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => subscription };
      }
      if (url.includes("ac=detail")) {
        return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: "v1", vod_name: "详情" }] }) };
      }
      if (url.includes("play=")) {
        return { ok: true, status: 200, json: async () => ({ url: "https://media.example/index.m3u8" }) };
      }
      return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: "v1", vod_name: "列表" }] }) };
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    await adapter.listMedia({ sourceId: "spider_demo", categoryId: "1", page: 2 });
    await adapter.searchMedia({ sourceId: "spider_demo", keyword: "庆余年" });
    await adapter.getMediaDetail("spider_demo", "v1");
    await adapter.resolvePlay({
      sourceId: "spider_demo",
      playUrl: "https://page.example/1",
      playFrom: "线路一"
    });

    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("t=1"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("pg=2"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("wd=%E5%BA%86%E4%BD%99%E5%B9%B4"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("ac=detail"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("ids=v1"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("ac=play"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("play=https%3A%2F%2Fpage.example%2F1"), expect.anything());
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("flag=%E7%BA%BF%E8%B7%AF%E4%B8%80"), expect.anything());
  });

  it("executes a configured type=1 JSON parser when playerContent returns an indirect page", async () => {
    const parsedSubscription = {
      parses: [
        {
          ext: { flag: ["线路一"] },
          header: { "User-Agent": "Parser-Test" },
          name: "JSON解析",
          type: 1,
          url: "https://parser.example/?url="
        }
      ],
      sites: subscription.sites
    };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/subscription/")) return { ok: true, status: 200, json: async () => parsedSubscription };
      if (url.startsWith("https://parser.example/")) {
        expect(new Headers(init?.headers).get("user-agent")).toBe("Parser-Test");
        return new Response(JSON.stringify({ data: { header: { Referer: "https://page.example/" }, url: "https://media.example/final.m3u8" } }), {
          status: 200
        });
      }
      return { ok: true, status: 200, json: async () => ({ parse: 1, url: "https://page.example/watch/1" }) };
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({ baseUrl: "http://omnibox.local", fetchImpl, subscriptionId: "sub-id", token: "" });

    await expect(adapter.resolvePlay({ playFrom: "线路一", playUrl: "episode-id", sourceId: "spider_demo" })).resolves.toEqual({
      headers: { Referer: "https://page.example/" },
      parse: 0,
      parserName: "JSON解析",
      parserUrl: "https://parser.example/?url=",
      url: "https://media.example/final.m3u8"
    });
    expect(fetchImpl).toHaveBeenCalledWith("https://parser.example/?url=https://page.example/watch/1", expect.anything());
  });

  it("passes the search AbortSignal to subscription and source fetches", async () => {
    const fetchOptions: Array<RequestInit | undefined> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      fetchOptions.push(init);
      if (url.includes("/subscription/")) {
        return { ok: true, status: 200, json: async () => subscription };
      }
      return { ok: true, status: 200, json: async () => ({ list: [] }) };
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });
    const controller = new AbortController();

    await adapter.searchMedia({ sourceId: "spider_demo", keyword: "庆余年", signal: controller.signal });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchOptions[0]).toMatchObject({ signal: controller.signal });
    expect(fetchOptions[1]).toMatchObject({ signal: controller.signal });
  });
});
