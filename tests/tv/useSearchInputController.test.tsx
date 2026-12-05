import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SearchFocusArea, ViewMode } from "../../src/tv/navigation";
import { useSearchInputController, type UseSearchInputControllerResult } from "../../src/tv/hooks/useSearchInputController";
import { SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS } from "../../src/tv/searchKeyboardInput";

interface HarnessSnapshot {
  actions: UseSearchInputControllerResult;
  focusIndex: number;
  searchFocusArea: SearchFocusArea;
}

function renderSearchInputControllerHarness() {
  const cancelSearchWork = vi.fn();
  const resetSearchResults = vi.fn();
  const resetSearchResultMode = vi.fn();
  const resetSearchResultSelection = vi.fn();
  const submitSearch = vi.fn();
  let latest: HarnessSnapshot | undefined;

  function Harness() {
    const [view] = useState<ViewMode>("search");
    const [focusIndex, setFocusIndex] = useState(0);
    const [searchFocusArea, setSearchFocusArea] = useState<SearchFocusArea>("input");
    const actions = useSearchInputController({
      cancelSearchWork,
      resetSearchResultMode,
      resetSearchResults,
      resetSearchResultSelection,
      searchFocusArea,
      setFocusIndex,
      setSearchFocusArea,
      submitSearch,
      view
    });

    latest = {
      actions,
      focusIndex,
      searchFocusArea
    };
    return null;
  }

  render(<Harness />);

  return {
    cancelSearchWork,
    latest: () => {
      if (!latest) {
        throw new Error("harness did not render");
      }
      return latest;
    },
    resetSearchResults,
    resetSearchResultMode,
    resetSearchResultSelection,
    submitSearch
  };
}

describe("useSearchInputController", () => {
  it("exposes title suggestions separately from pinyin IME input candidates", async () => {
    const harness = renderSearchInputControllerHarness();

    await act(async () => {
      harness.latest().actions.setTitleSuggestionResult({
        candidates: [
          {
            input: "qyn",
            matchedBy: "compact",
            source: "影视标题",
            text: "庆余年",
            weight: 100000
          }
        ],
        hasNextPage: false,
        hasPreviousPage: false,
        page: 1,
        pageCount: 1,
        pageSize: 9,
        total: 1
      });
    });

    expect(harness.latest().actions.visibleTitleSuggestions).toEqual([
      expect.objectContaining({
        source: "影视标题",
        text: "庆余年"
      })
    ]);
    expect(harness.latest().actions.titleSuggestionPage).toBe(1);
    expect(harness.latest().actions.titleSuggestionPageCount).toBe(1);
    expect("visibleImeCandidates" in harness.latest().actions).toBe(false);
  });

  it("defaults to pinyin title search mode", () => {
    const harness = renderSearchInputControllerHarness();

    expect(harness.latest().actions.searchInputMode).toBe("chinese");
  });

  it("keeps TV keyboard input in the unified pinyin keyboard mode", async () => {
    const harness = renderSearchInputControllerHarness();

    await act(async () => {
      harness.latest().actions.pressSearchKeyboardKey("A", 10);
    });

    expect(harness.latest().actions.searchKeyword).toBe("A");
    expect(harness.latest().actions.searchInputMode).toBe("chinese");
    expect(harness.latest().actions.isSearchKeyboardOpen).toBe(true);
    expect(harness.latest().searchFocusArea).toBe("keyboard");
    expect(harness.latest().focusIndex).toBe(10);
    expect(harness.resetSearchResultMode).toHaveBeenCalled();
  });

  it("keeps keyboard focus stable when title suggestions return asynchronously", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            input: "Q",
            matchedBy: "compact",
            source: "OmniBox片名",
            text: "庆余年",
            weight: 80000
          }
        ],
        hasNextPage: false,
        hasPreviousPage: false,
        page: 1,
        pageCount: 1,
        pageSize: 9,
        total: 1
      })
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const harness = renderSearchInputControllerHarness();

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Q", 15);
      });
      expect(harness.latest().searchFocusArea).toBe("keyboard");
      expect(harness.latest().focusIndex).toBe(15);

      await act(async () => {
        vi.advanceTimersByTime(140);
      });
      await act(async () => undefined);

      expect(harness.latest().searchFocusArea).toBe("keyboard");
      expect(harness.latest().focusIndex).toBe(15);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("dispatches rapid TV keyboard letters to pinyin IME in pressed order", async () => {
    vi.useFakeTimers();
    const harness = renderSearchInputControllerHarness();
    const input = document.createElement("input");
    const provider = document.createElement("div");
    const imeKeys: string[] = [];
    provider.className = "pinyin-search-input-provider";
    provider.setAttribute("data-pinyin-state", "ready");
    document.body.append(input, provider);
    harness.latest().actions.inputRef.current = input;
    input.addEventListener("keydown", (event) => {
      if (["q", "y", "n"].includes(event.key)) {
        event.preventDefault();
        imeKeys.push(event.key);
      }
    });

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Q", 10);
        harness.latest().actions.pressSearchKeyboardKey("Y", 15);
        harness.latest().actions.pressSearchKeyboardKey("N", 35);
      });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });

      expect(imeKeys).toEqual(["q", "y", "n"]);
    } finally {
      input.remove();
      provider.remove();
      vi.useRealTimers();
    }
  });

  it("falls back to visible text when pinyin IME is ready but does not handle the keyboard event", async () => {
    vi.useFakeTimers();
    const harness = renderSearchInputControllerHarness();
    const input = document.createElement("input");
    const provider = document.createElement("div");
    provider.className = "pinyin-search-input-provider";
    provider.setAttribute("data-pinyin-state", "ready");
    document.body.append(input, provider);
    harness.latest().actions.inputRef.current = input;

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Y", 15);
      });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS);
      });

      expect(harness.latest().actions.searchKeyword).toBe("Y");
    } finally {
      input.remove();
      provider.remove();
      vi.useRealTimers();
    }
  });

  it("commits the current pinyin buffer as raw letters when the TV keyboard Enter key is not handled by pinyin IME", async () => {
    vi.useFakeTimers();
    const harness = renderSearchInputControllerHarness();
    const input = document.createElement("input");
    const provider = document.createElement("div");
    provider.className = "pinyin-search-input-provider";
    provider.setAttribute("data-pinyin-state", "ready");
    document.body.append(input, provider);
    harness.latest().actions.inputRef.current = input;
    input.addEventListener("keydown", (event) => {
      if (["q", "y"].includes(event.key)) {
        event.preventDefault();
      }
    });

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Q", 10);
        harness.latest().actions.pressSearchKeyboardKey("Y", 15);
      });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });
      expect(harness.latest().actions.searchKeyword).toBe("");

      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("回车", 39);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });

      expect(harness.latest().actions.searchKeyword).toBe("qy");
    } finally {
      input.remove();
      provider.remove();
      vi.useRealTimers();
    }
  });

  it("submits the current pinyin buffer as raw letters when the TV keyboard Search key is pressed", async () => {
    vi.useFakeTimers();
    const harness = renderSearchInputControllerHarness();
    const input = document.createElement("input");
    const provider = document.createElement("div");
    provider.className = "pinyin-search-input-provider";
    provider.setAttribute("data-pinyin-state", "ready");
    document.body.append(input, provider);
    harness.latest().actions.inputRef.current = input;
    input.addEventListener("keydown", (event) => {
      if (["q", "y"].includes(event.key)) {
        event.preventDefault();
      }
    });

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Q", 10);
        harness.latest().actions.pressSearchKeyboardKey("Y", 15);
      });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });

      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("搜索", 41);
      });

      expect(harness.submitSearch).toHaveBeenCalledWith("qy");
    } finally {
      input.remove();
      provider.remove();
      vi.useRealTimers();
    }
  });

  it("does not append pinyin IME-handled number keys to the raw pinyin title suggestion input", async () => {
    vi.useFakeTimers();
    const harness = renderSearchInputControllerHarness();
    const input = document.createElement("input");
    const provider = document.createElement("div");
    provider.className = "pinyin-search-input-provider";
    provider.setAttribute("data-pinyin-state", "ready");
    document.body.append(input, provider);
    harness.latest().actions.inputRef.current = input;
    input.addEventListener("keydown", (event) => {
      if (["q", "y", "1"].includes(event.key)) {
        event.preventDefault();
      }
    });

    try {
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("Q", 10);
        harness.latest().actions.pressSearchKeyboardKey("Y", 15);
      });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("1", 0);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });
      await act(async () => {
        harness.latest().actions.pressSearchKeyboardKey("回车", 39);
      });
      await act(async () => {
        vi.advanceTimersToNextTimer();
      });

      expect(harness.latest().actions.searchKeyword).toBe("qy");
    } finally {
      input.remove();
      provider.remove();
      vi.useRealTimers();
    }
  });

  it("submits a title suggestion directly when selected", async () => {
    const harness = renderSearchInputControllerHarness();

    await act(async () => {
      harness.latest().actions.setTitleSuggestionResult({
        candidates: [
          {
            input: "qyn",
            matchedBy: "compact",
            source: "影视标题",
            text: "庆余年",
            weight: 100000
          }
        ],
        hasNextPage: false,
        hasPreviousPage: false,
        page: 1,
        pageCount: 1,
        pageSize: 9,
        total: 1
      });
    });

    await act(async () => {
      harness.latest().actions.selectTitleSuggestionByIndex(0);
    });

    expect(harness.latest().actions.searchKeyword).toBe("庆余年");
    expect(harness.submitSearch).toHaveBeenCalledWith("庆余年");
  });
});
