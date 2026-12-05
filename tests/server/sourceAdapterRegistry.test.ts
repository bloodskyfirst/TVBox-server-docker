import { describe, expect, it, vi } from "vitest";
import { createDefaultSourceAdapterRegistry } from "../../src/server/sourceAdapterRegistry";
import type { SubscriptionType } from "../../src/shared/settings";

describe("SourceAdapterRegistry", () => {
  it("creates a TVBox2 adapter from a subscription URL", async () => {
    const subscriptionUrl = "https://cdn.example/subscription.json?token=secret-token";
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sites: [
          {
            key: "demo",
            name: "演示源",
            type: 1,
            api: "https://source.example/api.php"
          }
        ]
      })
    })) as unknown as typeof fetch;
    const registry = createDefaultSourceAdapterRegistry({ fetchImpl });

    const adapter = registry.create("tvbox2", { subscriptionUrl });
    const sources = await adapter.listSources();

    expect(adapter.capabilities).toEqual({
      audiobook: false,
      detail: true,
      headers: true,
      live: true,
      music: false,
      play: true,
      requiresProxy: false,
      search: true
    });
    expect(sources).toMatchObject([{ id: "demo", name: "演示源", type: "cms", enabled: true }]);
    expect(fetchImpl).toHaveBeenCalledWith(subscriptionUrl, {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
  });

  it("rejects unsupported subscription protocols", () => {
    const registry = createDefaultSourceAdapterRegistry();

    expect(() =>
      registry.create("unknown" as SubscriptionType, {
        subscriptionUrl: "https://cdn.example/subscription.json"
      })
    ).toThrow("当前不支持该订阅协议");
  });

  it("passes the live subscription kind to the TVBox adapter", async () => {
    const subscriptionUrl = "https://cdn.example/live.txt";
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "央视,#genre#\nCCTV1,http://live.example/cctv1.m3u8"
    })) as unknown as typeof fetch;
    const registry = createDefaultSourceAdapterRegistry({ fetchImpl });

    const adapter = registry.create("tvbox2", { subscriptionKind: "live", subscriptionUrl });

    await expect(adapter.listSources()).resolves.toEqual([]);
    await expect(adapter.listLiveChannels()).resolves.toHaveLength(1);
  });
});
