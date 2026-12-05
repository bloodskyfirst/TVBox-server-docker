import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { buildSourceScopeKey } from "../shared/media";
import type { MediaItem, SearchHistoryItem, SearchSourceBucket, SourceQualityLevel, TitleSuggestion } from "../shared/media";
import { DEFAULT_SUBSCRIPTION_ID, DEFAULT_SUBSCRIPTION_NAME } from "../shared/settings";
import type { Subscription, SubscriptionType } from "../shared/settings";
import { getSearchResultColumnCount, type SearchFocusArea } from "./navigation";
import { PosterImage } from "./PosterImage";
import { PinyinSearchInputProvider } from "./PinyinSearchInputProvider";
import { ScreenKeyboard } from "./ScreenKeyboard";
import type { SearchInputMode, SearchKeyboardKeyOptions } from "./hooks/useSearchInputController";

export const SEARCH_ALL_SOURCE_ID = "__all__";
export { getSearchKeyboardKeys, getSearchKeyboardRows } from "./navigation";
export type { SearchInputMode } from "./hooks/useSearchInputController";

const SOURCE_QUALITY_LABELS: Record<SourceQualityLevel, string> = {
  failed: "失败",
  fast: "快",
  normal: "稳",
  slow: "慢"
};

interface SearchResultGroup {
  items: Array<{ index: number; item: MediaItem }>;
  key: string;
  measurementKey: string;
}

interface SearchResultScrollMetrics {
  scrollTop: number;
  viewportHeight: number;
}

export interface SearchResultVirtualizationOptions {
  estimateGroupHeight?(input: { groupIndex: number; itemCount: number }): number;
  getScrollMetrics?(element: HTMLDivElement): SearchResultScrollMetrics;
  measureGroupHeight?(element: HTMLElement, groupIndex: number): number;
  overscanGroupCount?: number;
}

const DEFAULT_SEARCH_RESULT_OVERSCAN_GROUP_COUNT = 2;
const SEARCH_RESULT_VIRTUAL_CHUNK_SIZE = 24;

function readSearchResultScrollMetrics(element: HTMLDivElement): SearchResultScrollMetrics {
  return {
    scrollTop: element.scrollTop,
    viewportHeight: element.clientHeight || (typeof window === "undefined" ? 690 : Math.min(window.innerHeight, 690))
  };
}

function measureSearchResultGroup(element: HTMLElement): number {
  return element.getBoundingClientRect().height;
}

function estimateSearchResultGroupHeight(input: { itemCount: number }): number {
  const viewportWidth = typeof window === "undefined" ? 1920 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 1080 : window.innerHeight;
  const isWideScreen = viewportWidth >= 2200 && viewportHeight >= 1200;
  const columnCount = Math.max(1, getSearchResultColumnCount(viewportWidth));
  const rowCount = Math.max(1, Math.ceil(input.itemCount / columnCount));
  const rowHeight = isWideScreen ? 382 : viewportWidth <= 760 ? 280 : viewportWidth <= 1280 ? 286 : 312;
  const rowGap = isWideScreen ? 26 : viewportWidth <= 760 ? 14 : viewportWidth <= 1280 ? 18 : 20;

  return 14 + rowCount * rowHeight + Math.max(0, rowCount - 1) * rowGap;
}

function normalizeScrollMetrics(metrics: SearchResultScrollMetrics): SearchResultScrollMetrics {
  return {
    scrollTop: Math.max(0, Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0),
    viewportHeight: Math.max(1, Number.isFinite(metrics.viewportHeight) ? metrics.viewportHeight : 1)
  };
}

function useSearchResultVirtualization(input: {
  enabled: boolean;
  focusedGroupIndex: number;
  groups: SearchResultGroup[];
  options?: SearchResultVirtualizationOptions;
  selectedSourceId: string;
}) {
  const groupListRef = useRef<HTMLDivElement | null>(null);
  const groupElementsRef = useRef(new Map<string, HTMLElement>());
  const measuredGroupHeightsRef = useRef(new Map<string, number>());
  const previousSourceIdRef = useRef(input.selectedSourceId);
  const [measurementVersion, setMeasurementVersion] = useState(0);
  const [scrollMetrics, setScrollMetrics] = useState<SearchResultScrollMetrics>(() => ({
    scrollTop: 0,
    viewportHeight: typeof window === "undefined" ? 690 : Math.min(window.innerHeight, 690)
  }));
  const estimateGroupHeight = input.options?.estimateGroupHeight ?? estimateSearchResultGroupHeight;
  const getScrollMetrics = input.options?.getScrollMetrics ?? readSearchResultScrollMetrics;
  const measureGroupHeight = input.options?.measureGroupHeight ?? measureSearchResultGroup;
  const overscanGroupCount = Math.max(0, Math.floor(input.options?.overscanGroupCount ?? DEFAULT_SEARCH_RESULT_OVERSCAN_GROUP_COUNT));

  const updateScrollMetrics = useCallback(() => {
    const element = groupListRef.current;
    if (!element) {
      return;
    }

    const nextMetrics = normalizeScrollMetrics(getScrollMetrics(element));
    setScrollMetrics((current) =>
      current.scrollTop === nextMetrics.scrollTop && current.viewportHeight === nextMetrics.viewportHeight ? current : nextMetrics
    );
  }, [getScrollMetrics]);

  useLayoutEffect(() => {
    if (!input.enabled) {
      return undefined;
    }

    const element = groupListRef.current;
    if (!element) {
      return undefined;
    }

    const handleResize = () => {
      measuredGroupHeightsRef.current.clear();
      setMeasurementVersion((current) => current + 1);
      updateScrollMetrics();
    };

    updateScrollMetrics();
    element.addEventListener("scroll", updateScrollMetrics, { passive: true });
    window.addEventListener("resize", handleResize);
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(handleResize);
    resizeObserver?.observe(element);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleResize);
      element.removeEventListener("scroll", updateScrollMetrics);
    };
  }, [input.enabled, updateScrollMetrics]);

  useLayoutEffect(() => {
    if (!input.enabled || previousSourceIdRef.current === input.selectedSourceId) {
      return;
    }

    previousSourceIdRef.current = input.selectedSourceId;
    measuredGroupHeightsRef.current.clear();
    const element = groupListRef.current;
    if (element) {
      element.scrollTop = 0;
    }
    setMeasurementVersion((current) => current + 1);
    updateScrollMetrics();
  }, [input.enabled, input.selectedSourceId, updateScrollMetrics]);

  const layouts = useMemo(() => {
    let offset = 0;
    return input.groups.map((group, index) => {
      const measuredHeight = measuredGroupHeightsRef.current.get(group.measurementKey);
      const estimatedHeight = estimateGroupHeight({ groupIndex: index, itemCount: group.items.length });
      const height =
        typeof measuredHeight === "number" && measuredHeight > 0
          ? measuredHeight
          : Number.isFinite(estimatedHeight) && estimatedHeight > 0
            ? estimatedHeight
            : estimateSearchResultGroupHeight({ itemCount: group.items.length });
      const layout = { group, height, index, offset };
      offset += height;
      return layout;
    });
  }, [estimateGroupHeight, input.groups, measurementVersion]);

  const renderedLayouts = useMemo(() => {
    if (layouts.length === 0) {
      return [];
    }

    const viewportStart = scrollMetrics.scrollTop;
    const viewportEnd = viewportStart + scrollMetrics.viewportHeight;
    let firstVisibleIndex = layouts.findIndex((layout) => layout.offset + layout.height > viewportStart);
    if (firstVisibleIndex < 0) {
      firstVisibleIndex = layouts.length - 1;
    }

    let lastVisibleIndex = firstVisibleIndex;
    while (lastVisibleIndex + 1 < layouts.length && layouts[lastVisibleIndex + 1].offset < viewportEnd) {
      lastVisibleIndex += 1;
    }

    const renderedIndexes = new Set<number>();
    const windowStart = Math.max(0, firstVisibleIndex - overscanGroupCount);
    const windowEnd = Math.min(layouts.length - 1, lastVisibleIndex + overscanGroupCount);
    for (let index = windowStart; index <= windowEnd; index += 1) {
      renderedIndexes.add(index);
    }

    // 遥控器可一次跨过当前窗口，焦点组必须在父级聚焦副作用执行前同步挂载。
    if (input.focusedGroupIndex >= 0 && input.focusedGroupIndex < layouts.length) {
      renderedIndexes.add(input.focusedGroupIndex);
    }

    return layouts.filter((layout) => renderedIndexes.has(layout.index));
  }, [input.focusedGroupIndex, layouts, overscanGroupCount, scrollMetrics]);

  useLayoutEffect(() => {
    if (!input.enabled || renderedLayouts.length === 0) {
      return undefined;
    }

    const updateMeasurements = () => {
      let changed = false;
      renderedLayouts.forEach((layout) => {
        const element = groupElementsRef.current.get(layout.group.measurementKey);
        if (!element) {
          return;
        }

        const measuredHeight = measureGroupHeight(element, layout.index);
        if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) {
          return;
        }

        const previousHeight = measuredGroupHeightsRef.current.get(layout.group.measurementKey);
        if (typeof previousHeight !== "number" || Math.abs(previousHeight - measuredHeight) > 0.5) {
          measuredGroupHeightsRef.current.set(layout.group.measurementKey, measuredHeight);
          changed = true;
        }
      });

      if (changed) {
        setMeasurementVersion((current) => current + 1);
      }
    };

    updateMeasurements();
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateMeasurements);
    renderedLayouts.forEach((layout) => {
      const element = groupElementsRef.current.get(layout.group.measurementKey);
      if (element) {
        resizeObserver?.observe(element);
      }
    });

    return () => resizeObserver?.disconnect();
  }, [input.enabled, measureGroupHeight, renderedLayouts]);

  const setGroupElement = useCallback((key: string, element: HTMLElement | null) => {
    if (element) {
      groupElementsRef.current.set(key, element);
      return;
    }
    groupElementsRef.current.delete(key);
  }, []);

  const totalHeight = layouts.length === 0 ? 0 : layouts[layouts.length - 1].offset + layouts[layouts.length - 1].height;

  return { groupListRef, renderedLayouts, setGroupElement, totalHeight };
}

function subscriptionTypeLabel(type: SubscriptionType): string {
  return type === "tvbox2" ? "TVBox2" : type;
}

function fallbackSubscription(id: string): Subscription {
  return {
    enabled: true,
    healthStatus: "unknown",
    id,
    kind: "single",
    lastSyncAt: "",
    name: id === DEFAULT_SUBSCRIPTION_ID ? DEFAULT_SUBSCRIPTION_NAME : id,
    type: "tvbox2",
    url: ""
  };
}

function formatResponseTime(responseTimeMs: number | undefined): string | null {
  if (typeof responseTimeMs !== "number" || !Number.isFinite(responseTimeMs)) {
    return null;
  }

  if (responseTimeMs < 1000) {
    return `${Math.max(0, Math.round(responseTimeMs))}ms`;
  }

  const seconds = responseTimeMs / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

export const HOT_SEARCH_KEYWORDS = ["斗罗大陆", "庆余年", "斗破苍穹", "凡人修仙传", "奔跑吧", "长相思", "狐妖小红娘", "星际穿越"];

interface SearchViewProps {
  canLoadMore: boolean;
  error: string | null;
  focusIndex: number;
  inputRef: MutableRefObject<HTMLInputElement | null>;
  isLoading: boolean;
  isKeyboardOpen: boolean;
  isResultMode: boolean;
  isResultSelectionMode: boolean;
  history: SearchHistoryItem[];
  commandRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  historyRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  titleSuggestionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  titleSuggestions: TitleSuggestion[];
  titleSuggestionPage: number;
  titleSuggestionPageCount: number;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  keyboardRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  keyword: string;
  results: MediaItem[];
  searchFocusArea: SearchFocusArea;
  searchInputMode: SearchInputMode;
  selectedResultKeys: string[];
  searchSourceRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchSources: SearchSourceBucket[];
  searchedSourceCount: number;
  selectedSearchSourceId: string;
  sourceNamesById: Record<string, string>;
  selectedSourceName?: string;
  subscriptions: Subscription[];
  resultVirtualization?: SearchResultVirtualizationOptions;
  totalSearchSourceCount: number;
  onBack(): void;
  onBackToInput(): void;
  onClearKeyword(): void;
  onDeleteKeyword(): void;
  onCloseKeyboard(): void;
  onInputFocus(): void;
  onSelectTitleSuggestion(index: number): void;
  onKeyboardKey(key: string, index: number, options?: SearchKeyboardKeyOptions): void;
  onKeywordChange(keyword: string): void;
  onLoadMore(): void | Promise<void>;
  onSelectHistory(item: SearchHistoryItem, index: number): void;
  onSelectKeyword(keyword: string): void;
  onOpenDetail(item: MediaItem, index: number): void;
  onAddSelectedResultsToQueue(): void | Promise<void>;
  onClearResultSelection(): void;
  onEnterResultSelectionMode(): void;
  onRetrySearchSource(sourceId: string): void;
  onSelectSearchSource(sourceId: string, index: number): void;
  onSubmit(): void;
  onToggleResultSelection(item: MediaItem): void;
}

function resultKey(item: MediaItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}`;
}

export function SearchView(props: SearchViewProps) {
  const selectedResultKeySet = new Set(props.selectedResultKeys);
  const showHistory = props.history.length > 0;
  const suggestionLabel = showHistory ? "搜索记录" : "热门搜索";
  const hasKeyword = props.keyword.trim().length > 0;
  const totalCount = props.searchSources.reduce((count, source) => count + source.count, 0);
  const hasReturnedSearchSources = props.searchSources.length > 0;
  const subscriptionById = new Map(props.subscriptions.map((subscription) => [subscription.id, subscription]));
  const searchSourceById = new Map(props.searchSources.map((source) => [buildSourceScopeKey(source.source.id, source.source.subscriptionId), source]));
  const failedSourceBuckets = props.searchSources.filter((source) => source.failed);
  const visibleSourceBuckets = props.searchSources.filter((source) => !source.failed);
  const searchResultGroups = useMemo(() => {
    const groups: SearchResultGroup[] = [];
    for (let start = 0; start < props.results.length; start += SEARCH_RESULT_VIRTUAL_CHUNK_SIZE) {
      const items = props.results.slice(start, start + SEARCH_RESULT_VIRTUAL_CHUNK_SIZE).map((item, offset) => ({ index: start + offset, item }));
      const firstKey = items[0] ? resultKey(items[0].item) : String(start);
      const lastKey = items.at(-1) ? resultKey(items.at(-1)!.item) : String(start);
      const key = `${start}:${firstKey}`;
      groups.push({
        items,
        key,
        measurementKey: `${key}\u0001${lastKey}\u0001${items.length}`
      });
    }
    return groups;
  }, [props.results]);
  const focusedResultGroupIndex = useMemo(
    () => (props.searchFocusArea === "results" ? searchResultGroups.findIndex((group) => group.items.some(({ index }) => index === props.focusIndex)) : -1),
    [props.focusIndex, props.searchFocusArea, searchResultGroups]
  );
  const { groupListRef, renderedLayouts, setGroupElement, totalHeight } = useSearchResultVirtualization({
    enabled: props.isResultMode,
    focusedGroupIndex: focusedResultGroupIndex,
    groups: searchResultGroups,
    options: props.resultVirtualization,
    selectedSourceId: props.selectedSearchSourceId
  });

  useLayoutEffect(() => {
    props.itemRefs.current.length = props.results.length;
  }, [props.itemRefs, props.results.length]);
  const sourceOptions: Array<{
    count: number;
    failed?: boolean;
    id: string;
    name: string;
    qualityLevel?: SourceQualityLevel;
    score: number;
  }> =
    hasKeyword && hasReturnedSearchSources && visibleSourceBuckets.length > 0
      ? [
          {
            count: totalCount,
            id: SEARCH_ALL_SOURCE_ID,
            name: "全部",
            score: props.searchSources.reduce((score, source) => score + source.score, 0)
          },
          ...visibleSourceBuckets.map((bucket) => ({
            count: bucket.count,
            failed: bucket.failed,
            id: buildSourceScopeKey(bucket.source.id, bucket.source.subscriptionId),
            name: bucket.source.name,
            qualityLevel: bucket.qualityLevel,
            score: bucket.score
          }))
        ]
      : [];
  const sourceStatusLabel = !hasKeyword
    ? "待搜索"
    : props.isLoading && props.totalSearchSourceCount > 0
      ? `已返回 ${props.searchedSourceCount} / 共 ${props.totalSearchSourceCount}`
      : props.totalSearchSourceCount > 0 && props.searchedSourceCount > 0
        ? failedSourceBuckets.length > 0
          ? `${props.searchedSourceCount} 个源 · ${failedSourceBuckets.length} 失败`
          : `${props.searchedSourceCount} 个源`
        : props.searchSources.length > 0
          ? `${props.searchSources.length} 个`
          : "无结果";
  const titleSuggestionPanel =
    props.titleSuggestions.length > 0 ? (
      <section className="search-title-suggestion-panel" aria-label="片名建议">
        <div className="search-title-suggestion-header">
          <span>片名建议</span>
          <strong>
            第 {props.titleSuggestionPage} / {props.titleSuggestionPageCount} 页
          </strong>
        </div>
        <div className="search-title-suggestion-list">
          {props.titleSuggestions.map((candidate, index) => (
            <button
              aria-label={`${candidate.text} ${candidate.source}`}
              className="search-title-suggestion"
              data-focused={props.searchFocusArea === "candidates" && props.focusIndex === index}
              key={`${candidate.text}:${candidate.source}:${index}`}
              ref={(element) => {
                props.titleSuggestionRefs.current[index] = element;
              }}
              tabIndex={props.searchFocusArea === "candidates" && props.focusIndex === index ? 0 : -1}
              type="button"
              onClick={() => props.onSelectTitleSuggestion(index)}
            >
              <span className="search-title-suggestion-text">{candidate.text}</span>
              <span className="search-title-suggestion-source">{candidate.source}</span>
            </button>
          ))}
        </div>
      </section>
    ) : null;
  return (
    <section className="search-view" aria-label="搜索" data-keyboard-open={props.isKeyboardOpen}>
      <div className="search-console" data-result-mode={props.isResultMode}>
        {!props.isResultMode ? (
          <section className="search-control-panel" aria-label="搜索输入">
            <form
              className="search-box"
              onSubmit={(event) => {
                event.preventDefault();
                props.onSubmit();
              }}
            >
              <label htmlFor="media-search">搜索片名</label>
              <PinyinSearchInputProvider enabled={true} onValueChange={props.onKeywordChange}>
                <div className="search-input-row" data-focused={props.searchFocusArea === "input"}>
                  <input
                    aria-label="搜索片名"
                    id="media-search"
                    placeholder="请输入要搜索的内容"
                    ref={props.inputRef}
                    role="searchbox"
                    type="search"
                    value={props.keyword}
                    onChange={(event) => props.onKeywordChange(event.target.value)}
                    onFocus={props.onInputFocus}
                  />
                </div>
              </PinyinSearchInputProvider>
              <div className="search-command-grid">
                <button
                  data-focused={props.searchFocusArea === "commands" && props.focusIndex === 0}
                  ref={(element) => {
                    props.commandRefs.current[0] = element;
                  }}
                  tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 0 ? 0 : -1}
                  type="submit"
                >
                  搜索
                </button>
                <button
                  data-focused={props.searchFocusArea === "commands" && props.focusIndex === 1}
                  ref={(element) => {
                    props.commandRefs.current[1] = element;
                  }}
                  tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 1 ? 0 : -1}
                  type="button"
                  onClick={props.onClearKeyword}
                >
                  清空
                </button>
                <button
                  data-focused={props.searchFocusArea === "commands" && props.focusIndex === 2}
                  ref={(element) => {
                    props.commandRefs.current[2] = element;
                  }}
                  tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 2 ? 0 : -1}
                  type="button"
                  onClick={props.onDeleteKeyword}
                >
                  删除
                </button>
              </div>
              {titleSuggestionPanel}
            </form>

            {props.isKeyboardOpen ? (
              <ScreenKeyboard
                ariaLabel="搜索键盘"
                focusIndex={props.focusIndex}
                inputMode={props.searchInputMode}
                isFocused={props.searchFocusArea === "keyboard"}
                keyboardRefs={props.keyboardRefs}
                onClose={props.onCloseKeyboard}
                onKey={props.onKeyboardKey}
              />
            ) : null}
          </section>
        ) : (
          <section className="search-result-summary" aria-label="搜索结果页">
            <div>
              <span>{props.isLoading ? "正在搜索" : "搜索完成"}</span>
              <strong>{props.keyword.trim() || "未输入"}</strong>
            </div>
            <button
              className="ghost-button"
              data-focused={props.searchFocusArea === "commands" && props.focusIndex === 0}
              ref={(element) => {
                props.commandRefs.current[0] = element;
              }}
              tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 0 ? 0 : -1}
              type="button"
              onClick={props.onBackToInput}
            >
              返回搜索
            </button>
          </section>
        )}

        {!props.isResultMode ? (
          <section className="search-suggestion-panel" aria-label={suggestionLabel}>
            <div className="panel-heading">
              <span>{suggestionLabel}</span>
              <strong>{showHistory ? `${props.history.length} 条` : "推荐"}</strong>
            </div>
            <div className="search-suggestion-list search-history-list">
              {showHistory
                ? props.history.map((item, index) => (
                    <button
                      className="search-history-chip"
                      data-focused={props.searchFocusArea === "history" && props.focusIndex === index}
                      key={`${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.keyword}`}
                      ref={(element) => {
                        props.historyRefs.current[index] = element;
                      }}
                      tabIndex={props.searchFocusArea === "history" && props.focusIndex === index ? 0 : -1}
                      type="button"
                      onClick={() => props.onSelectHistory(item, index)}
                    >
                      {item.keyword}
                    </button>
                  ))
                : HOT_SEARCH_KEYWORDS.map((keyword, index) => (
                    <button
                      className="search-history-chip"
                      data-focused={props.searchFocusArea === "history" && props.focusIndex === index}
                      key={keyword}
                      ref={(element) => {
                        props.historyRefs.current[index] = element;
                      }}
                      tabIndex={props.searchFocusArea === "history" && props.focusIndex === index ? 0 : -1}
                      type="button"
                      onClick={() => props.onSelectKeyword(keyword)}
                    >
                      {keyword}
                    </button>
                  ))}
            </div>
          </section>
        ) : null}

        {props.isResultMode ? (
          <section className="search-source-panel" aria-label="搜索源">
            <div className="panel-heading">
              <span>搜索源</span>
              <strong>{sourceStatusLabel}</strong>
            </div>
            <div className="search-source-list">
              {sourceOptions.map((source, index) => (
                <button
                  className="search-source-option"
                  data-focused={props.searchFocusArea === "sources" && props.focusIndex === index}
                  data-selected={props.selectedSearchSourceId === source.id}
                  key={source.id}
                  ref={(element) => {
                    props.searchSourceRefs.current[index] = element;
                  }}
                  tabIndex={props.searchFocusArea === "sources" && props.focusIndex === index ? 0 : -1}
                  type="button"
                  onClick={() => props.onSelectSearchSource(source.id, index)}
                >
                  <span className="search-source-copy">
                    <span className="search-source-name">{source.name}</span>
                    {source.qualityLevel ? (
                      <span aria-hidden="true" className="search-source-quality" data-quality={source.qualityLevel}>
                        {SOURCE_QUALITY_LABELS[source.qualityLevel]}
                      </span>
                    ) : null}
                  </span>
                  <strong>{source.failed ? "失败" : source.count}</strong>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {props.isResultMode ? (
          <section className="search-results-panel" aria-label="搜索结果">
            <div className="panel-heading">
              <span>搜索结果</span>
              <strong>{props.isLoading ? "搜索中" : `${props.results.length} 条`}</strong>
              <div className="search-result-actions">
                {props.isResultSelectionMode ? (
                  <>
                    <button
                      className="ghost-button"
                      data-focused={props.searchFocusArea === "commands" && props.focusIndex === 1}
                      disabled={props.selectedResultKeys.length === 0}
                      ref={(element) => {
                        props.commandRefs.current[1] = element;
                      }}
                      tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 1 ? 0 : -1}
                      type="button"
                      onClick={props.onAddSelectedResultsToQueue}
                    >
                      加入播放列表
                    </button>
                    <button
                      className="ghost-button"
                      data-focused={props.searchFocusArea === "commands" && props.focusIndex === 2}
                      ref={(element) => {
                        props.commandRefs.current[2] = element;
                      }}
                      tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 2 ? 0 : -1}
                      type="button"
                      onClick={props.onClearResultSelection}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="ghost-button"
                      data-focused={props.searchFocusArea === "commands" && props.focusIndex === 1}
                      disabled={props.results.length === 0}
                      ref={(element) => {
                        props.commandRefs.current[1] = element;
                      }}
                      tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 1 ? 0 : -1}
                      type="button"
                      onClick={props.onEnterResultSelectionMode}
                    >
                      选择结果
                    </button>
                    {props.canLoadMore ? (
                      <button
                        className="ghost-button"
                        data-focused={props.searchFocusArea === "commands" && props.focusIndex === 2}
                        disabled={props.isLoading}
                        ref={(element) => {
                          props.commandRefs.current[2] = element;
                        }}
                        tabIndex={props.searchFocusArea === "commands" && props.focusIndex === 2 ? 0 : -1}
                        type="button"
                        onClick={props.onLoadMore}
                      >
                        {props.isLoading ? "加载中" : "加载更多"}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
            {props.error ? <p className="error-text">{props.error}</p> : null}
            <div className="search-result-group-list" ref={groupListRef}>
              <div className="search-result-group-viewport" style={{ height: `${totalHeight}px` }}>
                {renderedLayouts.map(({ group, index: groupIndex, offset }) => (
                  <section
                    aria-label={`搜索结果 ${(group.items[0]?.index ?? 0) + 1}-${(group.items.at(-1)?.index ?? 0) + 1}`}
                    className="search-result-group"
                    data-group-index={groupIndex}
                    key={group.key}
                    ref={(element) => setGroupElement(group.measurementKey, element)}
                    role="group"
                    style={{ transform: `translateY(${offset}px)` }}
                  >
                    <div className="media-grid search-result-grid">
                      {group.items.map(({ item, index }) => {
                        const searchSource = searchSourceById.get(buildSourceScopeKey(item.sourceId, item.subscriptionId));
                        const sourceName =
                          searchSource?.source.name ??
                          props.sourceNamesById[buildSourceScopeKey(item.sourceId, item.subscriptionId)] ??
                          props.sourceNamesById[item.sourceId] ??
                          props.selectedSourceName ??
                          item.sourceId;
                        const subscriptionId = item.subscriptionId ?? searchSource?.source.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
                        const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
                        const responseTimeLabel = formatResponseTime(searchSource?.responseTimeMs);
                        const isSelected = selectedResultKeySet.has(resultKey(item));

                        return (
                          <span className="search-result-select-shell" key={resultKey(item)}>
                            {props.isResultSelectionMode ? (
                              <label className="search-result-select">
                                <input
                                  aria-label={`选择 ${item.title}`}
                                  checked={isSelected}
                                  type="checkbox"
                                  onChange={() => props.onToggleResultSelection(item)}
                                />
                              </label>
                            ) : null}
                            <button
                              className="media-card"
                              data-focused={props.searchFocusArea === "results" && props.focusIndex === index}
                              data-selected={isSelected}
                              ref={(element) => {
                                props.itemRefs.current[index] = element;
                              }}
                              tabIndex={props.searchFocusArea === "results" && props.focusIndex === index ? 0 : -1}
                              type="button"
                              onClick={() => (props.isResultSelectionMode ? props.onToggleResultSelection(item) : props.onOpenDetail(item, index))}
                            >
                              <span className="poster-frame">
                                <span className="source-badge">{sourceName}</span>
                                <PosterImage coverUrl={item.coverUrl} sourceName={sourceName} subtitle={item.subtitle} tags={item.tags} title={item.title} />
                              </span>
                              <span className="media-title">{item.title}</span>
                              <span className="search-result-tags" aria-label={`${item.title} 来源标签`}>
                                <em>{subscription.name}</em>
                                <em>{subscriptionTypeLabel(subscription.type)}</em>
                                {searchSource?.qualityLevel ? <em>{SOURCE_QUALITY_LABELS[searchSource.qualityLevel]}</em> : null}
                                {responseTimeLabel ? <em>{responseTimeLabel}</em> : null}
                              </span>
                              <span className="media-meta">{item.subtitle || item.year || item.tags[0] || "可播放"}</span>
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
            {!props.isLoading && props.results.length === 0 && !props.error ? <p className="empty-text">未找到匹配结果</p> : null}
          </section>
        ) : null}
      </div>
    </section>
  );
}
