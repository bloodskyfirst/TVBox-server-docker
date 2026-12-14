import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { describe, expect, it, vi } from "vitest";
import type { MediaItem, ResolvedPlay, Source } from "../../src/shared/media";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";
import type { AdapterRequestContext } from "../../src/server/routeContracts";
import type { SourceAdapter } from "../../src/server/sourceAdapterRegistry";
import { registerT4Routes } from "../../src/server/t4Routes";
import { registerT4SocketRoutes } from "../../src/server/t4SocketRoutes";

function createSource(id: string): Source {
  return {
    id,
    name: id,
    type: "tvbox2",
    enabled: true,
    capabilities: { ...DEFAULT_SOURCE_CAPABILITIES, detail: true, play: true, search: true }
  };
}

function createItem(id: string, title: string, sourceId = "siteA"): MediaItem {
  return { id, sourceId, title, tags: [], coverUrl: "", vod_remarks: "" } as unknown as MediaItem;
}

function createMockAdapter(): SourceAdapter {
  return {
    capabilities: { ...DEFAULT_SOURCE_CAPABILITIES, detail: true, play: true, search: true },
    listSources: vi.fn(async () => [createSource("siteA")]),
    listCategories: vi.fn(async () => [{ id: "1", sourceId: "siteA", name: "电影" }]),
    listMediaPage: vi.fn(async () => ({ items: [createItem("v1", "首页片")], page: 1 })),
    searchMediaPage: vi.fn(async () => ({ items: [createItem("v2", "搜索片")], page: 1 })),
    getMediaDetail: vi.fn(async () => ({ ...createItem("v1", "首页片"), episodes: [] })),
    resolvePlay: vi.fn(async (): Promise<ResolvedPlay> => ({ parse: 0, url: "https://media.example/a.m3u8" })),
    listLiveGroups: vi.fn(async () => []),
    listLiveChannels: vi.fn(async () => [])
  } as unknown as SourceAdapter;
}

async function createSocketApp() {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  const context: AdapterRequestContext = {
    adapter: createMockAdapter(),
    cacheScope: "sub-1:http://sub",
    kind: "single",
    subscriptionId: "sub-1"
  };
  registerT4Routes({
    app,
    adapterContextForRequest: async () => context,
    adapterContextsForSourceCatalog: async () => [context],
    indirectPlayResolver: vi.fn(async () => ({ parse: 0 as const, url: "https://sniffed.example/v.mp4" })),
    port: 8088,
    remoteHost: "192.168.1.10"
  });
  registerT4SocketRoutes(app);
  await app.ready();
  return { app, context };
}

function nextMessage(ws: Awaited<ReturnType<typeof Fastify.prototype.injectWS>>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.once("message", (data: { toString(): string }) => resolve(JSON.parse(data.toString()) as Record<string, unknown>));
  });
}

describe("T4 WebSocket 订阅端点", () => {
  it("sites-socket 订阅带 socket 标记且站点 api 仍指向 HTTP 回退", async () => {
    const { app } = await createSocketApp();
    try {
      const response = await app.inject({ method: "GET", url: "/t4/sites-socket", headers: { host: "192.168.6.180:5666" } });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { sites: Array<{ api: string }>; socket: { url: string; protocol: number } };
      expect(body.socket.protocol).toBe(1);
      expect(body.socket.url).toContain("192.168.6.180:5666");
      expect(body.socket.url).toMatch(/^ws:\/\//);
      expect(body.sites[0].api).toContain("/t4/");
      expect(body.sites[0].api).toMatch(/^http:\/\//);
    } finally {
      await app.close();
    }
  });

  it("订阅搜索经 inject 复用 T4 handler 并原样回传 requestId/token", async () => {
    const { app, context } = await createSocketApp();
    try {
      const ws = await app.injectWS("/socket");
      const reply = nextMessage(ws);
      ws.send(JSON.stringify({
        requestId: 7,
        token: 3,
        action: "search",
        siteKey: "siteA",
        args: { wd: "测试", pg: 1, quick: 0 }
      }));
      const message = await reply;
      expect(message.requestId).toBe(7);
      expect(message.token).toBe(3);
      expect(message.done).toBe(true);
      const payload = message.payload as { list: Array<{ vod_name: string }> };
      expect(payload.list[0].vod_name).toBe("搜索片");
      expect(context.adapter.searchMediaPage).toHaveBeenCalledWith(
        expect.objectContaining({ keyword: "测试", quick: true, sourceId: "siteA" })
      );
      ws.terminate();
    } finally {
      await app.close();
    }
  });

  it("心跳 ping 返回 pong，不触发订阅", async () => {
    const { app } = await createSocketApp();
    try {
      const ws = await app.injectWS("/socket");
      const reply = nextMessage(ws);
      ws.send(JSON.stringify({ type: "ping" }));
      expect(await reply).toEqual({ type: "pong" });
      ws.terminate();
    } finally {
      await app.close();
    }
  });

  it("未知 action 被忽略，连接不受影响", async () => {
    const { app, context } = await createSocketApp();
    try {
      const ws = await app.injectWS("/socket");
      ws.send(JSON.stringify({ requestId: 1, token: 1, action: "bogus", siteKey: "siteA" }));
      ws.send(JSON.stringify({ type: "ping" }));
      const message = await nextMessage(ws);
      expect(message).toEqual({ type: "pong" });
      expect(context.adapter.searchMediaPage).not.toHaveBeenCalled();
      ws.terminate();
    } finally {
      await app.close();
    }
  });
});
