import { describe, expect, it } from "vitest";
import { applySearchSourcePenalty, buildAggregatedSearchResult, prioritizeSearchSources } from "../../src/shared/searchRanking";

describe("search ranking", () => {
  it("records source response time and quality in aggregate search buckets", () => {
    const result = buildAggregatedSearchResult("庆余年", [
      {
        keyword: "庆余年",
        responseTimeMs: 180,
        source: { id: "fast", name: "快速源", type: "tvbox2", enabled: true },
        items: [{ id: "fast-hit", sourceId: "fast", title: "庆余年", tags: [] }]
      },
      {
        keyword: "庆余年",
        responseTimeMs: 3200,
        source: { id: "slow", name: "慢源", type: "tvbox2", enabled: true },
        items: [{ id: "slow-hit", sourceId: "slow", title: "庆余年", tags: [] }]
      },
      {
        error: "搜索源超时",
        keyword: "庆余年",
        responseTimeMs: 8000,
        source: { id: "failed", name: "失败源", type: "tvbox2", enabled: true }
      }
    ]);

    expect(result.sources.map((bucket) => bucket.source.id)).toEqual(["fast", "slow", "failed"]);
    expect(result.sources[0]).toMatchObject({ qualityLevel: "fast", qualityScore: 100, responseTimeMs: 180 });
    expect(result.sources[1]).toMatchObject({ qualityLevel: "slow", qualityScore: 45, responseTimeMs: 3200 });
    expect(result.sources[2]).toMatchObject({ failed: true, qualityLevel: "failed", qualityScore: 0, responseTimeMs: 8000 });
  });

  it("filters unrelated weak matches returned by sources that ignore the keyword", () => {
    const result = buildAggregatedSearchResult("圣咒：罪上之罪", [
      {
        keyword: "圣咒：罪上之罪",
        responseTimeMs: 180,
        source: { id: "mixed", name: "混合源", type: "tvbox2", enabled: true },
        items: [
          { id: "exact", sourceId: "mixed", title: "圣咒：罪上之罪", tags: [] },
          { id: "prefix", sourceId: "mixed", title: "圣咒：罪上之罪 2026", tags: [] },
          { id: "contains", sourceId: "mixed", title: "电影《圣咒：罪上之罪》", tags: [] },
          { id: "weak-rated", rating: 9.2, sourceId: "mixed", title: "仙逆", tags: ["热门"] }
        ]
      },
      {
        keyword: "圣咒：罪上之罪",
        responseTimeMs: 220,
        source: { id: "ignored", name: "忽略关键词源", type: "tvbox2", enabled: true },
        items: [
          { id: "weak-a", sourceId: "ignored", title: "家业", tags: [] },
          { id: "weak-b", sourceId: "ignored", title: "将夜", tags: [] }
        ]
      }
    ]);

    expect(result.items.map((item) => item.id)).toEqual(["exact", "prefix", "contains"]);
    expect(result.sources[0]).toMatchObject({ count: 3, source: { id: "mixed" } });
    expect(result.sources[0].failed).not.toBe(true);
    expect(result.sources[1]).toMatchObject({
      count: 0,
      error: "源返回内容与关键词不匹配",
      failed: true,
      qualityLevel: "failed",
      source: { id: "ignored" }
    });
    expect(result.failedSourceCount).toBe(1);
  });

  it("penalizes failed and slow search sources for later searches", () => {
    const now = 1000;
    const failedPenalty = applySearchSourcePenalty(
      {},
      {
        error: "搜索源超时",
        keyword: "庆余年",
        responseTimeMs: 8000,
        source: { id: "failed", name: "失败源", type: "tvbox2", enabled: true }
      },
      now
    );
    const slowPenalty = applySearchSourcePenalty(
      failedPenalty,
      {
        items: [],
        keyword: "庆余年",
        responseTimeMs: 3200,
        source: { id: "slow", name: "慢源", type: "tvbox2", enabled: true }
      },
      now
    );
    const clearedPenalty = applySearchSourcePenalty(
      slowPenalty,
      {
        items: [],
        keyword: "庆余年",
        responseTimeMs: 120,
        source: { id: "failed", name: "失败源", type: "tvbox2", enabled: true }
      },
      now
    );

    expect(slowPenalty.failed.penalizedUntil).toBeGreaterThan(now);
    expect(slowPenalty.slow.penalizedUntil).toBeGreaterThan(now);
    expect(clearedPenalty.failed).toBeUndefined();
    expect(clearedPenalty.slow).toBeDefined();
  });

  it("moves temporarily penalized sources behind healthy sources while keeping the current source first", () => {
    const now = 1000;
    const ordered = prioritizeSearchSources(
      [
        { id: "slow", name: "慢源", type: "tvbox2", enabled: true, pinned: true },
        { id: "current", name: "当前源", type: "tvbox2", enabled: true },
        { id: "fast", name: "快源", type: "tvbox2", enabled: true },
        { id: "expired", name: "过期源", type: "tvbox2", enabled: true, favorite: true }
      ],
      "current",
      {
        expired: { penalizedUntil: now - 1 },
        slow: { penalizedUntil: now + 60_000 }
      },
      now
    );

    expect(ordered.map((source) => source.id)).toEqual(["current", "expired", "fast", "slow"]);
  });
});
