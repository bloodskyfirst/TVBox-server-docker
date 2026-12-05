import type { MutableRefObject } from "react";
import type { WatchHistoryItem } from "../shared/media";
import { PosterImage } from "./PosterImage";

interface HistoryViewProps {
  focusIndex: number;
  items: WatchHistoryItem[];
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  isSelectionMode: boolean;
  message?: string | null;
  selectedKeys: string[];
  onClearSelection(): void;
  onDeleteSelected(): void;
  onEnterSelectionMode(): void;
  onResume(item: WatchHistoryItem): void;
  onSelectAll(): void;
  onToggleItem(item: WatchHistoryItem): void;
}

function historyKey(item: WatchHistoryItem): string {
  return `${item.sourceId}:${item.id}`;
}

function formatWatchedAt(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return "未知时间";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

export function HistoryView(props: HistoryViewProps) {
  const selectedKeySet = new Set(props.selectedKeys);
  const allSelected = props.items.length > 0 && props.items.every((item) => selectedKeySet.has(historyKey(item)));

  return (
    <section className="history-view" aria-label="播放历史">
      <div className="history-toolbar">
        <span aria-live="polite">{props.selectedKeys.length > 0 ? `${props.selectedKeys.length} 已选` : `${props.items.length} 条`}</span>
        <div className="history-toolbar-actions">
          {props.isSelectionMode ? (
            <>
              <button
                className="ghost-button"
                disabled={props.items.length === 0}
                type="button"
                onClick={allSelected ? props.onClearSelection : props.onSelectAll}
              >
                {allSelected ? "取消全选" : "全选"}
              </button>
              <button className="ghost-button" disabled={props.selectedKeys.length === 0} type="button" onClick={props.onDeleteSelected}>
                删除选中
              </button>
              <button className="ghost-button" type="button" onClick={props.onClearSelection}>
                取消
              </button>
            </>
          ) : (
            <button className="ghost-button" disabled={props.items.length === 0} type="button" onClick={props.onEnterSelectionMode}>
              选择
            </button>
          )}
        </div>
      </div>

      {props.items.length > 0 ? (
        <div className="history-card-grid">
          {props.items.map((item, index) => {
            const key = historyKey(item);
            const isSelected = selectedKeySet.has(key);
            const isFocused = props.focusIndex === index;
            return (
              <article aria-label={`历史卡片 ${item.title}`} className="history-card" data-selected={isSelected} key={key}>
                {props.isSelectionMode ? (
                  <label className="history-select">
                    <input
                      aria-label={`选择 ${item.title}`}
                      checked={isSelected}
                      type="checkbox"
                      onChange={() => props.onToggleItem(item)}
                    />
                  </label>
                ) : null}
                <span className="poster-frame history-poster">
                  <PosterImage coverUrl={item.coverUrl} subtitle={item.subtitle} tags={item.tags} title={item.title} />
                </span>
                <span className="history-card-main">
                  <strong>{item.title}</strong>
                  <span>{item.episodeTitle}</span>
                  <time dateTime={item.watchedAt}>{formatWatchedAt(item.watchedAt)}</time>
                </span>
                <button
                  aria-label={`继续播放 ${item.title}`}
                  className="ghost-button history-resume-button"
                  data-focused={isFocused}
                  ref={(element) => {
                    props.itemRefs.current[index] = element;
                  }}
                  type="button"
                  onClick={() => props.onResume(item)}
                >
                  继续播放
                </button>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="empty-text">暂无播放历史</p>
      )}

      {props.message ? <p className="history-message">{props.message}</p> : null}
    </section>
  );
}
