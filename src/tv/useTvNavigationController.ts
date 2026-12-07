import { useEffect, useLayoutEffect, type MutableRefObject, type SetStateAction } from "react";
import type { Episode, LiveChannel, LiveGroup, LiveProgram, MediaCategory, MediaDetail, MediaItem, SearchHistoryItem, WatchHistoryItem } from "../shared/media";
import type { SubscriptionKind } from "../shared/settings";
import type { FocusLayoutItem } from "./focus";
import type { EpisodeLine, EpisodeLineEntry } from "./episodeLines";
import { nextFocusIndex } from "./focus";
import type { HomeTile } from "./homeTiles";
import type { LiveChannelSource } from "./liveChannelLines";
import type { HomeShelfContent } from "./useMediaCatalog";
import {
  DIAGNOSTICS_SETTINGS_SECTION_LABELS,
  SOURCE_SETTINGS_SECTION_LABELS,
  type DiagnosticsSettingsSection,
  type SettingsTab,
  type SourceSettingsSection
} from "./SettingsView";
import type { DetailSourceMatch } from "./sourceSwitching";
import { PLAYBACK_SETTINGS_FOCUS_COLUMNS } from "./playbackSettingsActions";
import { TV_UI_SETTINGS_FOCUS_COLUMNS, TV_UI_SETTINGS_FOCUS_LAYOUT } from "./tvUiSettings";
import {
  type DetailFocusArea,
  type DetailReturnView,
  DIAGNOSTICS_SETTINGS_ACTION_COUNT,
  type HomeFocusArea,
  getRenderedGridColumnCount,
  isFocusKey,
  type LibraryFocusArea,
  type LiveFocusArea,
  nextSearchKeyboardFocusIndex,
  type QueueFocusArea,
  type SearchFocusArea,
  type SearchKeyboardInputMode,
  type SettingsFocusArea,
  type ViewMode
} from "./navigation";

interface UseTvNavigationControllerInput {
  activeColumns: number;
  aboutSettingsActionCount: number;
  categories: MediaCategory[];
  categoryFocusIndex: number;
  categoryRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  columns: number;
  detailActionFocusIndex: number;
  detailActionCount: number;
  detailActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  detailEpisodeEntries: EpisodeLineEntry[];
  detailEpisodeLines: EpisodeLine[];
  detailFocusArea: DetailFocusArea;
  detailLineRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  detailSourceMatches: DetailSourceMatch[];
  detail: MediaDetail | null;
  focusIndex: number;
  focusLayout?: FocusLayoutItem[];
  focusableCount: number;
  homeMediaItems: MediaItem[];
  homeFocusArea: HomeFocusArea;
  homeRecentSearches: SearchHistoryItem[];
  homeRecentSearchRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  homeTiles: HomeTile[];
  homeShelves: HomeShelfContent[];
  homeSourceCount: number;
  homeSourceTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  homeCategoryCount: number;
  homeCategoryTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  hasSearchKeyword: boolean;
  selectedHomeShelfIndex: number;
  selectedHomeSourceIndex: number;
  selectedHomeCategoryIndex: number;
  homeShelfTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  homeShelfActionCount: number;
  historyItems: WatchHistoryItem[];
  isHistorySelectionMode: boolean;
  isPlaylistNameEditing: boolean;
  isSearchResultMode: boolean;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  libraryFocusArea: LibraryFocusArea;
  libraryFilterCount: number;
  libraryFilterFocusIndex: number;
  libraryFilterRefs: MutableRefObject<Array<HTMLSelectElement | null>>;
  liveChannelRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  liveChannels: LiveChannel[];
  liveFocusArea: LiveFocusArea;
  liveGroupFocusIndex: number;
  liveGroupRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  liveGroups: LiveGroup[];
  liveProgramFocusIndex: number;
  liveProgramRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  livePrograms: LiveProgram[];
  liveSourceFocusIndex: number;
  liveSourceRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  liveSources: LiveChannelSource[];
  mediaItems: MediaItem[];
  pagerFocusIndex: number;
  pagerRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  queueFocusArea: QueueFocusArea;
  queueItemCount: number;
  queueKeyboardKeyCount: number;
  queueKeyboardRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  queueTitleInputRef: MutableRefObject<HTMLInputElement | null>;
  queueTitleTriggerRef: MutableRefObject<HTMLButtonElement | null>;
  searchFocusArea: SearchFocusArea;
  searchCommandCount: number;
  searchCommandRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchCandidateCount: number;
  searchCandidateRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchCandidateHasNextPage: boolean;
  searchCandidateHasPreviousPage: boolean;
  searchHistory: SearchHistoryItem[];
  searchHistoryRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchInputRef: MutableRefObject<HTMLInputElement | null>;
  searchKeyboardInputMode: SearchKeyboardInputMode;
  searchKeyboardKeyCount: number;
  searchKeyboardRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchResults: MediaItem[];
  searchSourceCount: number;
  searchSourceFilterCount: number;
  searchSourceRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  searchSuggestionCount: number;
  diagnosticsSettingsSection: DiagnosticsSettingsSection;
  selectedLiveGroupId: string;
  sourceSettingsSection: SourceSettingsSection;
  sourceSettingsActionRefs: MutableRefObject<Array<HTMLElement | null>>;
  sourceSettingsFocusLayout: FocusLayoutItem[];
  settingsActionFocusIndex: number;
  settingsActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  settingsFocusArea: SettingsFocusArea;
  settingsSectionTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  settingsTab: SettingsTab;
  settingsTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  playbackSettingsFocusLayout: FocusLayoutItem[];
  playbackSettingsActionCount: number;
  uiSettingsActionCount: number;
  sourceMatchRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  subscriptionActionCount: number;
  subscriptionActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  subscriptionTypeFocusIndex: number;
  subscriptionTypeRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  subscriptionKinds: SubscriptionKind[];
  tileRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  view: ViewMode;
  closeDetail(): void;
  closeLibraryFolder(): boolean;
  closePlaylistKeyboard(): void;
  closePlayer(): void;
  closeSearch(): void;
  nextLibraryPage(): void;
  openDetail(item: MediaItem, returnView: DetailReturnView, returnFocusIndex?: number): void;
  playEpisode(episode: Episode): void;
  playEpisodeByNumber(episodeNumber: number): boolean;
  playLive(channel: LiveChannel, index: number): void | Promise<void>;
  playLiveSource(source: LiveChannelSource): void | Promise<void>;
  pressSearchKeyboardKey(keyIndex: number): void;
  pressPlaylistKeyboardKey(keyIndex: number): void;
  previousLibraryPage(): void;
  resumeHistoryItem(item: WatchHistoryItem): void | Promise<void>;
  returnSearchInput(): void;
  saveSubscription(): void;
  selectUiSettingsAction(index: number): void;
  selectSearchCommand(index: number): void;
  selectSearchCandidate(index: number): void;
  selectSearchSource(index: number): void;
  selectSearchSuggestion(index: number): void;
  nextSearchCandidatePage(): void;
  previousSearchCandidatePage(): void;
  selectSearchHistory(item: SearchHistoryItem, index: number): void;
  selectHomeRecentSearch(item: SearchHistoryItem, index: number): void;
  selectPlaybackSettingsAction(index: number): void;
  selectDiagnosticsSettingsSection(section: DiagnosticsSettingsSection): void;
  selectHomeCategory(index: number): void;
  selectHomeShelfAction(index: number): void;
  selectHomeSource(index: number): void;
  selectLiveChannel(channel: LiveChannel, index: number): void;
  selectLiveGroup(group: LiveGroup, index: number): void;
  selectLiveProgram(program: LiveProgram, index: number): void;
  selectLiveSource(source: LiveChannelSource, index: number): void;
  selectSettingsTab(tab: SettingsTab): void;
  selectSourceSettingsSection(section: SourceSettingsSection): void;
  selectSourceMatch(match: DetailSourceMatch): void;
  selectDetailLine(line: EpisodeLine, index: number): void;
  selectSubscriptionKind(kind: SubscriptionKind): void;
  seekPlayer(seconds: number): void | Promise<void>;
  setCategoryFocusIndex(value: SetStateAction<number>): void;
  setDetailActionFocusIndex(value: SetStateAction<number>): void;
  setDetailFocusArea(value: SetStateAction<DetailFocusArea>): void;
  setFocusIndex(value: SetStateAction<number>): void;
  setHomeFocusArea(value: SetStateAction<HomeFocusArea>): void;
  setSelectedHomeShelfIndex(value: SetStateAction<number>): void;
  setLibraryFocusArea(value: SetStateAction<LibraryFocusArea>): void;
  setLibraryFilterFocusIndex(value: SetStateAction<number>): void;
  setLiveFocusArea(value: SetStateAction<LiveFocusArea>): void;
  setLiveGroupFocusIndex(value: SetStateAction<number>): void;
  setLiveProgramFocusIndex(value: SetStateAction<number>): void;
  setLiveSourceFocusIndex(value: SetStateAction<number>): void;
  setLibraryPage(value: SetStateAction<number>): void;
  setPagerFocusIndex(value: SetStateAction<number>): void;
  setQueueFocusArea(value: SetStateAction<QueueFocusArea>): void;
  setSearchFocusArea(value: SetStateAction<SearchFocusArea>): void;
  setSettingsActionFocusIndex(value: SetStateAction<number>): void;
  setSettingsFocusArea(value: SetStateAction<SettingsFocusArea>): void;
  setSubscriptionTypeFocusIndex(value: SetStateAction<number>): void;
  setSelectedCategoryId(value: SetStateAction<string | undefined>): void;
  setSelectedSourceId(value: SetStateAction<string>): void;
  setView(value: SetStateAction<ViewMode>): void;
  submitSearch(): void;
  startPlaylistNameEditing(): void;
  togglePlayerPaused(): void | Promise<void>;
  toggleDetailFavorite(): void | Promise<void>;
  toggleHistoryItem(item: WatchHistoryItem): void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable;
}

function numericEpisodeKeyToNumber(key: string): number | null {
  if (!/^[0-9]$/.test(key)) {
    return null;
  }

  return key === "0" ? 10 : Number(key);
}

function isPlayerMenuKey(key: string): boolean {
  return key === "ContextMenu" || key === "Menu";
}

const settingsTabOrder: SettingsTab[] = ["subscription", "sources", "playback", "diagnostics", "about"];
const sourceSettingsSectionOrder = SOURCE_SETTINGS_SECTION_LABELS.map((section) => section.id);
const diagnosticsSettingsSectionOrder = DIAGNOSTICS_SETTINGS_SECTION_LABELS.map((section) => section.id);
const PLAYER_EPISODE_SELECTOR_BUTTON_SELECTOR = '[role="dialog"][aria-label="选集"] button:not(:disabled)';
const PLAYER_EPISODE_OPTION_SELECTOR = '[role="dialog"][aria-label="选集"] .player-episode-option:not(:disabled)';
const PLAYER_EPISODE_GRID_SELECTOR = '[role="dialog"][aria-label="选集"] .player-episode-selector-grid';
const PLAYER_CONTROL_BUTTON_SELECTOR = `[aria-label="播放器控制浮层"] button:not(:disabled), ${PLAYER_EPISODE_SELECTOR_BUTTON_SELECTOR}`;
const PLAYER_PROGRESS_SLIDER_SELECTOR = '[aria-label="播放器控制浮层"] input.player-progress-range:not(:disabled)';
const PLAYER_CONTROL_SELECTOR = `${PLAYER_PROGRESS_SLIDER_SELECTOR}, ${PLAYER_CONTROL_BUTTON_SELECTOR}`;

function nextSettingsTab(current: SettingsTab, direction: -1 | 1): SettingsTab {
  const currentIndex = settingsTabOrder.indexOf(current);
  const nextIndex = (Math.max(0, currentIndex) + direction + settingsTabOrder.length) % settingsTabOrder.length;
  return settingsTabOrder[nextIndex];
}

function nextOrderedItem<T extends string>(items: T[], current: T, direction: -1 | 1): T {
  const currentIndex = items.indexOf(current);
  const nextIndex = (Math.max(0, currentIndex) + direction + items.length) % items.length;
  return items[nextIndex] ?? items[0] ?? current;
}

function getPlayerControlButtons(): HTMLButtonElement[] {
  if (typeof document === "undefined") {
    return [];
  }

  return Array.from(document.querySelectorAll<HTMLButtonElement>(PLAYER_CONTROL_BUTTON_SELECTOR)).filter((button) => !button.disabled);
}

function getPlayerEpisodeSelectorButtons(): HTMLButtonElement[] {
  if (typeof document === "undefined") {
    return [];
  }

  return Array.from(document.querySelectorAll<HTMLButtonElement>(PLAYER_EPISODE_OPTION_SELECTOR)).filter((button) => !button.disabled);
}

function getPlayerControlElements(): Array<HTMLButtonElement | HTMLInputElement> {
  if (typeof document === "undefined") {
    return [];
  }

  return Array.from(document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(PLAYER_CONTROL_SELECTOR)).filter((element) => !element.disabled);
}

function focusPlayerEpisodeSelectorButton(buttons: HTMLButtonElement[], index: number) {
  const nextIndex = Math.max(0, Math.min(index, buttons.length - 1));
  const nextButton = buttons[nextIndex];
  nextButton?.focus({ preventScroll: true });
  nextButton?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function clickPlayerControlButtonByName(name: string): boolean {
  const button = getPlayerControlButtons().find((item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name);
  if (!button) {
    return false;
  }

  button.focus({ preventScroll: true });
  button.click();
  return true;
}

function isPlayerProgressSlider(element: Element | null): element is HTMLInputElement {
  return element instanceof HTMLInputElement && element.matches(PLAYER_PROGRESS_SLIDER_SELECTOR);
}

function focusPlayerControl(elements: Array<HTMLButtonElement | HTMLInputElement>, index: number) {
  const nextIndex = Math.max(0, Math.min(index, elements.length - 1));
  const nextElement = elements[nextIndex];
  nextElement?.focus({ preventScroll: true });
  nextElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function focusAndScroll(element: HTMLElement | null | undefined) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function useTvNavigationController(input: UseTvNavigationControllerInput) {
  useEffect(() => {
    if (input.view === "home" && input.homeFocusArea === "tiles") {
      focusAndScroll(input.tileRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "home" && input.homeFocusArea === "recentSearches") {
      focusAndScroll(input.homeRecentSearchRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "home" && input.homeFocusArea === "shelfTabs") {
      focusAndScroll(input.homeShelfTabRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "home" && input.homeFocusArea === "shelfSources") {
      focusAndScroll(input.homeSourceTabRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "home" && input.homeFocusArea === "shelfCategories") {
      focusAndScroll(input.homeCategoryTabRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "player") {
      return;
    }

    if (input.view === "live" && input.liveFocusArea === "groups") {
      focusAndScroll(input.liveGroupRefs.current[input.liveGroupFocusIndex]);
      return;
    }

    if (input.view === "live" && input.liveFocusArea === "sources") {
      focusAndScroll(input.liveSourceRefs.current[input.liveSourceFocusIndex]);
      return;
    }

    if (input.view === "live" && input.liveFocusArea === "programs") {
      focusAndScroll(input.liveProgramRefs.current[input.liveProgramFocusIndex]);
      return;
    }

    if (input.view === "live") {
      focusAndScroll(input.liveChannelRefs.current[input.focusIndex]);
      return;
    }

    if (
      input.view === "settings" &&
      (input.settingsFocusArea === "playback" ||
        input.settingsFocusArea === "ui" ||
        input.settingsFocusArea === "diagnostics" ||
        input.settingsFocusArea === "about")
    ) {
      focusAndScroll(input.settingsActionRefs.current[input.settingsActionFocusIndex]);
      return;
    }

    if (input.view === "settings" && (input.settingsFocusArea === "sources" || input.settingsFocusArea === "sourceTools")) {
      focusAndScroll(input.sourceSettingsActionRefs.current[input.settingsActionFocusIndex]);
      return;
    }

    if (input.view === "settings" && (input.settingsFocusArea === "sourceSections" || input.settingsFocusArea === "diagnosticSections")) {
      focusAndScroll(input.settingsSectionTabRefs.current[input.settingsActionFocusIndex]);
      return;
    }

    if (input.view === "settings" && input.settingsFocusArea === "homeShelves") {
      focusAndScroll(input.settingsActionRefs.current[input.settingsActionFocusIndex]);
      return;
    }

    if (input.view === "settings" && input.settingsFocusArea === "tabs") {
      focusAndScroll(input.settingsTabRefs.current[settingsTabOrder.indexOf(input.settingsTab)]);
      return;
    }

    if (input.view === "settings" && input.settingsFocusArea === "subscription") {
      focusAndScroll(input.subscriptionActionRefs.current[input.settingsActionFocusIndex]);
      return;
    }

    if (input.view === "settings" && input.settingsFocusArea === "subscriptionType") {
      focusAndScroll(input.subscriptionTypeRefs.current[input.subscriptionTypeFocusIndex]);
      return;
    }

    if (input.view === "library" && input.libraryFocusArea === "categories") {
      focusAndScroll(input.categoryRefs.current[input.categoryFocusIndex]);
      return;
    }

    if (input.view === "library" && input.libraryFocusArea === "filters") {
      focusAndScroll(input.libraryFilterRefs.current[input.libraryFilterFocusIndex]);
      return;
    }

    if (input.view === "library" && input.libraryFocusArea === "pager") {
      focusAndScroll(input.pagerRefs.current[input.pagerFocusIndex]);
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "input") {
      focusAndScroll(input.searchInputRef.current);
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "commands") {
      focusAndScroll(input.searchCommandRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "candidates") {
      focusAndScroll(input.searchCandidateRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "keyboard") {
      const keyboardElement = input.searchKeyboardRefs.current[input.focusIndex];
      if (document.activeElement === input.searchInputRef.current) {
        keyboardElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        return;
      }

      keyboardElement?.focus({ preventScroll: true });
      keyboardElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "history") {
      focusAndScroll(input.searchHistoryRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "search" && input.searchFocusArea === "sources") {
      focusAndScroll(input.searchSourceRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "queue" && input.queueFocusArea === "title") {
      focusAndScroll(input.isPlaylistNameEditing ? input.queueTitleInputRef.current : input.queueTitleTriggerRef.current);
      return;
    }

    if (input.view === "queue" && input.queueFocusArea === "keyboard") {
      const keyboardElement = input.queueKeyboardRefs.current[input.focusIndex];
      if (document.activeElement === input.queueTitleInputRef.current) {
        keyboardElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        return;
      }

      keyboardElement?.focus({ preventScroll: true });
      keyboardElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }

    if (input.view === "queue" && input.queueFocusArea === "items") {
      focusAndScroll(input.itemRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "detail" && input.detailFocusArea === "actions") {
      focusAndScroll(input.detailActionRefs.current[input.detailActionFocusIndex]);
      return;
    }

    if (input.view === "detail" && input.detailFocusArea === "sources") {
      focusAndScroll(input.sourceMatchRefs.current[input.focusIndex]);
      return;
    }

    if (input.view === "detail" && input.detailFocusArea === "lines") {
      focusAndScroll(input.detailLineRefs.current[input.focusIndex]);
      return;
    }

    focusAndScroll(input.itemRefs.current[input.focusIndex]);
  }, [
    input.categoryFocusIndex,
    input.detailActionFocusIndex,
    input.detailFocusArea,
    input.detailLineRefs,
    input.focusIndex,
    input.homeFocusArea,
    input.homeRecentSearchRefs,
    input.homeShelfTabRefs,
    input.isPlaylistNameEditing,
    input.libraryFocusArea,
    input.liveChannelRefs,
    input.liveFocusArea,
    input.liveGroupFocusIndex,
    input.liveGroupRefs,
    input.liveProgramFocusIndex,
    input.liveProgramRefs,
    input.liveSourceFocusIndex,
    input.liveSourceRefs,
    input.pagerFocusIndex,
    input.searchCommandRefs,
    input.searchCandidateRefs,
    input.searchFocusArea,
    input.searchKeyboardRefs,
    input.searchSourceRefs,
    input.queueFocusArea,
    input.queueKeyboardRefs,
    input.queueTitleInputRef,
    input.queueTitleTriggerRef,
    input.settingsActionFocusIndex,
    input.settingsFocusArea,
    input.settingsSectionTabRefs,
    input.settingsTab,
    input.sourceSettingsActionRefs,
    input.subscriptionTypeFocusIndex,
    input.sourceMatchRefs,
    input.tileRefs,
    input.view
  ]);

  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // 遥控器长按确认键会持续发送 repeat 事件；一次物理按键只执行一次操作，
      // 尤其避免二次确认、删除和上传等动作被同一次长按连续触发。
      if (event.key === "Enter" && event.repeat) {
        event.preventDefault();
        return;
      }
      if (event.key === "Backspace" && isEditableTarget(event.target)) {
        return;
      }

      if (input.view === "player") {
        if (isPlayerMenuKey(event.key)) {
          focusPlayerControl(getPlayerControlButtons(), 0);
          event.preventDefault();
          return;
        }

        const episodeNumber = numericEpisodeKeyToNumber(event.key);
        if (episodeNumber !== null && input.playEpisodeByNumber(episodeNumber)) {
          event.preventDefault();
          return;
        }

        const activeElement = document.activeElement;
        const playerEpisodeButtons = getPlayerEpisodeSelectorButtons();
        const playerButtons = getPlayerControlButtons();
        const playerControls = getPlayerControlElements();
        const activePlayerEpisodeButtonIndex = activeElement instanceof HTMLButtonElement ? playerEpisodeButtons.indexOf(activeElement) : -1;
        const activePlayerButtonIndex = activeElement instanceof HTMLButtonElement ? playerButtons.indexOf(activeElement) : -1;
        const activePlayerControlIndex =
          activeElement instanceof HTMLElement ? playerControls.indexOf(activeElement as HTMLButtonElement | HTMLInputElement) : -1;

        if (event.key === "MediaTrackPrevious" || event.key === "MediaTrackNext" || event.key === "EpisodeSelector") {
          const controlName = event.key === "MediaTrackPrevious" ? "上一集" : event.key === "MediaTrackNext" ? "下一集" : "选集";
          if (clickPlayerControlButtonByName(controlName)) {
            event.preventDefault();
            return;
          }
        }

        if (activePlayerEpisodeButtonIndex >= 0 && event.key === "Enter") {
          playerEpisodeButtons[activePlayerEpisodeButtonIndex]?.click();
          event.preventDefault();
          return;
        }

        if (activePlayerEpisodeButtonIndex >= 0 && isFocusKey(event.key)) {
          const episodeGrid = document.querySelector(PLAYER_EPISODE_GRID_SELECTOR);
          const columns = getRenderedGridColumnCount(episodeGrid, 5);
          focusPlayerEpisodeSelectorButton(
            playerEpisodeButtons,
            nextFocusIndex({
              current: activePlayerEpisodeButtonIndex,
              total: playerEpisodeButtons.length,
              columns,
              key: event.key
            })
          );
          event.preventDefault();
          return;
        }

        if (event.key === "MediaFastForward" || event.key === "MediaRewind") {
          void input.seekPlayer(event.key === "MediaFastForward" ? 30 : -10);
          event.preventDefault();
          return;
        }

        if (isPlayerProgressSlider(activeElement)) {
          if (event.key === "ArrowDown" && playerButtons.length > 0) {
            focusPlayerControl(playerButtons, 0);
            event.preventDefault();
            return;
          }

          if (event.key === "Escape" || event.key === "Backspace") {
            input.closePlayer();
            event.preventDefault();
            return;
          }

          if (["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "].includes(event.key)) {
            return;
          }
        }

        if (activePlayerButtonIndex >= 0 && event.key === "Enter") {
          playerButtons[activePlayerButtonIndex]?.click();
          event.preventDefault();
          return;
        }

        if (activePlayerControlIndex >= 0 && isFocusKey(event.key)) {
          const columns = 5;
          focusPlayerControl(playerControls, nextFocusIndex({ current: activePlayerControlIndex, total: playerControls.length, columns, key: event.key }));
          event.preventDefault();
          return;
        }

        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && playerButtons.length > 0) {
          focusPlayerControl(playerButtons, 0);
          event.preventDefault();
          return;
        }

        if (event.key === "Escape" || event.key === "Backspace") {
          input.closePlayer();
          event.preventDefault();
          return;
        }

        if (event.key === "Enter") {
          void input.togglePlayerPaused();
          event.preventDefault();
          return;
        }

        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          void input.seekPlayer(event.key === "ArrowLeft" ? -10 : 30);
          event.preventDefault();
          return;
        }
      }

      if (event.key === "Escape" || event.key === "Backspace") {
        if (input.view === "detail") {
          input.closeDetail();
          event.preventDefault();
        } else if (input.view === "library") {
          if (input.closeLibraryFolder()) {
            input.setLibraryFocusArea("media");
            input.setFocusIndex(0);
            event.preventDefault();
            return;
          }
          input.setView("home");
          input.setHomeFocusArea("tiles");
          input.setLibraryFocusArea("media");
          input.setFocusIndex(0);
          event.preventDefault();
        } else if (input.view === "search") {
          if (input.isSearchResultMode) {
            input.returnSearchInput();
            event.preventDefault();
            return;
          }
          input.closeSearch();
          event.preventDefault();
        } else if (input.view === "history") {
          input.setView("home");
          input.setHomeFocusArea("tiles");
          input.setFocusIndex(0);
          event.preventDefault();
        } else if (input.view === "queue") {
          if (input.isPlaylistNameEditing || input.queueFocusArea === "keyboard") {
            input.closePlaylistKeyboard();
            event.preventDefault();
            return;
          }
          input.setView("home");
          input.setHomeFocusArea("tiles");
          input.setFocusIndex(0);
          event.preventDefault();
        } else if (input.view === "settings") {
          input.setView("home");
          input.setHomeFocusArea("tiles");
          input.setFocusIndex(0);
          event.preventDefault();
        } else if (input.view === "live") {
          if (input.liveFocusArea === "sources" || input.liveFocusArea === "programs") {
            input.setLiveFocusArea("channels");
            event.preventDefault();
            return;
          }
          input.setView("home");
          input.setHomeFocusArea("tiles");
          input.setLiveFocusArea("groups");
          input.setFocusIndex(0);
          event.preventDefault();
        }
        return;
      }

      if (event.key === "Home") {
        input.setView("home");
        input.setHomeFocusArea("tiles");
        input.setFocusIndex(0);
        event.preventDefault();
        return;
      }

      if (isFocusKey(event.key)) {
        const key = event.key;
        event.preventDefault();

        if (input.view === "home") {
          if (input.homeFocusArea === "tiles") {
            if (key === "ArrowDown" && input.homeRecentSearches.length > 0) {
              input.setHomeFocusArea("recentSearches");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown" && input.homeShelves.length > 0) {
              input.setHomeFocusArea("shelfTabs");
              input.setFocusIndex(0);
              input.setSelectedHomeShelfIndex(0);
              return;
            }

            if (key === "ArrowDown" && input.homeMediaItems.length > 0) {
              input.setHomeFocusArea("recommendations");
              input.setFocusIndex(0);
              return;
            }

            input.setFocusIndex((current) =>
              nextFocusIndex({
                current,
                total: input.homeTiles.length,
                columns: input.columns,
                key,
                layout: input.focusLayout
              })
            );
            return;
          }

          if (input.homeFocusArea === "recentSearches") {
            if (key === "ArrowUp") {
              input.setHomeFocusArea("tiles");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              if (input.homeShelves.length > 0) {
                input.setHomeFocusArea("shelfTabs");
                input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1)));
                return;
              }

              if (input.homeMediaItems.length > 0) {
                input.setHomeFocusArea("recommendations");
                input.setFocusIndex(0);
              }
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              input.setFocusIndex((current) =>
                nextFocusIndex({
                  current,
                  total: input.homeRecentSearches.length,
                  columns: Math.min(4, input.homeRecentSearches.length || 1),
                  key
                })
              );
            }
            return;
          }

          if (input.homeFocusArea === "shelfTabs") {
            if (key === "ArrowUp") {
              input.setHomeFocusArea(input.homeRecentSearches.length > 0 ? "recentSearches" : "tiles");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              const activeShelf = input.homeShelves[Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1))];
              if (activeShelf?.isDefault && input.homeSourceCount > 0) {
                input.setHomeFocusArea("shelfSources");
                input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeSourceIndex, input.homeSourceCount - 1)));
                return;
              }

              if (input.homeMediaItems.length > 0) {
                input.setHomeFocusArea("recommendations");
                input.setFocusIndex(0);
              }
              return;
            }

            const nextIndex = nextFocusIndex({
              current: input.focusIndex,
              total: input.homeShelves.length,
              columns: input.homeShelves.length || 1,
              key
            });
            input.setSelectedHomeShelfIndex(nextIndex);
            input.setFocusIndex(nextIndex);
            return;
          }

          if (input.homeFocusArea === "shelfSources") {
            if (key === "ArrowUp") {
              input.setHomeFocusArea("shelfTabs");
              input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1)));
              return;
            }

            if (key === "ArrowDown") {
              if (input.homeCategoryCount > 0) {
                input.setHomeFocusArea("shelfCategories");
                input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeCategoryIndex, input.homeCategoryCount - 1)));
                return;
              }

              if (input.homeMediaItems.length > 0) {
                input.setHomeFocusArea("recommendations");
                input.setFocusIndex(0);
              }
              return;
            }

            const nextIndex = nextFocusIndex({
              current: input.focusIndex,
              total: input.homeSourceCount,
              columns: input.homeSourceCount || 1,
              key
            });
            input.selectHomeSource(nextIndex);
            input.setFocusIndex(nextIndex);
            return;
          }

          if (input.homeFocusArea === "shelfCategories") {
            if (key === "ArrowUp") {
              input.setHomeFocusArea(input.homeSourceCount > 0 ? "shelfSources" : "shelfTabs");
              input.setFocusIndex(
                input.homeSourceCount > 0
                  ? Math.max(0, Math.min(input.selectedHomeSourceIndex, input.homeSourceCount - 1))
                  : Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1))
              );
              return;
            }

            if (key === "ArrowDown") {
              if (input.homeMediaItems.length > 0) {
                input.setHomeFocusArea("recommendations");
                input.setFocusIndex(0);
              }
              return;
            }

            const nextIndex = nextFocusIndex({
              current: input.focusIndex,
              total: input.homeCategoryCount,
              columns: input.homeCategoryCount || 1,
              key
            });
            input.selectHomeCategory(nextIndex);
            input.setFocusIndex(nextIndex);
            return;
          }

          if (key === "ArrowUp") {
            const activeShelf = input.homeShelves[Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1))];
            if (activeShelf?.isDefault && input.homeCategoryCount > 0) {
              input.setHomeFocusArea("shelfCategories");
              input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeCategoryIndex, input.homeCategoryCount - 1)));
              return;
            }

            input.setHomeFocusArea(input.homeShelves.length > 0 ? "shelfTabs" : input.homeRecentSearches.length > 0 ? "recentSearches" : "tiles");
            input.setFocusIndex(input.homeShelves.length > 0 ? Math.max(0, Math.min(input.selectedHomeShelfIndex, input.homeShelves.length - 1)) : 0);
            return;
          }

          input.setFocusIndex((current) => nextFocusIndex({ current, total: input.homeMediaItems.length, columns: input.activeColumns, key }));
          return;
        }

        if (input.view === "live") {
          if (input.liveFocusArea === "groups") {
            if (key === "ArrowDown" && input.liveChannels.length > 0) {
              input.selectLiveChannel(input.liveChannels[0], 0);
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              const nextIndex = nextFocusIndex({
                current: input.liveGroupFocusIndex,
                total: input.liveGroups.length,
                columns: input.liveGroups.length || 1,
                key
              });
              const group = input.liveGroups[nextIndex];
              if (group) {
                input.selectLiveGroup(group, nextIndex);
              } else {
                input.setLiveGroupFocusIndex(nextIndex);
              }
            }
            return;
          }

          if (input.liveFocusArea === "sources") {
            if (key === "ArrowLeft") {
              input.setLiveFocusArea("channels");
              return;
            }
            if (key === "ArrowRight" && input.livePrograms.length > 0) {
              input.setLiveFocusArea("programs");
              input.setLiveProgramFocusIndex(0);
              return;
            }
            if (key === "ArrowUp" || key === "ArrowDown") {
              const nextIndex = nextFocusIndex({
                current: input.liveSourceFocusIndex,
                total: input.liveSources.length,
                columns: 1,
                key
              });
              const source = input.liveSources[nextIndex];
              if (source) {
                input.selectLiveSource(source, nextIndex);
              } else {
                input.setLiveSourceFocusIndex(nextIndex);
              }
            }
            return;
          }

          if (input.liveFocusArea === "programs") {
            if (key === "ArrowLeft") {
              input.setLiveFocusArea(input.liveSources.length > 0 ? "sources" : "channels");
              return;
            }
            if (key === "ArrowUp" || key === "ArrowDown") {
              input.setLiveProgramFocusIndex((current) => nextFocusIndex({ current, total: input.livePrograms.length, columns: 1, key }));
            }
            return;
          }

          if (key === "ArrowRight" && input.liveSources.length > 0) {
            input.setLiveFocusArea("sources");
            return;
          }

          if (key === "ArrowRight" && input.livePrograms.length > 0) {
            input.setLiveFocusArea("programs");
            input.setLiveProgramFocusIndex(0);
            return;
          }

          if (key === "ArrowUp") {
            input.setLiveFocusArea("groups");
            return;
          }

          const nextIndex = nextFocusIndex({ current: input.focusIndex, total: input.liveChannels.length, columns: input.activeColumns, key });
          const channel = input.liveChannels[nextIndex];
          if (channel) {
            input.selectLiveChannel(channel, nextIndex);
          } else {
            input.setFocusIndex(nextIndex);
          }
          return;
        }

        if (input.view === "settings") {
          if (input.settingsFocusArea === "tabs") {
            if (key === "ArrowDown") {
              if (input.settingsTab === "sources") {
                input.setSettingsFocusArea("sourceSections");
                input.setSettingsActionFocusIndex(Math.max(0, sourceSettingsSectionOrder.indexOf(input.sourceSettingsSection)));
                return;
              }

              if (input.settingsTab === "diagnostics") {
                input.setSettingsFocusArea("diagnosticSections");
                input.setSettingsActionFocusIndex(Math.max(0, diagnosticsSettingsSectionOrder.indexOf(input.diagnosticsSettingsSection)));
                return;
              }

              input.setSettingsFocusArea(input.settingsTab === "subscription" ? "subscriptionType" : input.settingsTab === "about" ? "about" : "playback");
              input.setFocusIndex(0);
              input.setSettingsActionFocusIndex(0);
              input.setSubscriptionTypeFocusIndex(0);
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              input.selectSettingsTab(nextSettingsTab(input.settingsTab, key === "ArrowRight" ? 1 : -1));
              input.setSettingsFocusArea("tabs");
              input.setFocusIndex(0);
            }
            return;
          }

          if (input.settingsFocusArea === "sourceSections") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("tabs");
              return;
            }

            if (key === "ArrowDown") {
              input.setSettingsFocusArea(input.sourceSettingsSection);
              input.setSettingsActionFocusIndex(0);
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              const nextSection = nextOrderedItem(sourceSettingsSectionOrder, input.sourceSettingsSection, key === "ArrowRight" ? 1 : -1);
              input.selectSourceSettingsSection(nextSection);
            }
            return;
          }

          if (input.settingsFocusArea === "diagnosticSections") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("tabs");
              return;
            }

            if (key === "ArrowDown") {
              input.setSettingsFocusArea(input.diagnosticsSettingsSection);
              input.setSettingsActionFocusIndex(0);
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              const nextSection = nextOrderedItem(diagnosticsSettingsSectionOrder, input.diagnosticsSettingsSection, key === "ArrowRight" ? 1 : -1);
              input.selectDiagnosticsSettingsSection(nextSection);
            }
            return;
          }

          if (input.settingsFocusArea === "homeShelves") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("sourceSections");
              input.setSettingsActionFocusIndex(Math.max(0, sourceSettingsSectionOrder.indexOf("homeShelves")));
              return;
            }

            input.setSettingsActionFocusIndex((current) => nextFocusIndex({ current, total: input.homeShelfActionCount, columns: 2, key }));
            return;
          }

          if (input.settingsFocusArea === "sources") {
            const nextIndex = nextFocusIndex({
              columns: 5,
              current: input.settingsActionFocusIndex,
              key,
              layout: input.sourceSettingsFocusLayout,
              total: input.focusableCount
            });
            if (key === "ArrowUp" && nextIndex === input.settingsActionFocusIndex) {
              input.setSettingsFocusArea("sourceSections");
              input.setSettingsActionFocusIndex(Math.max(0, sourceSettingsSectionOrder.indexOf("sources")));
              return;
            }

            input.setSettingsActionFocusIndex(nextIndex);
            return;
          }

          if (input.settingsFocusArea === "sourceTools") {
            const nextIndex = nextFocusIndex({
              columns: 5,
              current: input.settingsActionFocusIndex,
              key,
              layout: input.sourceSettingsFocusLayout,
              total: input.focusableCount
            });
            if (key === "ArrowUp" && nextIndex === input.settingsActionFocusIndex) {
              input.setSettingsFocusArea("sourceSections");
              input.setSettingsActionFocusIndex(Math.max(0, sourceSettingsSectionOrder.indexOf("sourceTools")));
              return;
            }

            input.setSettingsActionFocusIndex(nextIndex);
            return;
          }

          if (input.settingsFocusArea === "playback") {
            const nextIndex = nextFocusIndex({
              columns: PLAYBACK_SETTINGS_FOCUS_COLUMNS,
              current: input.settingsActionFocusIndex,
              key,
              layout: input.playbackSettingsFocusLayout,
              total: input.playbackSettingsActionCount
            });
            if (key === "ArrowUp" && nextIndex === input.settingsActionFocusIndex) {
              input.setSettingsFocusArea("tabs");
              return;
            }

            input.setSettingsActionFocusIndex(nextIndex);
            return;
          }

          if (input.settingsFocusArea === "ui") {
            const nextIndex = nextFocusIndex({
              columns: TV_UI_SETTINGS_FOCUS_COLUMNS,
              current: input.settingsActionFocusIndex,
              key,
              layout: TV_UI_SETTINGS_FOCUS_LAYOUT,
              total: input.uiSettingsActionCount
            });
            if (key === "ArrowUp" && nextIndex === input.settingsActionFocusIndex) {
              input.setSettingsFocusArea("sourceSections");
              input.setSettingsActionFocusIndex(Math.max(0, sourceSettingsSectionOrder.indexOf("ui")));
              return;
            }

            input.setSettingsActionFocusIndex(nextIndex);
            return;
          }

          if (input.settingsFocusArea === "diagnostics") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("diagnosticSections");
              input.setSettingsActionFocusIndex(Math.max(0, diagnosticsSettingsSectionOrder.indexOf("diagnostics")));
              return;
            }

            input.setSettingsActionFocusIndex((current) => nextFocusIndex({ current, total: DIAGNOSTICS_SETTINGS_ACTION_COUNT, columns: 2, key }));
            return;
          }

          if (input.settingsFocusArea === "about") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("tabs");
              return;
            }

            input.setSettingsActionFocusIndex((current) => nextFocusIndex({ current, total: input.aboutSettingsActionCount, columns: 2, key }));
            return;
          }

          if (input.settingsFocusArea === "subscription") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("subscriptionType");
              return;
            }
            input.setSettingsActionFocusIndex((current) => nextFocusIndex({ current, total: input.subscriptionActionCount, columns: 2, key }));
            return;
          }

          if (input.settingsFocusArea === "subscriptionType") {
            if (key === "ArrowUp") {
              input.setSettingsFocusArea("tabs");
              return;
            }

            if (key === "ArrowDown") {
              input.setSettingsFocusArea("subscription");
              return;
            }

            input.setSubscriptionTypeFocusIndex((current) =>
              nextFocusIndex({ current, total: input.subscriptionKinds.length, columns: input.subscriptionKinds.length || 1, key })
            );
            return;
          }

          if (key === "ArrowUp") {
            input.setSettingsFocusArea("tabs");
          }
          return;
        }

        if (input.view === "library") {
          if (input.libraryFocusArea === "pager") {
            if (key === "ArrowDown") {
              input.setLibraryFocusArea(input.categories.length > 0 ? "categories" : "media");
              return;
            }

            input.setPagerFocusIndex((current) => nextFocusIndex({ current, total: 2, columns: 2, key }));
            return;
          }

          if (input.libraryFocusArea === "categories") {
            if (key === "ArrowUp") {
              input.setLibraryFocusArea("pager");
              return;
            }

            if (key === "ArrowDown") {
              if (input.libraryFilterCount > 0) {
                input.setLibraryFocusArea("filters");
                input.setLibraryFilterFocusIndex(0);
              } else {
                input.setLibraryFocusArea("media");
                input.setFocusIndex(0);
              }
              return;
            }

            input.setCategoryFocusIndex((current) => nextFocusIndex({ current, total: input.categories.length, columns: input.categories.length || 1, key }));
            return;
          }

          if (input.libraryFocusArea === "filters") {
            if (key === "ArrowUp") {
              input.setLibraryFocusArea(input.categories.length > 0 ? "categories" : "pager");
              return;
            }
            if (key === "ArrowDown") {
              input.setLibraryFocusArea("media");
              input.setFocusIndex(0);
              return;
            }
            input.setLibraryFilterFocusIndex((current) =>
              nextFocusIndex({ current, total: input.libraryFilterCount, columns: input.libraryFilterCount || 1, key })
            );
            return;
          }

          if (key === "ArrowUp") {
            input.setLibraryFocusArea(input.libraryFilterCount > 0 ? "filters" : input.categories.length > 0 ? "categories" : "pager");
            return;
          }
        }

        if (input.view === "queue") {
          if (input.queueFocusArea === "title") {
            if (key === "ArrowDown") {
              if (input.isPlaylistNameEditing && input.queueKeyboardKeyCount > 0) {
                input.setQueueFocusArea("keyboard");
                input.setFocusIndex(0);
                return;
              }

              if (input.queueItemCount > 0) {
                input.setQueueFocusArea("items");
                input.setFocusIndex(0);
              }
              return;
            }

            return;
          }

          if (input.queueFocusArea === "keyboard") {
            const nextKeyboardFocusIndex = nextSearchKeyboardFocusIndex(input.focusIndex, key);
            if (nextKeyboardFocusIndex !== input.focusIndex) {
              input.setFocusIndex(nextKeyboardFocusIndex);
              return;
            }

            if (key === "ArrowUp") {
              input.setQueueFocusArea("title");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown" && input.queueItemCount > 0) {
              input.setQueueFocusArea("items");
              input.setFocusIndex(0);
            }
            return;
          }

          if (key === "ArrowUp" && input.focusIndex === 0) {
            input.setQueueFocusArea(input.isPlaylistNameEditing && input.queueKeyboardKeyCount > 0 ? "keyboard" : "title");
            input.setFocusIndex(0);
            return;
          }

          input.setFocusIndex((current) => nextFocusIndex({ current, total: input.queueItemCount, columns: input.activeColumns, key }));
          return;
        }

        if (input.view === "search") {
          if (input.isSearchResultMode && input.searchFocusArea === "commands") {
            if (key === "ArrowLeft" || key === "ArrowRight") {
              input.setFocusIndex((current) => Math.max(0, Math.min(current + (key === "ArrowRight" ? 1 : -1), input.searchCommandCount - 1)));
              return;
            }

            if (key === "ArrowDown") {
              if (input.searchSourceCount > 0) {
                input.setSearchFocusArea("sources");
                input.setFocusIndex(0);
                return;
              }
              if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
                input.setFocusIndex(0);
              }
            }
            return;
          }

          if (input.searchFocusArea === "input") {
            if (key === "ArrowRight" && input.searchCommandCount > 0) {
              if (!input.hasSearchKeyword && input.searchSuggestionCount > 0) {
                input.setSearchFocusArea("history");
                input.setFocusIndex(0);
                return;
              }
              input.setSearchFocusArea("commands");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              if (input.searchCandidateCount > 0) {
                input.setSearchFocusArea("candidates");
                input.setFocusIndex(0);
              } else if (input.searchKeyboardKeyCount > 0) {
                input.setSearchFocusArea("keyboard");
                input.setFocusIndex(0);
              } else if (input.searchHistory.length > 0) {
                input.setSearchFocusArea("history");
                input.setFocusIndex(0);
              } else if (input.searchSourceCount > 0) {
                input.setSearchFocusArea("sources");
                input.setFocusIndex(0);
              } else if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
                input.setFocusIndex(0);
              }
            }
            return;
          }

          if (input.searchFocusArea === "commands") {
            if (key === "ArrowLeft") {
              if (input.focusIndex === 0) {
                input.setSearchFocusArea("input");
                input.setFocusIndex(0);
                return;
              }
              input.setFocusIndex((current) => Math.max(0, current - 1));
              return;
            }

            if (key === "ArrowRight") {
              input.setFocusIndex((current) => Math.min(current + 1, input.searchCommandCount - 1));
              return;
            }

            if (key === "ArrowUp") {
              input.setSearchFocusArea("input");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              if (input.searchCandidateCount > 0) {
                input.setSearchFocusArea("candidates");
              } else if (input.searchKeyboardKeyCount > 0) {
                input.setSearchFocusArea("keyboard");
              } else if (input.searchSuggestionCount > 0) {
                input.setSearchFocusArea("history");
              } else if (input.searchSourceCount > 0) {
                input.setSearchFocusArea("sources");
              } else if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
              }
              input.setFocusIndex(0);
            }
            return;
          }

          if (input.searchFocusArea === "keyboard") {
            const nextKeyboardFocusIndex = nextSearchKeyboardFocusIndex(input.focusIndex, key, input.searchKeyboardInputMode);
            if (nextKeyboardFocusIndex !== input.focusIndex) {
              input.setFocusIndex(nextKeyboardFocusIndex);
              return;
            }

            if (key === "ArrowUp") {
              input.setSearchFocusArea(input.searchCandidateCount > 0 ? "candidates" : "input");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              if (input.searchSuggestionCount > 0) {
                input.setSearchFocusArea("history");
                input.setFocusIndex(0);
              } else if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
                input.setFocusIndex(0);
              }
              return;
            }

            return;
          }

          if (input.searchFocusArea === "candidates") {
            if (key === "ArrowUp") {
              if (input.focusIndex > 0) {
                input.setFocusIndex((current) => Math.max(0, current - 1));
                return;
              }
              if (input.searchCandidateHasPreviousPage) {
                input.previousSearchCandidatePage();
                return;
              }
              input.setSearchFocusArea("input");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              if (input.focusIndex < input.searchCandidateCount - 1) {
                input.setFocusIndex((current) => Math.min(input.searchCandidateCount - 1, current + 1));
                return;
              }
              if (input.searchCandidateHasNextPage) {
                input.nextSearchCandidatePage();
                return;
              }
              if (input.searchKeyboardKeyCount > 0) {
                input.setSearchFocusArea("keyboard");
                input.setFocusIndex(0);
                return;
              }
              if (input.searchSuggestionCount > 0) {
                input.setSearchFocusArea("history");
                input.setFocusIndex(0);
                return;
              }
              if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
                input.setFocusIndex(0);
              }
              return;
            }

            if (key === "ArrowLeft" && input.searchCandidateHasPreviousPage) {
              input.previousSearchCandidatePage();
              return;
            }

            if (key === "ArrowRight" && input.searchCandidateHasNextPage) {
              input.nextSearchCandidatePage();
            }
            return;
          }

          if (input.searchFocusArea === "history") {
            if (key === "ArrowUp") {
              if (input.focusIndex > 0) {
                input.setFocusIndex((current) => Math.max(0, current - 1));
                return;
              }
              input.setSearchFocusArea("input");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              input.setFocusIndex((current) => Math.min(current + 1, input.searchSuggestionCount - 1));
              return;
            }

            if (key === "ArrowLeft") {
              input.setSearchFocusArea("input");
              input.setFocusIndex(0);
              return;
            }

            return;
          }

          if (input.searchFocusArea === "sources") {
            const retryCount = Math.max(0, input.searchSourceCount - input.searchSourceFilterCount);
            const isRetryAction = input.focusIndex >= input.searchSourceFilterCount;
            if (key === "ArrowDown") {
              if (!isRetryAction && retryCount > 0) {
                const retryOffset = Math.min(input.focusIndex, retryCount - 1);
                input.setFocusIndex(input.searchSourceFilterCount + retryOffset);
                return;
              }
              if (input.searchResults.length > 0) {
                input.setSearchFocusArea("results");
                input.setFocusIndex(0);
              }
              return;
            }

            if (key === "ArrowUp") {
              if (isRetryAction && input.searchSourceFilterCount > 0) {
                const filterIndex = Math.min(input.focusIndex - input.searchSourceFilterCount, input.searchSourceFilterCount - 1);
                input.setFocusIndex(filterIndex);
                return;
              }
              if (input.isSearchResultMode) {
                input.setSearchFocusArea("commands");
                input.setFocusIndex(0);
                return;
              }
              input.setSearchFocusArea(
                input.searchSuggestionCount > 0
                  ? "history"
                  : input.searchKeyboardKeyCount > 0
                    ? "keyboard"
                    : input.searchCandidateCount > 0
                      ? "candidates"
                      : "input"
              );
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowLeft" || key === "ArrowRight") {
              const rowStart = isRetryAction ? input.searchSourceFilterCount : 0;
              const rowEnd = isRetryAction ? input.searchSourceCount - 1 : input.searchSourceFilterCount - 1;
              input.setFocusIndex((current) => Math.max(rowStart, Math.min(current + (key === "ArrowRight" ? 1 : -1), rowEnd)));
            }
            return;
          }

          if (key === "ArrowUp") {
            if (input.isSearchResultMode) {
              input.setSearchFocusArea(input.searchSourceCount > 0 ? "sources" : "commands");
              input.setFocusIndex(0);
              return;
            }

            if (input.searchSourceCount > 0) {
              input.setSearchFocusArea("sources");
              input.setFocusIndex(0);
              return;
            }

            if (input.searchSuggestionCount > 0) {
              input.setSearchFocusArea("history");
              input.setFocusIndex(0);
              return;
            }
            input.setSearchFocusArea(input.searchKeyboardKeyCount > 0 ? "keyboard" : input.searchCandidateCount > 0 ? "candidates" : "input");
            input.setFocusIndex(0);
            return;
          }
        }

        if (input.view === "detail") {
          if (input.detailFocusArea === "actions") {
            if (key === "ArrowDown") {
              input.setDetailFocusArea(input.detailSourceMatches.length > 0 ? "sources" : input.detailEpisodeLines.length > 0 ? "lines" : "episodes");
              input.setFocusIndex(0);
              return;
            }

            input.setDetailActionFocusIndex((current) =>
              nextFocusIndex({ current, total: input.detailActionCount, columns: Math.min(4, input.detailActionCount), key })
            );
            return;
          }

          if (input.detailFocusArea === "sources") {
            if (key === "ArrowUp") {
              input.setDetailFocusArea("actions");
              input.setDetailActionFocusIndex(0);
              return;
            }

            if (key === "ArrowDown") {
              input.setDetailFocusArea(input.detailEpisodeLines.length > 0 ? "lines" : "episodes");
              input.setFocusIndex(0);
              return;
            }

            if (key === "ArrowRight" && input.detailSourceMatches.length <= 1) {
              input.setDetailFocusArea("actions");
              input.setDetailActionFocusIndex(1);
              return;
            }

            input.setFocusIndex((current) => nextFocusIndex({ current, total: input.detailSourceMatches.length, columns: input.activeColumns, key }));
            return;
          }

          if (input.detailFocusArea === "lines") {
            if (key === "ArrowUp") {
              input.setDetailFocusArea(input.detailSourceMatches.length > 0 ? "sources" : "actions");
              input.setFocusIndex(0);
              if (input.detailSourceMatches.length === 0) {
                input.setDetailActionFocusIndex(0);
              }
              return;
            }

            if (key === "ArrowDown") {
              input.setDetailFocusArea("episodes");
              input.setFocusIndex(0);
              return;
            }

            input.setFocusIndex((current) => nextFocusIndex({ current, total: input.detailEpisodeLines.length, columns: input.activeColumns, key }));
            return;
          }

          if (key === "ArrowUp") {
            input.setDetailFocusArea(input.detailEpisodeLines.length > 0 ? "lines" : input.detailSourceMatches.length > 0 ? "sources" : "actions");
            input.setFocusIndex(0);
            if (input.detailEpisodeLines.length === 0 && input.detailSourceMatches.length === 0) {
              input.setDetailActionFocusIndex(0);
            }
            return;
          }
        }

        if (input.focusableCount <= 0) {
          return;
        }
        input.setFocusIndex((current) =>
          nextFocusIndex({
            current,
            total: input.focusableCount,
            columns: input.activeColumns,
            key,
            layout: input.focusLayout
          })
        );
        return;
      }

      if (event.key === "Enter") {
        if (input.view === "search" && input.searchFocusArea === "input" && isEditableTarget(event.target)) {
          return;
        }
        if (input.view === "queue" && input.isPlaylistNameEditing && isEditableTarget(event.target)) {
          return;
        }

        event.preventDefault();
        if (input.view === "home" && input.homeFocusArea === "tiles") {
          void input.homeTiles[input.focusIndex]?.onSelect?.();
        } else if (input.view === "home" && input.homeFocusArea === "recentSearches") {
          const item = input.homeRecentSearches[input.focusIndex];
          if (item) {
            input.selectHomeRecentSearch(item, input.focusIndex);
          }
        } else if (input.view === "home" && input.homeFocusArea === "shelfTabs") {
          input.setSelectedHomeShelfIndex(input.focusIndex);
          if (input.homeMediaItems.length > 0) {
            input.setHomeFocusArea("recommendations");
            input.setFocusIndex(0);
          }
        } else if (input.view === "home" && input.homeFocusArea === "shelfSources") {
          input.selectHomeSource(input.focusIndex);
          if (input.homeCategoryCount > 0) {
            input.setHomeFocusArea("shelfCategories");
            input.setFocusIndex(Math.max(0, Math.min(input.selectedHomeCategoryIndex, input.homeCategoryCount - 1)));
          }
        } else if (input.view === "home" && input.homeFocusArea === "shelfCategories") {
          input.selectHomeCategory(input.focusIndex);
          if (input.homeMediaItems.length > 0) {
            input.setHomeFocusArea("recommendations");
            input.setFocusIndex(0);
          }
        } else if (input.view === "home") {
          const item = input.homeMediaItems[input.focusIndex];
          if (item) {
            void input.openDetail(item, "home", input.focusIndex);
          }
        } else if (input.view === "settings") {
          if (input.settingsFocusArea === "tabs") {
            input.selectSettingsTab(input.settingsTab);
          } else if (input.settingsFocusArea === "sourceSections") {
            const section = sourceSettingsSectionOrder[input.settingsActionFocusIndex];
            if (section) {
              input.selectSourceSettingsSection(section);
            }
          } else if (input.settingsFocusArea === "diagnosticSections") {
            const section = diagnosticsSettingsSectionOrder[input.settingsActionFocusIndex];
            if (section) {
              input.selectDiagnosticsSettingsSection(section);
            }
          } else if (input.settingsFocusArea === "homeShelves") {
            input.selectHomeShelfAction(input.settingsActionFocusIndex);
          } else if (input.settingsFocusArea === "sources" || input.settingsFocusArea === "sourceTools") {
            const sourceAction = input.sourceSettingsActionRefs.current[input.settingsActionFocusIndex];
            if (sourceAction instanceof HTMLInputElement) {
              sourceAction.blur();
              sourceAction.focus();
            } else if (sourceAction instanceof HTMLSelectElement) {
              sourceAction.focus();
              // 电视遥控器按确认键时主动打开原生下拉；旧版 Chromium 不支持 showPicker 时回退为 click。
              const selectWithPicker = sourceAction as HTMLSelectElement & { showPicker?: () => void };
              if (typeof selectWithPicker.showPicker === "function") {
                try {
                  selectWithPicker.showPicker();
                } catch {
                  sourceAction.click();
                }
              } else {
                sourceAction.click();
              }
            } else {
              sourceAction?.click();
            }
          } else if (input.settingsFocusArea === "ui") {
            input.selectUiSettingsAction(input.settingsActionFocusIndex);
          } else if (input.settingsFocusArea === "playback") {
            input.selectPlaybackSettingsAction(input.settingsActionFocusIndex);
          } else if (input.settingsFocusArea === "diagnostics") {
            input.settingsActionRefs.current[input.settingsActionFocusIndex]?.click();
          } else if (input.settingsFocusArea === "about") {
            input.settingsActionRefs.current[input.settingsActionFocusIndex]?.click();
          } else if (input.settingsFocusArea === "subscriptionType") {
            const kind = input.subscriptionKinds[input.subscriptionTypeFocusIndex];
            if (kind) {
              input.selectSubscriptionKind(kind);
            }
          } else if (input.settingsFocusArea === "subscription") {
            input.subscriptionActionRefs.current[input.settingsActionFocusIndex]?.click();
          } else {
            return;
          }
        } else if (input.view === "library" && input.libraryFocusArea === "categories") {
          const category = input.categories[input.categoryFocusIndex];
          if (category) {
            input.setSelectedCategoryId(category.id);
            input.setLibraryPage(1);
          }
        } else if (input.view === "library" && input.libraryFocusArea === "pager") {
          if (input.pagerFocusIndex === 0) {
            input.previousLibraryPage();
          } else {
            input.nextLibraryPage();
          }
        } else if (input.view === "library" && input.libraryFocusArea === "filters") {
          const filterSelect = input.libraryFilterRefs.current[input.libraryFilterFocusIndex];
          filterSelect?.focus();
          const selectWithPicker = filterSelect as (HTMLSelectElement & { showPicker?: () => void }) | null;
          if (typeof selectWithPicker?.showPicker === "function") {
            try {
              selectWithPicker.showPicker();
            } catch {
              filterSelect?.click();
            }
          } else {
            filterSelect?.click();
          }
        } else if (input.view === "library") {
          const item = input.mediaItems[input.focusIndex];
          if (item) {
            void input.openDetail(item, "library");
          }
        } else if (input.view === "search" && input.searchFocusArea === "input") {
          void input.submitSearch();
        } else if (input.view === "search" && input.searchFocusArea === "commands") {
          input.selectSearchCommand(input.focusIndex);
        } else if (input.view === "search" && input.searchFocusArea === "candidates") {
          input.selectSearchCandidate(input.focusIndex);
        } else if (input.view === "search" && input.searchFocusArea === "keyboard") {
          input.pressSearchKeyboardKey(input.focusIndex);
        } else if (input.view === "search" && input.searchFocusArea === "history") {
          input.selectSearchSuggestion(input.focusIndex);
        } else if (input.view === "search" && input.searchFocusArea === "sources") {
          input.searchSourceRefs.current[input.focusIndex]?.click();
        } else if (input.view === "search") {
          const item = input.searchResults[input.focusIndex];
          if (item) {
            void input.openDetail(item, "search", input.focusIndex);
          }
        } else if (input.view === "history") {
          const item = input.historyItems[input.focusIndex];
          if (item) {
            if (input.isHistorySelectionMode) {
              input.toggleHistoryItem(item);
            } else {
              void input.resumeHistoryItem(item);
            }
          }
        } else if (input.view === "queue" && input.queueFocusArea === "title") {
          input.startPlaylistNameEditing();
        } else if (input.view === "queue" && input.queueFocusArea === "keyboard") {
          input.pressPlaylistKeyboardKey(input.focusIndex);
        } else if (input.view === "queue") {
          input.itemRefs.current[input.focusIndex]?.click();
        } else if (input.view === "live" && input.liveFocusArea === "groups") {
          const group = input.liveGroups[input.liveGroupFocusIndex];
          if (group) {
            if (group.id === input.selectedLiveGroupId && input.liveChannels.length > 0) {
              input.selectLiveChannel(input.liveChannels[0], 0);
            } else {
              input.selectLiveGroup(group, input.liveGroupFocusIndex);
            }
          }
        } else if (input.view === "live" && input.liveFocusArea === "programs") {
          const program = input.livePrograms[input.liveProgramFocusIndex];
          if (program) {
            input.selectLiveProgram(program, input.liveProgramFocusIndex);
          }
        } else if (input.view === "live" && input.liveFocusArea === "sources") {
          const source = input.liveSources[input.liveSourceFocusIndex];
          if (source) {
            void input.playLiveSource(source);
          }
        } else if (input.view === "live") {
          const channel = input.liveChannels[input.focusIndex];
          if (channel) {
            void input.playLive(channel, input.focusIndex);
          }
        } else if (input.view === "detail") {
          if (input.detailFocusArea === "actions") {
            if (input.detailActionFocusIndex === 0) {
              input.closeDetail();
            } else if (input.detailActionFocusIndex === 1) {
              input.toggleDetailFavorite();
            } else {
              input.detailActionRefs.current[input.detailActionFocusIndex]?.click();
            }
          } else if (input.detailFocusArea === "sources") {
            const match = input.detailSourceMatches[input.focusIndex];
            if (match) {
              void input.selectSourceMatch(match);
            }
          } else if (input.detailFocusArea === "lines") {
            const line = input.detailEpisodeLines[input.focusIndex];
            if (line) {
              input.selectDetailLine(line, input.focusIndex);
            }
          } else {
            const entry = input.detailEpisodeEntries[input.focusIndex];
            if (entry) {
              void input.playEpisode(entry.episode);
            }
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [input]);
}
