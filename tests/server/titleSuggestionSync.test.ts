import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TitleSuggestionSyncService } from "../../src/server/titleSuggestionSync";

let dataDir = "";

afterEach(async () => {
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = "";
  }
});

async function createDataDir(): Promise<string> {
  dataDir = await mkdtemp(join(tmpdir(), "baotvbox-title-suggestions-"));
  return dataDir;
}

function createAppStore() {
  return {
    listFavorites: vi.fn(async () => [{ id: "fav-1", sourceId: "demo", title: "青云志", tags: ["收藏"] }]),
    listHistory: vi.fn(async () => [
      {
        id: "history-1",
        sourceId: "demo",
        title: "庆余年",
        tags: ["历史"],
        episodeId: "episode-1",
        episodeTitle: "第01集",
        watchedAt: "2026-07-03T08:00:00.000Z"
      }
    ]),
    listHomeShelves: vi.fn(async () => [
      {
        id: "shelf-1",
        name: "热播",
        sourceId: "demo",
        categoryId: "tv",
        categoryName: "电视剧",
        enabled: true,
        sortOrder: 0,
        createdAt: "2026-07-03T00:00:00.000Z",
        updatedAt: "2026-07-03T00:00:00.000Z"
      }
    ]),
    listSearchHistory: vi.fn(async () => [
      { keyword: "庆余年第二季", sourceId: "demo", searchedAt: "2026-07-03T09:00:00.000Z" }
    ])
  };
}

function createAdapter() {
  return {
    listSources: vi.fn(async () => [{ id: "demo", name: "星辰影院", type: "tvbox2" as const, enabled: true }]),
    listCategories: vi.fn(async () => [
      { id: "tv", sourceId: "demo", name: "电视剧" },
      { id: "movie", sourceId: "demo", name: "电影" }
    ]),
    listMedia: vi.fn(async () => [
      { id: "media-1", sourceId: "demo", title: "长安的荔枝", tags: ["热播"] },
      { id: "media-2", sourceId: "demo", title: "庆余年特别篇", tags: ["热播"] }
    ]),
    searchMedia: vi.fn(async () => [
      { id: "search-1", sourceId: "demo", title: "庆余年特别篇", tags: ["搜索"] }
    ])
  };
}

describe("TitleSuggestionSyncService", () => {
  it("syncs only OmniBox media titles into the query index", async () => {
    const appStore = createAppStore();
    const adapter = createAdapter();
    const fetchMock = vi.fn(async () => new Response("不应该请求外部词库"));
    const service = new TitleSuggestionSyncService({
      appStore,
      dataDir: await createDataDir(),
      fetchImpl: fetchMock,
      titleSuggestions: {
        maxRemoteWords: 100,
        omniboxMaxCategoriesPerSource: 1,
        omniboxMaxPagesPerCategory: 1,
        omniboxMaxSources: 1
      },
      now: () => "2026-07-03T10:00:00.000Z",
      resolveAdapter: async () => adapter
    });

    const syncReport = await service.refreshNow();
    const queryResult = await service.querySuggestions({ input: "qingy", limit: 9, page: 1 });
    const localResult = await service.querySuggestions({ input: "qyz", limit: 9, page: 1 });
    const sourceNameResult = await service.querySuggestions({ input: "xcyy", limit: 9, page: 1 });
    const categoryResult = await service.querySuggestions({ input: "dsj", limit: 9, page: 1 });

    expect(syncReport.total).toBe(2);
    expect(syncReport.sources.map((source) => source.id)).toEqual(["omnibox"]);
    expect(queryResult.candidates.map((candidate) => candidate.text)).toEqual(["庆余年特别篇"]);
    expect(queryResult.candidates[0]).toMatchObject({ source: "OmniBox片名", weight: 80000 });
    expect(localResult.candidates).toEqual([]);
    expect(sourceNameResult.candidates).toEqual([]);
    expect(categoryResult.candidates).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(adapter.searchMedia).not.toHaveBeenCalled();
    expect(adapter.listMedia).toHaveBeenCalledWith({ sourceId: "demo", categoryId: "tv", page: 1 });

    const snapshot = JSON.parse(await readFile(join(dataDir, "ime-dicts", "baotvbox_candidates.json"), "utf8")) as {
      items: Array<{ text: string }>;
      updatedAt: string;
    };
    expect(snapshot.updatedAt).toBe("2026-07-03T10:00:00.000Z");
    expect(snapshot.items.some((item) => item.text === "长安的荔枝")).toBe(true);
    expect(snapshot.items.map((item) => item.text).sort()).toEqual(["庆余年特别篇", "长安的荔枝"].sort());
  });

  it("replaces stale OmniBox title words on the next successful sync", async () => {
    const adapter = createAdapter();
    adapter.listMedia.mockResolvedValueOnce([{ id: "old", sourceId: "demo", title: "旧片名", tags: [] }]);
    adapter.listMedia.mockResolvedValueOnce([{ id: "new", sourceId: "demo", title: "新片名", tags: [] }]);
    const service = new TitleSuggestionSyncService({
      appStore: createAppStore(),
      dataDir: await createDataDir(),
      titleSuggestions: {
        maxRemoteWords: 100,
        omniboxMaxCategoriesPerSource: 1,
        omniboxMaxPagesPerCategory: 1,
        omniboxMaxSources: 1
      },
      resolveAdapter: async () => adapter
    });

    await service.refreshNow();
    await service.refreshNow();

    expect((await service.querySuggestions({ input: "jiup", limit: 9, page: 1 })).candidates).toEqual([]);
    expect((await service.querySuggestions({ input: "xinp", limit: 9, page: 1 })).candidates[0].text).toBe("新片名");
  });

  it("keeps OmniBox words collected before a later source fails", async () => {
    const adapter = {
      listSources: vi.fn(async () => [
        { id: "good", name: "可用源", type: "tvbox2" as const, enabled: true },
        { id: "bad", name: "故障源", type: "tvbox2" as const, enabled: true }
      ]),
      listCategories: vi.fn(async (sourceId: string) => {
        if (sourceId === "bad") {
          throw new Error("source down");
        }
        return [{ id: "tv", sourceId, name: "电视剧" }];
      }),
      listMedia: vi.fn(async () => [{ id: "good-1", sourceId: "good", title: "边水往事", tags: [] }]),
      searchMedia: vi.fn(async () => [])
    };
    const service = new TitleSuggestionSyncService({
      appStore: createAppStore(),
      dataDir: await createDataDir(),
      fetchImpl: vi.fn(),
      titleSuggestions: {
        maxRemoteWords: 100,
        omniboxMaxCategoriesPerSource: 1,
        omniboxMaxPagesPerCategory: 1,
        omniboxMaxSources: 2
      },
      resolveAdapter: async () => adapter
    });

    const report = await service.refreshNow();
    const result = await service.querySuggestions({ input: "bsws", limit: 9, page: 1 });

    expect(report.sources.find((source) => source.id === "omnibox")).toMatchObject({
      status: "ok",
      wordCount: 1,
      error: "source down"
    });
    expect(result.candidates[0].text).toBe("边水往事");
  });

  it("does not schedule background dictionary sync when started", async () => {
    vi.useFakeTimers();
    const adapter = createAdapter();
    const service = new TitleSuggestionSyncService({
      appStore: createAppStore(),
      dataDir: await createDataDir(),
      titleSuggestions: {
        maxRemoteWords: 100,
        omniboxMaxCategoriesPerSource: 1,
        omniboxMaxPagesPerCategory: 1,
        omniboxMaxSources: 1
      },
      resolveAdapter: async () => adapter
    });

    await service.start();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(adapter.listMedia).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("queries OmniBox search directly instead of scanning categories when no persisted index exists", async () => {
    const adapter = createAdapter();
    const service = new TitleSuggestionSyncService({
      dataDir: await createDataDir(),
      titleSuggestions: {
        maxRemoteWords: 100,
        omniboxMaxCategoriesPerSource: 6,
        omniboxMaxPagesPerCategory: 1,
        omniboxMaxSources: 1
      },
      resolveAdapter: async () => adapter
    });

    const result = await service.querySuggestions({ input: "qingy", limit: 9, page: 1 });

    expect(result.candidates.map((candidate) => candidate.text)).toEqual(["庆余年特别篇"]);
    expect(adapter.searchMedia).toHaveBeenCalledWith({ sourceId: "demo", keyword: "qingy" });
    expect(adapter.listCategories).not.toHaveBeenCalled();
    expect(adapter.listMedia).not.toHaveBeenCalled();
  });
});
