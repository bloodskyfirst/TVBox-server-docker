import type { Source } from "../shared/media";
import { nextFocusIndex, type FocusKey, type FocusLayoutItem } from "./focus";

export type ViewMode = "home" | "library" | "search" | "history" | "settings" | "live" | "detail" | "player" | "queue";
export type DetailReturnView = "home" | "library" | "search";
export type DetailFocusArea = "actions" | "sources" | "lines" | "episodes";
export type HomeFocusArea = "tiles" | "recentSearches" | "shelfTabs" | "shelfSources" | "shelfCategories" | "recommendations";
export type LibraryFocusArea = "pager" | "categories" | "filters" | "media";
export type LiveFocusArea = "groups" | "channels" | "sources" | "programs";
export type QueueFocusArea = "title" | "keyboard" | "items";
export type SearchFocusArea = "input" | "commands" | "keyboard" | "candidates" | "history" | "sources" | "results";
export type SearchKeyboardInputMode = "chinese";
export type SettingsFocusArea =
  | "tabs"
  | "sourceSections"
  | "diagnosticSections"
  | "ui"
  | "sources"
  | "sourceTools"
  | "subscriptionType"
  | "subscription"
  | "homeShelves"
  | "playback"
  | "diagnostics"
  | "about";

export const DIAGNOSTICS_SETTINGS_ACTION_COUNT = 5;

const SEARCH_KEYBOARD_NUMBER_ROW = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
const SEARCH_KEYBOARD_LETTER_ROWS = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
  ["Z", "X", "C", "V", "B", "N", "M"]
];
const SEARCH_KEYBOARD_ACTION_ROW = ["空格", "退格", "回车", "清空", "搜索"];

const SEARCH_KEYBOARD_KEY_SPANS: Record<string, number> = {
  空格: 2,
  退格: 2,
  回车: 2,
  清空: 2,
  搜索: 2
};

export function getSearchKeyboardRows(_inputMode: SearchKeyboardInputMode = "chinese"): string[][] {
  return [SEARCH_KEYBOARD_NUMBER_ROW, ...SEARCH_KEYBOARD_LETTER_ROWS, SEARCH_KEYBOARD_ACTION_ROW];
}

export function getSearchKeyboardKeys(inputMode: SearchKeyboardInputMode = "chinese"): string[] {
  return getSearchKeyboardRows(inputMode).flat();
}

export function getSearchKeyboardKeyColumnSpan(key: string): number {
  return SEARCH_KEYBOARD_KEY_SPANS[key] ?? 1;
}

export function getSearchKeyboardRowColumnCount(row: string[]): number {
  return row.reduce((count, key) => count + getSearchKeyboardKeyColumnSpan(key), 0);
}

export function getSearchKeyboardFocusLayout(inputMode: SearchKeyboardInputMode = "chinese"): FocusLayoutItem[] {
  const rows = getSearchKeyboardRows(inputMode);
  const keys = rows.flat();

  return rows.flatMap((row, rowIndex) => {
    let column = 0;

    return row.map((key) => {
      const index = keys.indexOf(key);
      const columnSpan = getSearchKeyboardKeyColumnSpan(key);
      const item = { index, row: rowIndex, column, columnSpan };
      column += columnSpan;
      return item;
    });
  });
}

export const SEARCH_KEYBOARD_ROWS = getSearchKeyboardRows("chinese");
export const SEARCH_KEYBOARD_KEYS = getSearchKeyboardKeys("chinese");

interface HomeFocusableCountInput {
  homeCategoryCount: number;
  homeFocusArea: HomeFocusArea;
  homeMediaItemCount: number;
  homeRecentSearchCount: number;
  homeSourceCount: number;
  homeShelfCount: number;
  homeTileCount: number;
}

export function isFocusKey(key: string): key is FocusKey {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function estimateShellContentWidth(viewportWidth: number): number {
  if (viewportWidth >= 2200) {
    return Math.max(0, viewportWidth - 84);
  }

  if (viewportWidth <= 760) {
    return Math.max(0, viewportWidth - 44);
  }

  return Math.max(0, viewportWidth - clamp(viewportWidth * 0.04, 28, 56));
}

function estimateAutoGridColumnCount(width: number, minCardWidth: number, gap: number): number {
  if (width <= 0 || minCardWidth <= 0) {
    return 1;
  }

  return Math.max(1, Math.floor((width + gap) / (minCardWidth + gap)));
}

export function parseRenderedGridColumnCount(gridTemplateColumns: string): number {
  const value = gridTemplateColumns.trim();
  if (!value || value === "none") {
    return 0;
  }

  return value.split(/\s+/).filter(Boolean).length;
}

export function getRenderedGridColumnCount(element: Element | null, fallback = getColumnCount()): number {
  if (!element || typeof window === "undefined") {
    return fallback;
  }

  const columnCount = parseRenderedGridColumnCount(window.getComputedStyle(element).gridTemplateColumns);
  return columnCount > 0 ? columnCount : fallback;
}

export function getColumnCount(viewportWidth?: number): number {
  const width = typeof viewportWidth === "number" ? viewportWidth : typeof window !== "undefined" ? window.innerWidth : 1920;

  if (width <= 760) {
    return 2;
  }

  const gridWidth = estimateShellContentWidth(width);
  if (width >= 2200) {
    return estimateAutoGridColumnCount(gridWidth, 320, 26);
  }

  if (width <= 1080) {
    return estimateAutoGridColumnCount(gridWidth, 190, 16);
  }

  return estimateAutoGridColumnCount(gridWidth, 260, 20);
}

export function getSearchKeyboardColumnCount(inputMode: SearchKeyboardInputMode = "chinese", _viewportWidth?: number): number {
  return Math.max(...getSearchKeyboardRows(inputMode).map(getSearchKeyboardRowColumnCount));
}

export function nextSearchKeyboardFocusIndex(current: number, key: FocusKey, inputMode: SearchKeyboardInputMode = "chinese"): number {
  const keys = getSearchKeyboardKeys(inputMode);

  return nextFocusIndex({
    current,
    key,
    layout: getSearchKeyboardFocusLayout(inputMode),
    columns: getSearchKeyboardColumnCount(inputMode),
    total: keys.length
  });
}

export function getSearchResultColumnCount(viewportWidth?: number): number {
  const width = typeof viewportWidth === "number" ? viewportWidth : typeof window !== "undefined" ? window.innerWidth : 1920;

  if (width <= 760) {
    return 2;
  }

  if (width >= 2200) {
    return estimateAutoGridColumnCount(estimateShellContentWidth(width) - 32, 320, 26);
  }

  const panelInlinePadding = width <= 1080 ? 24 : 24;
  const gridWidth = Math.max(0, estimateShellContentWidth(width) - panelInlinePadding);
  if (width <= 1080) {
    return estimateAutoGridColumnCount(gridWidth, 190, 16);
  }

  if (width <= 1280) {
    return estimateAutoGridColumnCount(gridWidth, 220, 18);
  }

  return estimateAutoGridColumnCount(gridWidth, 260, 20);
}

export function homeFocusableCount(input: HomeFocusableCountInput): number {
  if (input.homeFocusArea === "recommendations") {
    return Math.max(0, input.homeMediaItemCount);
  }

  if (input.homeFocusArea === "shelfTabs") {
    return Math.max(0, input.homeShelfCount);
  }

  if (input.homeFocusArea === "recentSearches") {
    return Math.max(0, input.homeRecentSearchCount);
  }

  if (input.homeFocusArea === "shelfSources") {
    return Math.max(0, input.homeSourceCount);
  }

  if (input.homeFocusArea === "shelfCategories") {
    return Math.max(0, input.homeCategoryCount);
  }

  return Math.max(0, input.homeTileCount);
}

export function createHomeFocusLayout(total: number, columns: number): FocusLayoutItem[] | undefined {
  if (total !== 4 || columns !== 3) {
    return undefined;
  }

  return [
    { index: 0, row: 0, column: 0, columnSpan: 2 },
    { index: 1, row: 0, column: 2 },
    { index: 2, row: 1, column: 0 },
    { index: 3, row: 1, column: 1 }
  ];
}

export function firstEnabledSource(sources: Source[]): Source | undefined {
  return sources.find((source) => source.enabled) ?? sources[0];
}
