import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem, SearchSourceBucket } from "../../src/shared/media";
import type { Subscription } from "../../src/shared/settings";
import { SearchView } from "../../src/tv/SearchView";

vi.mock("../../src/tv/PinyinSearchInputProvider", () => ({
  PinyinSearchInputProvider: ({ children }: { children: ReactNode }) => (
    <div className="pinyin-search-input-provider" data-pinyin-state="disabled">
      {children}
    </div>
  )
}));

function buttonRefs() {
  return { current: [] };
}

function groupedResults(count: number, sourceId = "source-a"): MediaItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `vod-${sourceId}-${index}`,
    sourceId,
    tags: ["电影"],
    title: `影片 ${index}`,
    year: "2026"
  }));
}

const sourceBuckets: SearchSourceBucket[] = [
  {
    count: 1,
    exactCount: 1,
    qualityLevel: "fast",
    qualityScore: 100,
    responseTimeMs: 180,
    score: 1200,
    source: { enabled: true, id: "source-a", name: "正片源", subscriptionId: "default", type: "tvbox2" }
  },
  {
    count: 1,
    exactCount: 1,
    qualityLevel: "normal",
    qualityScore: 75,
    responseTimeMs: 900,
    score: 1100,
    source: { enabled: true, id: "source-b", name: "备用源", subscriptionId: "default", type: "tvbox2" }
  }
];

const subscriptions: Subscription[] = [
  {
    enabled: true,
    healthStatus: "healthy",
    id: "default",
    kind: "single",
    lastSyncAt: "2026-07-07T10:00:00.000Z",
    name: "默认订阅",
    type: "tvbox2",
    url: "https://example.com/default.json"
  }
];

function renderSearchView(overrides: Partial<ComponentProps<typeof SearchView>> = {}) {
  const props: ComponentProps<typeof SearchView> = {
    canLoadMore: false,
    commandRefs: buttonRefs(),
    error: null,
    focusIndex: 0,
    history: [],
    historyRefs: buttonRefs(),
    titleSuggestionRefs: buttonRefs(),
    titleSuggestionPage: 1,
    titleSuggestionPageCount: 1,
    titleSuggestions: [],
    inputRef: { current: null },
    isLoading: false,
    isKeyboardOpen: false,
    isResultMode: false,
    isResultSelectionMode: false,
    itemRefs: buttonRefs(),
    keyboardRefs: buttonRefs(),
    keyword: "",
    results: [],
    searchFocusArea: "input",
    searchInputMode: "chinese",
    selectedResultKeys: [],
    searchSourceRefs: buttonRefs(),
    searchSources: [],
    searchedSourceCount: 0,
    selectedSearchSourceId: "__all__",
    selectedSourceName: "正片源",
    sourceNamesById: {},
    subscriptions,
    totalSearchSourceCount: 0,
    onAddSelectedResultsToQueue: vi.fn(),
    onBack: vi.fn(),
    onBackToInput: vi.fn(),
    onClearKeyword: vi.fn(),
    onClearResultSelection: vi.fn(),
    onCloseKeyboard: vi.fn(),
    onDeleteKeyword: vi.fn(),
    onEnterResultSelectionMode: vi.fn(),
    onInputFocus: vi.fn(),
    onKeyboardKey: vi.fn(),
    onKeywordChange: vi.fn(),
    onLoadMore: vi.fn(),
    onOpenDetail: vi.fn(),
    onRetrySearchSource: vi.fn(),
    onSelectHistory: vi.fn(),
    onSelectTitleSuggestion: vi.fn(),
    onSelectKeyword: vi.fn(),
    onSelectSearchSource: vi.fn(),
    onSubmit: vi.fn(),
    onToggleResultSelection: vi.fn(),
    ...overrides
  };

  return { ...render(<SearchView {...props} />), props };
}

describe("SearchView", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not load the real pinyin IME runtime in isolated SearchView tests", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    renderSearchView();

    await new Promise((resolve) => {
      window.setTimeout(resolve, 60);
    });

    expect(consoleError.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("pinyin IME input module failed to load");
  });

  it("keeps source filters off the input page before a search is submitted", () => {
    renderSearchView();

    expect(screen.queryByRole("region", { name: "搜索源" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "搜索结果" })).not.toBeInTheDocument();
  });

  it("hides zero-count source buttons while a search is still waiting for source responses", () => {
    renderSearchView({
      isResultMode: true,
      isLoading: true,
      keyword: "庆余年",
      totalSearchSourceCount: 80
    });

    const sourceRegion = screen.getByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByText("已返回 0 / 共 80")).toBeInTheDocument();
    expect(within(sourceRegion).queryByRole("button", { name: "全部 0" })).not.toBeInTheDocument();
  });

  it("shows successful source quality labels and hides failed sources from the search source strip", () => {
    renderSearchView({
      isResultMode: true,
      keyword: "庆余年",
      searchSources: [
        sourceBuckets[0],
        {
          count: 0,
          exactCount: 0,
          failed: true,
          qualityLevel: "failed",
          qualityScore: 0,
          responseTimeMs: 8000,
          score: 0,
          source: { enabled: true, id: "source-c", name: "失败源", type: "tvbox2" }
        }
      ],
      searchedSourceCount: 2,
      totalSearchSourceCount: 2
    });

    const sourceRegion = screen.getByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByText("快")).toBeInTheDocument();
    expect(sourceRegion.querySelector('.search-source-quality[data-quality="failed"]')).not.toBeInTheDocument();
    expect(within(sourceRegion).queryByText("失败源")).not.toBeInTheDocument();
    expect(within(sourceRegion).getByText("2 个源 · 1 失败")).toBeInTheDocument();
  });

  it("renders a unified TV keyboard for pinyin, English letters, and numbers", () => {
    renderSearchView({
      isKeyboardOpen: true,
      searchFocusArea: "keyboard"
    });

    const keyboard = screen.getByRole("region", { name: "搜索键盘" });
    expect(within(keyboard).getByText("屏幕键盘")).toBeInTheDocument();
    expect(within(keyboard).getByText("拼音候选在这里上屏；回车输入拼音原文，数字和英文可直接输入")).toBeInTheDocument();
    expect(Array.from(keyboard.querySelectorAll(".search-key")).map((button) => button.textContent)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "0",
      "Q",
      "W",
      "E",
      "R",
      "T",
      "Y",
      "U",
      "I",
      "O",
      "P",
      "A",
      "S",
      "D",
      "F",
      "G",
      "H",
      "J",
      "K",
      "L",
      "Z",
      "X",
      "C",
      "V",
      "B",
      "N",
      "M",
      "空格",
      "退格",
      "回车",
      "清空",
      "搜索"
    ]);
    expect(Array.from(keyboard.querySelectorAll(".search-keyboard-row")).map((row) => row.querySelectorAll(".search-key").length)).toEqual([10, 10, 9, 7, 5]);
    expect(screen.getByRole("button", { name: "Q" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "0" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "回车" })).toBeInTheDocument();
  });

  it("separates the title suggestion panel from the input method candidate UI", () => {
    renderSearchView({
      titleSuggestions: [
        {
          input: "qyn",
          matchedBy: "compact",
          source: "历史",
          text: "庆余年",
          weight: 100000
        }
      ],
      isKeyboardOpen: true,
      keyword: "qyn"
    });

    expect(screen.queryByRole("button", { name: "拼音找片" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "英文数字" })).not.toBeInTheDocument();
    const titleSuggestionRegion = screen.getByRole("region", { name: "片名建议" });
    expect(within(titleSuggestionRegion).getByRole("button", { name: "庆余年 历史" })).toBeInTheDocument();
    expect(titleSuggestionRegion.querySelector(".search-title-suggestion-number")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "拼音候选" })).not.toBeInTheDocument();
  });

  it("keeps screen keyboard pointer presses from stealing focus during pinyin IME composition", () => {
    renderSearchView({
      isKeyboardOpen: true,
      searchFocusArea: "keyboard"
    });

    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Q" }))).toBe(false);
  });

  it("does not render separate pinyin and English input mode keys", () => {
    renderSearchView({
      isKeyboardOpen: true
    });

    expect(screen.queryByRole("button", { name: "拼音找片" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "英文数字" })).not.toBeInTheDocument();
    expect(screen.getByText("屏幕键盘")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "0" })).toBeInTheDocument();
  });

  it("renders duplicate media ids from different sources without React key collisions", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    renderSearchView({
      isResultMode: true,
      keyword: "庆余年",
      results: [
        { id: "same-vod-id", sourceId: "source-a", title: "庆余年", tags: ["剧集"] },
        { id: "same-vod-id", sourceId: "source-b", title: "庆余年", tags: ["剧集"] }
      ],
      searchFocusArea: "results",
      searchSources: sourceBuckets,
      searchedSourceCount: 2,
      sourceNamesById: { "source-a": "正片源", "source-b": "备用源" },
      totalSearchSourceCount: 2
    });

    expect(screen.getByRole("region", { name: "搜索结果" }).querySelectorAll(".media-card")).toHaveLength(2);
    expect(consoleError.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("Encountered two children with the same key");
  });

  it("renders different titles and same-title versions in one continuous result grid", () => {
    const openDetail = vi.fn();
    renderSearchView({
      isResultMode: true,
      keyword: "庆余年",
      results: [
        { id: "vod-a", sourceId: "source-a", subscriptionId: "default", title: "庆余年", tags: ["剧集"], year: "2024" },
        { id: "vod-b", sourceId: "source-b", subscriptionId: "default", title: "庆余年", tags: ["剧集"], year: "2024" },
        { id: "vod-c", sourceId: "source-a", subscriptionId: "default", title: "庆余年 特别篇", tags: ["剧集"], year: "2024" }
      ],
      searchSources: sourceBuckets,
      searchedSourceCount: 2,
      sourceNamesById: { "source-a": "正片源", "source-b": "备用源" },
      totalSearchSourceCount: 2,
      onOpenDetail: openDetail
    });

    const group = screen.getByRole("group", { name: "搜索结果 1-3" });
    expect(group.querySelector(".search-result-group-heading")).not.toBeInTheDocument();
    expect(group.querySelectorAll(".media-card")).toHaveLength(3);
    expect(within(group).getAllByText("正片源")).toHaveLength(2);
    expect(within(group).getByText("备用源")).toBeInTheDocument();
    expect(within(group).getAllByText("TVBox2")).toHaveLength(3);
    expect(within(group).getAllByText("180ms")).toHaveLength(2);
    expect(within(group).getByText("900ms")).toBeInTheDocument();
    expect(within(group).getByText("庆余年 特别篇")).toBeInTheDocument();

    fireEvent.click(within(group).getAllByRole("button", { name: /庆余年/ })[0]);
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({ id: "vod-a", sourceId: "source-a" }), 0);
  });

  it("virtualizes result groups while preserving focused groups and absolute item indexes", () => {
    const itemRefs = buttonRefs();
    const openDetail = vi.fn();
    const metrics = { scrollTop: 100, viewportHeight: 100 };
    const resultVirtualization = {
      estimateGroupHeight: () => 100,
      getScrollMetrics: () => metrics,
      measureGroupHeight: () => 100,
      overscanGroupCount: 0
    };
    const results = groupedResults(72);
    const { props, rerender } = renderSearchView({
      focusIndex: 0,
      isResultMode: true,
      itemRefs,
      keyword: "影片",
      onOpenDetail: openDetail,
      resultVirtualization,
      results,
      searchFocusArea: "sources"
    });

    expect(screen.getByRole("group", { name: "搜索结果 25-48" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "搜索结果 1-24" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "搜索结果 49-72" })).not.toBeInTheDocument();

    rerender(<SearchView {...props} focusIndex={60} searchFocusArea="results" />);

    const focusedGroup = screen.getByRole("group", { name: "搜索结果 49-72" });
    const focusedItem = within(focusedGroup).getByRole("button", { name: /影片 60/ });
    expect(itemRefs.current[60]).toBe(focusedItem);

    fireEvent.click(focusedItem);
    expect(openDetail).toHaveBeenCalledWith(results[60], 60);
  });

  it("resets the virtual result window when the selected search source changes", () => {
    const metrics = { scrollTop: 100, viewportHeight: 100 };
    const resultVirtualization = {
      estimateGroupHeight: () => 100,
      getScrollMetrics: (element: HTMLDivElement) => ({
        scrollTop: element.scrollTop,
        viewportHeight: metrics.viewportHeight
      }),
      measureGroupHeight: () => 100,
      overscanGroupCount: 0
    };
    const firstResults = groupedResults(48, "source-a");
    const nextResults = groupedResults(48, "source-b").map((item, index) => ({ ...item, title: `切换源影片 ${index}` }));
    const { props, rerender } = renderSearchView({
      isResultMode: true,
      keyword: "影片",
      resultVirtualization,
      results: firstResults,
      searchFocusArea: "sources",
      selectedSearchSourceId: "default:source-a"
    });
    const groupList = screen.getByRole("region", { name: "搜索结果" }).querySelector(".search-result-group-list") as HTMLDivElement;
    groupList.scrollTop = metrics.scrollTop;
    fireEvent.scroll(groupList);

    expect(screen.getByRole("group", { name: "搜索结果 25-48" })).toBeInTheDocument();

    rerender(<SearchView {...props} resultVirtualization={resultVirtualization} results={nextResults} selectedSearchSourceId="default:source-b" />);

    expect(groupList.scrollTop).toBe(0);
    expect(screen.getByRole("group", { name: "搜索结果 1-24" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "搜索结果 25-48" })).not.toBeInTheDocument();
  });

  it("shows subscription protocol and source speed tags on result cards", () => {
    renderSearchView({
      isResultMode: true,
      keyword: "庆余年",
      results: [{ id: "vod-1", sourceId: "source-a", subscriptionId: "default", title: "庆余年", tags: ["剧集"] }],
      searchSources: sourceBuckets,
      searchedSourceCount: 2,
      sourceNamesById: { "source-a": "正片源" },
      totalSearchSourceCount: 2
    });

    const resultRegion = screen.getByRole("region", { name: "搜索结果" });
    const resultCard = within(resultRegion).getByRole("button", { name: /庆余年/ });
    expect(within(resultCard).getByText("默认订阅")).toBeInTheDocument();
    expect(within(resultCard).getByText("TVBox2")).toBeInTheDocument();
    expect(within(resultCard).getByText("快")).toBeInTheDocument();
    expect(within(resultCard).getByText("180ms")).toBeInTheDocument();
  });

  it("does not render failed source details or retry actions", () => {
    const retrySearchSource = vi.fn();
    renderSearchView({
      isResultMode: true,
      keyword: "庆余年",
      searchSources: [
        sourceBuckets[0],
        {
          count: 0,
          error: "搜索源超时",
          exactCount: 0,
          failed: true,
          qualityLevel: "failed",
          qualityScore: 0,
          responseTimeMs: 8000,
          score: 0,
          source: { enabled: true, id: "source-c", name: "卡住源", subscriptionId: "default", type: "tvbox2" }
        }
      ],
      searchedSourceCount: 2,
      totalSearchSourceCount: 2,
      onRetrySearchSource: retrySearchSource
    });

    const sourceRegion = screen.getByRole("region", { name: "搜索源" });
    expect(within(sourceRegion).getByText("2 个源 · 1 失败")).toBeInTheDocument();
    expect(within(sourceRegion).queryByText("卡住源")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "搜索失败源" })).not.toBeInTheDocument();
    expect(retrySearchSource).not.toHaveBeenCalled();
  });
});
