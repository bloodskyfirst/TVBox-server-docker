import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const homeStyles = readFileSync(resolve(rootDir, "src/tv/styles.css"), "utf8");
const libraryStyles = readFileSync(resolve(rootDir, "src/tv/library.css"), "utf8");
const searchStyles = readFileSync(resolve(rootDir, "src/tv/search.css"), "utf8");

function readCssBlock(styles: string, selector: string): string {
  const start = styles.indexOf(`${selector} {`);
  if (start < 0) {
    return "";
  }
  const end = styles.indexOf("\n}", start);
  return end < 0 ? styles.slice(start) : styles.slice(start, end);
}

function readMediaBlock(styles: string, query: string): string {
  const start = styles.indexOf(`@media ${query}`);
  if (start < 0) {
    return "";
  }

  const nextMediaStart = styles.indexOf("\n@media ", start + 1);
  return nextMediaStart < 0 ? styles.slice(start) : styles.slice(start, nextMediaStart);
}

function readLastMediaBlock(styles: string, query: string): string {
  const start = styles.lastIndexOf(`@media ${query}`);
  if (start < 0) {
    return "";
  }

  const nextMediaStart = styles.indexOf("\n@media ", start + 1);
  return nextMediaStart < 0 ? styles.slice(start) : styles.slice(start, nextMediaStart);
}

describe("TV styles", () => {
  it("scales fixed small text with the user font preference", () => {
    const allStyles = `${homeStyles}\n${libraryStyles}\n${searchStyles}`;

    expect(allStyles).not.toMatch(/font-size:\s*(?:10|11|12|13)px\s*;/);
    expect(allStyles).toContain("calc(12px * var(--tv-font-scale, 1))");
    expect(allStyles).toContain("calc(13px * var(--tv-font-scale, 1))");
  });

  it("uses equal-width compact navigation tiles on the home screen", () => {
    const navBlock = readCssBlock(homeStyles, ".home-primary-nav");
    const navTitleBlock = readCssBlock(homeStyles, ".home-primary-nav .tile-title");
    const searchTileBlock = readCssBlock(homeStyles, ".tile-search");
    const shellBlock = readCssBlock(homeStyles, ".home-content-shell");

    expect(navBlock).toContain("--home-nav-tile-width: max(");
    expect(navBlock).toContain("var(--tv-control-scale, 1)");
    expect(navBlock).toContain("var(--tv-font-control-scale, 1)");
    expect(navBlock).toContain("grid-template-columns: repeat(6, var(--home-nav-tile-width))");
    expect(navBlock).toContain("grid-auto-rows: var(--tv-nav-row-height, 54px)");
    expect(navBlock).toContain("gap: calc(8px * var(--tv-gap-scale, 1))");
    expect(navBlock).toContain("justify-content: start");
    expect(navTitleBlock).toContain("white-space: nowrap");
    expect(navTitleBlock).toContain("overflow-wrap: normal");
    expect(homeStyles).toContain(".home-primary-nav .tile:not(.tile-search) {\n  justify-items: center;\n  text-align: center;");
    expect(searchTileBlock).toContain("min-height: var(--tv-nav-row-height, 54px)");
    expect(shellBlock).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(homeStyles).toMatch(/@media\s*\(max-width:\s*1080px\)[\s\S]*?\.home-primary-nav\s*\{[^}]*repeat\(6, var\(--home-nav-tile-width\)\)/);
    expect(homeStyles).toMatch(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.home-primary-nav\s*\{[^}]*repeat\(6, var\(--home-nav-tile-width\)\)/);
    expect(navBlock).not.toContain("repeat(4");
    expect(homeStyles).not.toMatch(/@media\s*\(max-width:\s*1080px\)[\s\S]*?\.home-primary-nav\s*\{[^}]*grid-template-columns:\s*1fr;/);
  });

  it("keeps the home search tile chrome hidden around the rounded search field", () => {
    const searchTileBlock = readCssBlock(homeStyles, ".tile-search");

    expect(searchTileBlock).toContain("border-color: transparent");
    expect(searchTileBlock).toContain("background: transparent");
    expect(searchTileBlock).toContain("box-shadow: none");
  });

  it("lets button and spacing preferences resize both settings tab rows", () => {
    const tabsBlock = readCssBlock(libraryStyles, ".settings-tabs");
    const tabBlock = readCssBlock(libraryStyles, ".settings-tab");
    const secondaryTabsBlock = readCssBlock(libraryStyles, ".settings-secondary-tabs");
    const secondaryTabBlock = readCssBlock(libraryStyles, ".settings-secondary-tab");

    expect(tabsBlock).toContain("--settings-tab-width: max(");
    expect(tabsBlock).toContain("var(--tv-control-scale, 1)");
    expect(tabsBlock).toContain("padding: calc(5px * var(--tv-control-scale, 1))");
    expect(tabsBlock).toContain("gap: calc(5px * var(--tv-gap-scale, 1))");
    expect(tabsBlock).toContain("grid-auto-columns: var(--settings-tab-width)");
    expect(tabsBlock).toContain("grid-auto-flow: column");
    expect(tabsBlock).toContain("grid-template-rows: minmax(var(--tv-settings-tab-min-height, 42px), auto)");
    expect(tabsBlock).toContain("scrollbar-width: none");
    expect(libraryStyles).toContain(".settings-tabs::-webkit-scrollbar");
    expect(tabBlock).toContain("min-height: var(--tv-settings-tab-min-height, 42px)");
    expect(tabBlock).toContain("padding: 0 calc(10px * var(--tv-control-scale, 1))");
    expect(secondaryTabsBlock).toContain("padding: calc(4px * var(--tv-control-scale, 1))");
    expect(secondaryTabsBlock).toContain("gap: calc(4px * var(--tv-gap-scale, 1))");
    expect(secondaryTabBlock).toContain("min-height: var(--tv-settings-secondary-tab-min-height, 38px)");
    expect(secondaryTabBlock).toContain("var(--tv-control-scale, 1)");
  });

  it("applies button and spacing preferences to major interaction controls", () => {
    const uiPreferenceBlock = readCssBlock(libraryStyles, ".ui-preference-button");
    const sourceFilterButtonBlock = readCssBlock(libraryStyles, ".source-filter-button");
    const episodeButtonBlock = readCssBlock(libraryStyles, ".episode-button");
    const liveGroupButtonBlock = readCssBlock(libraryStyles, ".live-group-button");
    const searchKeyBlock = readCssBlock(searchStyles, ".search-key");
    const remoteButtonBlock = readCssBlock(
      homeStyles,
      ".remote-playback-grid button,\n.remote-auxiliary-grid button,\n.remote-dpad button,\n.remote-volume-grid button"
    );

    expect(uiPreferenceBlock).toContain("var(--tv-control-scale, 1)");
    expect(uiPreferenceBlock).toContain("var(--tv-gap-scale, 1)");
    expect(sourceFilterButtonBlock).toContain("var(--tv-control-scale, 1)");
    expect(episodeButtonBlock).toContain("var(--tv-control-scale, 1)");
    expect(liveGroupButtonBlock).toContain("var(--tv-control-scale, 1)");
    expect(searchKeyBlock).toContain("var(--tv-control-scale, 1)");
    expect(remoteButtonBlock).toContain("var(--tv-control-scale, 1)");
  });

  it("styles interface preferences like playback radio choices", () => {
    const buttonBlock = readCssBlock(libraryStyles, ".ui-preference-button");
    const selectedBlock = readCssBlock(libraryStyles, '.ui-preference-button[aria-checked="true"]');
    const markBlock = readCssBlock(libraryStyles, ".ui-preference-button-mark");
    const selectedMarkBlock = readCssBlock(libraryStyles, '.ui-preference-button[aria-checked="true"] .ui-preference-button-mark');

    expect(buttonBlock).toContain("display: flex");
    expect(buttonBlock).toContain("justify-content: center");
    expect(buttonBlock).toContain("gap: calc(7px * var(--tv-gap-scale, 1))");
    expect(selectedBlock).toContain("background: rgba(21, 52, 73, 0.72)");
    expect(selectedBlock).toContain("color: #f8fbff");
    expect(markBlock).toContain("border-radius: 50%");
    expect(selectedMarkBlock).toContain("background: #6bd8ff");
  });

  it("lets TV UI scale resize home shelf source and category tabs", () => {
    const stackBlock = readCssBlock(libraryStyles, ".home-shelf-stack");
    const tabBlock = readCssBlock(libraryStyles, ".home-shelf-tab,\n.home-source-tab,\n.home-source-category-tab");
    const wideBlock = readMediaBlock(libraryStyles, "(min-width: 2200px) and (min-height: 1200px)");

    expect(stackBlock).toContain("gap: var(--tv-home-shelf-stack-gap, 18px)");
    expect(tabBlock).toContain("min-width: var(--tv-home-shelf-tab-min-width, 104px)");
    expect(tabBlock).toContain("padding: var(--tv-home-shelf-tab-padding-block, 10px) var(--tv-home-shelf-tab-padding-inline, 14px)");
    expect(tabBlock).toContain("font-size: var(--tv-home-shelf-tab-font-size, 14px)");
    expect(libraryStyles).toContain(".home-source-tab,\n.home-source-category-tab {\n  min-width: var(--tv-home-source-tab-min-width, 96px);");
    expect(libraryStyles).toContain("font-size: var(--tv-home-source-tab-font-size, 13px)");
    expect(wideBlock).toContain("min-height: var(--tv-home-shelf-tab-min-height-wide, 58px)");
    expect(wideBlock).toContain("font-size: var(--tv-home-source-tab-font-size-wide, 16px)");
  });

  it("hides native scrollbars on home shelf rows while keeping a horizontal edge hint", () => {
    const stackBlock = readCssBlock(libraryStyles, ".home-source-stack");
    const tabsBlock = readCssBlock(libraryStyles, ".home-shelf-tabs,\n.home-source-tabs,\n.home-source-category-tabs");
    const hintBlock = readCssBlock(libraryStyles, ".home-source-stack::after");

    expect(stackBlock).toContain("position: relative");
    expect(tabsBlock).toContain("scrollbar-width: none");
    expect(libraryStyles).toContain(
      ".home-shelf-tabs::-webkit-scrollbar,\n.home-source-tabs::-webkit-scrollbar,\n.home-source-category-tabs::-webkit-scrollbar"
    );
    expect(hintBlock).toContain('content: ""');
    expect(hintBlock).toContain("pointer-events: none");
    expect(hintBlock).toContain("linear-gradient");
  });

  it("keeps the settings source dropdown tall enough for multiple options", () => {
    const sourceMenuBlock = readCssBlock(libraryStyles, ".source-combobox-menu");

    expect(sourceMenuBlock).toContain("max-height: min(420px, 52vh)");
    expect(sourceMenuBlock).toContain("overflow-y: auto");
  });

  it("keeps live preview placeholders and videos on the same grid row height", () => {
    const previewVideoBlock = readCssBlock(libraryStyles, ".live-preview-video");
    const highResLiveBlock = readLastMediaBlock(libraryStyles, "(min-width: 2200px) and (min-height: 1200px)");

    expect(previewVideoBlock).toMatch(/\n {2}height: min\(46vh, 480px\)/);
    expect(previewVideoBlock).toContain("object-fit: contain");
    expect(highResLiveBlock).toMatch(/\.live-preview-video\s*\{[^}]*\n {4}height: min\(52vh, 620px\)/);
  });

  it("fills the remaining live page height without fixed panel caps", () => {
    const liveShellBlock = readCssBlock(libraryStyles, '.tv-shell[data-view="live"]');
    const liveViewBlock = readCssBlock(libraryStyles, ".live-view");
    const liveLayoutBlock = readCssBlock(libraryStyles, ".live-layout");
    const groupPanelBlock = readCssBlock(libraryStyles, ".live-group-panel");
    const channelPanelBlock = readCssBlock(libraryStyles, ".live-channel-panel");
    const previewPanelBlock = readCssBlock(libraryStyles, ".live-preview-panel");
    const highResLiveBlock = readLastMediaBlock(libraryStyles, "(min-width: 2200px) and (min-height: 1200px)");

    expect(liveShellBlock).toContain("height: 100vh");
    expect(liveShellBlock).toContain("overflow: hidden");
    expect(liveViewBlock).toContain("flex: 1");
    expect(liveViewBlock).toContain("min-height: 0");
    expect(liveLayoutBlock).toContain("flex: 1");
    expect(liveLayoutBlock).toContain("min-height: 0");
    expect(liveLayoutBlock).toContain("align-items: stretch");
    expect(groupPanelBlock).not.toContain("720px");
    expect(channelPanelBlock).not.toContain("720px");
    expect(previewPanelBlock).not.toContain("720px");
    expect(highResLiveBlock).not.toContain("900px");
  });

  it("keeps source filters on one row when space allows and wraps them at large text sizes", () => {
    const toolbarBlock = readCssBlock(libraryStyles, ".source-settings-toolbar");
    const searchBlock = readCssBlock(libraryStyles, ".source-settings-search");
    const filterSelectBlock = readCssBlock(libraryStyles, ".source-filter-select");
    const filterGroupBlock = readCssBlock(libraryStyles, ".source-filter-group");
    const filterLabelBlock = readCssBlock(libraryStyles, ".source-filter-group-label");
    const responsive1080Block = readLastMediaBlock(libraryStyles, "(max-width: 1080px)");

    expect(toolbarBlock).toContain("display: flex");
    expect(toolbarBlock).toContain("flex-wrap: wrap");
    expect(toolbarBlock).toContain("align-items: end");
    expect(searchBlock).toContain("min-width: min(260px, 100%)");
    expect(searchBlock).toContain("flex: 1 1 260px");
    expect(filterSelectBlock).toContain("display: grid");
    expect(filterGroupBlock).toContain("padding: 0");
    expect(filterGroupBlock).toContain("border: 0");
    expect(filterGroupBlock).toContain("background: transparent");
    expect(filterGroupBlock).toContain("display: grid");
    expect(filterLabelBlock).toContain("min-height: 18px");
    expect(responsive1080Block).toContain("align-items: stretch");
    expect(responsive1080Block).toContain(".source-settings-search");
    expect(responsive1080Block).toContain("flex-basis: 100%");
  });

  it("keeps content-source filters and subscription rows readable without fading list edges", () => {
    const filterLabelBlock = readCssBlock(libraryStyles, ".source-settings-search > span,\n.source-filter-select > span,\n.source-filter-group-label");
    const filterControlBlock = readCssBlock(libraryStyles, ".source-settings-search input,\n.source-filter-select select,\n.source-group-field input");
    const filterButtonBlock = readCssBlock(libraryStyles, ".source-filter-button");
    const statsBlock = readCssBlock(libraryStyles, ".source-settings-stats span,\n.source-settings-tags em");
    const listBlock = readCssBlock(libraryStyles, ".source-settings-list");
    const headingBlock = readCssBlock(libraryStyles, ".source-subscription-heading");
    const headingTextBlock = readCssBlock(libraryStyles, ".source-subscription-heading span");
    const headingBadgeBlock = readCssBlock(libraryStyles, ".source-subscription-heading strong,\n.source-subscription-heading em");

    expect(filterLabelBlock).toContain("font-size: calc(14px * var(--tv-font-scale, 1))");
    expect(filterControlBlock).toContain("min-height: calc(46px * var(--tv-control-scale, 1))");
    expect(filterControlBlock).toContain("font-size: calc(16px * var(--tv-font-scale, 1))");
    expect(filterButtonBlock).toContain("min-height: calc(46px * var(--tv-control-scale, 1))");
    expect(filterButtonBlock).toContain("font-size: calc(16px * var(--tv-font-scale, 1))");
    expect(statsBlock).toContain("font-size: calc(14px * var(--tv-font-scale, 1))");
    expect(listBlock).not.toContain("mask-image");
    expect(listBlock).toContain("scrollbar-width: thin");
    expect(libraryStyles).not.toContain(".source-settings-list::-webkit-scrollbar");
    expect(headingBlock).toContain("min-height: max(calc(44px * var(--tv-control-scale, 1))");
    expect(headingTextBlock).toContain("font-size: calc(17px * var(--tv-font-scale, 1))");
    expect(headingBadgeBlock).toContain("font-size: calc(14px * var(--tv-font-scale, 1))");
  });

  it("uses CJK fonts in the TV shell so Chinese text renders on HDMI", () => {
    const rootBlock = readCssBlock(homeStyles, ":root");

    expect(rootBlock).toContain('"Noto Sans CJK SC"');
    expect(rootBlock).toContain('"Noto Sans SC"');
  });

  it("styles scrollbars globally for the TV interface", () => {
    expect(homeStyles).toContain("scrollbar-width: thin");
    expect(homeStyles).toContain("scrollbar-color:");
    expect(homeStyles).toContain("*::-webkit-scrollbar");
    expect(homeStyles).toContain("*::-webkit-scrollbar-thumb");
    expect(homeStyles).toContain("*::-webkit-scrollbar-track");
  });

  it("keeps player controls bottom-pinned with progress above a horizontal action scroller", () => {
    const overlayBlock = readCssBlock(libraryStyles, ".player-control-overlay");
    const progressLayerBlock = readCssBlock(libraryStyles, ".player-progress-layer");
    const rowBlock = readCssBlock(libraryStyles, ".player-control-row");
    const scrollerBlock = readCssBlock(libraryStyles, ".player-control-scroll");
    const controlsBlock = readCssBlock(libraryStyles, ".player-controls");
    const volumeDrawerBlock = readCssBlock(libraryStyles, ".player-volume-drawer");
    const volumePopoverBlock = readCssBlock(libraryStyles, ".player-volume-popover");
    const volumeStepBlock = readCssBlock(libraryStyles, ".player-volume-popover .player-volume-step");
    const sourcePopoverBlock = readCssBlock(libraryStyles, ".player-source-popover");

    expect(overlayBlock).toContain("background: rgba(9, 10, 16, 0.86)");
    expect(overlayBlock).toContain("bottom: 0");
    expect(progressLayerBlock).toContain("margin-bottom: 8px");
    expect(rowBlock).toContain("display: block");
    expect(rowBlock).toContain("align-items: center");
    expect(scrollerBlock).toContain("overflow-x: auto");
    expect(scrollerBlock).toContain("scrollbar-width: thin");
    expect(controlsBlock).toContain("flex-wrap: nowrap");
    expect(controlsBlock).toContain("width: max-content");
    expect(libraryStyles).toContain(".player-controls .ghost-button {\n  min-width: 64px;");
    expect(volumeDrawerBlock).toContain("width: 64px");
    expect(volumePopoverBlock).toContain("position: absolute");
    expect(volumePopoverBlock).toContain("bottom: calc(100% + 12px)");
    expect(volumePopoverBlock).toContain("z-index: 24");
    expect(volumePopoverBlock).toContain("border: 0");
    expect(volumePopoverBlock).toContain("background: transparent");
    expect(volumeStepBlock).toContain("width: 36px");
    expect(volumeStepBlock).toContain("min-width: 36px");
    expect(sourcePopoverBlock).toContain("position: absolute");
    expect(sourcePopoverBlock).toContain("bottom: calc(100% + 12px)");
    expect(sourcePopoverBlock).toContain("z-index: 22");
  });

  it("shows a visible focus ring on player episode selector options", () => {
    const selectorFocusBlock = readCssBlock(libraryStyles, ".player-episode-option:focus-visible");

    expect(selectorFocusBlock).toContain("box-shadow");
    expect(selectorFocusBlock).toContain("border-color");
  });

  it("styles detail lines as a separate focusable row above episodes", () => {
    const lineCardBlock = readCssBlock(libraryStyles, ".episode-line-card,\n.episode-list-card");
    const lineListBlock = readCssBlock(libraryStyles, ".episode-line-list");
    const lineButtonBlock = readCssBlock(libraryStyles, ".episode-line-button");

    expect(lineCardBlock).toContain("border:");
    expect(lineCardBlock).toContain("background:");
    expect(lineListBlock).toContain("display: flex");
    expect(lineListBlock).toContain("flex-wrap: wrap");
    expect(lineButtonBlock).toContain("min-height:");
    expect(libraryStyles).toContain('.episode-line-button[data-active="true"]');
    expect(libraryStyles).toContain('.episode-line-button[data-focused="true"]');
  });

  it("makes the player surface fullscreen black with controls pinned to the viewport bottom", () => {
    const playerBlock = readCssBlock(libraryStyles, ".player-view");
    const stageBlock = readCssBlock(libraryStyles, ".player-stage");
    const overlayBlock = readCssBlock(libraryStyles, ".player-control-overlay");

    expect(playerBlock).toContain("position: fixed");
    expect(playerBlock).toContain("inset: 0");
    expect(playerBlock).toContain("width: 100vw");
    expect(playerBlock).toContain("height: 100vh");
    expect(playerBlock).toContain("background: #000");
    expect(stageBlock).toContain("inset: 0");
    expect(stageBlock).toContain("background: #000");
    expect(overlayBlock).toContain("position: fixed");
    expect(overlayBlock).toContain("bottom: 0");
  });

  it("fills card posters while keeping detail previews uncropped", () => {
    const posterImageBlock = readCssBlock(libraryStyles, ".poster-frame img");
    const detailImageBlock = readCssBlock(libraryStyles, ".detail-poster img");

    expect(posterImageBlock).toContain("padding: 0");
    expect(posterImageBlock).toContain("object-fit: cover");
    expect(detailImageBlock).toContain("object-fit: contain");
  });

  it("keeps home and history poster cards on the same auto-fit desktop rhythm", () => {
    const recommendationGridBlock = readCssBlock(libraryStyles, ".recommendation-grid");
    const historyGridBlock = readCssBlock(libraryStyles, ".history-card-grid");
    const responsive1080Start = libraryStyles.indexOf("@media (max-width: 1080px)");
    const responsive760Start = libraryStyles.indexOf("@media (max-width: 760px)", responsive1080Start);
    const responsive1080Block = libraryStyles.slice(responsive1080Start, responsive760Start);

    expect(recommendationGridBlock).toContain("--media-grid-gap: var(--tv-media-grid-gap, 20px)");
    expect(recommendationGridBlock).toContain("--media-grid-min-card-width: var(--tv-media-grid-min-card-width, 260px)");
    expect(recommendationGridBlock).toContain("grid-template-columns: repeat(auto-fill");
    expect(historyGridBlock).toContain("--media-grid-gap: var(--tv-media-grid-gap, 20px)");
    expect(historyGridBlock).toContain("--media-grid-min-card-width: var(--tv-media-grid-min-card-width, 260px)");
    expect(historyGridBlock).toContain("grid-template-columns: repeat(auto-fill");
    expect(responsive1080Block).toContain(".recommendation-grid");
    expect(responsive1080Block).toContain(".history-card-grid");
    expect(responsive1080Block).toContain("--media-grid-min-card-width: var(--tv-media-grid-min-card-width-compact, 190px)");
    expect(responsive1080Block).not.toContain("grid-template-columns: repeat(5");
  });

  it("implements max column settings as caps instead of fixed column counts", () => {
    expect(libraryStyles).toContain("--media-grid-column-cap-width");
    expect(libraryStyles).toMatch(/data-max-columns="7"[\s\S]*calc\(\(100% - var\(--media-grid-gap\) \* 6\) \/ 7\)/);
    expect(libraryStyles).not.toContain('data-max-columns="7"] .media-grid,\n  .tv-shell[data-max-columns="7"] .recommendation-grid');
    expect(libraryStyles).not.toContain("grid-template-columns: repeat(7, minmax(0, 1fr))");
  });

  it("scales TV controls while letting poster grids auto-fill high-resolution HDMI", () => {
    const highResHomeBlock = readMediaBlock(homeStyles, "(min-width: 2200px) and (min-height: 1200px)");
    const highResLibraryBlock = readMediaBlock(libraryStyles, "(min-width: 2200px) and (min-height: 1200px)");
    const highResLiveBlock = readLastMediaBlock(libraryStyles, "(min-width: 2200px) and (min-height: 1200px)");

    expect(highResHomeBlock).toContain("grid-auto-rows: var(--tv-nav-row-height-wide, 80px)");
    expect(highResHomeBlock).toContain("font-size: calc(24px * var(--tv-font-scale, 1))");
    expect(highResLibraryBlock).toContain("min-width: calc(126px * var(--tv-control-scale, 1))");
    expect(highResLibraryBlock).toContain("--media-grid-gap: var(--tv-media-grid-gap-wide, 26px)");
    expect(highResLibraryBlock).toContain("--media-grid-min-card-width: var(--tv-media-grid-min-card-width-wide, 320px)");
    expect(highResLibraryBlock).not.toContain("width: min(100%, 1900px)");
    expect(highResLibraryBlock).toContain("min-height: calc(58px * var(--tv-control-scale, 1))");
    expect(highResLiveBlock).toContain("grid-template-columns: minmax(190px, 230px) minmax(310px, 390px) minmax(0, 1fr)");
    expect(highResLiveBlock).toContain("height: min(52vh, 620px)");
  });

  it("uses a compact pink player progress rail instead of a heavy gradient bar", () => {
    const progressBlock = readCssBlock(libraryStyles, ".player-progress");
    const trackBlock = readCssBlock(libraryStyles, ".player-progress-track");
    const fillBlock = readCssBlock(libraryStyles, ".player-progress-fill");

    expect(progressBlock).toContain("border: 0");
    expect(trackBlock).toContain("height: 4px");
    expect(fillBlock).toContain("background: #fb7299");
    expect(fillBlock).not.toContain("linear-gradient");
  });

  it("uses a player-local Bilibili-like error panel for playback failures", () => {
    const panelBlock = readCssBlock(libraryStyles, ".player-error-panel");
    const accentBlock = readCssBlock(libraryStyles, ".player-error-panel::before");
    const actionsBlock = readCssBlock(libraryStyles, ".player-error-actions");

    expect(panelBlock).toContain("position: absolute");
    expect(panelBlock).toContain("background: rgba(9, 10, 16, 0.9)");
    expect(panelBlock).toContain("border-radius: 8px");
    expect(accentBlock).toContain("background: #fb7299");
    expect(actionsBlock).toContain("display: flex");
  });
});
