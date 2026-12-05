import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { MediaItem, MediaPage, Source } from "../../src/shared/media";
import type { SearchFocusArea } from "../../src/tv/navigation";
import { useSearchController, type UseSearchControllerResult } from "../../src/tv/hooks/useSearchController";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const source: Source = {
  enabled: true,
  id: "source-a",
  name: "源 A",
  type: "tvbox2"
};

function mediaItem(id: string, title: string): MediaItem {
  return {
    id,
    sourceId: source.id,
    tags: [],
    title
  };
}

function renderSearchControllerHarness(
  searchMediaItems: (
    sourceId: string,
    keyword: string,
    options?: { page?: number; quick?: boolean; signal?: AbortSignal; subscriptionId?: string }
  ) => Promise<MediaPage | MediaItem[]>,
  sources: Source[] = [source]
) {
  let latest: UseSearchControllerResult | undefined;

  function Harness() {
    const [, setFocusIndex] = useState(0);
    const [, setSearchFocusArea] = useState<SearchFocusArea>("input");
    latest = useSearchController({
      api: {
        fetchSearchHistory: vi.fn(async () => []),
        saveSearchHistory: vi.fn(async () => undefined),
        searchMediaItems
      },
      loadHistoryOnMount: false,
      selectedSourceId: source.id,
      selectedSubscriptionId: "default",
      setFocusIndex,
      setSearchFocusArea,
      sources
    });
    return null;
  }

  render(<Harness />);
  return () => {
    if (!latest) {
      throw new Error("search controller did not render");
    }
    return latest;
  };
}

describe("useSearchController", () => {
  it("keeps the newer search result when an older request settles later", async () => {
    const oldRequest = deferred<MediaItem[]>();
    const newRequest = deferred<MediaItem[]>();
    const latest = renderSearchControllerHarness(vi.fn((_sourceId, keyword) => (keyword === "旧片名" ? oldRequest.promise : newRequest.promise)));

    let oldRun!: Promise<void>;
    let newRun!: Promise<void>;
    await act(async () => {
      oldRun = latest().submitSearch("旧片名");
      await Promise.resolve();
      newRun = latest().submitSearch("新片名");
      await Promise.resolve();
    });

    await act(async () => {
      newRequest.resolve([mediaItem("new", "新片名结果")]);
      await newRun;
      oldRequest.resolve([mediaItem("old", "旧片名结果")]);
      await oldRun;
    });

    expect(latest().searchResults.map((item) => item.id)).toEqual(["new"]);
    expect(latest().isLoadingSearch).toBe(false);
  });

  it("cancels active work and ignores a response that arrives after cancellation", async () => {
    const request = deferred<MediaItem[]>();
    const latest = renderSearchControllerHarness(vi.fn(() => request.promise));

    let run!: Promise<void>;
    await act(async () => {
      run = latest().submitSearch("待取消");
      await Promise.resolve();
      latest().cancelSearchWork();
      await run;
    });

    await act(async () => {
      request.resolve([mediaItem("late", "迟到结果")]);
      await Promise.resolve();
    });

    expect(latest().searchResults).toEqual([]);
    expect(latest().isLoadingSearch).toBe(false);
  });

  it("uses quick search for aggregation and appends later pages without duplicates", async () => {
    const searchMediaItems = vi.fn(async (_sourceId: string, _keyword: string, options?: { page?: number }) => {
      if (options?.page === 2) return [mediaItem("page-1", "分页测试 第一页重复"), mediaItem("page-2", "分页测试 第二页")];
      if (options?.page === 3) return [];
      return [mediaItem("page-1", "分页测试 第一页")];
    });
    const latest = renderSearchControllerHarness(searchMediaItems);

    await act(async () => {
      await latest().submitSearch("分页测试");
    });
    expect(searchMediaItems).toHaveBeenLastCalledWith("source-a", "分页测试", expect.objectContaining({ page: 1, quick: true, subscriptionId: undefined }));
    expect(latest().canLoadMoreSearchResults).toBe(true);

    await act(async () => {
      await latest().loadMoreSearchResults();
    });
    expect(searchMediaItems).toHaveBeenLastCalledWith("source-a", "分页测试", expect.objectContaining({ page: 2, quick: true, subscriptionId: undefined }));
    expect(
      latest()
        .searchResults.map((item) => item.id)
        .sort()
    ).toEqual(["page-1", "page-2"]);

    await act(async () => {
      await latest().loadMoreSearchResults();
    });
    expect(latest().canLoadMoreSearchResults).toBe(false);
  });

  it("uses normal search when the user explicitly selects one source", async () => {
    const searchMediaItems = vi.fn(async () => [mediaItem("single", "单源结果")]);
    const latest = renderSearchControllerHarness(searchMediaItems);

    await act(async () => {
      await latest().submitSearch("单源测试", "source-a");
    });

    expect(searchMediaItems).toHaveBeenCalledWith("source-a", "单源测试", expect.objectContaining({ page: 1, quick: false, subscriptionId: undefined }));
  });

  it("keeps the final page results and stops at the upstream page count", async () => {
    const searchMediaItems = vi.fn(async (_sourceId: string, _keyword: string, options?: { page?: number }): Promise<MediaPage> => {
      const page = options?.page ?? 1;
      return {
        items: [mediaItem(`page-${page}`, `末页测试 第 ${page} 页`)],
        page,
        pageCount: 2,
        total: 2
      };
    });
    const latest = renderSearchControllerHarness(searchMediaItems);

    await act(async () => {
      await latest().submitSearch("末页测试");
    });
    expect(latest().canLoadMoreSearchResults).toBe(true);

    await act(async () => {
      await latest().loadMoreSearchResults();
    });

    expect(
      latest()
        .searchResults.map((item) => item.id)
        .sort()
    ).toEqual(["page-1", "page-2"]);
    expect(latest().canLoadMoreSearchResults).toBe(false);
    expect(searchMediaItems).toHaveBeenCalledTimes(2);

    await act(async () => {
      await latest().loadMoreSearchResults();
    });
    expect(searchMediaItems).toHaveBeenCalledTimes(2);
  });

  it("runs ten source searches concurrently and does not stop the whole search after twelve seconds", async () => {
    vi.useFakeTimers();
    const sources = Array.from({ length: 11 }, (_value, index) => ({
      enabled: true,
      id: `source-${index + 1}`,
      name: `源 ${index + 1}`,
      type: "tvbox2" as const
    }));
    const requests = new Map<string, Deferred<MediaItem[]>>();
    const searchMediaItems = vi.fn((sourceId: string) => {
      const request = deferred<MediaItem[]>();
      requests.set(sourceId, request);
      return request.promise;
    });
    const latest = renderSearchControllerHarness(searchMediaItems, sources);

    let run!: Promise<void>;
    let settled = false;
    try {
      await act(async () => {
        run = latest().submitSearch("完整搜索");
        void run.finally(() => {
          settled = true;
        });
        await Promise.resolve();
      });

      expect(searchMediaItems).toHaveBeenCalledTimes(10);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_001);
      });

      expect(settled).toBe(false);
      expect(latest().isLoadingSearch).toBe(true);
      expect(searchMediaItems).toHaveBeenCalledTimes(10);

      await act(async () => {
        requests.forEach((request) => request.resolve([]));
        await Promise.resolve();
      });
      expect(searchMediaItems).toHaveBeenCalledTimes(11);

      await act(async () => {
        requests.get("source-11")?.resolve([]);
        await run;
      });

      expect(latest().searchedSourceCount).toBe(11);
      expect(latest().isLoadingSearch).toBe(false);
    } finally {
      await act(async () => {
        latest().cancelSearchWork();
        requests.forEach((request) => request.resolve([]));
        await run?.catch(() => undefined);
      });
      vi.useRealTimers();
    }
  });

  it("searches every enabled quick-search source instead of stopping after eighty sources", async () => {
    const sources = Array.from({ length: 81 }, (_value, index) => ({
      enabled: true,
      id: `source-${index + 1}`,
      name: `源 ${index + 1}`,
      runtime: "http" as const,
      type: "tvbox2" as const
    }));
    const searchMediaItems = vi.fn(async () => [] as MediaItem[]);
    const latest = renderSearchControllerHarness(searchMediaItems, sources);

    await act(async () => {
      await latest().submitSearch("全量搜索");
    });

    expect(searchMediaItems).toHaveBeenCalledTimes(81);
    expect(latest().searchedSourceCount).toBe(81);
    expect(latest().totalSearchSourceCount).toBe(81);
  });

  it("limits Android Spider and DRPY searches without reducing the global concurrency ceiling", async () => {
    const sources = [
      ...Array.from({ length: 2 }, (_value, index) => ({
        enabled: true,
        id: `android-${index + 1}`,
        name: `Android ${index + 1}`,
        runtime: "android-spider" as const,
        type: "tvbox2" as const
      })),
      ...Array.from({ length: 3 }, (_value, index) => ({
        enabled: true,
        id: `drpy-${index + 1}`,
        name: `DRPY ${index + 1}`,
        runtime: "drpy" as const,
        type: "tvbox2" as const
      })),
      ...Array.from({ length: 7 }, (_value, index) => ({
        enabled: true,
        id: `http-${index + 1}`,
        name: `HTTP ${index + 1}`,
        runtime: "http" as const,
        type: "tvbox2" as const
      }))
    ];
    const requests = new Map<string, Deferred<MediaItem[]>>();
    const searchMediaItems = vi.fn((sourceId: string) => {
      const request = deferred<MediaItem[]>();
      requests.set(sourceId, request);
      return request.promise;
    });
    const latest = renderSearchControllerHarness(searchMediaItems, sources);

    let run!: Promise<void>;
    await act(async () => {
      run = latest().submitSearch("运行时限流");
      await Promise.resolve();
    });

    expect(searchMediaItems.mock.calls.map(([sourceId]) => sourceId)).toEqual([
      "android-1",
      "drpy-1",
      "drpy-2",
      "http-1",
      "http-2",
      "http-3",
      "http-4",
      "http-5",
      "http-6",
      "http-7"
    ]);

    await act(async () => {
      requests.forEach((request) => request.resolve([]));
      await Promise.resolve();
    });
    await act(async () => {
      requests.forEach((request) => request.resolve([]));
      await run;
    });

    expect(searchMediaItems).toHaveBeenCalledTimes(12);
    expect(latest().searchedSourceCount).toBe(12);
  });
});
