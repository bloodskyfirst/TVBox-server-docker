import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getSearchKeyboardColumnCount, getSearchResultColumnCount } from "../../src/tv/navigation";

const projectRoot = resolve(__dirname, "../..");

function readProjectFile(path: string): string {
  return readFileSync(resolve(projectRoot, path), "utf8");
}

function readMediaBlock(styles: string, query: string): string {
  const start = styles.indexOf(`@media ${query}`);
  if (start < 0) {
    return "";
  }

  const nextMediaStart = styles.indexOf("\n@media ", start + 1);
  return nextMediaStart < 0 ? styles.slice(start) : styles.slice(start, nextMediaStart);
}

function readRuleBlock(styles: string, selector: string): string {
  const start = styles.indexOf(selector);
  if (start < 0) {
    return "";
  }

  const end = styles.indexOf("}", start);
  return end < 0 ? styles.slice(start) : styles.slice(start, end + 1);
}

describe("search layout CSS", () => {
  it("keeps the search page grid rules in search.css only", () => {
    const sharedStyles = readProjectFile("src/tv/styles.css");
    const searchStyles = readProjectFile("src/tv/search.css");

    expect(sharedStyles).not.toMatch(/\.search-console\s*\{/);
    expect(sharedStyles).not.toMatch(/\.search-box\s*\{/);
    expect(searchStyles).toMatch(/\.search-console\[data-result-mode="false"\]\s*\{[^}]*grid-template-areas:\s*"control suggestions"/s);
    expect(searchStyles).toMatch(
      /\.search-console\[data-result-mode="false"\]\s*\{[^}]*grid-template-columns:\s*minmax\(320px,\s*1fr\) minmax\(220px,\s*280px\)/s
    );
    expect(searchStyles).toMatch(/\.search-console\[data-result-mode="true"\]\s*\{[^}]*grid-template-areas:\s*"summary"\s*"sources"\s*"results"/s);
    expect(searchStyles).toMatch(/\.search-result-summary\s*\{[^}]*grid-area:\s*summary/s);
    expect(searchStyles).toMatch(/\.search-source-panel\s*\{[^}]*grid-area:\s*sources/s);
    expect(searchStyles).toMatch(/\.search-results-panel\s*\{[^}]*grid-area:\s*results/s);
    expect(searchStyles).toMatch(/\.search-suggestion-panel\s*\{[^}]*grid-area:\s*suggestions/s);
    expect(searchStyles).toMatch(/\.search-source-panel\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/s);
    expect(searchStyles).toMatch(/\.search-source-list\s*\{[^}]*grid-auto-flow:\s*column/s);
    expect(searchStyles).toMatch(/\.search-source-list\s*\{[^}]*overflow-x:\s*auto/s);
    expect(searchStyles).toMatch(/\.search-suggestion-list\s*\{[^}]*grid-template-columns:\s*1fr/s);
    expect(searchStyles).toMatch(/\.search-suggestion-list\s*\{[^}]*overflow-y:\s*auto/s);
    expect(searchStyles).toMatch(/\.search-history-list\s*\{[^}]*min-height:\s*0/s);
    expect(searchStyles).toMatch(/\.search-history-list\s*\{[^}]*max-height:\s*none/s);
    expect(searchStyles).toMatch(/\.search-history-list\s*\{[^}]*align-content:\s*start/s);
    expect(searchStyles).toMatch(/\.search-history-list\s*\{[^}]*grid-auto-rows:\s*min-content/s);
    expect(searchStyles).toMatch(/\.search-remote-promo\s*\{[^}]*min-height:\s*0/s);
    expect(searchStyles).toMatch(/\.search-remote-qr-frame\s*\{[^}]*aspect-ratio:\s*1/s);
    expect(searchStyles).toMatch(/\.tv-shell\[data-view="search"\]\s*\{[^}]*height:\s*100dvh/s);
    expect(searchStyles).toMatch(/\.tv-shell\[data-view="search"\]\s*\{[^}]*overflow:\s*hidden/s);
    expect(searchStyles).toMatch(/\.search-view\s*\{[^}]*flex:\s*1 1 0/s);
    expect(searchStyles).toMatch(/\.search-view\s*\{[^}]*min-height:\s*0/s);
    expect(searchStyles).toMatch(/\.search-control-panel\s*\{[^}]*height:\s*100%/s);
    expect(searchStyles).toMatch(/\.search-suggestion-panel\s*\{[^}]*height:\s*100%/s);
    expect(searchStyles).toMatch(/\.search-suggestion-panel\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\) auto/s);
    expect(searchStyles).not.toMatch(/\.search-view\[data-keyboard-open="true"\] \.search-suggestion-panel\s*\{/s);
    expect(searchStyles).toMatch(/\.search-history-chip\s*\{[^}]*min-height:\s*max\(calc\(32px \* var\(--tv-control-scale, 1\)\)/s);
    expect(searchStyles).not.toMatch(/\.search-source-list\s*\{[^}]*max-height/s);
    expect(searchStyles).toMatch(/\.search-keyboard-row\s*\{[^}]*grid-template-columns:\s*repeat\(var\(--search-keyboard-row-columns,\s*10\),/s);
    expect(searchStyles).toMatch(/\.search-keyboard-input-hint\s*\{/);
    expect(searchStyles).toMatch(/\.pinyin-search-input-provider\s*\{[^}]*display:\s*contents/s);
    expect(searchStyles).not.toMatch(/@media\s*\(max-width:\s*1080px\)[\s\S]*?\.search-keyboard-row\s*\{[^}]*repeat\(8,/);
    expect(searchStyles).toMatch(
      /@media\s*\(max-width:\s*1080px\)[\s\S]*?\.search-console\[data-result-mode="false"\]\s*\{[^}]*grid-template-areas:\s*"control"\s*"suggestions"/
    );
    expect(searchStyles).toMatch(/\.search-result-grid\s*\{[^}]*--media-grid-min-card-width:\s*var\(--tv-media-grid-min-card-width,\s*260px\)/s);
    expect(searchStyles).toMatch(/\.search-result-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,/s);
    expect(searchStyles).toMatch(/\.search-result-group-list\s*\{[^}]*overflow-y:\s*auto/s);
    expect(searchStyles).toMatch(/\.search-result-group-viewport\s*\{[^}]*position:\s*relative/s);
    expect(searchStyles).toMatch(/\.search-result-group\s*\{[^}]*position:\s*absolute/s);
    expect(readRuleBlock(searchStyles, ".search-result-grid")).not.toMatch(/max-height|overflow(?:-y)?\s*:/);
    expect(searchStyles).toMatch(
      /@media\s*\(max-width:\s*1280px\)[\s\S]*?\.search-result-grid\s*\{[^}]*--media-grid-min-card-width:\s*var\(--tv-media-grid-min-card-width-mid,\s*220px\)/
    );
    expect(searchStyles).toMatch(
      /@media\s*\(max-width:\s*1280px\)\s*\{\s*\.search-result-grid\s*\{[^}]*grid-auto-rows:\s*var\(--tv-search-result-row-height-mid,\s*286px\)/
    );
    expect(searchStyles).toMatch(
      /@media\s*\(max-width:\s*1080px\)[\s\S]*?\.search-result-grid\s*\{[^}]*--media-grid-min-card-width:\s*var\(--tv-media-grid-min-card-width-compact,\s*190px\)/
    );
    expect(searchStyles).toMatch(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.search-result-grid\s*\{[^}]*repeat\(2,/);
  });

  it("keeps the TV keyboard and title candidates compact enough for search results", () => {
    const searchStyles = readProjectFile("src/tv/search.css");

    expect(searchStyles).toMatch(/\.search-view\[data-keyboard-open="true"\]\s*\{[^}]*padding-bottom:\s*0/s);
    expect(searchStyles).toMatch(/\.search-keyboard-drawer\s*\{[^}]*padding:\s*calc\(6px \* var\(--tv-control-scale, 1\)\)/s);
    expect(searchStyles).toMatch(/\.search-key\s*\{[^}]*min-height:\s*max\(calc\(30px \* var\(--tv-control-scale, 1\)\)/s);
    expect(searchStyles).toMatch(/\.search-key\s*\{[^}]*font-size:\s*calc\(13px \* var\(--tv-font-scale, 1\)\)/s);
    expect(searchStyles).toMatch(/\.search-key\s*\{[^}]*grid-column:\s*span var\(--search-key-column-span,\s*1\)/s);
    expect(searchStyles).toMatch(/\.search-title-suggestion-list\s*\{[^}]*max-height:\s*min\(172px, 30vh\)/s);
    expect(searchStyles).toMatch(/\.search-title-suggestion\s*\{[^}]*min-height:\s*max\(calc\(30px \* var\(--tv-control-scale, 1\)\)/s);
    expect(searchStyles).toMatch(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.search-keyboard-row\s*\{[^}]*repeat\(var\(--search-keyboard-row-columns,\s*10\),/);
    expect(searchStyles).toMatch(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.search-view\[data-keyboard-open="true"\]\s*\{[^}]*padding-bottom:\s*0/s);
  });

  it("scales search controls for 1440p HDMI without reverting to the old nine-key grid", () => {
    const searchStyles = readProjectFile("src/tv/search.css");
    const highResBlock = readMediaBlock(searchStyles, "(min-width: 2200px) and (min-height: 1200px)");

    expect(highResBlock).toContain('.search-console[data-result-mode="false"]');
    expect(highResBlock).toContain("grid-template-columns: minmax(540px, 1fr) minmax(260px, 360px)");
    expect(highResBlock).not.toContain("min-height: min(900px");
    expect(highResBlock).not.toContain("height: min(900px");
    expect(highResBlock).toContain(".search-key");
    expect(highResBlock).toContain("min-height: max(calc(68px * var(--tv-control-scale, 1))");
    expect(highResBlock).toContain("font-size: calc(21px * var(--tv-font-scale, 1))");
    expect(highResBlock).toContain("grid-auto-rows: var(--tv-search-result-row-height-wide, 382px)");
    expect(highResBlock).toContain("--media-grid-min-card-width: var(--tv-media-grid-min-card-width-wide, 320px)");
    expect(highResBlock).not.toContain("width: min(100%, 1900px)");
    expect(highResBlock).not.toContain("grid-template-columns: repeat(8");
  });

  it("matches search keyboard and result navigation columns to CSS breakpoints", () => {
    expect(getSearchKeyboardColumnCount("chinese", 1920)).toBe(10);
    expect(getSearchResultColumnCount(2560)).toBe(7);
    expect(getSearchResultColumnCount(1920)).toBe(6);
    expect(getSearchResultColumnCount(1440)).toBe(4);
    expect(getSearchResultColumnCount(1280)).toBe(5);
    expect(getSearchKeyboardColumnCount("chinese", 1200)).toBe(10);
    expect(getSearchResultColumnCount(1200)).toBe(4);
    expect(getSearchKeyboardColumnCount("chinese", 1000)).toBe(10);
    expect(getSearchResultColumnCount(1000)).toBe(4);
    expect(getSearchKeyboardColumnCount("chinese", 700)).toBe(10);
    expect(getSearchResultColumnCount(700)).toBe(2);
  });
});
