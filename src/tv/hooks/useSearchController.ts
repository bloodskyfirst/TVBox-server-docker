import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  buildSourceScopeKey,
  getSearchRuntimeConcurrency,
  getSearchRuntimeLane,
  isQuickSearchableMediaSource,
  isSearchableMediaSource
} from "../../shared/media";
import type { MediaItem, MediaPage, SearchHistoryItem, SearchSourceBucket, Source } from "../../shared/media";
import {
  applySearchSourcePenalty,
  buildAggregatedSearchResult,
  prioritizeSearchSources,
  type BuildSearchBucketInput,
  type SearchSourcePenaltyMap
} from "../../shared/searchRanking";
import { DEFAULT_SUBSCRIPTION_ID } from "../../shared/settings";
import { fetchSearchHistory as fetchSearchHistoryApi, saveSearchHistory as saveSearchHistoryApi, searchMediaItems as searchMediaItemsApi } from "../api";
import type { SearchFocusArea } from "../navigation";
import { readErrorMessage } from "../playbackState";

export const SEARCH_ALL_SOURCE_ID = "__all__";

const PROGRESSIVE_SEARCH_CONCURRENCY = 10;
const PROGRESSIVE_SEARCH_MAX_ITEMS_PER_SOURCE = 40;
const PROGRESSIVE_SEARCH_SOURCE_TIMEOUT_MS = 15_000;

export interface SearchControllerApi {
  fetchSearchHistory(): Promise<SearchHistoryItem[]>;
  saveSearchHistory(keyword: string, sourceId: string, subscriptionId?: string): Promise<void>;
  searchMediaItems(
    sourceId: string,
    keyword: string,
    options?: { page?: number; quick?: boolean; signal?: AbortSignal; subscriptionId?: string }
  ): Promise<MediaPage | MediaItem[]>;
}

export interface UseSearchControllerOptions {
  api?: SearchControllerApi;
  loadHistoryOnMount?: boolean;
  selectedSourceId: string;
  selectedSubscriptionId?: string;
  setFocusIndex: Dispatch<SetStateAction<number>>;
  setSearchFocusArea: Dispatch<SetStateAction<SearchFocusArea>>;
  sources: Source[];
}

export interface UseSearchControllerResult {
  canLoadMoreSearchResults: boolean;
  cancelSearchWork(): void;
  isLoadingSearch: boolean;
  isSearchResultMode: boolean;
  loadMoreSearchResults(): Promise<void>;
  resetSearchResults(): void;
  retrySearchSource(sourceId: string): Promise<void>;
  searchError: string | null;
  searchHistory: SearchHistoryItem[];
  searchResults: MediaItem[];
  searchSourceBuckets: SearchSourceBucket[];
  searchedSourceCount: number;
  selectedSearchSourceId: string;
  setIsSearchResultMode: Dispatch<SetStateAction<boolean>>;
  setSearchError: Dispatch<SetStateAction<string | null>>;
  setSelectedSearchSourceId: Dispatch<SetStateAction<string>>;
  submitSearch(keyword: string, sourceIdOverride?: string): Promise<void>;
  totalSearchSourceCount: number;
  visibleSearchResults: MediaItem[];
}

const DEFAULT_API: SearchControllerApi = {
  fetchSearchHistory: fetchSearchHistoryApi,
  saveSearchHistory: saveSearchHistoryApi,
  searchMediaItems: searchMediaItemsApi
};

function waitForSearchAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => {
      settle(() => reject(signal.reason ?? new Error("搜索已取消")));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    );
    if (signal.aborted) {
      onAbort();
    }
  });
}

async function searchSingleSource(
  api: SearchControllerApi,
  source: Source,
  keyword: string,
  controller: AbortController,
  options: { page: number; quick: boolean }
): Promise<BuildSearchBucketInput & { pageCount?: number }> {
  const startedAt = Date.now();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error("搜索源超时"));
  }, PROGRESSIVE_SEARCH_SOURCE_TIMEOUT_MS);

  try {
    const response = await waitForSearchAbort(
      api.searchMediaItems(source.id, keyword, {
        page: options.page,
        quick: options.quick,
        signal: controller.signal,
        subscriptionId: source.subscriptionId
      }),
      controller.signal
    );
    const page = Array.isArray(response) ? { items: response, page: options.page } : response;
    return {
      items: page.items.slice(0, PROGRESSIVE_SEARCH_MAX_ITEMS_PER_SOURCE),
      keyword,
      ...(page.pageCount !== undefined ? { pageCount: page.pageCount } : {}),
      responseTimeMs: Date.now() - startedAt,
      source
    };
  } catch (error: unknown) {
    return {
      error: readErrorMessage(error, controller.signal.aborted ? "搜索已取消" : "搜索源失败"),
      keyword,
      responseTimeMs: Date.now() - startedAt,
      source
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function searchItemKey(item: MediaItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}\n${item.sourceId}\n${item.id}`;
}

function mergeSearchPageItems(current: MediaItem[], next: MediaItem[]): { items: MediaItem[]; newItemCount: number } {
  const keys = new Set(current.map(searchItemKey));
  const additions = next.filter((item) => {
    const key = searchItemKey(item);
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
  return { items: [...current, ...additions], newItemCount: additions.length };
}

export function useSearchController(options: UseSearchControllerOptions): UseSearchControllerResult {
  const api = options.api ?? DEFAULT_API;
  const loadHistoryOnMount = options.loadHistoryOnMount ?? true;
  const [searchResults, setSearchResults] = useState<MediaItem[]>([]);
  const [searchSourceBuckets, setSearchSourceBuckets] = useState<SearchSourceBucket[]>([]);
  const [searchedSourceCount, setSearchedSourceCount] = useState(0);
  const [totalSearchSourceCount, setTotalSearchSourceCount] = useState(0);
  const [selectedSearchSourceId, setSelectedSearchSourceId] = useState(SEARCH_ALL_SOURCE_ID);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryItem[]>([]);
  const [isLoadingSearch, setIsLoadingSearch] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isSearchResultMode, setIsSearchResultMode] = useState(false);
  const [loadMoreSourceKeys, setLoadMoreSourceKeys] = useState<string[]>([]);
  const searchRunIdRef = useRef(0);
  const searchAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const searchSourcePenaltiesRef = useRef<SearchSourcePenaltyMap>({});
  const submittedKeywordRef = useRef("");
  const searchInputsBySourceRef = useRef(new Map<string, BuildSearchBucketInput>());
  const searchedSourcesRef = useRef<Source[]>([]);
  const nextSearchPageBySourceRef = useRef(new Map<string, number>());
  const lastSearchPageBySourceRef = useRef(new Map<string, number>());
  const searchQuickRef = useRef(true);

  const abortActiveSearchRequests = useCallback(() => {
    searchAbortControllersRef.current.forEach((controller) => {
      controller.abort();
    });
    searchAbortControllersRef.current.clear();
  }, []);

  const cancelSearchWork = useCallback(() => {
    searchRunIdRef.current += 1;
    abortActiveSearchRequests();
    setIsLoadingSearch(false);
  }, [abortActiveSearchRequests]);

  useEffect(
    () => () => {
      searchRunIdRef.current += 1;
      abortActiveSearchRequests();
    },
    [abortActiveSearchRequests]
  );

  useEffect(() => {
    if (!loadHistoryOnMount) {
      return undefined;
    }

    let isMounted = true;
    void api
      .fetchSearchHistory()
      .then((items) => {
        if (isMounted) {
          setSearchHistory(items);
        }
      })
      .catch(() => undefined);
    return () => {
      isMounted = false;
    };
  }, [api, loadHistoryOnMount]);

  const rememberSearchKeyword = useCallback((keyword: string, sourceId: string, subscriptionId?: string, searchedAt = new Date().toISOString()) => {
    setSearchHistory((current) =>
      [
        { keyword, sourceId, subscriptionId, searchedAt },
        ...current.filter(
          (item) =>
            item.keyword !== keyword ||
            item.sourceId !== sourceId ||
            (item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) !== (subscriptionId ?? DEFAULT_SUBSCRIPTION_ID)
        )
      ].slice(0, 20)
    );
  }, []);

  const resetSearchResults = useCallback(() => {
    cancelSearchWork();
    submittedKeywordRef.current = "";
    setIsSearchResultMode(false);
    setSearchResults([]);
    setSearchSourceBuckets([]);
    setSearchedSourceCount(0);
    setTotalSearchSourceCount(0);
    setLoadMoreSourceKeys([]);
    searchInputsBySourceRef.current.clear();
    searchedSourcesRef.current = [];
    nextSearchPageBySourceRef.current.clear();
    lastSearchPageBySourceRef.current.clear();
    setSelectedSearchSourceId(SEARCH_ALL_SOURCE_ID);
    setSearchError(null);
  }, [cancelSearchWork]);

  const submitSearch = useCallback(
    async (rawKeyword: string, sourceIdOverride?: string) => {
      const keyword = rawKeyword.trim();
      if (!keyword) {
        setSearchError("请输入片名");
        options.setSearchFocusArea("input");
        return;
      }

      abortActiveSearchRequests();
      const searchRunId = searchRunIdRef.current + 1;
      searchRunIdRef.current = searchRunId;
      submittedKeywordRef.current = keyword;
      const requestedSource =
        sourceIdOverride && sourceIdOverride !== SEARCH_ALL_SOURCE_ID
          ? options.sources.find(
              (source) =>
                isSearchableMediaSource(source) &&
                (buildSourceScopeKey(source.id, source.subscriptionId) === sourceIdOverride || source.id === sourceIdOverride)
            )
          : undefined;
      const effectiveSearchSourceId = requestedSource ? buildSourceScopeKey(requestedSource.id, requestedSource.subscriptionId) : SEARCH_ALL_SOURCE_ID;
      const enabledSources = requestedSource
        ? [requestedSource]
        : prioritizeSearchSources(
            options.sources.filter(isQuickSearchableMediaSource),
            buildSourceScopeKey(options.selectedSourceId, options.selectedSubscriptionId),
            searchSourcePenaltiesRef.current
          );

      setIsSearchResultMode(true);
      setIsLoadingSearch(true);
      setSearchError(null);
      setSearchResults([]);
      setSearchSourceBuckets([]);
      setSearchedSourceCount(0);
      setTotalSearchSourceCount(enabledSources.length);
      setSelectedSearchSourceId(effectiveSearchSourceId);
      setLoadMoreSourceKeys([]);
      searchInputsBySourceRef.current.clear();
      searchedSourcesRef.current = enabledSources;
      nextSearchPageBySourceRef.current = new Map(enabledSources.map((source) => [buildSourceScopeKey(source.id, source.subscriptionId), 2]));
      lastSearchPageBySourceRef.current.clear();
      searchQuickRef.current = !requestedSource;

      if (enabledSources.length === 0) {
        setSearchError("暂无可用搜索源");
        options.setSearchFocusArea("commands");
        setIsLoadingSearch(false);
        setTotalSearchSourceCount(0);
        return;
      }

      const historySourceId = requestedSource?.id ?? SEARCH_ALL_SOURCE_ID;
      const historySubscriptionId = requestedSource?.subscriptionId;
      void api
        .saveSearchHistory(keyword, historySourceId, historySubscriptionId)
        .then(() => rememberSearchKeyword(keyword, historySourceId, historySubscriptionId))
        .catch(() => undefined);

      const completedInputs: BuildSearchBucketInput[] = [];
      const pendingSources = [...enabledSources];
      let activeCount = 0;
      const activeCountByLane = new Map<string, number>();
      let hasFocusedFirstResult = false;

      const publishProgress = () => {
        if (searchRunIdRef.current !== searchRunId) {
          return;
        }

        const result = buildAggregatedSearchResult(keyword, completedInputs);
        setSearchResults(result.items);
        setSearchSourceBuckets(result.sources);
        setSearchedSourceCount(result.searchedSourceCount);
        if (!hasFocusedFirstResult && result.items.length > 0) {
          hasFocusedFirstResult = true;
          options.setSearchFocusArea("results");
          options.setFocusIndex(0);
        }
      };

      // 不再设置整次搜索硬截止；每个源各自受 15 秒限制，切页、返回或新搜索时由外层统一取消。
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) {
            return;
          }
          finished = true;
          resolve();
        };
        const launchNext = () => {
          if (searchRunIdRef.current !== searchRunId) {
            finish();
            return;
          }

          if (pendingSources.length === 0 && activeCount === 0) {
            finish();
            return;
          }

          while (activeCount < PROGRESSIVE_SEARCH_CONCURRENCY && pendingSources.length > 0) {
            // 被某个运行时占满的源先留在队列中，继续扫描其他运行时，避免 Android 慢源阻塞 HTTP 快源。
            const runnableIndex = pendingSources.findIndex((source) => {
              const lane = getSearchRuntimeLane(source);
              return (activeCountByLane.get(lane) ?? 0) < getSearchRuntimeConcurrency(lane);
            });
            if (runnableIndex < 0) {
              break;
            }
            const [source] = pendingSources.splice(runnableIndex, 1);
            const lane = getSearchRuntimeLane(source);
            activeCount += 1;
            activeCountByLane.set(lane, (activeCountByLane.get(lane) ?? 0) + 1);
            const controller = new AbortController();
            searchAbortControllersRef.current.add(controller);
            void searchSingleSource(api, source, keyword, controller, { page: 1, quick: searchQuickRef.current })
              .then((input) => {
                if (searchRunIdRef.current !== searchRunId) {
                  return;
                }
                searchSourcePenaltiesRef.current = applySearchSourcePenalty(searchSourcePenaltiesRef.current, input);
                completedInputs.push(input);
                const sourceKey = buildSourceScopeKey(source.id, source.subscriptionId);
                searchInputsBySourceRef.current.set(sourceKey, input);
                if (!input.error) {
                  if (input.pageCount !== undefined) lastSearchPageBySourceRef.current.set(sourceKey, input.pageCount);
                  if (input.pageCount === undefined || input.pageCount > 1) {
                    setLoadMoreSourceKeys((current) => (current.includes(sourceKey) ? current : [...current, sourceKey]));
                  }
                }
                publishProgress();
              })
              .finally(() => {
                searchAbortControllersRef.current.delete(controller);
                activeCount -= 1;
                const remainingLaneCount = (activeCountByLane.get(lane) ?? 1) - 1;
                if (remainingLaneCount > 0) {
                  activeCountByLane.set(lane, remainingLaneCount);
                } else {
                  activeCountByLane.delete(lane);
                }
                launchNext();
              });
          }
        };

        launchNext();
      });

      if (searchRunIdRef.current !== searchRunId) {
        return;
      }

      const finalResult = buildAggregatedSearchResult(keyword, completedInputs);
      setSearchResults(finalResult.items);
      setSearchSourceBuckets(finalResult.sources);
      setSearchedSourceCount(finalResult.searchedSourceCount);
      if (!hasFocusedFirstResult) {
        // 失败源只参与后台统计和下次搜索排序，不再渲染成筛选或重试项。
        // 全部失败时把遥控焦点留在顶部命令区，避免指向不存在的源按钮。
        options.setSearchFocusArea(finalResult.sources.some((source) => !source.failed) ? "sources" : "commands");
        options.setFocusIndex(0);
      }
      setIsLoadingSearch(false);
    },
    [abortActiveSearchRequests, api, options, rememberSearchKeyword]
  );

  const retrySearchSource = useCallback(
    async (sourceId: string) => {
      const keyword = submittedKeywordRef.current.trim();
      const source = options.sources.find(
        (candidate) => isSearchableMediaSource(candidate) && buildSourceScopeKey(candidate.id, candidate.subscriptionId) === sourceId
      );
      if (!keyword || !source) {
        setSearchError("搜索源不可用");
        return;
      }

      abortActiveSearchRequests();
      const searchRunId = searchRunIdRef.current + 1;
      searchRunIdRef.current = searchRunId;
      const controller = new AbortController();
      searchAbortControllersRef.current.add(controller);
      setIsLoadingSearch(true);
      setSearchError(null);
      setSelectedSearchSourceId(sourceId);
      options.setSearchFocusArea("sources");

      try {
        const input = await searchSingleSource(api, source, keyword, controller, { page: 1, quick: searchQuickRef.current });
        if (searchRunIdRef.current !== searchRunId) {
          return;
        }
        searchSourcePenaltiesRef.current = applySearchSourcePenalty(searchSourcePenaltiesRef.current, input);
        searchInputsBySourceRef.current.set(sourceId, input);
        if (!input.error) {
          nextSearchPageBySourceRef.current.set(sourceId, 2);
          if (input.pageCount !== undefined) lastSearchPageBySourceRef.current.set(sourceId, input.pageCount);
          if (input.pageCount === undefined || input.pageCount > 1) {
            setLoadMoreSourceKeys((current) => (current.includes(sourceId) ? current : [...current, sourceId]));
          }
        }
        const result = buildAggregatedSearchResult(keyword, [input]);
        const bucket = result.sources[0];
        if (!bucket) {
          return;
        }

        setSearchSourceBuckets((current) => {
          const hasExistingBucket = current.some((item) => buildSourceScopeKey(item.source.id, item.source.subscriptionId) === sourceId);
          return hasExistingBucket
            ? current.map((item) => (buildSourceScopeKey(item.source.id, item.source.subscriptionId) === sourceId ? bucket : item))
            : [...current, bucket];
        });
        setSearchResults((current) => [...current.filter((item) => buildSourceScopeKey(item.sourceId, item.subscriptionId) !== sourceId), ...result.items]);
        if (result.items.length > 0) {
          options.setSearchFocusArea("results");
          options.setFocusIndex(0);
        }
      } finally {
        searchAbortControllersRef.current.delete(controller);
        if (searchRunIdRef.current === searchRunId) {
          setIsLoadingSearch(false);
        }
      }
    },
    [abortActiveSearchRequests, api, options]
  );

  const loadMoreSearchResults = useCallback(async () => {
    const keyword = submittedKeywordRef.current.trim();
    if (!keyword || isLoadingSearch) return;
    const eligibleKeys = new Set(
      selectedSearchSourceId === SEARCH_ALL_SOURCE_ID ? loadMoreSourceKeys : loadMoreSourceKeys.includes(selectedSearchSourceId) ? [selectedSearchSourceId] : []
    );
    const sources = searchedSourcesRef.current.filter((source) => eligibleKeys.has(buildSourceScopeKey(source.id, source.subscriptionId)));
    if (sources.length === 0) return;

    abortActiveSearchRequests();
    const searchRunId = searchRunIdRef.current + 1;
    searchRunIdRef.current = searchRunId;
    setIsLoadingSearch(true);
    setSearchError(null);
    let failedCount = 0;

    try {
      for (let offset = 0; offset < sources.length; offset += PROGRESSIVE_SEARCH_CONCURRENCY) {
        const chunk = sources.slice(offset, offset + PROGRESSIVE_SEARCH_CONCURRENCY);
        const pageInputs = await Promise.all(
          chunk.map(async (source) => {
            const sourceKey = buildSourceScopeKey(source.id, source.subscriptionId);
            const controller = new AbortController();
            searchAbortControllersRef.current.add(controller);
            try {
              const page = nextSearchPageBySourceRef.current.get(sourceKey) ?? 2;
              return { input: await searchSingleSource(api, source, keyword, controller, { page, quick: searchQuickRef.current }), page, sourceKey };
            } finally {
              searchAbortControllersRef.current.delete(controller);
            }
          })
        );
        if (searchRunIdRef.current !== searchRunId) return;

        for (const { input, page, sourceKey } of pageInputs) {
          if (input.error) {
            failedCount += 1;
            searchSourcePenaltiesRef.current = applySearchSourcePenalty(searchSourcePenaltiesRef.current, input);
            continue;
          }
          if (input.pageCount !== undefined) lastSearchPageBySourceRef.current.set(sourceKey, input.pageCount);
          const previous = searchInputsBySourceRef.current.get(sourceKey);
          const merged = mergeSearchPageItems(previous?.items ?? [], input.items ?? []);
          // 末页仍可能包含有效结果，必须先写回合并后的数据，再关闭“加载更多”。
          searchInputsBySourceRef.current.set(sourceKey, { ...input, items: merged.items });
          const lastPage = lastSearchPageBySourceRef.current.get(sourceKey);
          if (merged.newItemCount === 0 || (lastPage !== undefined && page >= lastPage)) {
            setLoadMoreSourceKeys((current) => current.filter((key) => key !== sourceKey));
            continue;
          }
          nextSearchPageBySourceRef.current.set(sourceKey, page + 1);
        }
      }

      const inputs = searchedSourcesRef.current
        .map((source) => searchInputsBySourceRef.current.get(buildSourceScopeKey(source.id, source.subscriptionId)))
        .filter((input): input is BuildSearchBucketInput => Boolean(input));
      const result = buildAggregatedSearchResult(keyword, inputs);
      setSearchResults(result.items);
      setSearchSourceBuckets(result.sources);
      setSearchedSourceCount(result.searchedSourceCount);
      if (failedCount > 0) setSearchError(`${failedCount} 个源加载下一页失败，可稍后重试`);
    } finally {
      if (searchRunIdRef.current === searchRunId) setIsLoadingSearch(false);
    }
  }, [abortActiveSearchRequests, api, isLoadingSearch, loadMoreSourceKeys, selectedSearchSourceId]);

  const visibleSearchResults = useMemo(
    () =>
      selectedSearchSourceId === SEARCH_ALL_SOURCE_ID
        ? searchResults
        : searchResults.filter((item) => buildSourceScopeKey(item.sourceId, item.subscriptionId) === selectedSearchSourceId),
    [searchResults, selectedSearchSourceId]
  );
  const canLoadMoreSearchResults =
    selectedSearchSourceId === SEARCH_ALL_SOURCE_ID ? loadMoreSourceKeys.length > 0 : loadMoreSourceKeys.includes(selectedSearchSourceId);

  return {
    canLoadMoreSearchResults,
    cancelSearchWork,
    isLoadingSearch,
    isSearchResultMode,
    loadMoreSearchResults,
    resetSearchResults,
    retrySearchSource,
    searchError,
    searchHistory,
    searchResults,
    searchSourceBuckets,
    searchedSourceCount,
    selectedSearchSourceId,
    setIsSearchResultMode,
    setSearchError,
    setSelectedSearchSourceId,
    submitSearch,
    totalSearchSourceCount,
    visibleSearchResults
  };
}
