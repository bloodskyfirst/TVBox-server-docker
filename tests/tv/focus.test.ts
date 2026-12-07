import { afterEach, describe, expect, it, vi } from "vitest";
import { nextFocusIndex } from "../../src/tv/focus";
import * as navigation from "../../src/tv/navigation";
import { TV_UI_SETTINGS_ACTION_COUNT, TV_UI_SETTINGS_FOCUS_LAYOUT } from "../../src/tv/tvUiSettings";

type HomeFocusableCount = (input: {
  homeCategoryCount: number;
  homeFocusArea: "recommendations" | "recentSearches" | "shelfCategories" | "shelfSources" | "shelfTabs" | "tiles";
  homeMediaItemCount: number;
  homeRecentSearchCount: number;
  homeSourceCount: number;
  homeShelfCount: number;
  homeTileCount: number;
}) => number;

const originalMatchMedia = window.matchMedia;
const originalInnerWidth = window.innerWidth;

function mockViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width
  });

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      const maxWidth = /max-width:\s*(\d+)px/.exec(query)?.[1];
      const matches = maxWidth ? width <= Number(maxWidth) : false;
      return {
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn()
      };
    })
  });
}

afterEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth
  });

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia
  });
});

describe("nextFocusIndex", () => {
  it("moves horizontally and clamps at row edges", () => {
    expect(nextFocusIndex({ current: 1, total: 6, columns: 3, key: "ArrowLeft" })).toBe(0);
    expect(nextFocusIndex({ current: 0, total: 6, columns: 3, key: "ArrowLeft" })).toBe(0);
    expect(nextFocusIndex({ current: 1, total: 6, columns: 3, key: "ArrowRight" })).toBe(2);
    expect(nextFocusIndex({ current: 2, total: 6, columns: 3, key: "ArrowRight" })).toBe(2);
  });

  it("moves vertically and clamps to available items", () => {
    expect(nextFocusIndex({ current: 0, total: 5, columns: 3, key: "ArrowDown" })).toBe(3);
    expect(nextFocusIndex({ current: 1, total: 5, columns: 3, key: "ArrowDown" })).toBe(4);
    expect(nextFocusIndex({ current: 2, total: 5, columns: 3, key: "ArrowDown" })).toBe(4);
    expect(nextFocusIndex({ current: 4, total: 5, columns: 3, key: "ArrowUp" })).toBe(1);
    expect(nextFocusIndex({ current: 1, total: 5, columns: 3, key: "ArrowUp" })).toBe(1);
  });

  it("handles empty totals and invalid columns conservatively", () => {
    expect(nextFocusIndex({ current: 2, total: 0, columns: 3, key: "ArrowRight" })).toBe(0);
    expect(nextFocusIndex({ current: 2, total: 5, columns: 0, key: "ArrowDown" })).toBe(0);
  });

  it("follows the visual home layout when a tile spans columns", () => {
    const layout = [
      { index: 0, row: 0, column: 0, columnSpan: 2 },
      { index: 1, row: 0, column: 2 },
      { index: 2, row: 1, column: 0 },
      { index: 3, row: 1, column: 1 },
      { index: 4, row: 1, column: 2 }
    ];

    expect(nextFocusIndex({ current: 1, total: 5, columns: 3, key: "ArrowRight", layout })).toBe(1);
    expect(nextFocusIndex({ current: 1, total: 5, columns: 3, key: "ArrowDown", layout })).toBe(4);
    expect(nextFocusIndex({ current: 4, total: 5, columns: 3, key: "ArrowUp", layout })).toBe(1);
  });

  it("follows the visual TV UI settings groups instead of treating them as one flat grid", () => {
    expect(
      nextFocusIndex({
        columns: 4,
        current: 1,
        key: "ArrowDown",
        layout: TV_UI_SETTINGS_FOCUS_LAYOUT,
        total: TV_UI_SETTINGS_ACTION_COUNT
      })
    ).toBe(5);
    expect(
      nextFocusIndex({
        columns: 4,
        current: 14,
        key: "ArrowDown",
        layout: TV_UI_SETTINGS_FOCUS_LAYOUT,
        total: TV_UI_SETTINGS_ACTION_COUNT
      })
    ).toBe(16);
    expect(
      nextFocusIndex({
        columns: 4,
        current: 15,
        key: "ArrowDown",
        layout: TV_UI_SETTINGS_FOCUS_LAYOUT,
        total: TV_UI_SETTINGS_ACTION_COUNT
      })
    ).toBe(17);
    expect(
      nextFocusIndex({
        columns: 4,
        current: 16,
        key: "ArrowDown",
        layout: TV_UI_SETTINGS_FOCUS_LAYOUT,
        total: TV_UI_SETTINGS_ACTION_COUNT
      })
    ).toBe(18);
  });

  it("counts shelf tabs separately from home tiles", () => {
    const homeFocusableCount = (navigation as { homeFocusableCount?: HomeFocusableCount }).homeFocusableCount;

    expect(
      homeFocusableCount?.({
        homeCategoryCount: 2,
        homeFocusArea: "shelfTabs",
        homeMediaItemCount: 9,
        homeRecentSearchCount: 3,
        homeSourceCount: 3,
        homeShelfCount: 5,
        homeTileCount: 4
      }) ?? -1
    ).toBe(5);
    expect(
      homeFocusableCount?.({
        homeCategoryCount: 2,
        homeFocusArea: "recentSearches",
        homeMediaItemCount: 9,
        homeRecentSearchCount: 3,
        homeSourceCount: 3,
        homeShelfCount: 5,
        homeTileCount: 4
      }) ?? -1
    ).toBe(3);
  });

  it("matches poster navigation columns to the auto-fit grid breakpoints", () => {
    mockViewportWidth(2560);
    expect(navigation.getColumnCount()).toBe(7);

    mockViewportWidth(1920);
    expect(navigation.getColumnCount()).toBe(6);

    mockViewportWidth(1440);
    expect(navigation.getColumnCount()).toBe(5);

    mockViewportWidth(1200);
    expect(navigation.getColumnCount()).toBe(4);

    mockViewportWidth(1080);
    expect(navigation.getColumnCount()).toBe(5);

    mockViewportWidth(1000);
    expect(navigation.getColumnCount()).toBe(4);

    mockViewportWidth(760);
    expect(navigation.getColumnCount()).toBe(2);
  });

  it("parses rendered CSS grid columns for keyboard navigation", () => {
    expect(navigation.parseRenderedGridColumnCount("296px 296px 296px 296px 296px 296px")).toBe(6);
    expect(navigation.parseRenderedGridColumnCount("190px 190px 190px 190px")).toBe(4);
    expect(navigation.parseRenderedGridColumnCount("none")).toBe(0);
    expect(navigation.parseRenderedGridColumnCount("")).toBe(0);
  });

  it("prefers rendered grid columns over viewport estimates", () => {
    const grid = document.createElement("div");
    grid.style.display = "grid";
    grid.style.gridTemplateColumns = "1fr 1fr 1fr 1fr";
    document.body.append(grid);

    try {
      expect(navigation.getRenderedGridColumnCount(grid, 6)).toBe(4);
      expect(navigation.getRenderedGridColumnCount(null, 6)).toBe(6);
    } finally {
      grid.remove();
    }
  });
});
