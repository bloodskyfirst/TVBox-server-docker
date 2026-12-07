import type { MutableRefObject } from "react";
import type { MediaCategory, MediaItem, Source } from "../shared/media";
import type { HomeFocusArea } from "./navigation";
import type { HomeTile } from "./homeTiles";
import { PosterImage } from "./PosterImage";
import type { HomeShelfContent } from "./useMediaCatalog";

interface HomeViewProps {
  categories: MediaCategory[];
  favorites: MediaItem[];
  focusIndex: number;
  homeFocusArea: HomeFocusArea;
  homeCategoryTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  homeShelves: HomeShelfContent[];
  homeSourceTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  homeShelfTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  isLoadingRecommendations: boolean;
  selectedCategoryId?: string;
  selectedHomeShelfIndex: number;
  selectedSubscriptionId?: string;
  selectedSourceId: string;
  sources: Source[];
  tileRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  tiles: HomeTile[];
  onFocusTile(index: number): void;
  onOpenHomeItem(item: MediaItem, index: number): void;
  onSelectHomeCategory(categoryId: string, index: number): void;
  onSelectHomeShelf(index: number): void;
  onSelectHomeSource(source: Source, index: number): void;
}

export function HomeView(props: HomeViewProps) {
  const activeShelfIndex = Math.max(0, Math.min(props.selectedHomeShelfIndex, props.homeShelves.length - 1));
  const activeShelf = props.homeShelves[activeShelfIndex];
  const activeShelfItemCount = activeShelf?.items.length ?? 0;
  const favoriteOffset = activeShelfItemCount;
  const activeCategoryId = props.selectedCategoryId ?? activeShelf?.categoryId ?? "";
  const sourceOptions = props.sources.filter((source) => source.enabled);

  const renderMediaCard = (
    item: MediaItem,
    absoluteIndex: number,
    meta: string,
    onClick: (item: MediaItem, absoluteIndex: number) => void = props.onOpenHomeItem
  ) => (
    <button
      aria-label={item.title}
      className="media-card recommendation-card"
      data-focused={props.homeFocusArea === "recommendations" && props.focusIndex === absoluteIndex}
      key={`${item.subscriptionId ?? "default"}:${item.sourceId}:${item.id}:${absoluteIndex}`}
      ref={(element) => {
        props.itemRefs.current[absoluteIndex] = element;
      }}
      tabIndex={props.homeFocusArea === "recommendations" && props.focusIndex === absoluteIndex ? 0 : -1}
      type="button"
      onClick={() => onClick(item, absoluteIndex)}
    >
      <span className="poster-frame">
        <PosterImage coverUrl={item.coverUrl} sourceName={meta} subtitle={item.subtitle} tags={item.tags} title={item.title} />
      </span>
      <span className="media-title">{item.title}</span>
      <span className="media-meta">{meta}</span>
    </button>
  );

  return (
    <section className="home-view" aria-label="首页">
      <nav className="home-primary-nav" aria-label="首页入口">
        {props.tiles.map((tile, index) => {
          const isSearchTile = tile.kind === "search";

          return (
            <button
              aria-label={tile.title}
              key={tile.id}
              ref={(element) => {
                props.tileRefs.current[index] = element;
              }}
              type="button"
              className={`tile tile-${tile.tone}${isSearchTile ? " tile-search" : ""}`}
              data-focused={props.homeFocusArea === "tiles" && props.focusIndex === index}
              tabIndex={props.homeFocusArea === "tiles" && props.focusIndex === index ? 0 : -1}
              onClick={() => {
                props.onFocusTile(index);
                void tile.onSelect?.();
              }}
            >
              {isSearchTile ? (
                <span className="home-search-field" aria-hidden="true">
                  <span className="home-search-placeholder">影视搜索</span>
                  <span className="home-search-icon" />
                </span>
              ) : (
                <>
                  <span className="tile-title">{tile.title}</span>
                  <span className="tile-body">{tile.body}</span>
                  <span className="tile-action">{tile.action}</span>
                </>
              )}
            </button>
          );
        })}
      </nav>

      <div className="home-content-shell">
        <div className="home-shelf-stack">
          {props.homeShelves.length > 0 ? (
            <div className="home-shelf-tabs" role="tablist" aria-label="首页分类">
              {props.homeShelves.map((shelf, index) => (
                <button
                  aria-label={shelf.name}
                  aria-selected={activeShelfIndex === index}
                  className="home-shelf-tab"
                  data-focused={props.homeFocusArea === "shelfTabs" && props.focusIndex === index}
                  key={shelf.id}
                  ref={(element) => {
                    props.homeShelfTabRefs.current[index] = element;
                  }}
                  role="tab"
                  tabIndex={props.homeFocusArea === "shelfTabs" && props.focusIndex === index ? 0 : -1}
                  type="button"
                  onClick={() => props.onSelectHomeShelf(index)}
                >
                  <span>{shelf.name}</span>
                </button>
              ))}
            </div>
          ) : null}

          {activeShelf?.isDefault ? (
            <div className="home-source-stack" aria-label="影视源选择">
              <div className="home-source-tabs" role="tablist" aria-label="影视内容源">
                {sourceOptions.map((source, index) => (
                  <button
                    aria-label={source.lastResolveError ? `${source.name} · 异常` : source.name}
                    aria-selected={source.id === props.selectedSourceId && source.subscriptionId === props.selectedSubscriptionId}
                    className="home-source-tab"
                    data-focused={props.homeFocusArea === "shelfSources" && props.focusIndex === index}
                    data-health={source.lastResolveError ? "failed" : undefined}
                    key={`${source.subscriptionId ?? "default"}:${source.id}`}
                    ref={(element) => {
                      props.homeSourceTabRefs.current[index] = element;
                    }}
                    role="tab"
                    tabIndex={props.homeFocusArea === "shelfSources" && props.focusIndex === index ? 0 : -1}
                    type="button"
                    onClick={() => props.onSelectHomeSource(source, index)}
                  >
                    <span>{source.name}</span>
                    {source.lastResolveError ? (
                      <em className="home-source-health" title={source.lastResolveError}>
                        异常
                      </em>
                    ) : null}
                  </button>
                ))}
              </div>
              {props.categories.length > 0 ? (
                <div className="home-source-category-tabs" role="tablist" aria-label="影视源分类">
                  {props.categories.map((category, index) => (
                    <button
                      aria-label={category.name}
                      aria-selected={category.id === activeCategoryId}
                      className="home-source-category-tab"
                      data-focused={props.homeFocusArea === "shelfCategories" && props.focusIndex === index}
                      key={category.id}
                      ref={(element) => {
                        props.homeCategoryTabRefs.current[index] = element;
                      }}
                      role="tab"
                      tabIndex={props.homeFocusArea === "shelfCategories" && props.focusIndex === index ? 0 : -1}
                      type="button"
                      onClick={() => props.onSelectHomeCategory(category.id, index)}
                    >
                      <span>{category.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeShelf ? (
            <section className="recommendation-section home-shelf" aria-label={activeShelf.name} key={activeShelf.id}>
              {activeShelf.error ? <p className="error-text">{activeShelf.error}</p> : null}
              <div className="recommendation-grid home-shelf-rail">
                {activeShelf.items.map((item, index) =>
                  renderMediaCard(item, index, item.subtitle || item.year || item.tags[0] || activeShelf.categoryName || "可播放")
                )}
              </div>
            </section>
          ) : null}
          {!props.isLoadingRecommendations && activeShelfItemCount === 0 ? <p className="empty-text">暂无推荐</p> : null}
        </div>

        {props.favorites.length > 0 ? (
          <section className="recommendation-section" aria-label="我的收藏">
            <div className="recommendation-heading">
              <span>我的收藏</span>
              <strong>{props.favorites.length} 部</strong>
            </div>
            <div className="recommendation-grid">
              {props.favorites.map((item, index) => renderMediaCard(item, favoriteOffset + index, item.subtitle || item.year || item.tags[0] || "已收藏"))}
            </div>
          </section>
        ) : null}
      </div>
    </section>
  );
}
