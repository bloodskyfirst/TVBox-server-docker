import type { MutableRefObject } from "react";
import type { Episode, MediaDetail, PlaybackProgress, Source } from "../shared/media";
import { DEFAULT_SUBSCRIPTION_ID, DEFAULT_SUBSCRIPTION_NAME } from "../shared/settings";
import type { Subscription } from "../shared/settings";
import { groupEpisodesByLine, type EpisodeLine, type EpisodeLineEntry } from "./episodeLines";
import type { DetailFocusArea } from "./navigation";
import { PosterImage } from "./PosterImage";
import type { DetailSourceMatch } from "./sourceSwitching";

interface DetailViewProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  backLabel: string;
  detail: MediaDetail | null;
  detailFocusArea: DetailFocusArea;
  episodeEntries?: EpisodeLineEntry[];
  episodeLines?: EpisodeLine[];
  focusIndex: number;
  isLoadingSourceMatches: boolean;
  isFavorite: boolean;
  isEpisodeSelectionMode: boolean;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  lineRefs?: MutableRefObject<Array<HTMLButtonElement | null>>;
  playbackProgress: PlaybackProgress[];
  playbackStatus: string;
  selectedEpisodeIds: string[];
  selectedLineId?: string;
  sourceMatchError: string | null;
  sourceMatchRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  sourceMatches: DetailSourceMatch[];
  sources: Source[];
  subscriptions: Subscription[];
  onBack(): void;
  onAddSelectedToQueue(): void | Promise<void>;
  onClearEpisodeSelection(): void;
  onFocusAction(index: number): void;
  onEnterEpisodeSelectionMode(): void;
  onOpenQueue(): void;
  onPreviewEpisode?(episode: Episode): void;
  onSelectLine?(line: EpisodeLine, index: number): void;
  onSelectSourceMatch(match: DetailSourceMatch): void;
  onToggleEpisodeSelection(episode: Episode): void;
  onToggleFavorite(): void | Promise<void>;
  onPlayEpisode(episode: Episode, index: number): void;
}

function formatSeconds(value: number): string {
  const safeValue = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  const hours = Math.floor(safeValue / 3600);
  const minutes = Math.floor((safeValue % 3600) / 60);
  const seconds = safeValue % 60;
  const paddedMinutes = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${paddedMinutes}:${paddedSeconds}` : `${paddedMinutes}:${paddedSeconds}`;
}

function fallbackSubscription(id: string): Subscription {
  return {
    enabled: true,
    healthStatus: "unknown",
    id,
    kind: "single",
    lastSyncAt: "",
    name: id === DEFAULT_SUBSCRIPTION_ID ? DEFAULT_SUBSCRIPTION_NAME : id,
    type: "tvbox2",
    url: ""
  };
}

function sourceTypeLabel(type: string | undefined): string {
  return type === "tvbox2" ? "TVBox2" : (type ?? "未知");
}

function sourceQualityLabel(value: number | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return `质量 ${Math.max(0, Math.min(100, Math.round(value)))}`;
}

function sourceSuccessRateLabel(value: number | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return `成功率 ${Math.max(0, Math.min(100, Math.round(value * 100)))}%`;
}

function sourceAvailableAtLabel(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return `最近可用 ${value}`;
  }
  return `最近可用 ${date.toISOString().slice(0, 10)}`;
}

function episodeMatchLabel(match: DetailSourceMatch): string | null {
  if (typeof match.episodeMatchCount === "number" && typeof match.episodeMatchTotal === "number" && match.episodeMatchTotal > 0) {
    return `匹配 ${Math.max(0, match.episodeMatchCount)}/${match.episodeMatchTotal} 集`;
  }

  if (typeof match.episodeCount === "number" && match.episodeCount > 0) {
    return `${match.episodeCount} 集`;
  }

  return null;
}

export function DetailView(props: DetailViewProps) {
  const selectedEpisodeIdSet = new Set(props.selectedEpisodeIds);

  if (!props.detail) {
    return (
      <section className="detail-view">
        <button className="ghost-button" type="button" onClick={props.onBack}>
          {props.backLabel}
        </button>
        <p className="empty-text">详情加载中</p>
      </section>
    );
  }

  const detail = props.detail;
  const subscriptionById = new Map(props.subscriptions.map((subscription) => [subscription.id, subscription]));
  const currentSource = props.sources.find(
    (source) => source.id === detail.sourceId && (source.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) === (detail.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID)
  );
  const currentSubscriptionId = detail.subscriptionId ?? currentSource?.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
  const currentSubscription = subscriptionById.get(currentSubscriptionId) ?? fallbackSubscription(currentSubscriptionId);
  const currentSourceName = currentSource?.name ?? detail.sourceId;
  const currentEpisodeCount = detail.episodes.length;
  const episodeLines = props.episodeLines ?? groupEpisodesByLine(detail.episodes);
  const selectedLine = episodeLines.find((line) => line.id === props.selectedLineId) ?? episodeLines[0];
  const episodeEntries = props.episodeEntries ?? selectedLine?.entries ?? [];

  return (
    <section className="detail-view" aria-label="影片详情">
      <div className="detail-actions">
        <button
          className="ghost-button"
          data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === 0}
          ref={(element) => {
            props.actionRefs.current[0] = element;
          }}
          tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === 0 ? 0 : -1}
          type="button"
          onClick={() => {
            props.onFocusAction(0);
            props.onBack();
          }}
        >
          {props.backLabel}
        </button>
        <button
          className="ghost-button favorite-button"
          data-active={props.isFavorite}
          data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === 1}
          ref={(element) => {
            props.actionRefs.current[1] = element;
          }}
          tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === 1 ? 0 : -1}
          type="button"
          onClick={() => {
            props.onFocusAction(1);
            props.onToggleFavorite();
          }}
        >
          {props.isFavorite ? "已收藏" : "收藏"}
        </button>
        {props.isEpisodeSelectionMode ? (
          <>
            <button
              className="ghost-button"
              data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === 2}
              disabled={props.selectedEpisodeIds.length === 0}
              ref={(element) => {
                props.actionRefs.current[2] = element;
              }}
              tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === 2 ? 0 : -1}
              type="button"
              onClick={props.onAddSelectedToQueue}
            >
              加入播放列表
            </button>
            <button
              className="ghost-button"
              data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === 3}
              ref={(element) => {
                props.actionRefs.current[3] = element;
              }}
              tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === 3 ? 0 : -1}
              type="button"
              onClick={props.onClearEpisodeSelection}
            >
              取消选择
            </button>
          </>
        ) : (
          <button
            className="ghost-button"
            data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === 2}
            ref={(element) => {
              props.actionRefs.current[2] = element;
            }}
            tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === 2 ? 0 : -1}
            type="button"
            onClick={props.onEnterEpisodeSelectionMode}
          >
            选择剧集
          </button>
        )}
        <button
          className="ghost-button"
          data-focused={props.detailFocusArea === "actions" && props.actionFocusIndex === (props.isEpisodeSelectionMode ? 4 : 3)}
          ref={(element) => {
            props.actionRefs.current[props.isEpisodeSelectionMode ? 4 : 3] = element;
          }}
          tabIndex={props.detailFocusArea === "actions" && props.actionFocusIndex === (props.isEpisodeSelectionMode ? 4 : 3) ? 0 : -1}
          type="button"
          onClick={props.onOpenQueue}
        >
          查看播放列表
        </button>
      </div>
      <div className="detail-main">
        <span className="detail-poster">
          <PosterImage coverUrl={props.detail.coverUrl} subtitle={props.detail.subtitle} tags={props.detail.tags} title={props.detail.title} />
        </span>
        <div className="detail-copy">
          <p className="kicker">{props.playbackStatus}</p>
          <h2>{props.detail.title}</h2>
          <p>{props.detail.description || props.detail.subtitle || "暂无简介"}</p>
          {props.detail.actor || props.detail.director || props.detail.area ? (
            <dl className="detail-credits" aria-label="影片资料">
              {props.detail.actor ? (
                <div>
                  <dt>演员</dt>
                  <dd>{props.detail.actor}</dd>
                </div>
              ) : null}
              {props.detail.director ? (
                <div>
                  <dt>导演</dt>
                  <dd>{props.detail.director}</dd>
                </div>
              ) : null}
              {props.detail.area ? (
                <div>
                  <dt>地区</dt>
                  <dd>{props.detail.area}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <section className="detail-version-card" aria-label="当前版本">
            <div className="detail-section-heading">
              <span>当前版本</span>
              <strong>{currentEpisodeCount} 集</strong>
            </div>
            <div className="detail-version-tags">
              <em>{currentSubscription.name}</em>
              <em>{currentSourceName}</em>
              <em>{sourceTypeLabel(currentSource?.type ?? currentSubscription.type)}</em>
            </div>
          </section>
          <section className="source-switch-card" aria-label="可播放版本">
            <div className="detail-section-heading">
              <span>可播放版本</span>
              <strong>{props.isLoadingSourceMatches ? "搜索中" : `${props.sourceMatches.length + 1} 个`}</strong>
            </div>
            {props.sourceMatchError ? <p className="error-text">{props.sourceMatchError}</p> : null}
            <div className="source-match-list">
              <article className="source-match-button detail-current-version" aria-label={`当前可播 ${currentSourceName}`}>
                <span>{currentSourceName}</span>
                <strong>当前可播</strong>
                <small className="source-match-tags">
                  <em>{currentSubscription.name}</em>
                  <em>{sourceTypeLabel(currentSource?.type ?? currentSubscription.type)}</em>
                  {sourceQualityLabel(currentSource?.qualityScore) ? <em>{sourceQualityLabel(currentSource?.qualityScore)}</em> : null}
                </small>
              </article>
              {props.sourceMatches.map((match, index) => {
                const subscriptionId = match.sourceSubscriptionId ?? match.item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
                const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
                const qualityLabel = sourceQualityLabel(match.sourceQualityScore);
                const matchLabel = episodeMatchLabel(match);
                const successRateLabel = sourceSuccessRateLabel(match.resolveSuccessRate);
                const availableAtLabel = sourceAvailableAtLabel(match.lastAvailableAt);
                return (
                  <button
                    aria-label={`换源到 ${match.sourceName} ${match.item.title}`}
                    className="source-match-button"
                    data-focused={props.detailFocusArea === "sources" && props.focusIndex === index}
                    key={`${match.sourceId}:${match.item.id}`}
                    ref={(element) => {
                      props.sourceMatchRefs.current[index] = element;
                    }}
                    tabIndex={props.detailFocusArea === "sources" && props.focusIndex === index ? 0 : -1}
                    type="button"
                    onClick={() => props.onSelectSourceMatch(match)}
                  >
                    <span>{match.sourceName}</span>
                    <strong>{match.item.subtitle || match.item.year || match.item.tags[0] || "可试播"}</strong>
                    <small className="source-match-tags">
                      <em>{subscription.name}</em>
                      <em>{sourceTypeLabel(match.sourceType ?? subscription.type)}</em>
                      {qualityLabel ? <em>{qualityLabel}</em> : null}
                      {matchLabel ? <em>{matchLabel}</em> : null}
                      {successRateLabel ? <em>{successRateLabel}</em> : null}
                      {availableAtLabel ? <em>{availableAtLabel}</em> : null}
                    </small>
                  </button>
                );
              })}
              {!props.isLoadingSourceMatches && props.sourceMatches.length === 0 ? <span className="source-match-empty">暂无其它源</span> : null}
            </div>
          </section>
          <section className="episode-line-card" aria-label="播放线路">
            <div className="detail-section-heading">
              <span>线路</span>
              <strong>{episodeLines.length} 条</strong>
            </div>
            {episodeLines.length > 0 ? (
              <div className="episode-line-list">
                {episodeLines.map((line, index) => {
                  const isSelected = line.id === selectedLine?.id;
                  return (
                    <button
                      aria-label={`线路 ${line.name} ${line.entries.length} 集${isSelected ? " 当前选择" : ""}`}
                      className="episode-line-button"
                      data-active={isSelected}
                      data-focused={props.detailFocusArea === "lines" && props.focusIndex === index}
                      key={line.id}
                      ref={(element) => {
                        if (props.lineRefs) {
                          props.lineRefs.current[index] = element;
                        }
                      }}
                      tabIndex={props.detailFocusArea === "lines" && props.focusIndex === index ? 0 : -1}
                      type="button"
                      onClick={() => props.onSelectLine?.(line, index)}
                    >
                      <span>{line.name}</span>
                      <small>{line.entries.length} 集</small>
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="source-match-empty">暂无播放线路</span>
            )}
          </section>
          <section className="episode-list-card" aria-label="播放剧集">
            <div className="detail-section-heading">
              <span>剧集</span>
              <strong>{episodeEntries.length} 集</strong>
            </div>
            <div className="episode-grid">
              {episodeEntries.map(({ episode }, index) => {
                const detailSubscriptionId = detail.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
                const progress = props.playbackProgress.find(
                  (item) =>
                    (item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) === detailSubscriptionId &&
                    (item.sourceId === undefined || item.sourceId === detail.sourceId) &&
                    item.mediaId === episode.mediaId &&
                    item.episodeId === episode.id &&
                    item.positionSeconds > 0
                );
                const isSelected = selectedEpisodeIdSet.has(episode.id);

                const episodeButton = (
                  <span className="episode-select-shell" key={episode.id}>
                    {props.isEpisodeSelectionMode ? (
                      <label className="episode-select">
                        <input
                          aria-label={`选择 ${episode.title}`}
                          checked={isSelected}
                          type="checkbox"
                          onChange={() => props.onToggleEpisodeSelection(episode)}
                        />
                      </label>
                    ) : null}
                    <button
                      aria-label={episode.title}
                      className="episode-button"
                      data-episode-id={episode.id}
                      data-focused={props.detailFocusArea === "episodes" && props.focusIndex === index}
                      data-selected={isSelected}
                      ref={(element) => {
                        props.itemRefs.current[index] = element;
                      }}
                      tabIndex={props.detailFocusArea === "episodes" && props.focusIndex === index ? 0 : -1}
                      type="button"
                      onFocus={() => props.onPreviewEpisode?.(episode)}
                      onMouseEnter={() => props.onPreviewEpisode?.(episode)}
                      onClick={() => (props.isEpisodeSelectionMode ? props.onToggleEpisodeSelection(episode) : props.onPlayEpisode(episode, index))}
                    >
                      <span>{episode.title}</span>
                      {progress ? (
                        <span className="episode-button-meta">
                          <small>已看 {formatSeconds(progress.positionSeconds)}</small>
                        </span>
                      ) : null}
                    </button>
                  </span>
                );

                return episodeButton;
              })}
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}
