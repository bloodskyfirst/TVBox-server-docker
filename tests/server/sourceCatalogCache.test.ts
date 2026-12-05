import { describe, expect, it, vi } from "vitest";
import { millisecondsUntilNextDailySourceCatalogPrewarm, scheduleDailySourceCatalogPrewarm, SourceCatalogCache } from "../../src/server/sourceCatalogCache";
import type { HomeShelf, SourcePreference } from "../../src/shared/media";
import { DEFAULT_PLAYBACK_PREFERENCES, DEFAULT_TV_UI_PREFERENCES, createDefaultSubscription } from "../../src/shared/settings";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createAppStore() {
  return {
    listHomeShelves: vi.fn(async (): Promise<HomeShelf[]> => []),
    listSourcePreferences: vi.fn(async (): Promise<SourcePreference[]> => []),
    readSettings: vi.fn(async () => ({
      homeCategoryId: "1",
      homeSourceId: "demo",
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [createDefaultSubscription({ type: "tvbox2", url: "https://subscription.example/tvbox.json" })],
      subscriptionType: "tvbox2" as const,
      subscriptionUrl: "https://subscription.example/tvbox.json",
      tvUiPreferences: DEFAULT_TV_UI_PREFERENCES
    }))
  };
}

describe("SourceCatalogCache", () => {
  it("caches categories until TTL expiry while isolating subscription scopes", async () => {
    let nowMs = new Date("2026-07-06T01:00:00").getTime();
    const cache = new SourceCatalogCache({
      now: () => nowMs,
      ttlMs: 1000
    });
    const adapter = {
      listSources: vi.fn(async () => []),
      listCategories: vi.fn(async () => [{ id: "1", sourceId: "demo", name: "电影" }]),
      listMedia: vi.fn(async () => [])
    };

    await cache.getCategories("scope-a", adapter, "demo");
    await cache.getCategories("scope-a", adapter, "demo");
    await cache.getCategories("scope-b", adapter, "demo");
    nowMs += 1001;
    await cache.getCategories("scope-a", adapter, "demo");

    expect(adapter.listCategories).toHaveBeenCalledTimes(3);
  });

  it("does not let a request from an invalidated generation repopulate the category cache", async () => {
    let resolveOldRequest: ((value: Array<{ id: string; sourceId: string; name: string }>) => void) | undefined;
    const oldRequestValue = [{ id: "old", sourceId: "demo", name: "旧分类" }];
    const freshRequestValue = [{ id: "fresh", sourceId: "demo", name: "新分类" }];
    const oldRequest = new Promise<typeof oldRequestValue>((resolve) => {
      resolveOldRequest = resolve;
    });
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => []),
      listCategories: vi
        .fn()
        .mockImplementationOnce(() => oldRequest)
        .mockResolvedValue(freshRequestValue),
      listMedia: vi.fn(async () => [])
    };

    const staleResult = cache.getCategories("scope", adapter, "demo");
    cache.invalidateAll();
    resolveOldRequest?.(oldRequestValue);
    await expect(staleResult).resolves.toEqual(oldRequestValue);

    await expect(cache.getCategories("scope", adapter, "demo")).resolves.toEqual(freshRequestValue);
    expect(adapter.listCategories).toHaveBeenCalledTimes(2);
  });

  it("does not let an old finally delete the new generation pending media request", async () => {
    let resolveOldRequest: ((value: Array<{ id: string; sourceId: string; title: string; tags: string[] }>) => void) | undefined;
    let resolveNewRequest: ((value: Array<{ id: string; sourceId: string; title: string; tags: string[] }>) => void) | undefined;
    const oldRequestValue: Array<{ id: string; sourceId: string; title: string; tags: string[] }> = [
      { id: "old", sourceId: "demo", title: "旧结果", tags: [] }
    ];
    const newRequestValue: Array<{ id: string; sourceId: string; title: string; tags: string[] }> = [
      { id: "new", sourceId: "demo", title: "新结果", tags: [] }
    ];
    const thirdRequestValue: Array<{ id: string; sourceId: string; title: string; tags: string[] }> = [
      { id: "third", sourceId: "demo", title: "重复请求", tags: [] }
    ];
    const oldRequest = new Promise<typeof oldRequestValue>((resolve) => {
      resolveOldRequest = resolve;
    });
    const newRequest = new Promise<typeof newRequestValue>((resolve) => {
      resolveNewRequest = resolve;
    });
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => []),
      listCategories: vi.fn(async () => []),
      listMedia: vi
        .fn()
        .mockImplementationOnce(() => oldRequest)
        .mockImplementationOnce(() => newRequest)
        .mockResolvedValue(thirdRequestValue)
    };
    const input = { sourceId: "demo", categoryId: "1", page: 1 };

    const staleResult = cache.getMedia("scope", adapter, input);
    cache.invalidateAll();
    const freshResult = cache.getMedia("scope", adapter, input);
    resolveOldRequest?.(oldRequestValue);
    await expect(staleResult).resolves.toEqual(oldRequestValue);

    const joinedFreshResult = cache.getMedia("scope", adapter, input, { forceRefresh: true });
    resolveNewRequest?.(newRequestValue);
    await expect(freshResult).resolves.toEqual(newRequestValue);
    await expect(joinedFreshResult).resolves.toEqual(newRequestValue);
    expect(adapter.listMedia).toHaveBeenCalledTimes(2);
  });

  it("invalidates only the requested subscription and source", async () => {
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => []),
      listCategories: vi.fn(async (sourceId: string) => [{ id: "1", sourceId, name: "电影" }]),
      listMedia: vi.fn(async () => [])
    };

    await cache.getCategories("scope-a", adapter, "source-a", { subscriptionId: "subscription-a" });
    await cache.getCategories("scope-a", adapter, "source-b", { subscriptionId: "subscription-a" });
    await cache.getCategories("scope-b", adapter, "source-a", { subscriptionId: "subscription-b" });
    cache.invalidateSource("subscription-a", "source-a");

    await cache.getCategories("scope-a", adapter, "source-a", { subscriptionId: "subscription-a" });
    await cache.getCategories("scope-a", adapter, "source-b", { subscriptionId: "subscription-a" });
    await cache.getCategories("scope-b", adapter, "source-a", { subscriptionId: "subscription-b" });

    expect(adapter.listCategories).toHaveBeenCalledTimes(4);
    expect(adapter.listCategories.mock.calls.filter(([sourceId]) => sourceId === "source-a")).toHaveLength(3);
  });

  it("does not let an invalidated source request repopulate the media cache", async () => {
    const staleRequest = deferred<Array<{ id: string; sourceId: string; title: string; tags: string[] }>>();
    const freshItems = [{ id: "fresh", sourceId: "demo", title: "新结果", tags: [] }];
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => []),
      listCategories: vi.fn(async () => []),
      listMedia: vi
        .fn()
        .mockImplementationOnce(() => staleRequest.promise)
        .mockResolvedValue(freshItems)
    };
    const input = { sourceId: "demo", categoryId: "1", page: 1 };

    const staleResult = cache.getMedia("scope", adapter, input, { subscriptionId: "subscription-a" });
    cache.invalidateSource("subscription-a", "demo");
    const freshResult = cache.getMedia("scope", adapter, input, { subscriptionId: "subscription-a" });
    staleRequest.resolve([{ id: "stale", sourceId: "demo", title: "旧结果", tags: [] }]);

    await expect(staleResult).resolves.toHaveLength(1);
    await expect(freshResult).resolves.toEqual(freshItems);
    await expect(cache.getMedia("scope", adapter, input, { subscriptionId: "subscription-a" })).resolves.toEqual(freshItems);
    expect(adapter.listMedia).toHaveBeenCalledTimes(2);
  });

  it("refreshes today's prewarm data even when the lazy cache is still valid", async () => {
    const cache = new SourceCatalogCache({ now: () => new Date("2026-07-06T01:00:00").getTime() });
    const adapter = {
      listSources: vi.fn(async () => [{ id: "demo", name: "演示源", type: "tvbox2" as const, enabled: true }]),
      listCategories: vi.fn(async () => [{ id: "1", sourceId: "demo", name: "电影" }]),
      listMedia: vi.fn(async () => [{ id: "media-1", sourceId: "demo", title: "电影片", tags: [] }])
    };
    const appStore = createAppStore();

    await cache.getCategories("scope", adapter, "demo");
    await cache.getMedia("scope", adapter, { sourceId: "demo", categoryId: "1", page: 1 });
    await cache.refreshToday("scope", adapter, appStore);

    expect(adapter.listCategories).toHaveBeenCalledTimes(2);
    expect(adapter.listMedia).toHaveBeenCalledTimes(2);
  });

  it("skips user-disabled sources and their home shelves during prewarm", async () => {
    const cache = new SourceCatalogCache({ now: () => new Date("2026-07-06T01:00:00").getTime() });
    const adapter = {
      listSources: vi.fn(async () => [
        { id: "enabled", name: "启用源", type: "tvbox2" as const, enabled: true },
        { id: "disabled", name: "停用源", type: "tvbox2" as const, enabled: true }
      ]),
      listCategories: vi.fn(async (sourceId: string) => [{ id: "default", sourceId, name: "默认" }]),
      listMedia: vi.fn(async ({ sourceId }: { sourceId: string }) => [{ id: `${sourceId}-media`, sourceId, title: sourceId, tags: [] }])
    };
    const appStore = createAppStore();
    appStore.listSourcePreferences.mockResolvedValue([
      {
        subscriptionId: "subscription-a",
        sourceId: "disabled",
        enabled: false,
        favorite: false,
        group: "",
        pinned: false,
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T01:00:00.000Z"
      }
    ]);
    appStore.listHomeShelves.mockResolvedValue([
      {
        id: "disabled-shelf",
        subscriptionId: "subscription-a",
        sourceId: "disabled",
        categoryId: "shelf",
        categoryName: "停用栏目",
        name: "停用栏目",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-06T01:00:00.000Z",
        updatedAt: "2026-07-06T01:00:00.000Z"
      }
    ]);

    await cache.warmTodayIfMissing("scope", adapter, appStore, { subscriptionId: "subscription-a" });

    expect(adapter.listCategories).toHaveBeenCalledOnce();
    expect(adapter.listCategories).toHaveBeenCalledWith("enabled");
    expect(adapter.listMedia).toHaveBeenCalledOnce();
    expect(adapter.listMedia).toHaveBeenCalledWith({ categoryId: "default", page: 1, sourceId: "enabled" });
  });

  it("warms an enabled source immediately but skips a source disabled by preference", async () => {
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => [
        { id: "enabled", name: "启用源", type: "tvbox2" as const, enabled: true },
        { id: "disabled", name: "停用源", type: "tvbox2" as const, enabled: true }
      ]),
      listCategories: vi.fn(async (sourceId: string) => [{ id: "default", sourceId, name: "默认" }]),
      listMedia: vi.fn(async ({ sourceId }: { sourceId: string }) => [{ id: `${sourceId}-media`, sourceId, title: sourceId, tags: [] }])
    };
    const appStore = createAppStore();
    appStore.listSourcePreferences.mockResolvedValue([
      {
        subscriptionId: "subscription-a",
        sourceId: "disabled",
        enabled: false,
        favorite: false,
        group: "",
        pinned: false,
        resolveFailureCount: 0,
        resolveSuccessCount: 0,
        updatedAt: "2026-07-06T01:00:00.000Z"
      }
    ]);

    const enabledReport = await cache.warmSource("scope", adapter, appStore, {
      subscriptionId: "subscription-a",
      sourceId: "enabled"
    });
    const disabledReport = await cache.warmSource("scope", adapter, appStore, {
      subscriptionId: "subscription-a",
      sourceId: "disabled"
    });

    expect(enabledReport).toMatchObject({ categoryCount: 1, mediaCount: 1, skipped: false });
    expect(disabledReport).toMatchObject({ categoryCount: 0, mediaCount: 0, skipped: true });
    expect(adapter.listCategories).toHaveBeenCalledOnce();
    expect(adapter.listCategories).toHaveBeenCalledWith("enabled");
  });

  it("does not let a source disabled during warmup write late results into the cache", async () => {
    const staleCategories = deferred<Array<{ id: string; sourceId: string; name: string }>>();
    const freshCategories = [{ id: "fresh", sourceId: "demo", name: "新分类" }];
    const cache = new SourceCatalogCache();
    const adapter = {
      listSources: vi.fn(async () => [{ id: "demo", name: "演示源", type: "tvbox2" as const, enabled: true }]),
      listCategories: vi
        .fn()
        .mockImplementationOnce(() => staleCategories.promise)
        .mockResolvedValue(freshCategories),
      listMedia: vi.fn(async () => [])
    };
    const warmup = cache.warmSource("scope", adapter, createAppStore(), {
      subscriptionId: "subscription-a",
      sourceId: "demo"
    });
    await vi.waitFor(() => expect(adapter.listCategories).toHaveBeenCalledOnce());

    cache.invalidateSource("subscription-a", "demo");
    staleCategories.resolve([{ id: "stale", sourceId: "demo", name: "旧分类" }]);
    await expect(warmup).resolves.toMatchObject({ errors: [expect.stringContaining("source invalidated")] });

    await expect(cache.getCategories("scope", adapter, "demo", { subscriptionId: "subscription-a" })).resolves.toEqual(freshCategories);
    expect(adapter.listCategories).toHaveBeenCalledTimes(2);
    expect(adapter.listMedia).not.toHaveBeenCalled();
  });

  it("does not mark today's startup warmup as complete when part of the prewarm fails", async () => {
    const cache = new SourceCatalogCache({ now: () => new Date("2026-07-06T01:00:00").getTime() });
    const adapter = {
      listSources: vi.fn(async () => [{ id: "demo", name: "演示源", type: "tvbox2" as const, enabled: true }]),
      listCategories: vi
        .fn()
        .mockRejectedValueOnce(new Error("source down"))
        .mockResolvedValueOnce([{ id: "1", sourceId: "demo", name: "电影" }]),
      listMedia: vi.fn(async () => [{ id: "media-1", sourceId: "demo", title: "电影片", tags: [] }])
    };
    const appStore = createAppStore();

    const failedReport = await cache.warmTodayIfMissing("scope", adapter, appStore);
    const retriedReport = await cache.warmTodayIfMissing("scope", adapter, appStore);

    expect(failedReport.errors).toHaveLength(1);
    expect(retriedReport.skipped).toBe(false);
    expect(adapter.listCategories).toHaveBeenCalledTimes(2);
    expect(adapter.listMedia).toHaveBeenCalledTimes(1);
  });

  it("abandons an invalidated prewarm without marking the day complete", async () => {
    let resolveStaleCategories: ((value: Array<{ id: string; sourceId: string; name: string }>) => void) | undefined;
    const staleCategories = new Promise<Array<{ id: string; sourceId: string; name: string }>>((resolve) => {
      resolveStaleCategories = resolve;
    });
    const cache = new SourceCatalogCache({ now: () => new Date("2026-07-06T01:00:00").getTime() });
    const adapter = {
      listSources: vi.fn(async () => [{ id: "demo", name: "演示源", type: "tvbox2" as const, enabled: true }]),
      listCategories: vi
        .fn()
        .mockImplementationOnce(() => staleCategories)
        .mockResolvedValueOnce([{ id: "1", sourceId: "demo", name: "电影" }]),
      listMedia: vi.fn(async () => [{ id: "media-1", sourceId: "demo", title: "电影片", tags: [] }])
    };
    const appStore = createAppStore();

    const stalePrewarm = cache.warmTodayIfMissing("scope", adapter, appStore);
    await vi.waitFor(() => expect(adapter.listCategories).toHaveBeenCalledOnce());
    cache.invalidateAll();
    resolveStaleCategories?.([{ id: "old", sourceId: "demo", name: "旧分类" }]);

    await expect(stalePrewarm).rejects.toThrow("source catalog prewarm invalidated");
    const freshReport = await cache.warmTodayIfMissing("scope", adapter, appStore);

    expect(freshReport.skipped).toBe(false);
    expect(adapter.listCategories).toHaveBeenCalledTimes(2);
    expect(adapter.listMedia).toHaveBeenCalledOnce();
  });

  it("cancels a hanging prewarm through its abort signal", async () => {
    const controller = new AbortController();
    const adapter = {
      listSources: vi.fn(async () => new Promise<never>(() => undefined)),
      listCategories: vi.fn(async () => []),
      listMedia: vi.fn(async () => [])
    };
    const cache = new SourceCatalogCache();

    const prewarm = cache.warmTodayIfMissing("scope", adapter, createAppStore(), { signal: controller.signal });
    controller.abort(new Error("shutdown"));

    await expect(prewarm).rejects.toThrow("shutdown");
    expect(adapter.listSources).toHaveBeenCalledWith(controller.signal);
  });

  it("reports failed scheduled warmups and still schedules the next run", async () => {
    const scheduledCallbacks: Array<() => void> = [];
    const errors: unknown[] = [];
    const setTimer = ((handler: TimerHandler) => {
      scheduledCallbacks.push(handler as () => void);
      return { unref: vi.fn() } as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;

    scheduleDailySourceCatalogPrewarm(
      async () => {
        throw new Error("prewarm failed");
      },
      {
        now: () => new Date("2026-07-06T02:30:00"),
        onError: (error: unknown) => {
          errors.push(error);
        },
        setTimer
      }
    );

    scheduledCallbacks[0]();
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
      expect(scheduledCallbacks).toHaveLength(2);
    });
  });

  it("schedules the daily prewarm at the next 03:00 boundary", () => {
    expect(millisecondsUntilNextDailySourceCatalogPrewarm(new Date("2026-07-06T02:30:00"))).toBe(30 * 60 * 1000);
    expect(millisecondsUntilNextDailySourceCatalogPrewarm(new Date("2026-07-06T03:01:00"))).toBe(23 * 60 * 60 * 1000 + 59 * 60 * 1000);
  });
});
