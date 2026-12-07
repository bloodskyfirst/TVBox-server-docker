import { useCallback, type MutableRefObject } from "react";
import {
  buildSourceScopeKey,
  type PlaybackPlaylistState,
  type PlaybackQueue,
  type PlaybackQueueItem,
  type PlaybackQueueMode,
  type Source
} from "../shared/media";
import type { QueueFocusArea } from "./navigation";
import { PinyinSearchInputProvider } from "./PinyinSearchInputProvider";
import { PosterImage } from "./PosterImage";
import { ScreenKeyboard } from "./ScreenKeyboard";

interface QueueViewProps {
  focusIndex: number;
  isPlaylistKeyboardOpen?: boolean;
  isPlaylistNameEditing?: boolean;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  keyboardRefs?: MutableRefObject<Array<HTMLButtonElement | null>>;
  message?: string | null;
  playlistNameInput?: string;
  playlists?: PlaybackPlaylistState;
  queue: PlaybackQueue;
  queueFocusArea?: QueueFocusArea;
  sources?: Source[];
  titleInputRef?: MutableRefObject<HTMLInputElement | null>;
  titleTriggerRef?: MutableRefObject<HTMLButtonElement | null>;
  onBack(): void;
  onClear(): void | Promise<void>;
  onClosePlaylistKeyboard?(): void;
  onCreatePlaylist?(name: string): void | Promise<void>;
  onDeletePlaylist?(): void | Promise<void>;
  onModeChange(mode: PlaybackQueueMode): void | Promise<void>;
  onMoveItem?(item: PlaybackQueueItem, direction: "down" | "up"): void | Promise<void>;
  onPlaylistKeyboardKey?(key: string, index: number, options?: { focusKeyboard?: boolean }): void;
  onPlaylistNameInputChange?(name: string): void;
  onPlayItem(item: PlaybackQueueItem, index: number): void | Promise<void>;
  onRemoveItem(item: PlaybackQueueItem): void | Promise<void>;
  onRenamePlaylist?(name: string): void | Promise<void>;
  onStartPlaylistNameEditing?(): void;
  onSwitchPlaylist?(playlistId: string): void | Promise<void>;
}

const MODE_LABELS: Record<PlaybackQueueMode, string> = {
  loop: "循环播放",
  sequence: "顺序播放",
  shuffle: "随机播放"
};

function sourceHealthLabel(source: Source | undefined): string {
  const score = typeof source?.qualityScore === "number" && Number.isFinite(source.qualityScore)
    ? Math.max(0, Math.min(100, Math.round(source.qualityScore)))
    : null;
  const hasError = Boolean(source?.lastResolveError) || ((source?.resolveFailureCount ?? 0) > 0 && (source?.resolveSuccessCount ?? 0) === 0);
  const label = hasError ? "异常" : score !== null ? "健康" : "未知";
  return score === null ? label : `${label} ${score}`;
}

function canTrySwitchSource(source: Source | undefined): boolean {
  return Boolean(source?.lastResolveError) || ((source?.resolveFailureCount ?? 0) > 0 && (source?.resolveSuccessCount ?? 0) === 0);
}

export function QueueView(props: QueueViewProps) {
  const playlistNameInput = props.playlistNameInput ?? "";
  const playlists = props.playlists;
  const canDeletePlaylist = (playlists?.playlists.length ?? 0) > 1;
  const sourceById = new Map(
    (props.sources ?? []).map((source) => [buildSourceScopeKey(source.id, source.subscriptionId), source])
  );
  const queueFocusArea = props.queueFocusArea ?? "items";
  const isPlaylistNameEditing = props.isPlaylistNameEditing === true;
  const isPlaylistKeyboardOpen = props.isPlaylistKeyboardOpen === true;
  const fallbackKeyboardRefs = { current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>;
  const keyboardRefs = props.keyboardRefs ?? fallbackKeyboardRefs;
  const focusPlaylistTitleInput = useCallback((element: HTMLInputElement | null) => {
    if (props.titleInputRef) {
      props.titleInputRef.current = element;
    }

    if (!element) {
      return;
    }

    element.focus();
    try {
      element.setSelectionRange(element.value.length, element.value.length);
    } catch {
      // 电视 WebView 可能不支持选区 API，聚焦成功即可继续输入。
    }
    document.dispatchEvent(new Event("selectionchange"));
  }, [props.titleInputRef]);

  return (
    <section className="queue-view" aria-label="播放列表">
      {playlists ? (
        <div className="queue-playlist-panel">
          <div className="queue-playlist-heading">
            <span>播放列表</span>
            {isPlaylistNameEditing ? (
              <PinyinSearchInputProvider inputSelector="#playlist-name-input" onValueChange={(value) => props.onPlaylistNameInputChange?.(value)}>
                <input
                  aria-label="播放列表名称"
                  autoFocus
                  className="queue-playlist-name-input"
                  id="playlist-name-input"
                  placeholder="播放列表名称"
                  ref={focusPlaylistTitleInput}
                  type="text"
                  value={playlistNameInput}
                  onChange={(event) => props.onPlaylistNameInputChange?.(event.currentTarget.value)}
                />
              </PinyinSearchInputProvider>
            ) : (
              <button
                aria-label={`播放列表名称 ${playlistNameInput || "未命名"}`}
                className="queue-playlist-name-trigger"
                data-focused={queueFocusArea === "title"}
                ref={props.titleTriggerRef}
                type="button"
                onClick={props.onStartPlaylistNameEditing}
              >
                <span>名称</span>
                <strong>{playlistNameInput || "未命名"}</strong>
              </button>
            )}
          </div>
          <div className="queue-playlist-tabs" role="tablist" aria-label="播放列表">
            {playlists.playlists.map((playlist) => (
              <button
                aria-selected={playlist.id === playlists.currentPlaylistId}
                className="ghost-button"
                data-active={playlist.id === playlists.currentPlaylistId}
                key={playlist.id}
                role="tab"
                type="button"
                onClick={() => props.onSwitchPlaylist?.(playlist.id)}
              >
                {playlist.name}
              </button>
            ))}
          </div>
          <div className="queue-playlist-actions">
            <button className="ghost-button" disabled={!playlistNameInput.trim()} type="button" onClick={() => props.onCreatePlaylist?.(playlistNameInput)}>
              新建播放列表
            </button>
            <button className="ghost-button" disabled={!playlistNameInput.trim()} type="button" onClick={() => props.onRenamePlaylist?.(playlistNameInput)}>
              重命名播放列表
            </button>
            <button className="ghost-button" disabled={!canDeletePlaylist} type="button" onClick={() => props.onDeletePlaylist?.()}>
              删除播放列表
            </button>
          </div>
          {isPlaylistKeyboardOpen ? (
            <ScreenKeyboard
              ariaLabel="播放列表键盘"
              focusIndex={props.focusIndex}
              isFocused={queueFocusArea === "keyboard"}
              keyboardRefs={keyboardRefs}
              submitKeyLabel="完成"
              onClose={() => props.onClosePlaylistKeyboard?.()}
              onKey={(key, index, options) => props.onPlaylistKeyboardKey?.(key, index, options)}
            />
          ) : null}
        </div>
      ) : null}
      <div className="queue-toolbar">
        <span aria-live="polite">{props.queue.items.length > 0 ? `${props.queue.items.length} 项` : "列表为空"}</span>
        <div className="queue-toolbar-actions">
          {(Object.keys(MODE_LABELS) as PlaybackQueueMode[]).map((mode) => (
            <button
              aria-pressed={props.queue.mode === mode}
              className="ghost-button"
              data-active={props.queue.mode === mode}
              key={mode}
              type="button"
              onClick={() => props.onModeChange(mode)}
            >
              {MODE_LABELS[mode]}
            </button>
          ))}
          <button className="ghost-button" disabled={props.queue.items.length === 0} type="button" onClick={props.onClear}>
            清空
          </button>
          <button className="ghost-button" type="button" onClick={props.onBack}>
            返回
          </button>
        </div>
      </div>

      {props.queue.items.length > 0 ? (
        <div className="queue-item-list">
          {props.queue.items.map((item, index) => {
            const source = sourceById.get(buildSourceScopeKey(item.sourceId, item.subscriptionId));
            const healthLabel = sourceHealthLabel(source);
            const showSwitchHint = canTrySwitchSource(source);
            return (
              <article
                aria-label={`播放列表项 ${item.title} ${item.episodeTitle}`}
                className="queue-item"
                data-current={index === props.queue.currentIndex}
                key={item.id}
              >
                <span className="queue-item-order">{index + 1}</span>
                <span className="poster-frame queue-poster">
                  <PosterImage coverUrl={item.coverUrl} sourceName={item.sourceName} title={item.title} />
                </span>
                <span className="queue-item-main">
                  <strong>{item.title}</strong>
                  <span>{item.episodeTitle}</span>
                  <small>
                    {item.sourceName || item.playFrom || "当前源"} · {healthLabel}
                  </small>
                  {showSwitchHint ? <small className="queue-source-warning">可尝试换源</small> : null}
                </span>
                <button
                  aria-label={`播放 ${item.title} ${item.episodeTitle}`}
                  className="ghost-button queue-play-button"
                  data-focused={props.focusIndex === index}
                  ref={(element) => {
                    props.itemRefs.current[index] = element;
                  }}
                  type="button"
                  onClick={() => props.onPlayItem(item, index)}
                >
                  播放
                </button>
                <button
                  aria-label={`上移 ${item.title} ${item.episodeTitle}`}
                  className="ghost-button queue-move-button"
                  disabled={index === 0}
                  type="button"
                  onClick={() => props.onMoveItem?.(item, "up")}
                >
                  上移
                </button>
                <button
                  aria-label={`下移 ${item.title} ${item.episodeTitle}`}
                  className="ghost-button queue-move-button"
                  disabled={index >= props.queue.items.length - 1}
                  type="button"
                  onClick={() => props.onMoveItem?.(item, "down")}
                >
                  下移
                </button>
                <button
                  aria-label={`移除 ${item.title} ${item.episodeTitle}`}
                  className="ghost-button queue-remove-button"
                  type="button"
                  onClick={() => props.onRemoveItem(item)}
                >
                  移除
                </button>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="empty-text">暂无播放列表内容</p>
      )}

      {props.message ? <p className="queue-message">{props.message}</p> : null}
    </section>
  );
}
