import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BrowserPlaybackType,
  Episode,
  LiveChannel,
  PlaybackDanmaku,
  PlaybackSession,
  PlaybackSkipRule,
  PlaybackSubtitle,
  PlayerStatus
} from "../shared/media";
import { DanmakuOverlay } from "./DanmakuOverlay";
import { CloudDriveLoginPrompt } from "./CloudDriveLoginPrompt";
import { HlsVideo } from "./HlsVideo";
import { findEpisodeInLine, findLineForEpisode, groupEpisodesByLine } from "./episodeLines";
import { PlayerLinePopover, PlayerSourcePopover, PlayerVolumePopover } from "./PlayerControlPopovers";
import { formatSeconds, PlayerProgress } from "./PlayerProgress";
import { createPlayerFailure, type PlayerFailure } from "./playbackState";
import type { DetailSourceMatch } from "./sourceSwitching";

interface BrowserVideoProgress {
  durationSeconds: number;
  positionSeconds: number;
}

interface PlayerViewProps {
  browserStreamUrl?: string;
  browserStreamType?: BrowserPlaybackType;
  danmaku?: PlaybackDanmaku[];
  episodes?: Episode[];
  episodeSelectorRequestId?: number;
  failure?: PlayerFailure | null;
  isLoadingSourceMatches?: boolean;
  liveChannel?: LiveChannel | null;
  liveStreamUrl?: string;
  liveStreamType?: BrowserPlaybackType;
  isSkipEnabled?: boolean;
  message: string | null;
  episodeSelectorCurrentIndex?: number;
  episodeSelectorEpisodes?: Episode[];
  session: PlaybackSession | null;
  skipRule?: PlaybackSkipRule | null;
  sourceMatchError?: string | null;
  sourceMatches?: DetailSourceMatch[];
  progressBaseSeconds?: number;
  status: PlayerStatus;
  startPositionSeconds?: number;
  subtitles?: PlaybackSubtitle[];
  volumePercent?: number;
  onBack(): void;
  onBrowserProgressChange?(progress: BrowserVideoProgress): void;
  onPlaybackEnded?(): void | Promise<void>;
  canPlayNextEpisode?: boolean;
  canPlayPreviousEpisode?: boolean;
  onPlayEpisode?(episode: Episode, index: number): void | Promise<void>;
  onPlayNextEpisode?(): void | Promise<void>;
  onPlayPreviousEpisode?(): void | Promise<void>;
  onSelectEpisode?(episode: Episode, index: number): void | Promise<void>;
  onRecordIntro?(seconds: number): void | Promise<void>;
  onRecordOutro?(seconds: number): void | Promise<void>;
  onRetry(): void | Promise<void>;
  onLivePlaybackError?(message: string): void;
  onSeek(seconds: number): void | Promise<void>;
  onSeekTo?(seconds: number): void | Promise<void>;
  onSelectSourceMatch?(match: DetailSourceMatch): void | Promise<void>;
  onSkipIntro?(seconds: number): void | Promise<void>;
  onSkipOutro?(seconds: number): void | Promise<void>;
  onStop(): void | Promise<void>;
  onToggleSkipEnabled?(): void | Promise<void>;
  onTogglePause(): void | Promise<void>;
  onVolumeChange?(volumePercent: number): void | Promise<void>;
}

const PLAYER_CONTROLS_HIDE_DELAY_MS = 3000;
const PLAYER_WAKE_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  " ",
  "Spacebar",
  "ContextMenu",
  "Menu",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9"
]);

function formatSkipRuleSeconds(value: number): string {
  const safeValue = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  if (safeValue < 60) {
    return `00:${String(safeValue).padStart(2, "0")}`;
  }

  return formatSeconds(safeValue);
}

function statusLabel(status: PlayerStatus): string {
  if (!status.running) {
    return "未运行";
  }

  return status.paused ? "已暂停" : "播放中";
}

function clampVolumePercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 100)));
}

export function PlayerView(props: PlayerViewProps) {
  const [areControlsVisible, setAreControlsVisible] = useState(true);
  const [isDanmakuVisible, setIsDanmakuVisible] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<"episodes" | "line" | "source" | "volume" | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const introAutoSkipKeyRef = useRef<string | null>(null);
  const outroAutoSkipKeyRef = useRef<string | null>(null);
  const episodeSelectorButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const controlRowRef = useRef<HTMLDivElement | null>(null);
  const lineButtonRef = useRef<HTMLButtonElement | null>(null);
  const sourceButtonRef = useRef<HTMLButtonElement | null>(null);
  const volumeButtonRef = useRef<HTMLButtonElement | null>(null);
  const volumeRaiseButtonRef = useRef<HTMLButtonElement | null>(null);
  const [linePopoverLeft, setLinePopoverLeft] = useState<number | null>(null);
  const [sourcePopoverLeft, setSourcePopoverLeft] = useState<number | null>(null);
  const [volumePopoverLeft, setVolumePopoverLeft] = useState<number | null>(null);
  const isLive = Boolean(props.liveChannel);
  const title = props.liveChannel?.name ?? props.session?.item.title ?? "未选择影片";
  const episodeTitle = props.liveChannel?.group ?? props.session?.episode.title ?? "等待播放";
  const sourceLabel = props.liveChannel?.sourceName ?? props.session?.sourceName ?? "当前源";
  const lineLabel = props.liveChannel ? "直播频道" : (props.session?.lineName ?? props.session?.episode.playFrom ?? "默认线路");
  const episodes = props.episodes ?? [];
  const episodeLines = useMemo(() => groupEpisodesByLine(episodes), [episodes]);
  const currentLine = findLineForEpisode(episodeLines, props.session?.episode);
  const currentLineEntries = currentLine?.entries ?? [];
  const currentLineEpisodeIndex = currentLineEntries.findIndex((entry) => entry.episode.id === props.session?.episode.id);
  const previousEpisodeEntry = currentLineEpisodeIndex > 0 ? currentLineEntries[currentLineEpisodeIndex - 1] : undefined;
  const nextEpisodeEntry =
    currentLineEpisodeIndex >= 0 && currentLineEpisodeIndex < currentLineEntries.length - 1 ? currentLineEntries[currentLineEpisodeIndex + 1] : undefined;
  const sourceMatches = props.sourceMatches ?? [];
  const firstSourceMatch = sourceMatches[0];
  const introSeconds = props.skipRule?.introSeconds;
  const outroSeconds = props.skipRule?.outroSeconds;
  const introDisplaySeconds = typeof introSeconds === "number" ? introSeconds : 0;
  const outroDisplaySeconds = typeof outroSeconds === "number" ? outroSeconds : 0;
  const currentSeconds = Math.max(0, props.status.positionSeconds);
  const isPlaybackTimeReady = props.status.running && Number.isFinite(props.status.positionSeconds);
  const episodeSelectorEpisodes = props.episodeSelectorEpisodes ?? currentLineEntries.map((entry) => entry.episode);
  const episodeSelectorCurrentIndex =
    props.episodeSelectorCurrentIndex ?? episodeSelectorEpisodes.findIndex((episode) => episode.id === props.session?.episode.id);
  const canPlayPreviousEpisode = props.canPlayPreviousEpisode ?? Boolean(previousEpisodeEntry);
  const canPlayNextEpisode = props.canPlayNextEpisode ?? Boolean(nextEpisodeEntry);
  const outroTargetSeconds = props.status.durationSeconds > 0 ? props.status.durationSeconds : typeof outroSeconds === "number" ? outroSeconds : currentSeconds;
  const fallbackFailure =
    props.message && !props.status.running
      ? createPlayerFailure({
          detail: props.message,
          errorCode: "playback_status_failed",
          message: "播放器没有继续运行",
          title: "播放失败"
        })
      : null;
  const playerFailure = props.failure ?? fallbackFailure;
  const inlineMessage = playerFailure ? null : props.message;
  const browserVideoUrl = isLive ? props.liveStreamUrl : props.browserStreamUrl;
  const browserVideoType = isLive ? props.liveStreamType : props.browserStreamType;
  const shouldAutoHideControls = props.status.running && !props.status.paused && !playerFailure && !inlineMessage && !activeDrawer;
  // 正常播放时画面本身已经能表达状态，不再用右侧大面板重复遮挡内容。
  // 暂停或播放器未运行时仍保留状态面板，方便遥控器操作和失败排查。
  const shouldShowPlaybackState = !props.status.running || props.status.paused;
  const isSkipEnabled = Boolean(props.isSkipEnabled);
  const volumePercent = clampVolumePercent(props.volumePercent ?? 100);
  const volumeFraction = volumePercent / 100;
  const playbackKey = `${props.session?.item.id ?? "none"}:${props.session?.episode.id ?? "none"}`;
  const isPlayerChromeVisible = areControlsVisible || !shouldAutoHideControls;
  const shouldHideCursor = shouldAutoHideControls && !isPlayerChromeVisible;

  const toggleDrawer = (drawer: "episodes" | "line" | "source" | "volume") => {
    setActiveDrawer((current) => (current === drawer ? null : drawer));
  };

  const changeVolume = (delta: number) => {
    void props.onVolumeChange?.(clampVolumePercent(volumePercent + delta));
  };

  const playPreviousEpisode = () => {
    if (!canPlayPreviousEpisode) {
      return;
    }

    if (props.onPlayPreviousEpisode) {
      void props.onPlayPreviousEpisode();
      return;
    }

    if (previousEpisodeEntry) {
      void props.onPlayEpisode?.(previousEpisodeEntry.episode, previousEpisodeEntry.episodeIndex);
    }
  };

  const playNextEpisode = () => {
    if (!canPlayNextEpisode) {
      return;
    }

    if (props.onPlayNextEpisode) {
      void props.onPlayNextEpisode();
      return;
    }

    if (nextEpisodeEntry) {
      void props.onPlayEpisode?.(nextEpisodeEntry.episode, nextEpisodeEntry.episodeIndex);
    }
  };

  const selectEpisode = (episode: Episode, index: number) => {
    setActiveDrawer(null);
    if (props.onSelectEpisode) {
      void props.onSelectEpisode(episode, index);
      return;
    }

    const originalIndex = episodes.findIndex((item) => item.id === episode.id);
    void props.onPlayEpisode?.(episode, originalIndex >= 0 ? originalIndex : index);
  };

  const selectLine = (lineId: string) => {
    const targetLine = episodeLines.find((line) => line.id === lineId);
    if (!targetLine) {
      return;
    }

    const targetEpisode = findEpisodeInLine(targetLine, props.session?.episode, Math.max(0, currentLineEpisodeIndex));
    if (!targetEpisode) {
      return;
    }

    setActiveDrawer(null);
    void props.onPlayEpisode?.(targetEpisode.episode, targetEpisode.episodeIndex);
  };

  const readPopoverLeft = (button: HTMLButtonElement | null): number | null => {
    const row = controlRowRef.current;
    if (!row || !button) {
      return null;
    }

    const rowRect = row.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    return buttonRect.left - rowRect.left + buttonRect.width / 2;
  };

  const updateLinePopoverPosition = useCallback(() => {
    setLinePopoverLeft(readPopoverLeft(lineButtonRef.current));
  }, []);

  const updateSourcePopoverPosition = useCallback(() => {
    setSourcePopoverLeft(readPopoverLeft(sourceButtonRef.current));
  }, []);

  const updateVolumePopoverPosition = useCallback(() => {
    setVolumePopoverLeft(readPopoverLeft(volumeButtonRef.current));
  }, []);

  const updateActivePopoverPosition = useCallback(() => {
    if (activeDrawer === "line") {
      updateLinePopoverPosition();
    } else if (activeDrawer === "source") {
      updateSourcePopoverPosition();
    } else if (activeDrawer === "volume") {
      updateVolumePopoverPosition();
    }
  }, [activeDrawer, updateLinePopoverPosition, updateSourcePopoverPosition, updateVolumePopoverPosition]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    if (!shouldAutoHideControls) {
      setAreControlsVisible(true);
      return;
    }

    hideTimerRef.current = window.setTimeout(() => {
      setAreControlsVisible(false);
      hideTimerRef.current = null;
    }, PLAYER_CONTROLS_HIDE_DELAY_MS);
  }, [clearHideTimer, shouldAutoHideControls]);

  const wakeControls = useCallback(() => {
    setAreControlsVisible(true);
    scheduleHideControls();
  }, [scheduleHideControls]);

  const holdControlsVisible = useCallback(() => {
    clearHideTimer();
    setAreControlsVisible(true);
  }, [clearHideTimer]);

  useEffect(() => {
    setAreControlsVisible(true);
    scheduleHideControls();
    return clearHideTimer;
  }, [clearHideTimer, scheduleHideControls]);

  useEffect(() => {
    if (activeDrawer === "volume") {
      updateVolumePopoverPosition();
      volumeRaiseButtonRef.current?.focus();
      return;
    }

    if (activeDrawer === "line") {
      updateLinePopoverPosition();
    } else if (activeDrawer === "source") {
      updateSourcePopoverPosition();
    }
  }, [activeDrawer, updateLinePopoverPosition, updateSourcePopoverPosition, updateVolumePopoverPosition]);

  useEffect(() => {
    if (activeDrawer !== "episodes") {
      return;
    }

    const safeIndex = Math.max(0, Math.min(episodeSelectorCurrentIndex, Math.max(episodeSelectorEpisodes.length - 1, 0)));
    const focusTarget = episodeSelectorButtonRefs.current[safeIndex] ?? episodeSelectorButtonRefs.current[0];
    focusTarget?.focus({ preventScroll: true });
    focusTarget?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeDrawer, episodeSelectorCurrentIndex, episodeSelectorEpisodes.length]);

  useEffect(() => {
    if (!props.episodeSelectorRequestId || isLive || episodeSelectorEpisodes.length === 0) {
      return;
    }

    setActiveDrawer("episodes");
    wakeControls();
  }, [episodeSelectorEpisodes.length, isLive, props.episodeSelectorRequestId, wakeControls]);

  useEffect(() => {
    if (!activeDrawer) {
      return undefined;
    }

    const handleDrawerKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Backspace") {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      setActiveDrawer(null);
    };

    window.addEventListener("keydown", handleDrawerKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleDrawerKeyDown, { capture: true });
  }, [activeDrawer]);

  useEffect(() => {
    if (!activeDrawer) {
      return undefined;
    }

    window.addEventListener("resize", updateActivePopoverPosition);
    return () => window.removeEventListener("resize", updateActivePopoverPosition);
  }, [activeDrawer, updateActivePopoverPosition]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (PLAYER_WAKE_KEYS.has(event.key)) {
        wakeControls();
      }
    };
    const handlePointerActivity = () => wakeControls();

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousemove", handlePointerActivity);
    window.addEventListener("pointermove", handlePointerActivity);
    window.addEventListener("touchstart", handlePointerActivity);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousemove", handlePointerActivity);
      window.removeEventListener("pointermove", handlePointerActivity);
      window.removeEventListener("touchstart", handlePointerActivity);
    };
  }, [wakeControls]);

  useEffect(() => {
    if (!isSkipEnabled || isLive || !props.status.running) {
      return;
    }

    if (typeof introSeconds === "number" && introSeconds > 0 && currentSeconds < introSeconds) {
      const introKey = `${playbackKey}:intro:${introSeconds}`;
      if (introAutoSkipKeyRef.current !== introKey) {
        introAutoSkipKeyRef.current = introKey;
        void props.onSkipIntro?.(introSeconds);
      }
    }

    if (typeof outroSeconds === "number" && outroSeconds > 0 && currentSeconds >= outroSeconds) {
      const outroKey = `${playbackKey}:outro:${outroSeconds}`;
      if (outroAutoSkipKeyRef.current !== outroKey) {
        outroAutoSkipKeyRef.current = outroKey;
        void props.onSkipOutro?.(outroTargetSeconds);
      }
    }
  }, [
    currentSeconds,
    introSeconds,
    isLive,
    isSkipEnabled,
    outroSeconds,
    outroTargetSeconds,
    playbackKey,
    props.onSkipIntro,
    props.onSkipOutro,
    props.status.running
  ]);

  return (
    <section
      className="player-view"
      data-controls-visible={areControlsVisible}
      data-cursor-hidden={shouldHideCursor}
      aria-label="播放控制"
      onFocusCapture={holdControlsVisible}
      onMouseMove={wakeControls}
      onPointerMove={wakeControls}
      onTouchStart={wakeControls}
    >
      <div className="player-stage" data-state-visible={shouldShowPlaybackState}>
        {browserVideoUrl && !playerFailure ? (
          <>
            <HlsVideo
              className="player-video"
              label={`${isLive ? "直播播放" : "影视播放"} ${title}`}
              muted={false}
              playbackType={browserVideoType}
              src={browserVideoUrl}
              startPositionSeconds={!isLive ? props.startPositionSeconds : undefined}
              subtitles={!isLive ? props.subtitles : undefined}
              volume={volumeFraction}
              onPlaybackEnded={props.onPlaybackEnded}
              onPlaybackError={props.onLivePlaybackError}
              onProgressChange={props.onBrowserProgressChange}
            />
            {!isLive && props.danmaku?.length ? (
              <DanmakuOverlay currentSeconds={currentSeconds} paused={props.status.paused} sources={props.danmaku} visible={isDanmakuVisible} />
            ) : null}
          </>
        ) : null}
        <div className="player-title" data-visible={isPlayerChromeVisible}>
          <p className="kicker">{sourceLabel}</p>
          <h2>{title}</h2>
          <strong>{episodeTitle}</strong>
        </div>
        {shouldShowPlaybackState ? (
          <div aria-label="播放状态" className="player-state" data-running={props.status.running} data-visible={isPlayerChromeVisible}>
            <span>{statusLabel(props.status)}</span>
            <strong>{lineLabel}</strong>
          </div>
        ) : null}
        {playerFailure?.loginChallenge && props.session ? (
          <CloudDriveLoginPrompt
            challenge={playerFailure.loginChallenge}
            sourceId={props.session.item.sourceId}
            subscriptionId={props.session.item.subscriptionId}
            onBack={props.onBack}
            onLoginSuccess={props.onRetry}
          />
        ) : playerFailure ? (
          <div className="player-error-panel" role="alert" aria-label={playerFailure.title}>
            <span className="player-error-badge">播放中断</span>
            <h3>{playerFailure.title}</h3>
            <p>{playerFailure.message}</p>
            {playerFailure.detail ? <small>{playerFailure.detail}</small> : null}
            <div className="player-error-actions">
              <button className="ghost-button" type="button" onClick={props.onRetry}>
                重试
              </button>
              {!isLive && firstSourceMatch ? (
                <button className="ghost-button" type="button" onClick={() => props.onSelectSourceMatch?.(firstSourceMatch)}>
                  换源
                </button>
              ) : null}
              <button className="ghost-button" type="button" onClick={props.onBack}>
                返回
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {inlineMessage ? <p className="error-text">{inlineMessage}</p> : null}

      {!isLive && activeDrawer === "episodes" ? (
        <div
          className="player-episode-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setActiveDrawer(null);
            }
          }}
        >
          <div className="player-episode-dialog" role="dialog" aria-label="选集">
            <div className="player-episode-dialog-header">
              <div>
                <span>选集</span>
                <strong>{title}</strong>
              </div>
              <button className="ghost-button" type="button" onClick={() => setActiveDrawer(null)}>
                关闭
              </button>
            </div>
            <div className="player-episode-selector-grid">
              {episodeSelectorEpisodes.map((episode, index) => {
                const isCurrent = index === episodeSelectorCurrentIndex;
                return (
                  <button
                    key={`${episode.id}:${index}`}
                    ref={(element) => {
                      episodeSelectorButtonRefs.current[index] = element;
                    }}
                    aria-label={`播放 ${episode.title}${isCurrent ? " 当前播放" : ""}`}
                    className="player-episode-option"
                    data-current={isCurrent}
                    type="button"
                    onClick={() => selectEpisode(episode, index)}
                  >
                    <span>{episode.title}</span>
                    <small>{isCurrent ? "播放中" : (episode.playFrom ?? `第 ${index + 1} 集`)}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <div className="player-control-overlay" data-visible={areControlsVisible} role="group" aria-label="播放器控制浮层">
        <div className="player-progress-layer">
          <PlayerProgress
            durationSeconds={props.status.durationSeconds}
            isLive={isLive}
            liveTitle={title}
            positionSeconds={props.status.positionSeconds}
            progressBaseSeconds={props.progressBaseSeconds}
            onSeekTo={props.onSeekTo}
          />
        </div>

        <div className="player-control-row" ref={controlRowRef}>
          <div className="player-control-scroll" onScroll={activeDrawer ? updateActivePopoverPosition : undefined}>
            <div className="player-controls" aria-label="播放操作">
              <button className="ghost-button" type="button" onClick={props.onBack}>
                返回
              </button>
              {!isLive ? (
                <button className="ghost-button" disabled={!canPlayPreviousEpisode} type="button" onClick={playPreviousEpisode}>
                  上一集
                </button>
              ) : null}
              {!isLive ? (
                <button className="ghost-button" type="button" onClick={() => props.onSeek(-10)}>
                  -10s
                </button>
              ) : null}
              <button className="ghost-button" type="button" onClick={props.onTogglePause}>
                {props.status.paused ? "继续" : "暂停"}
              </button>
              {!isLive ? (
                <button className="ghost-button" type="button" onClick={() => props.onSeek(30)}>
                  +30s
                </button>
              ) : null}
              <button
                ref={volumeButtonRef}
                className="ghost-button player-volume-button"
                aria-haspopup="dialog"
                type="button"
                onClick={() => toggleDrawer("volume")}
              >
                音量 {volumePercent}%
              </button>
              {!isLive ? (
                <button
                  className="ghost-button"
                  disabled={episodeSelectorEpisodes.length === 0}
                  aria-haspopup="dialog"
                  type="button"
                  onClick={() => toggleDrawer("episodes")}
                >
                  选集
                </button>
              ) : null}
              {!isLive ? (
                <button
                  ref={lineButtonRef}
                  aria-haspopup="dialog"
                  className="ghost-button"
                  disabled={episodeLines.length === 0}
                  type="button"
                  onClick={() => toggleDrawer("line")}
                >
                  线路 {currentLine?.name ?? lineLabel}
                </button>
              ) : null}
              {!isLive ? (
                <button ref={sourceButtonRef} className="ghost-button" aria-haspopup="dialog" type="button" onClick={() => toggleDrawer("source")}>
                  源 {sourceLabel}
                </button>
              ) : null}
              {!isLive ? (
                <button className="ghost-button" disabled={!canPlayNextEpisode} type="button" onClick={playNextEpisode}>
                  下一集
                </button>
              ) : null}
              {!isLive ? (
                <button
                  aria-checked={isSkipEnabled}
                  className="ghost-button player-skip-toggle"
                  role="switch"
                  type="button"
                  onClick={() => props.onToggleSkipEnabled?.()}
                >
                  跳过 {isSkipEnabled ? "开" : "关"}
                </button>
              ) : null}
              {!isLive && props.danmaku?.length ? (
                <button
                  aria-checked={isDanmakuVisible}
                  className="ghost-button player-danmaku-toggle"
                  role="switch"
                  type="button"
                  onClick={() => setIsDanmakuVisible((visible) => !visible)}
                >
                  弹幕 {isDanmakuVisible ? "开" : "关"}
                </button>
              ) : null}
              {!isLive ? (
                <button className="ghost-button" disabled={!isPlaybackTimeReady} type="button" onClick={() => props.onRecordIntro?.(currentSeconds)}>
                  片头 {formatSkipRuleSeconds(introDisplaySeconds)}
                </button>
              ) : null}
              {!isLive ? (
                <button className="ghost-button" disabled={!isPlaybackTimeReady} type="button" onClick={() => props.onRecordOutro?.(currentSeconds)}>
                  片尾 {formatSkipRuleSeconds(outroDisplaySeconds)}
                </button>
              ) : null}
              <button className="ghost-button" type="button" onClick={props.onStop}>
                停止
              </button>
              {!props.status.running ? (
                <button className="ghost-button" type="button" onClick={props.onRetry}>
                  重试
                </button>
              ) : null}
            </div>
          </div>

          {activeDrawer === "volume" ? (
            <PlayerVolumePopover left={volumePopoverLeft} raiseButtonRef={volumeRaiseButtonRef} volumePercent={volumePercent} onChangeVolume={changeVolume} />
          ) : null}

          {!isLive && activeDrawer === "line" ? (
            <PlayerLinePopover
              currentLineId={currentLine?.id}
              left={linePopoverLeft}
              lines={episodeLines}
              onSelect={(line) => {
                selectLine(line.id);
              }}
            />
          ) : null}

          {!isLive && activeDrawer === "source" ? (
            <PlayerSourcePopover
              isLoadingSourceMatches={props.isLoadingSourceMatches}
              left={sourcePopoverLeft}
              lineLabel={lineLabel}
              sourceLabel={sourceLabel}
              sourceMatchError={props.sourceMatchError}
              sourceMatches={sourceMatches}
              onSelect={(match) => {
                setActiveDrawer(null);
                void props.onSelectSourceMatch?.(match);
              }}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}
