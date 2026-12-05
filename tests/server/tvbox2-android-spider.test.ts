import { describe, expect, it, vi } from "vitest";
import type { AndroidSpiderExecutor } from "../../src/server/androidSpiderExecutor";
import type { CloudDriveResolver } from "../../src/server/cloudDriveService";
import { parseTvBox2ActionResponse, parseTvBox2Sources, resolveTvBox2AndroidSpiderSite, TvBox2Adapter } from "../../src/server/omnibox/tvbox2";
import { countTvBox2AndroidSpiderSites } from "../../src/server/omnibox/tvbox2AndroidSpider";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";

const subscriptionUrl = "https://cdn.example/config/tv.json";
const rootJarMd5 = "0123456789abcdef0123456789abcdef";
const subscription = {
  flags: ["qq", " youku ", "qq", 42, ""],
  spider: `./jar/spider.jpg;md5;${rootJarMd5}`,
  sites: [
    {
      api: "csp_DemoGuard",
      ext: "./ext/demo.json",
      key: "android_demo",
      name: "Android Spider 演示源",
      searchable: 1,
      type: 3
    }
  ]
};

function createExecutor(execute: AndroidSpiderExecutor["execute"]): AndroidSpiderExecutor {
  return {
    execute,
    interact: vi.fn(async () => ({})),
    proxy: vi.fn(async () => new Response("proxy")),
    proxyBaseUrl: "http://baotvbox-drpy-egress:5761"
  };
}

describe("TVBox2 Android Spider adapter", () => {
  it("counts only csp_* sites that have a resolvable JAR", () => {
    expect(
      countTvBox2AndroidSpiderSites(
        {
          sites: [
            subscription.sites[0],
            { api: "csp_MissingJar", key: "missing", type: 3 },
            { api: "https://cms.example/api.php", key: "cms", type: 1 },
            { api: "csp_CustomJar", jar: "./jar/custom.jar", key: "custom", type: 3 }
          ],
          spider: subscription.spider
        },
        subscriptionUrl
      )
    ).toBe(3);
    expect(countTvBox2AndroidSpiderSites({ sites: [{ api: "csp_MissingJar", key: "missing", type: 3 }] }, subscriptionUrl)).toBe(0);
  });

  it("resolves root and per-site JAR declarations relative to the subscription", () => {
    expect(resolveTvBox2AndroidSpiderSite(subscription.sites[0], subscriptionUrl, subscription.spider)).toEqual({
      api: "csp_DemoGuard",
      ext: "https://cdn.example/config/ext/demo.json",
      jar: `https://cdn.example/config/jar/spider.jpg;md5;${rootJarMd5}`
    });
    expect(
      resolveTvBox2AndroidSpiderSite(
        { ...subscription.sites[0], jar: "https://jar.example/custom.jar;md5;fedcba9876543210fedcba9876543210" },
        subscriptionUrl,
        subscription.spider
      )
    ).toMatchObject({ jar: "https://jar.example/custom.jar;md5;fedcba9876543210fedcba9876543210" });
    expect(resolveTvBox2AndroidSpiderSite(subscription.sites[0], subscriptionUrl, "./jar/spider.jpg;md5;./jar/spider.md5")).toMatchObject({
      jar: "https://cdn.example/config/jar/spider.jpg;md5;https://cdn.example/config/jar/spider.md5"
    });
    expect(resolveTvBox2AndroidSpiderSite({ ...subscription.sites[0], jar: "" }, subscriptionUrl, subscription.spider)).toMatchObject({
      jar: `https://cdn.example/config/jar/spider.jpg;md5;${rootJarMd5}`
    });
  });

  it("enables csp_* only when the Android bridge is configured", () => {
    expect(parseTvBox2Sources(subscription, { subscriptionUrl })[0]).toMatchObject({
      capabilities: DEFAULT_SOURCE_CAPABILITIES,
      enabled: false,
      type: "unsupported"
    });
    expect(parseTvBox2Sources(subscription, { androidSpiderEnabled: true, subscriptionUrl })[0]).toMatchObject({
      enabled: true,
      type: "tvbox2",
      capabilities: {
        ...DEFAULT_SOURCE_CAPABILITIES,
        detail: true,
        headers: true,
        play: true,
        search: true
      }
    });
  });

  it("labels Android Spider runtime and special source semantics", () => {
    const classified = parseTvBox2Sources(
      {
        spider: subscription.spider,
        sites: [
          { api: "csp_Demo", key: "vod", name: "普通影视", type: 3 },
          { api: "csp_SixV", key: "sixv", name: "新6V", type: 3 },
          { api: "csp_YpanSo", key: "ypan", name: "云盘搜索", type: 3 },
          { api: "csp_Kanqiu", key: "ball", name: "看球", type: 3 },
          { api: "csp_Push", key: "push", name: "推送", type: 3 }
        ]
      },
      { androidSpiderEnabled: true, subscriptionUrl }
    );

    expect(classified.map(({ contentKind, runtime }) => ({ contentKind, runtime }))).toEqual([
      { contentKind: "vod", runtime: "android-spider" },
      { contentKind: "magnet", runtime: "android-spider" },
      { contentKind: "search", runtime: "android-spider" },
      { contentKind: "live", runtime: "android-spider" },
      { contentKind: "push", runtime: "android-spider" }
    ]);
  });

  it("classifies MyDrive configuration entries as tools instead of cloud media", () => {
    const [source] = parseTvBox2Sources(
      {
        spider: subscription.spider,
        sites: [{ api: "csp_MyDriveGuard", key: "MDrive", name: "🗂我的云盘┃我配置", type: 3 }]
      },
      { androidSpiderEnabled: true, subscriptionUrl }
    );

    expect(source).toMatchObject({ contentKind: "utility", runtime: "android-spider" });
  });

  it("adds BaoTvBox cloud login actions to an Android tool source and handles its private login session", async () => {
    const executeAction = vi.fn(async () => ({ message: "请扫码" }));
    const interactAction = vi.fn(async () => ({ message: "登录成功" }));
    const cloudDriveResolver: CloudDriveResolver = {
      executeAction,
      interactAction,
      listActions: (sourceId) => [
        {
          action: "baotvbox-cloud-login:quark",
          id: "baotvbox-cloud-login:quark",
          sourceId,
          title: "夸克扫码登录",
          tags: []
        }
      ],
      resolve: vi.fn(async () => undefined)
    };
    const toolSubscription = {
      ...subscription,
      sites: [{ api: "csp_MyDriveGuard", ext: "./ext/cloud.txt", key: "MDrive", name: "🗂我的云盘┃我配置", type: 3 }]
    };
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(async (input) =>
        input.operation === "category" ? { list: [{ action: "login-cloud", vod_id: "0000", vod_name: "登入自己网盘" }] } : { list: [] }
      ),
      baseUrl: "https://cdn.example",
      cloudDriveResolver,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(toolSubscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listActions("MDrive", "peizhi")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ action: "baotvbox-cloud-login:quark", title: "夸克扫码登录" })])
    );
    await expect(adapter.executeAction("MDrive", "baotvbox-cloud-login:quark")).resolves.toEqual({ message: "请扫码" });
    await expect(adapter.interactAction("MDrive", "cloud_session", { type: "refresh" })).resolves.toEqual({ message: "登录成功" });
    expect(executeAction).toHaveBeenCalledWith("baotvbox-cloud-login:quark", undefined);
    expect(interactAction).toHaveBeenCalledWith("cloud_session", { type: "refresh" }, undefined);
  });

  it("routes catalog and playback calls through the Android bridge", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async (input) => {
      if (input.operation === "home") return { class: [{ type_id: "movie", type_name: "电影" }] };
      if (input.operation === "detail") {
        return {
          list: [
            {
              vod_id: "v1",
              vod_name: "演示详情",
              vod_play_from: "线路一",
              vod_play_url: "正片$proxy-id"
            }
          ]
        };
      }
      if (input.operation === "play") {
        return { parse: 0, url: "http://127.0.0.1:9979/proxy?do=video&id=v1" };
      }
      return { list: [{ vod_id: "v1", vod_name: input.operation === "search" ? "搜索结果" : "分类结果" }] };
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch;
    const executor = createExecutor(execute);
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: executor,
      baseUrl: "https://cdn.example",
      fetchImpl,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listCategories("android_demo")).resolves.toEqual([{ id: "movie", name: "电影", sourceId: "android_demo" }]);
    await expect(adapter.listMedia({ categoryId: "movie", page: 2, sourceId: "android_demo" })).resolves.toMatchObject([{ id: "v1", title: "分类结果" }]);
    await expect(adapter.searchMedia({ keyword: "庆余年", page: 2, quick: true, sourceId: "android_demo" })).resolves.toMatchObject([
      { id: "v1", title: "搜索结果" }
    ]);
    await expect(adapter.getMediaDetail("android_demo", "v1")).resolves.toMatchObject({ id: "v1", title: "演示详情" });
    const resolved = await adapter.resolvePlay({ playFrom: "线路一", playUrl: "proxy-id", sourceId: "android_demo" });
    const proxyUrl = new URL(resolved.url);

    expect(proxyUrl.origin).toBe("http://baotvbox-drpy-egress:5761");
    expect(proxyUrl.pathname).toBe("/proxy");
    expect(proxyUrl.searchParams.get("do")).toBe("video");
    expect(proxyUrl.searchParams.get("id")).toBe("v1");
    expect(proxyUrl.searchParams.get("siteKey")).toMatch(/^[a-f0-9]{64}$/);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [true],
        operation: "home",
        source: {
          api: "csp_DemoGuard",
          ext: "https://cdn.example/config/ext/demo.json",
          jar: `https://cdn.example/config/jar/spider.jpg;md5;${rootJarMd5}`,
          sourceKey: expect.stringMatching(/^[a-f0-9]{64}$/)
        }
      }),
      undefined
    );
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [["v1"]], operation: "detail" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["庆余年", true, "2"], operation: "search" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["线路一", "proxy-id", ["qq", "youku"]], operation: "play" }), undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("routes TVBox tool actions through Spider.action and reads its message", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async (input) => {
      if (input.operation === "action") return JSON.stringify({ msg: "网盘授权已更新" });
      if (input.operation === "home") return { class: [{ type_id: "peizhi", type_name: "云盘配置" }] };
      if (input.operation === "category") {
        return { list: [{ action: "login-cloud", vod_id: "0000", vod_name: "登入自己网盘" }] };
      }
      return {};
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ...subscription,
              sites: [{ api: "csp_MyDriveGuard", ext: "./ext/cloud.txt", key: "MDrive", name: "🗂我的云盘┃我配置", type: 3 }]
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listActions("MDrive", "peizhi")).resolves.toMatchObject([{ action: "login-cloud", id: "0000", title: "登入自己网盘" }]);
    await expect(adapter.executeAction("MDrive", "login-cloud")).resolves.toEqual({ message: "网盘授权已更新" });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["login-cloud"], operation: "action" }), undefined);
  });

  it("rejects an empty action response instead of reporting a false success", () => {
    expect(() => parseTvBox2ActionResponse(null)).toThrow("没有返回结果");
    expect(() => parseTvBox2ActionResponse("")).toThrow("没有返回结果");
    expect(() => parseTvBox2ActionResponse({})).toThrow("没有返回结果");
  });

  it("parses and continues a bounded Android login interaction", async () => {
    const interactionPayload = {
      baotvboxAction: {
        imageDataUrl: "data:image/png;base64,cG5n",
        message: "请扫码登录",
        sessionId: "login-session",
        status: "interaction",
        viewportHeight: 180,
        viewportWidth: 320
      }
    };
    const interact = vi.fn(async () => interactionPayload);
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: {
        ...createExecutor(vi.fn(async () => interactionPayload)),
        interact
      },
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.executeAction("android_demo", "login-cloud")).resolves.toMatchObject({
      interaction: { imageDataUrl: "data:image/png;base64,cG5n", sessionId: "login-session" },
      message: "请扫码登录"
    });
    await expect(adapter.interactAction("android_demo", "login-session", { type: "refresh" })).resolves.toMatchObject({
      interaction: { sessionId: "login-session" }
    });
    expect(interact).toHaveBeenCalledWith(
      expect.objectContaining({ command: { type: "refresh" }, sessionId: "login-session", source: expect.objectContaining({ api: "csp_DemoGuard" }) }),
      undefined
    );
  });

  it("merges Android Spider actions returned by homeContent and homeVideoContent", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async (input) => {
      if (input.operation === "home") {
        return { list: [{ action: "open-home-config", vod_id: "home", vod_name: "首页配置" }] };
      }
      if (input.operation === "homeVideo") {
        return {
          list: [
            { action: "open-home-config", vod_id: "home", vod_name: "首页配置" },
            { action: "open-video-config", vod_id: "video", vod_name: "视频配置" }
          ]
        };
      }
      return {};
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ...subscription,
              sites: [{ api: "csp_MyDriveGuard", key: "MDrive", name: "🗂我的云盘┃我配置", type: 3 }]
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listActions("MDrive")).resolves.toMatchObject([
      { action: "open-home-config", id: "home", title: "首页配置" },
      { action: "open-video-config", id: "video", title: "视频配置" }
    ]);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [true], operation: "home" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [], operation: "homeVideo" }), undefined);
  });

  it("loads dynamic live subscriptions through Spider.liveContent", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async (input) => {
      if (input.operation === "live") {
        return `央视,#genre#\nCCTV1综合,https://live.example/cctv1/index.m3u8`;
      }
      return {};
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              lives: [
                {
                  api: "csp_LiveGuard",
                  ext: "./ext/live.json",
                  name: "动态直播",
                  type: 3,
                  url: "live-provider-token"
                }
              ],
              spider: subscription.spider
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listLiveChannels({ group: "央视" })).resolves.toEqual([
      {
        group: "央视",
        id: "text:央视:CCTV1综合:0",
        name: "CCTV1综合",
        sourceName: "动态直播",
        url: "https://live.example/cctv1/index.m3u8"
      }
    ]);
    expect(execute).toHaveBeenCalledWith(
      {
        args: ["live-provider-token"],
        operation: "live",
        source: {
          api: "csp_LiveGuard",
          ext: "https://cdn.example/config/ext/live.json",
          jar: `https://cdn.example/config/jar/spider.jpg;md5;${rootJarMd5}`,
          sourceKey: expect.stringMatching(/^[a-f0-9]{64}$/)
        }
      },
      expect.any(AbortSignal)
    );
  });

  it("parses channel groups returned as JSON by Spider.liveContent", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async (input) => {
      if (input.operation !== "live") return {};
      return JSON.stringify([
        {
          channel: [{ name: "CCTV1综合", urls: ["https://live.example/cctv1/main.m3u8", "https://live.example/cctv1/backup.m3u8"] }],
          name: "央视"
        }
      ]);
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              lives: [{ api: "csp_LiveGuard", name: "动态 JSON 直播", url: "json-provider-token" }],
              spider: subscription.spider
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listLiveChannels({ group: "央视" })).resolves.toMatchObject([
      { name: "CCTV1综合", sourceName: "动态 JSON 直播", url: "https://live.example/cctv1/main.m3u8" },
      { name: "CCTV1综合", sourceName: "动态 JSON 直播", url: "https://live.example/cctv1/backup.m3u8" }
    ]);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["json-provider-token"], operation: "live" }), expect.any(AbortSignal));
  });

  it("leaves direct media URLs returned by Android Spider unchanged", async () => {
    const executor = createExecutor(async () => ({ parse: 0, url: "https://media.example/movie.m3u8" }));
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: executor,
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.resolvePlay({ playUrl: "proxy-id", sourceId: "android_demo" })).resolves.toMatchObject({
      parse: 0,
      url: "https://media.example/movie.m3u8"
    });
  });

  it("routes Android cloud-drive JSON through the main cloud resolver before generic TVBox parsing", async () => {
    const cloudPayload = {
      fid: "file-id",
      flag: "夸父盘",
      sId: "share-id",
      sToken: "share-token",
      share_fid_token: "file-token"
    };
    const resolve = vi.fn(async (input: unknown) =>
      input === cloudPayload
        ? {
            headers: { Cookie: "private-cookie" },
            parse: 0 as const,
            url: "https://download.example/movie.mp4"
          }
        : undefined
    );
    const cloudDriveResolver: CloudDriveResolver = {
      executeAction: vi.fn(async () => undefined),
      interactAction: vi.fn(async () => undefined),
      listActions: vi.fn(() => []),
      resolve
    };
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(async () => cloudPayload),
      baseUrl: "https://cdn.example",
      cloudDriveResolver,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.resolvePlay({ playFrom: "夸父原1", playUrl: "cloud-json", sourceId: "android_demo" })).resolves.toEqual({
      headers: { Cookie: "private-cookie" },
      parse: 0,
      url: "https://download.example/movie.mp4"
    });
    expect(resolve).toHaveBeenCalledWith(cloudPayload);
  });

  it("bypasses Android playerContent when detail already contains cloud-drive JSON", async () => {
    const playUrl = JSON.stringify({
      flag: "嘟嘟盘",
      fs_id: "baidu-file",
      seKey: "baidu-token",
      share_id: "baidu-share"
    });
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async () => {
      throw new Error("不应再次调用 Android Spider playerContent");
    });
    const resolve = vi.fn(async (input: unknown) =>
      input === playUrl
        ? {
            headers: { Cookie: "private-cookie" },
            parse: 0 as const,
            url: "https://download.example/baidu.mp4"
          }
        : undefined
    );
    const cloudDriveResolver: CloudDriveResolver = {
      executeAction: vi.fn(async () => undefined),
      interactAction: vi.fn(async () => undefined),
      listActions: vi.fn(() => []),
      resolve
    };
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      cloudDriveResolver,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.resolvePlay({ playFrom: "嘟嘟原2", playUrl, sourceId: "android_demo" })).resolves.toEqual({
      headers: { Cookie: "private-cookie" },
      parse: 0,
      url: "https://download.example/baidu.mp4"
    });
    expect(resolve).toHaveBeenCalledWith(playUrl);
    expect(execute).not.toHaveBeenCalled();
  });

  it("bypasses Android playerContent when the detail already contains a direct media URL", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async () => {
      throw new Error("不应调用 Android Spider playerContent");
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(
      adapter.resolvePlay({
        playFrom: "直链",
        playUrl: "https://media.example/movie/index.m3u8?token=signed",
        sourceId: "android_demo"
      })
    ).resolves.toEqual({
      parse: 0,
      url: "https://media.example/movie/index.m3u8?token=signed"
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("relays a direct Android loopback media URL without calling playerContent", async () => {
    const execute = vi.fn<AndroidSpiderExecutor["execute"]>(async () => {
      throw new Error("不应调用 Android Spider playerContent");
    });
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: createExecutor(execute),
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    const resolved = await adapter.resolvePlay({
      playFrom: "本地代理",
      playUrl: "http://127.0.0.1:18888/hls/channel/index.m3u8?token=signed",
      sourceId: "android_demo"
    });
    const relayUrl = new URL(resolved.url);

    expect(relayUrl.origin).toBe("http://baotvbox-drpy-egress:5761");
    expect(relayUrl.pathname).toMatch(/^\/relay\/[a-f0-9]{64}\/http\/18888\/hls\/channel\/index\.m3u8$/);
    expect(relayUrl.searchParams.get("token")).toBe("signed");
    expect(execute).not.toHaveBeenCalled();
  });

  it("rewrites the TVBox private proxy scheme to the Android bridge", async () => {
    const executor = createExecutor(async () => ({
      parse: 0,
      url: "proxy://go=SuperParse&flag=线路一&url=aHR0cHM6Ly9leGFtcGxlLmNvbQ=="
    }));
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: executor,
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    const resolved = await adapter.resolvePlay({ playUrl: "proxy-id", sourceId: "android_demo" });
    const proxyUrl = new URL(resolved.url);

    expect(proxyUrl.origin).toBe("http://baotvbox-drpy-egress:5761");
    expect(proxyUrl.pathname).toBe("/proxy");
    expect(proxyUrl.searchParams.get("go")).toBe("SuperParse");
    expect(proxyUrl.searchParams.get("flag")).toBe("线路一");
    expect(proxyUrl.searchParams.get("url")).toBe("aHR0cHM6Ly9leGFtcGxlLmNvbQ==");
    expect(proxyUrl.searchParams.get("siteKey")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rewrites a legacy internal Android bridge hostname to the fixed gateway", async () => {
    const executor = createExecutor(async () => ({
      parse: 0,
      url: "http://baotvbox-android-spider:9979/proxy?do=legacy&id=1"
    }));
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: executor,
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    const resolved = await adapter.resolvePlay({ playUrl: "proxy-id", sourceId: "android_demo" });
    const proxyUrl = new URL(resolved.url);

    expect(proxyUrl.origin).toBe("http://baotvbox-drpy-egress:5761");
    expect(proxyUrl.pathname).toBe("/proxy");
    expect(proxyUrl.searchParams.get("do")).toBe("legacy");
    expect(proxyUrl.searchParams.get("siteKey")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("relays Android loopback proxies that listen on a non-bridge port", async () => {
    const executor = createExecutor(async () => ({
      parse: 0,
      url: "http://127.0.0.1:18888/hls/channel/index.m3u8?token=signed"
    }));
    const adapter = new TvBox2Adapter({
      androidSpiderExecutor: executor,
      baseUrl: "https://cdn.example",
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(subscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    const resolved = await adapter.resolvePlay({ playUrl: "proxy-id", sourceId: "android_demo" });
    const relayUrl = new URL(resolved.url);

    expect(relayUrl.origin).toBe("http://baotvbox-drpy-egress:5761");
    expect(relayUrl.pathname).toMatch(/^\/relay\/[a-f0-9]{64}\/http\/18888\/hls\/channel\/index\.m3u8$/);
    expect(relayUrl.searchParams.get("token")).toBe("signed");
  });
});
