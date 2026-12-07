import { describe, expect, it } from "vitest";
import { parseTvBoxWarehouseText, reconcileWarehouseSubscriptions, type TvBoxWarehouseEntry } from "../../src/server/omnibox/tvboxWarehouse";
import type { Subscription } from "../../src/shared/settings";

describe("TVBox warehouse", () => {
  it("parses urls and storeHouse schemas", () => {
    expect(
      parseTvBoxWarehouseText(`// 公开多仓
      {
        "urls": [
          { "name": "线路 A", "url": "https://cdn.example/a.json" },
          { "name": "重复线路", "url": "https://cdn.example/a.json" },
          { "name": "无效线路", "url": "file:///tmp/b.json" }
        ]
      }`)
    ).toEqual([{ name: "线路 A", url: "https://cdn.example/a.json" }]);

    expect(
      parseTvBoxWarehouseText(`{
        "storeHouse": [
          { "sourceName": "线路 B", "sourceUrl": "http://cdn.example/b.json" }
        ]
      }`)
    ).toEqual([{ name: "线路 B", url: "http://cdn.example/b.json" }]);
  });

  it("rejects HTML redirect pages and configs without child subscriptions", () => {
    expect(() => parseTvBoxWarehouseText("<html><script>location.href = 'https://example.com'</script></html>")).toThrow("仓库目录必须是 JSON");
    expect(() => parseTvBoxWarehouseText('{"sites":[]}')).toThrow("未找到可用子仓");
  });

  it("reconciles managed children while preserving stable user state", () => {
    const parent: Subscription = {
      enabled: true,
      healthStatus: "unknown",
      id: "warehouse-a",
      kind: "warehouse",
      lastSyncAt: "",
      name: "主多仓",
      type: "tvbox2",
      url: "https://cdn.example/warehouse.json"
    };
    const subscriptions: Subscription[] = [
      parent,
      {
        enabled: false,
        healthStatus: "healthy",
        id: "existing-child",
        kind: "single",
        lastSyncAt: "2026-07-18T00:00:00.000Z",
        name: "旧名称",
        parentId: parent.id,
        type: "tvbox2",
        url: "https://cdn.example/a.json"
      },
      {
        enabled: true,
        healthStatus: "unknown",
        id: "standalone",
        kind: "single",
        lastSyncAt: "",
        name: "独立单仓",
        type: "tvbox2",
        url: "https://cdn.example/standalone.json"
      }
    ];
    const entries: TvBoxWarehouseEntry[] = [
      { name: "线路 A", url: "https://cdn.example/a.json" },
      { name: "线路 B", url: "https://cdn.example/b.json" }
    ];

    const result = reconcileWarehouseSubscriptions(subscriptions, parent, entries);

    expect(result).toHaveLength(4);
    expect(result[0]).toBe(parent);
    expect(result[1]).toMatchObject({
      enabled: false,
      healthStatus: "healthy",
      id: "existing-child",
      name: "线路 A",
      parentId: parent.id
    });
    expect(result[2]).toMatchObject({ enabled: true, kind: "single", name: "线路 B", parentId: parent.id });
    expect(result[2].id).toMatch(/^warehouse-a-child-/);
    expect(result[3]).toMatchObject({ id: "standalone" });
  });
});
