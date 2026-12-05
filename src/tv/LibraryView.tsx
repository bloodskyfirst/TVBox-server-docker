import type { CSSProperties, MutableRefObject } from "react";
import type { MediaCategory, MediaItem, Source } from "../shared/media";
import { PosterImage } from "./PosterImage";
import { TvSelect } from "./components/TvControls";
import type { LibraryFolderEntry } from "./useMediaCatalog";

interface LibraryViewProps {
  categories: MediaCategory[];
  categoryFocusIndex: number;
  categoryRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  error: string | null;
  focusIndex: number;
  isCategoryFocusActive: boolean;
  isFilterFocusActive: boolean;
  isLoading: boolean;
  isMediaFocusActive: boolean;
  isPagerFocusActive: boolean;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  filterFocusIndex: number;
  filterRefs: MutableRefObject<Array<HTMLSelectElement | null>>;
  folderStack: LibraryFolderEntry[];
  items: MediaItem[];
  page: number;
  pagerFocusIndex: number;
  pagerRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  selectedCategoryId?: string;
  selectedFilters: Record<string, string>;
  selectedSource?: Source;
  onBack(): void;
  onNextPage(): void;
  onOpenSearch(): void;
  onOpenDetail(item: MediaItem, index: number): void;
  onPreviousPage(): void;
  onSelectCategory(categoryId: string, index: number): void;
  onSelectFilter(key: string, value: string, index: number): void;
}

export function LibraryView(props: LibraryViewProps) {
  const selectedCategory = props.categories.find((category) => category.id === props.selectedCategoryId);
  const categoryFilters = props.folderStack.length === 0 ? (selectedCategory?.filters ?? []) : [];
  return (
    <section className="library-view" aria-label="影视库">
      <div className="library-toolbar">
        <div>
          <span>
            {props.selectedSource?.name ?? "未选择源"}
            {props.folderStack.length > 0 ? ` / ${props.folderStack.map((folder) => folder.name).join(" / ")}` : ""}
          </span>
          <strong>{props.isLoading ? "同步中" : `${props.items.length} 部`}</strong>
        </div>
        <button className="ghost-button" type="button" onClick={props.onOpenSearch}>
          搜索
        </button>
      </div>
      <div className="category-row">
        {props.categories.map((category, index) => (
          <button
            className="category-button"
            data-focused={props.isCategoryFocusActive && props.categoryFocusIndex === index}
            data-selected={category.id === props.selectedCategoryId}
            key={category.id}
            ref={(element) => {
              props.categoryRefs.current[index] = element;
            }}
            tabIndex={props.isCategoryFocusActive && props.categoryFocusIndex === index ? 0 : -1}
            type="button"
            onClick={() => props.onSelectCategory(category.id, index)}
          >
            {category.name}
          </button>
        ))}
      </div>
      {categoryFilters.length > 0 ? (
        <div className="library-filter-row" aria-label="分类筛选">
          {categoryFilters.map((filter, index) => (
            <TvSelect
              fieldAriaLabel={`${filter.name}筛选`}
              fieldClassName="library-filter-field"
              focused={props.isFilterFocusActive && props.filterFocusIndex === index}
              key={filter.key}
              label={filter.name}
              ref={(element) => {
                props.filterRefs.current[index] = element;
              }}
              value={props.selectedFilters[filter.key] ?? filter.initialValue ?? filter.options[0]?.value ?? ""}
              onChange={(event) => props.onSelectFilter(filter.key, event.currentTarget.value, index)}
            >
              {filter.options.map((option) => (
                <option key={`${filter.key}:${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </TvSelect>
          ))}
        </div>
      ) : null}
      <div className="pager-row" aria-label="分页">
        <button
          aria-disabled={props.page <= 1}
          className="pager-button"
          data-disabled={props.page <= 1}
          data-focused={props.isPagerFocusActive && props.pagerFocusIndex === 0}
          ref={(element) => {
            props.pagerRefs.current[0] = element;
          }}
          tabIndex={props.isPagerFocusActive && props.pagerFocusIndex === 0 ? 0 : -1}
          type="button"
          onClick={props.onPreviousPage}
        >
          上一页
        </button>
        <span>第 {props.page} 页</span>
        <button
          className="pager-button"
          data-focused={props.isPagerFocusActive && props.pagerFocusIndex === 1}
          ref={(element) => {
            props.pagerRefs.current[1] = element;
          }}
          tabIndex={props.isPagerFocusActive && props.pagerFocusIndex === 1 ? 0 : -1}
          type="button"
          onClick={props.onNextPage}
        >
          下一页
        </button>
      </div>
      {props.error ? <p className="error-text">{props.error}</p> : null}
      <div className="media-grid">
        {props.items.map((item, index) => (
          <button
            className="media-card"
            data-kind={item.kind}
            data-focused={props.isMediaFocusActive && props.focusIndex === index}
            key={item.id}
            ref={(element) => {
              props.itemRefs.current[index] = element;
            }}
            tabIndex={props.isMediaFocusActive && props.focusIndex === index ? 0 : -1}
            type="button"
            onClick={() => props.onOpenDetail(item, index)}
            style={
              (item.style ?? selectedCategory?.style)
                ? ({ "--media-card-ratio": String((item.style ?? selectedCategory?.style)?.ratio) } as CSSProperties)
                : undefined
            }
          >
            <span className="poster-frame">
              <PosterImage coverUrl={item.coverUrl} subtitle={item.subtitle} tags={item.tags} title={item.title} />
            </span>
            <span className="media-title">{item.title}</span>
            <span className="media-meta">{item.kind === "folder" ? "打开目录" : item.subtitle || item.year || item.tags[0] || "可播放"}</span>
          </button>
        ))}
      </div>
      {!props.isLoading && props.items.length === 0 && !props.error ? <p className="empty-text">暂无影片</p> : null}
    </section>
  );
}
