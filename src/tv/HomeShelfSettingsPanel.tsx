import { useEffect, useMemo, useState, type KeyboardEvent, type MutableRefObject } from "react";
import {
  buildSourceScopeKey,
  DEFAULT_HOME_SHELF_ID,
  DEFAULT_HOME_SHELF_NAME,
  isBrowsableMediaSource,
  type HomeShelf,
  type MediaCategory,
  type Source
} from "../shared/media";
import type { SettingsFocusArea } from "./navigation";

interface HomeShelfSettingsPanelProps {
  categories: MediaCategory[];
  categoryId: string;
  enabled: boolean;
  isLoadingCategories: boolean;
  isDefaultShelfSelected: boolean;
  message: string | null;
  nameDraft: string;
  selectedId: string;
  settingsActionFocusIndex: number;
  settingsActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  settingsFocusArea: SettingsFocusArea;
  shelves: HomeShelf[];
  sourceId: string;
  sources: Source[];
  onCategoryChange(value: string): void;
  onCreateDraft(): void;
  onDelete(): void;
  onEnabledChange(value: boolean): void;
  onMove(direction: "down" | "up"): void;
  onNameDraftChange(value: string): void;
  onSave(): void;
  onSelectShelf(id: string, index: number): void;
  onSourceChange(value: string): void;
}

function normalizeSourceSearch(value: string) {
  return value.trim().toLowerCase();
}

export function HomeShelfSettingsPanel(props: HomeShelfSettingsPanelProps) {
  const selectedShelf = props.isDefaultShelfSelected ? undefined : props.shelves.find((shelf) => shelf.id === props.selectedId);
  const actionOffset = props.shelves.length + 1;
  const enabledSources = useMemo(() => props.sources.filter(isBrowsableMediaSource), [props.sources]);
  const selectedSource = enabledSources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === props.sourceId);
  const [sourceSearchValue, setSourceSearchValue] = useState("");
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
  const sourceSearchQuery = sourceSearchValue === selectedSource?.name ? "" : normalizeSourceSearch(sourceSearchValue);
  const visibleSourceOptions = useMemo(() => {
    if (!sourceSearchQuery) {
      return enabledSources;
    }

    return enabledSources.filter((source) => {
      const sourceName = source.name.toLowerCase();
      const sourceId = source.id.toLowerCase();
      return sourceName.includes(sourceSearchQuery) || sourceId.includes(sourceSearchQuery);
    });
  }, [enabledSources, sourceSearchQuery]);

  useEffect(() => {
    setSourceSearchValue(selectedSource?.name ?? "");
  }, [selectedSource?.name]);

  const findSourceBySearch = (value: string) => {
    const normalizedValue = normalizeSourceSearch(value);
    return enabledSources.find((source) => source.name.toLowerCase() === normalizedValue || source.id.toLowerCase() === normalizedValue);
  };

  const selectSource = (source: Source) => {
    setSourceSearchValue(source.name);
    setIsSourceMenuOpen(false);
    const sourceKey = buildSourceScopeKey(source.id, source.subscriptionId);
    if (sourceKey !== props.sourceId) {
      props.onSourceChange(sourceKey);
    }
  };

  const handleSourceSearchChange = (value: string) => {
    setSourceSearchValue(value);
    setIsSourceMenuOpen(true);
    const matchedSource = findSourceBySearch(value);
    const matchedSourceKey = matchedSource ? buildSourceScopeKey(matchedSource.id, matchedSource.subscriptionId) : "";
    if (matchedSource && matchedSourceKey !== props.sourceId) {
      props.onSourceChange(matchedSourceKey);
    }
  };

  const handleSourceSearchBlur = () => {
    const matchedSource = findSourceBySearch(sourceSearchValue);
    setSourceSearchValue(matchedSource?.name ?? selectedSource?.name ?? "");
    setIsSourceMenuOpen(false);
  };

  const handleSourceSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setIsSourceMenuOpen(false);
      return;
    }

    if (event.key === "Enter" && visibleSourceOptions.length === 1) {
      event.preventDefault();
      selectSource(visibleSourceOptions[0]);
    }
  };

  return (
    <div className="settings-grid home-shelf-settings-grid">
      <section className="settings-card home-shelf-list-card" aria-label="首页分类架">
        <div className="panel-heading">
          <span>首页分类</span>
          <strong>{props.shelves.length + 1} 个</strong>
        </div>
        <div className="home-shelf-list">
          <button
            aria-label={`${DEFAULT_HOME_SHELF_NAME} 首页默认入口`}
            className="home-shelf-row"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === 0}
            data-selected={props.selectedId === DEFAULT_HOME_SHELF_ID}
            ref={(element) => {
              props.settingsActionRefs.current[0] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === 0 ? 0 : -1}
            type="button"
            onClick={() => props.onSelectShelf(DEFAULT_HOME_SHELF_ID, 0)}
          >
            <span>
              <strong>{DEFAULT_HOME_SHELF_NAME}</strong>
              <span>首页默认入口</span>
            </span>
            <em>固定</em>
          </button>
          {props.shelves.map((shelf, index) => (
            <button
              aria-label={`${shelf.name} ${shelf.categoryName}`}
              className="home-shelf-row"
              data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === index + 1}
              data-selected={props.selectedId === shelf.id}
              key={shelf.id}
              ref={(element) => {
                props.settingsActionRefs.current[index + 1] = element;
              }}
              tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === index + 1 ? 0 : -1}
              type="button"
              onClick={() => props.onSelectShelf(shelf.id, index + 1)}
            >
              <span>
                <strong>{shelf.name}</strong>
                <span>{shelf.categoryName}</span>
              </span>
              <em>{shelf.enabled ? "启用" : "停用"}</em>
            </button>
          ))}
        </div>
        {props.shelves.length === 0 ? <p className="empty-text">暂无自定义首页分类，可新增其它分类；影视入口始终固定保留</p> : null}
        <div className="settings-actions home-shelf-sort-actions">
          <button
            className="ghost-button"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset}
            ref={(element) => {
              props.settingsActionRefs.current[actionOffset] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset ? 0 : -1}
            type="button"
            onClick={props.onCreateDraft}
          >
            新增
          </button>
          <button
            className="ghost-button"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 1}
            disabled={!selectedShelf}
            ref={(element) => {
              props.settingsActionRefs.current[actionOffset + 1] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 1 ? 0 : -1}
            type="button"
            onClick={() => props.onMove("up")}
          >
            上移
          </button>
          <button
            className="ghost-button"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 2}
            disabled={!selectedShelf}
            ref={(element) => {
              props.settingsActionRefs.current[actionOffset + 2] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 2 ? 0 : -1}
            type="button"
            onClick={() => props.onMove("down")}
          >
            下移
          </button>
        </div>
      </section>

      <section className="settings-card home-shelf-edit-card" aria-label="首页分类编辑">
        <div className="panel-heading">
          <span>{props.isDefaultShelfSelected ? "影视默认展示" : selectedShelf ? "修改分类" : "新增分类"}</span>
          <strong>{selectedSource?.name ?? "未选择源"}</strong>
        </div>
        {props.isDefaultShelfSelected ? <p className="settings-hint">影视是首页固定入口，只能设置默认内容源和源分类。</p> : null}
        <label htmlFor="home-shelf-name">显示名称</label>
        <input
          aria-label="首页分类名称"
          disabled={props.isDefaultShelfSelected}
          id="home-shelf-name"
          type="text"
          value={props.nameDraft}
          onChange={(event) => props.onNameDraftChange(event.target.value)}
        />
        <label htmlFor="home-shelf-source">内容源</label>
        <div className="source-combobox">
          <input
            aria-autocomplete="list"
            aria-controls="home-shelf-source-options"
            aria-expanded={isSourceMenuOpen}
            aria-label="首页分类源"
            id="home-shelf-source"
            placeholder="搜索源名称或 ID"
            role="combobox"
            type="text"
            value={sourceSearchValue}
            onBlur={handleSourceSearchBlur}
            onChange={(event) => handleSourceSearchChange(event.target.value)}
            onFocus={() => setIsSourceMenuOpen(true)}
            onKeyDown={handleSourceSearchKeyDown}
          />
          {isSourceMenuOpen ? (
            <div aria-label="首页分类源候选" className="source-combobox-menu" id="home-shelf-source-options" role="listbox">
              {visibleSourceOptions.length > 0 ? (
                visibleSourceOptions.map((source) => (
                  <button
                    aria-selected={buildSourceScopeKey(source.id, source.subscriptionId) === props.sourceId}
                    className="source-combobox-option"
                    key={buildSourceScopeKey(source.id, source.subscriptionId)}
                    role="option"
                    tabIndex={-1}
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectSource(source);
                    }}
                  >
                    <span>{source.name}</span>
                    <em>{source.id}</em>
                  </button>
                ))
              ) : (
                <div className="source-combobox-empty" role="option">
                  没有匹配的源
                </div>
              )}
            </div>
          ) : null}
        </div>
        <label htmlFor="home-shelf-category">源分类</label>
        <select
          aria-label="首页源分类"
          disabled={props.isLoadingCategories}
          id="home-shelf-category"
          value={props.categoryId}
          onChange={(event) => props.onCategoryChange(event.target.value)}
        >
          {props.categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
        {props.isDefaultShelfSelected ? null : (
          <label className="checkbox-row">
            <input checked={props.enabled} type="checkbox" onChange={(event) => props.onEnabledChange(event.target.checked)} />
            启用这个首页分类
          </label>
        )}
        <div className="settings-actions">
          <button
            className="ghost-button"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 3}
            ref={(element) => {
              props.settingsActionRefs.current[actionOffset + 3] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 3 ? 0 : -1}
            type="button"
            onClick={props.onSave}
          >
            {props.isDefaultShelfSelected ? "保存默认展示" : "保存分类"}
          </button>
          <button
            className="ghost-button"
            data-focused={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 4}
            disabled={!selectedShelf}
            ref={(element) => {
              props.settingsActionRefs.current[actionOffset + 4] = element;
            }}
            tabIndex={props.settingsFocusArea === "homeShelves" && props.settingsActionFocusIndex === actionOffset + 4 ? 0 : -1}
            type="button"
            onClick={props.onDelete}
          >
            删除分类
          </button>
        </div>
        {props.message ? <p className="settings-message">{props.message}</p> : null}
      </section>
    </div>
  );
}
