import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchMediaItems } from "../../src/tv/api";
import { createMediaItemsRequestCache } from "../../src/tv/mediaItemsRequestCache";

vi.mock("../../src/tv/api", () => ({
  fetchMediaItems: vi.fn()
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("mediaItemsRequestCache", () => {
  beforeEach(() => {
    vi.mocked(fetchMediaItems).mockReset();
  });

  it("invalidates only the requested subscription and source", async () => {
    vi.mocked(fetchMediaItems).mockImplementation(async (sourceId, categoryId) => [{ id: `${sourceId}-${categoryId}`, sourceId, title: sourceId, tags: [] }]);
    const cache = createMediaItemsRequestCache();

    await cache.fetch("source-a", "1", 1, "subscription-a");
    await cache.fetch("source-b", "1", 1, "subscription-a");
    await cache.fetch("source-a", "1", 1, "subscription-b");
    cache.invalidateSource("source-a", "subscription-a");
    await cache.fetch("source-a", "1", 1, "subscription-a");
    await cache.fetch("source-b", "1", 1, "subscription-a");
    await cache.fetch("source-a", "1", 1, "subscription-b");

    expect(fetchMediaItems).toHaveBeenCalledTimes(4);
  });

  it("does not cache an in-flight response after its source is invalidated", async () => {
    const staleRequest = deferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>();
    const freshItems = [{ id: "fresh", sourceId: "demo", title: "新结果", tags: [] }];
    vi.mocked(fetchMediaItems)
      .mockImplementationOnce(() => staleRequest.promise)
      .mockResolvedValue(freshItems);
    const cache = createMediaItemsRequestCache();

    const staleResult = cache.fetch("demo", "1", 1, "subscription-a");
    cache.invalidateSource("demo", "subscription-a");
    const freshResult = cache.fetch("demo", "1", 1, "subscription-a");
    staleRequest.resolve([{ id: "stale", sourceId: "demo", title: "旧结果", tags: [] }]);

    await expect(staleResult).resolves.toHaveLength(1);
    await expect(freshResult).resolves.toEqual(freshItems);
    await expect(cache.fetch("demo", "1", 1, "subscription-a")).resolves.toEqual(freshItems);
    expect(fetchMediaItems).toHaveBeenCalledTimes(2);
  });

  it("keeps different TVBox category filters in separate cache entries", async () => {
    vi.mocked(fetchMediaItems).mockResolvedValue([]);
    const cache = createMediaItemsRequestCache();

    await cache.fetch("demo", "1", 1, "default", { year: "2025" });
    await cache.fetch("demo", "1", 1, "default", { year: "2026" });
    await cache.fetch("demo", "1", 1, "default", { year: "2025" });

    expect(fetchMediaItems).toHaveBeenCalledTimes(2);
  });
});
