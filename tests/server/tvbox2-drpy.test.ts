import { describe, expect, it, vi } from "vitest";
import type { DrpyExecutor } from "../../src/server/drpyExecutor";
import { parseTvBox2ProxyResponse, parseTvBox2Sources, resolveTvBox2DrpySite, TvBox2Adapter } from "../../src/server/omnibox/tvbox2";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";

const subscriptionUrl = "https://cdn.example/config/js.json";
const drpySubscription = {
  sites: [
    {
      api: "./lib/drpy2.min.js",
      ext: "./js/demo.js",
      key: "drpy_demo",
      name: "DRPY 演示源",
      searchable: 1,
      type: 3
    },
    {
      api: "csp_Demo",
      ext: "./jar/demo.json",
      key: "jar_demo",
      name: "JAR 演示源",
      searchable: 1,
      type: 3
    }
  ]
};

describe("TVBox2 DRPY adapter", () => {
  it("resolves relative DRPY2 rules while keeping csp JAR sources disabled", () => {
    expect(resolveTvBox2DrpySite(drpySubscription.sites[0], subscriptionUrl)).toEqual({
      engineUrl: "https://cdn.example/config/lib/drpy2.min.js",
      ext: "https://cdn.example/config/js/demo.js"
    });
    expect(parseTvBox2Sources(drpySubscription, { drpyEnabled: true, subscriptionUrl })).toEqual([
      {
        capabilities: {
          ...DEFAULT_SOURCE_CAPABILITIES,
          detail: true,
          headers: true,
          play: true,
          search: true
        },
        contentKind: "vod",
        enabled: true,
        id: "drpy_demo",
        name: "DRPY 演示源",
        qualityScore: 0,
        runtime: "drpy",
        subscriptionId: "default",
        type: "tvbox2"
      },
      {
        capabilities: DEFAULT_SOURCE_CAPABILITIES,
        contentKind: "vod",
        enabled: false,
        id: "jar_demo",
        name: "JAR 演示源",
        qualityScore: 0,
        subscriptionId: "default",
        type: "unsupported"
      }
    ]);
  });

  it("keeps DRPY sources disabled when the Docker worker is not configured", () => {
    expect(parseTvBox2Sources(drpySubscription, { subscriptionUrl })[0]).toMatchObject({
      enabled: false,
      type: "unsupported"
    });
  });

  it("routes category, search, detail, and play operations through the DRPY executor", async () => {
    const execute = vi.fn<DrpyExecutor["execute"]>(async (input) => {
      if (input.operation === "home") {
        return { class: [{ type_id: "movie", type_name: "电影" }] };
      }
      if (input.operation === "detail") {
        return {
          list: [
            {
              vod_id: "v1",
              vod_name: "演示详情",
              vod_play_from: "线路一",
              vod_play_url: "正片$https://page.example/v1"
            }
          ]
        };
      }
      if (input.operation === "play") {
        return { parse: 0, url: "https://media.example/v1.m3u8" };
      }
      return { list: [{ vod_id: "v1", vod_name: input.operation === "search" ? "搜索结果" : "分类结果" }] };
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(drpySubscription), { status: 200 })) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      ...{ baseUrl: "https://cdn.example", subscriptionId: "", token: "" },
      drpyExecutor: { execute },
      fetchImpl,
      subscriptionUrl
    });

    await expect(adapter.listSources()).resolves.toHaveLength(2);
    await expect(adapter.listCategories("drpy_demo")).resolves.toEqual([{ id: "movie", name: "电影", sourceId: "drpy_demo" }]);
    await expect(adapter.listMedia({ categoryId: "movie", page: 2, sourceId: "drpy_demo" })).resolves.toMatchObject([{ id: "v1", title: "分类结果" }]);
    await expect(adapter.searchMedia({ keyword: "庆余年", page: 2, quick: true, sourceId: "drpy_demo" })).resolves.toMatchObject([
      { id: "v1", title: "搜索结果" }
    ]);
    await expect(adapter.getMediaDetail("drpy_demo", "v1")).resolves.toMatchObject({ id: "v1", title: "演示详情" });
    await expect(adapter.resolvePlay({ playFrom: "线路一", playUrl: "https://page.example/v1", sourceId: "drpy_demo" })).resolves.toEqual({
      parse: 0,
      url: "https://media.example/v1.m3u8",
      headers: undefined
    });

    expect(execute).toHaveBeenNthCalledWith(
      1,
      {
        args: [true],
        ext: "https://cdn.example/config/js/demo.js",
        operation: "home",
        sourceKey: expect.stringMatching(/^[a-f0-9]{64}$/)
      },
      undefined
    );
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["movie", "2", true, {}], operation: "category" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["庆余年", true, 2], operation: "search" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: ["线路一", "https://page.example/v1", []], operation: "play" }), undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("merges DRPY actions returned by home and homeVod", async () => {
    const execute = vi.fn<DrpyExecutor["execute"]>(async (input) => {
      if (input.operation === "home") {
        return { list: [{ action: "open-account", vod_id: "account", vod_name: "账号配置" }] };
      }
      if (input.operation === "homeVod") {
        return { list: [{ action: "clear-cache", vod_id: "cache", vod_name: "清除缓存" }] };
      }
      return {};
    });
    const adapter = new TvBox2Adapter({
      baseUrl: "https://cdn.example",
      drpyExecutor: { execute },
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(drpySubscription), { status: 200 })) as unknown as typeof fetch,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.listActions("drpy_demo")).resolves.toMatchObject([
      { action: "open-account", id: "account", title: "账号配置" },
      { action: "clear-cache", id: "cache", title: "清除缓存" }
    ]);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [true], operation: "home" }), undefined);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [], operation: "homeVod" }), undefined);
  });

  it("isolates DRPY local state keys for the same source id in different subscriptions", async () => {
    const sourceKeys: string[] = [];
    const execute = vi.fn<DrpyExecutor["execute"]>(async (input) => {
      sourceKeys.push(input.sourceKey);
      return { class: [] };
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(drpySubscription), { status: 200 })) as unknown as typeof fetch;
    const createAdapter = (url: string) =>
      new TvBox2Adapter({
        baseUrl: "https://cdn.example",
        drpyExecutor: { execute },
        fetchImpl,
        subscriptionId: "",
        subscriptionUrl: url,
        token: ""
      });

    await createAdapter("https://cdn.example/config-a.json").listCategories("drpy_demo");
    await createAdapter("https://cdn.example/config-b.json").listCategories("drpy_demo");

    expect(sourceKeys).toHaveLength(2);
    expect(sourceKeys[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(sourceKeys[1]).toMatch(/^[a-f0-9]{64}$/);
    expect(sourceKeys[0]).not.toBe(sourceKeys[1]);
  });

  it("executes DRPY proxy_rule and normalizes its HTTP response tuple", async () => {
    const execute = vi.fn<DrpyExecutor["execute"]>(async () => [200, "application/vnd.apple.mpegurl", "#EXTM3U\nsegment.ts", { "Cache-Control": "no-cache" }]);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(drpySubscription), { status: 200 })) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "https://cdn.example",
      drpyExecutor: { execute },
      fetchImpl,
      subscriptionId: "",
      subscriptionUrl,
      token: ""
    });

    await expect(adapter.executeProxy("drpy_demo", { do: "js", id: "v1" })).resolves.toEqual({
      body: "#EXTM3U\nsegment.ts",
      contentType: "application/vnd.apple.mpegurl",
      headers: { "cache-control": "no-cache" },
      statusCode: 200
    });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ args: [{ do: "js", id: "v1" }], operation: "proxy" }), undefined);
  });

  it("rejects non-standard DRPY proxy responses", () => {
    expect(() => parseTvBox2ProxyResponse({ body: "not a tuple" })).toThrow("没有返回标准响应");
  });
});
