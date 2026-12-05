import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { TitleSuggestion, TitleSuggestionResult } from "../../shared/media";
import { fetchTitleSuggestions } from "../api";
import { type SearchFocusArea, type SearchKeyboardInputMode, type ViewMode } from "../navigation";
import {
  useScreenKeyboardInputController,
  type ScreenKeyboardKeyOptions
} from "./useScreenKeyboardInputController";

export type SearchInputMode = SearchKeyboardInputMode;

export type SearchKeyboardKeyOptions = ScreenKeyboardKeyOptions;

interface UseSearchInputControllerOptions {
  cancelSearchWork(): void;
  isSearchResultMode?: boolean;
  resetSearchResultMode(): void;
  resetSearchResults(): void;
  resetSearchResultSelection(): void;
  searchFocusArea: SearchFocusArea;
  setFocusIndex: Dispatch<SetStateAction<number>>;
  setSearchFocusArea: Dispatch<SetStateAction<SearchFocusArea>>;
  submitSearch(keyword?: string): void | Promise<void>;
  view: ViewMode;
}

export interface UseSearchInputControllerResult {
  clearSearchKeyword(): void;
  closeSearchKeyboard(): void;
  commitSubmittedSearchKeyword(keyword: string): void;
  deleteSearchKeyword(): void;
  hideTitleSuggestions(): void;
  inputRef: MutableRefObject<HTMLInputElement | null>;
  isSearchKeyboardOpen: boolean;
  nextTitleSuggestionPage(): void;
  openSearchKeyboard(): void;
  pressSearchKeyboardKey(key: string, index?: number, options?: SearchKeyboardKeyOptions): void;
  previousTitleSuggestionPage(): void;
  resetSearchKeyboardImeSelection(): void;
  searchInputMode: SearchInputMode;
  searchKeyword: string;
  selectTitleSuggestionByIndex(index: number): void;
  setIsSearchKeyboardOpen: Dispatch<SetStateAction<boolean>>;
  setTitleSuggestionResult: Dispatch<SetStateAction<TitleSuggestionResult>>;
  titleSuggestionHasNextPage: boolean;
  titleSuggestionHasPreviousPage: boolean;
  titleSuggestionPage: number;
  titleSuggestionPageCount: number;
  updateSearchKeyword(keyword: string): void;
  visibleTitleSuggestions: TitleSuggestion[];
}

const SEARCH_TITLE_SUGGESTION_PAGE_SIZE = 9;
const SEARCH_TITLE_SUGGESTION_DEBOUNCE_MS = 140;

const EMPTY_TITLE_SUGGESTION_RESULT: TitleSuggestionResult = {
  candidates: [],
  hasNextPage: false,
  hasPreviousPage: false,
  page: 1,
  pageCount: 1,
  pageSize: SEARCH_TITLE_SUGGESTION_PAGE_SIZE,
  total: 0
};

export function useSearchInputController(options: UseSearchInputControllerOptions): UseSearchInputControllerResult {
  const {
    cancelSearchWork,
    isSearchResultMode,
    resetSearchResultMode,
    resetSearchResults,
    resetSearchResultSelection,
    searchFocusArea,
    setFocusIndex,
    setSearchFocusArea,
    submitSearch,
    view
  } = options;
  const [searchKeyword, setSearchKeyword] = useState("");
  const [titleSuggestionInput, setTitleSuggestionInput] = useState("");
  const [titleSuggestionResult, setTitleSuggestionResult] = useState<TitleSuggestionResult>(EMPTY_TITLE_SUGGESTION_RESULT);
  const [titleSuggestionPage, setTitleSuggestionPage] = useState(1);
  const [isSearchKeyboardOpen, setIsSearchKeyboardOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const suppressedTitleSuggestionInputRef = useRef("");
  const searchInputMode: SearchInputMode = "chinese";
  const visibleTitleSuggestions = titleSuggestionResult.candidates;

  useEffect(() => {
    setTitleSuggestionPage(1);
  }, [titleSuggestionInput]);

  useEffect(() => {
    const keyword = titleSuggestionInput.trim();
    if (view !== "search" || !keyword || keyword === suppressedTitleSuggestionInputRef.current) {
      setTitleSuggestionResult(EMPTY_TITLE_SUGGESTION_RESULT);
      return undefined;
    }

    let isMounted = true;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      fetchTitleSuggestions(keyword, {
        limit: SEARCH_TITLE_SUGGESTION_PAGE_SIZE,
        page: titleSuggestionPage,
        signal: abortController.signal
      })
        .then((result) => {
          if (isMounted) {
            setTitleSuggestionResult(result);
            if (searchFocusArea === "candidates") {
              setFocusIndex((current) => Math.max(0, Math.min(current, Math.max(result.candidates.length - 1, 0))));
            }
          }
        })
        .catch((error: unknown) => {
          if (isMounted && !(error instanceof DOMException && error.name === "AbortError")) {
            setTitleSuggestionResult(EMPTY_TITLE_SUGGESTION_RESULT);
          }
        });
    }, SEARCH_TITLE_SUGGESTION_DEBOUNCE_MS);

    return () => {
      isMounted = false;
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [searchFocusArea, setFocusIndex, titleSuggestionInput, titleSuggestionPage, view]);

  useEffect(() => {
    if (view === "search" && !isSearchResultMode && (searchFocusArea === "input" || searchFocusArea === "keyboard")) {
      setIsSearchKeyboardOpen(true);
    }
  }, [isSearchResultMode, searchFocusArea, view]);

  const hideTitleSuggestions = () => {
    setTitleSuggestionResult(EMPTY_TITLE_SUGGESTION_RESULT);
    setTitleSuggestionPage(1);
  };

  const updateSearchKeyword = (keyword: string) => {
    if (keyword !== suppressedTitleSuggestionInputRef.current) {
      suppressedTitleSuggestionInputRef.current = "";
    }
    resetSearchResultMode();
    resetSearchResultSelection();
    setSearchKeyword(keyword);
    setTitleSuggestionInput(keyword);
  };

  const commitSubmittedSearchKeyword = (keyword: string) => {
    setSearchKeyword(keyword);
    setTitleSuggestionInput(keyword);
    suppressedTitleSuggestionInputRef.current = keyword;
    hideTitleSuggestions();
    resetSearchKeyboardImeSelection();
  };

  const selectTitleSuggestion = (suggestion: TitleSuggestion | undefined) => {
    if (!suggestion) {
      return;
    }

    suppressedTitleSuggestionInputRef.current = suggestion.text;
    setSearchKeyword(suggestion.text);
    setTitleSuggestionInput(suggestion.text);
    hideTitleSuggestions();
    setSearchFocusArea("input");
    setFocusIndex(0);
    void submitSearch(suggestion.text);
  };

  const selectTitleSuggestionByIndex = (index: number) => {
    selectTitleSuggestion(visibleTitleSuggestions[index]);
  };

  const nextTitleSuggestionPage = () => {
    if (!titleSuggestionResult.hasNextPage) {
      return;
    }
    setTitleSuggestionPage((current) => Math.min(current + 1, titleSuggestionResult.pageCount));
    setSearchFocusArea("candidates");
    setFocusIndex(0);
  };

  const previousTitleSuggestionPage = () => {
    if (!titleSuggestionResult.hasPreviousPage) {
      return;
    }
    setTitleSuggestionPage((current) => Math.max(1, current - 1));
    setSearchFocusArea("candidates");
    setFocusIndex(0);
  };

  const resolveSearchKeyboardPress = (key: string): { replacePrevious: boolean; textKey: string } => ({
    replacePrevious: false,
    textKey: key
  });

  const clearSearchKeyword = () => {
    cancelSearchWork();
    suppressedTitleSuggestionInputRef.current = "";
    hideTitleSuggestions();
    resetSearchKeyboardImeSelection();
    setSearchKeyword("");
    setTitleSuggestionInput("");
    resetSearchResults();
    setSearchFocusArea("input");
    setFocusIndex(0);
  };

  const deleteSearchKeyword = () => {
    suppressedTitleSuggestionInputRef.current = "";
    resetSearchResultMode();
    setSearchKeyword((current) => current.slice(0, -1));
    setTitleSuggestionInput((current) => current.slice(0, -1));
  };

  const applySearchKeyboardFallback = (key: string, fallbackOptions: { replacePrevious?: boolean } = {}) => {
    if (key === "退格") {
      deleteSearchKeyword();
      return;
    }

    if (key === "空格") {
      suppressedTitleSuggestionInputRef.current = "";
      setSearchKeyword((current) => (fallbackOptions.replacePrevious ? `${current.slice(0, -1)} ` : `${current} `));
      setTitleSuggestionInput((current) => (fallbackOptions.replacePrevious ? `${current.slice(0, -1)} ` : `${current} `));
      return;
    }

    if (key === "清空") {
      clearSearchKeyword();
      return;
    }

    if (key === "回车") {
      commitRawTitleSuggestionInput();
      return;
    }

    if (key === "搜索") {
      const rawKeyword = commitRawTitleSuggestionInput();
      if (rawKeyword) {
        void submitSearch(rawKeyword);
        return;
      }
      void submitSearch();
      return;
    }

    suppressedTitleSuggestionInputRef.current = "";
    setSearchKeyword((current) => (fallbackOptions.replacePrevious ? `${current.slice(0, -1)}${key}` : `${current}${key}`));
    setTitleSuggestionInput((current) => (fallbackOptions.replacePrevious ? `${current.slice(0, -1)}${key}` : `${current}${key}`));
    resetSearchResultMode();
  };

  const applyPinyinTitleSuggestionInput = (textKey: string) => {
    if (/^[A-Z]$/.test(textKey)) {
      suppressedTitleSuggestionInputRef.current = "";
      setTitleSuggestionInput((current) => `${current}${textKey.toLowerCase()}`);
      return;
    }

    if (textKey === "退格") {
      suppressedTitleSuggestionInputRef.current = "";
      setTitleSuggestionInput((current) => current.slice(0, -1));
    }
  };

  const commitRawTitleSuggestionInput = (): string | null => {
    const rawInput = titleSuggestionInput.trim();
    if (!rawInput || rawInput === searchKeyword) {
      return null;
    }

    suppressedTitleSuggestionInputRef.current = "";
    setSearchKeyword(rawInput);
    setTitleSuggestionInput(rawInput);
    resetSearchResultMode();
    resetSearchResultSelection();
    resetSearchKeyboardImeSelection();
    return rawInput;
  };

  const applySearchKeyboardFocusPreference = (focusKeyboard: boolean, index?: number) => {
    if (focusKeyboard) {
      setSearchFocusArea("keyboard");
      if (typeof index === "number") {
        setFocusIndex(index);
      }
      return;
    }

    setSearchFocusArea("input");
    inputRef.current?.focus();
  };

  const screenKeyboardInput = useScreenKeyboardInputController({
    inputRef,
    onComposingKey: applyPinyinTitleSuggestionInput,
    onFallbackKey: applySearchKeyboardFallback,
    onFocusPreference: applySearchKeyboardFocusPreference,
    onKeyboardOpen: () => setIsSearchKeyboardOpen(true),
    onRawEnter: commitRawTitleSuggestionInput
  });

  useEffect(() => {
    screenKeyboardInput.resetImeSelection();
  }, [searchKeyword]);

  const resetSearchKeyboardImeSelection = () => {
    screenKeyboardInput.resetImeSelection();
  };

  const pressSearchKeyboardKey = (key: string, index?: number, keyOptions: SearchKeyboardKeyOptions = {}) => {
    const focusKeyboard = keyOptions.focusKeyboard ?? true;
    applySearchKeyboardFocusPreference(focusKeyboard, index);
    setIsSearchKeyboardOpen(true);

    const { replacePrevious, textKey } = resolveSearchKeyboardPress(key);
    if (key === "清空" || key === "搜索") {
      applySearchKeyboardFallback(textKey, { replacePrevious });
      return;
    }

    screenKeyboardInput.pressScreenKeyboardKey(textKey, index, { focusKeyboard });
  };

  const openSearchKeyboard = () => {
    setIsSearchKeyboardOpen(true);
  };

  const closeSearchKeyboard = () => {
    resetSearchKeyboardImeSelection();
    setIsSearchKeyboardOpen(false);
    if (searchFocusArea === "input" || searchFocusArea === "keyboard") {
      setSearchFocusArea("commands");
      setFocusIndex(0);
    }
  };

  return {
    clearSearchKeyword,
    closeSearchKeyboard,
    commitSubmittedSearchKeyword,
    deleteSearchKeyword,
    hideTitleSuggestions,
    inputRef,
    isSearchKeyboardOpen,
    nextTitleSuggestionPage,
    openSearchKeyboard,
    pressSearchKeyboardKey,
    previousTitleSuggestionPage,
    resetSearchKeyboardImeSelection,
    searchInputMode,
    searchKeyword,
    selectTitleSuggestionByIndex,
    setIsSearchKeyboardOpen,
    setTitleSuggestionResult,
    titleSuggestionHasNextPage: titleSuggestionResult.hasNextPage,
    titleSuggestionHasPreviousPage: titleSuggestionResult.hasPreviousPage,
    titleSuggestionPage: titleSuggestionResult.page,
    titleSuggestionPageCount: titleSuggestionResult.pageCount,
    updateSearchKeyword,
    visibleTitleSuggestions
  };
}
