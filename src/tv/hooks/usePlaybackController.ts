import { useCallback, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Episode, MediaDetail, PlaybackProgress, PlaybackQueue, PlaybackQueueItem, PlaybackSession, PlayerStatus } from "../../shared/media";
import type { PlaybackTarget } from "../../shared/playbackPolicy";
import type { RemoteControlKey } from "../../shared/remote";
import { DEFAULT_SUBSCRIPTION_ID } from "../../shared/settings";
import { findLineForEpisode, groupEpisodesByLine } from "../episodeLines";
import { resolvePlaybackQueueEndAction } from "../playbackQueueEnd";
import type { ViewMode } from "../navigation";

const PLAYBACK_PROGRESS_SAVE_POSITION_DELTA_SECONDS = 5;

export type PlayEpisodeFromController = (
  episode: Episode,
  options?: {
    detail?: MediaDetail;
    intentVersion?: number;
    preserveQueueItem?: boolean;
    startPositionSeconds?: number;
    surface?: "console" | "display";
  }
) => Promise<{ canceled?: boolean; ok: boolean; message?: string }>;

export interface UsePlaybackControllerInput {
  activePlaybackTarget: PlaybackTarget;
  activeQueueItemIdRef: MutableRefObject<string | null>;
  detail: MediaDetail | null;
  dispatchKeyboardEvent?: (key: RemoteControlKey | "Enter") => void;
  openEpisodeSelector?: () => void;
  persistPlaybackQueue(queue: PlaybackQueue): Promise<PlaybackQueue | void>;
  playbackProgress: PlaybackProgress[];
  playbackProgressSaveRef: MutableRefObject<{ key: string; positionSeconds: number } | null>;
  playbackIntentVersionRef: MutableRefObject<number>;
  playbackQueue: PlaybackQueue;
  playbackQueueRef: MutableRefObject<PlaybackQueue>;
  playbackSessionRef: MutableRefObject<PlaybackSession | null>;
  playEpisodeRef: MutableRefObject<PlayEpisodeFromController | null>;
  playerPausedRef: MutableRefObject<boolean>;
  playerStatusRef: MutableRefObject<PlayerStatus>;
  recordPlaybackProgress(progress: PlaybackProgress): Promise<void>;
  readPlayerVideoElement?: () => HTMLVideoElement | null;
  seekPlayer?: (seconds: number) => void | Promise<void>;
  setDetail: Dispatch<SetStateAction<MediaDetail | null>>;
  setPlaybackStatus: Dispatch<SetStateAction<string>>;
  setPlayerStatus: Dispatch<SetStateAction<PlayerStatus>>;
  togglePlayerPaused?: () => void | Promise<void>;
}

export interface UsePlaybackControllerResult {
  activePlaybackQueueIndex: number;
  canPlayNextQueueItem: boolean;
  canPlayPreviousQueueItem: boolean;
  continuePlaybackAfterEnd(): Promise<void>;
  handlePlaybackRemoteKey(key: RemoteControlKey, view: ViewMode): boolean;
  isPlaybackQueueActive: boolean;
  playEpisodeByNumber(episodeNumber: number): boolean;
  playPlaybackQueueItem(item: PlaybackQueueItem, index: number): Promise<void>;
  playPlaybackQueueItemAt(index: number, queue?: PlaybackQueue): Promise<void>;
  playRelativePlaybackQueueItem(offset: -1 | 1): Promise<void>;
  playbackEpisodeSelectorEpisodes?: Episode[];
  readBrowserResumePositionSeconds(): number;
  saveCurrentPlaybackProgress(): void;
  savePlaybackProgressSnapshot(session: PlaybackSession, status: PlayerStatus): void;
  savePlaybackProgressSnapshotWhenNeeded(session: PlaybackSession, status: PlayerStatus): void;
}

function buildDetailFromPlaybackQueueItem(item: PlaybackQueueItem): MediaDetail {
  return {
    coverUrl: item.coverUrl,
    episodes: [
      {
        id: item.episodeId,
        mediaId: item.mediaId,
        playFrom: item.playFrom,
        playUrl: item.playUrl,
        title: item.episodeTitle
      }
    ],
    id: item.mediaId,
    subscriptionId: item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID,
    sourceId: item.sourceId,
    tags: [],
    title: item.title
  };
}

/** 同一详情可能包含多个 vod_play_from 线路；遥控选集、上一集和自动连播都只能在当前线路内移动。 */
function currentPlaybackLineEntries(detail: MediaDetail, episode: Episode) {
  return findLineForEpisode(groupEpisodesByLine(detail.episodes), episode)?.entries ?? [];
}

function isPlaybackRemoteKey(key: RemoteControlKey): boolean {
  return (
    isNumericEpisodeKey(key) ||
    key === "ContextMenu" ||
    key === "Menu" ||
    key === "MediaPlayPause" ||
    key === "MediaFastForward" ||
    key === "MediaRewind" ||
    key === "MediaTrackPrevious" ||
    key === "MediaTrackNext" ||
    key === "EpisodeSelector"
  );
}

function isNumericEpisodeKey(key: RemoteControlKey): key is "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" {
  return /^[0-9]$/.test(key);
}

function episodeNumberFromKey(key: RemoteControlKey): number | null {
  if (!isNumericEpisodeKey(key)) {
    return null;
  }

  return key === "0" ? 10 : Number(key);
}

export function usePlaybackController(input: UsePlaybackControllerInput): UsePlaybackControllerResult {
  const savePlaybackProgressSnapshot = useCallback(
    (session: PlaybackSession, status: PlayerStatus) => {
      const subscriptionId = session.item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
      const progressKey = `${subscriptionId}:${session.item.sourceId}:${session.item.id}:${session.episode.id}`;
      const positionSeconds = Math.max(0, status.positionSeconds);
      const existingProgress = input.playbackProgress.find(
        (progress) =>
          (progress.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) === subscriptionId &&
          (progress.sourceId ?? session.item.sourceId) === session.item.sourceId &&
          progress.mediaId === session.item.id &&
          progress.episodeId === session.episode.id
      );
      const hasDuration = status.durationSeconds > 0;
      if (!hasDuration && existingProgress && Math.abs(positionSeconds - existingProgress.positionSeconds) < 1) {
        input.playbackProgressSaveRef.current = { key: progressKey, positionSeconds };
        return;
      }

      const durationSeconds = hasDuration ? status.durationSeconds : Math.max(0, existingProgress?.durationSeconds ?? 0);
      if (durationSeconds <= 0 && positionSeconds <= 0) {
        input.playbackProgressSaveRef.current = { key: progressKey, positionSeconds };
        return;
      }

      const progress: PlaybackProgress = {
        durationSeconds,
        episodeId: session.episode.id,
        mediaId: session.item.id,
        positionSeconds,
        sourceId: session.item.sourceId,
        subscriptionId,
        updatedAt: new Date().toISOString()
      };
      input.playbackProgressSaveRef.current = { key: progressKey, positionSeconds };
      void input.recordPlaybackProgress(progress).catch(() => undefined);
    },
    [input]
  );

  const savePlaybackProgressSnapshotWhenNeeded = useCallback(
    (session: PlaybackSession, status: PlayerStatus) => {
      const progressKey = `${session.item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${session.item.sourceId}:${session.item.id}:${session.episode.id}`;
      const positionSeconds = Math.max(0, status.positionSeconds);
      const lastProgress = input.playbackProgressSaveRef.current;
      if (lastProgress?.key === progressKey && Math.abs(positionSeconds - lastProgress.positionSeconds) < PLAYBACK_PROGRESS_SAVE_POSITION_DELTA_SECONDS) {
        return;
      }

      savePlaybackProgressSnapshot(session, status);
    },
    [input.playbackProgressSaveRef, savePlaybackProgressSnapshot]
  );

  const saveCurrentPlaybackProgress = useCallback(() => {
    const session = input.playbackSessionRef.current;
    const status = input.playerStatusRef.current;
    if (!session) {
      return;
    }

    savePlaybackProgressSnapshot(session, status);
  }, [input.playbackSessionRef, input.playerStatusRef, savePlaybackProgressSnapshot]);

  const readBrowserResumePositionSeconds = useCallback((): number => {
    const video = input.readPlayerVideoElement?.() ?? null;
    if (video && Number.isFinite(video.currentTime)) {
      return Math.max(0, video.currentTime);
    }

    return Math.max(0, input.playerStatusRef.current.positionSeconds);
  }, [input.playerStatusRef, input.readPlayerVideoElement]);

  const playPlaybackQueueItemAt = useCallback(
    async (index: number, queue: PlaybackQueue = input.playbackQueueRef.current) => {
      const safeIndex = Math.max(0, Math.min(index, Math.max(queue.items.length - 1, 0)));
      const item = queue.items[safeIndex];
      if (!item) {
        return;
      }
      input.playbackIntentVersionRef.current += 1;
      const intentVersion = input.playbackIntentVersionRef.current;

      const targetDetail = buildDetailFromPlaybackQueueItem(item);
      input.activeQueueItemIdRef.current = item.id;
      input.setDetail(targetDetail);
      await input.persistPlaybackQueue({
        ...queue,
        currentIndex: safeIndex,
        updatedAt: new Date().toISOString()
      });
      if (input.playbackIntentVersionRef.current !== intentVersion) {
        return;
      }
      const result = await input.playEpisodeRef.current?.(targetDetail.episodes[0], {
        detail: targetDetail,
        intentVersion,
        preserveQueueItem: true
      });
      if (!result?.ok && input.playbackIntentVersionRef.current === intentVersion && input.activeQueueItemIdRef.current === item.id) {
        input.activeQueueItemIdRef.current = null;
      }
    },
    [input]
  );

  const playPlaybackQueueItem = useCallback(
    async (_item: PlaybackQueueItem, index: number) => {
      await playPlaybackQueueItemAt(index);
    },
    [playPlaybackQueueItemAt]
  );

  const playRelativePlaybackQueueItem = useCallback(
    async (offset: -1 | 1) => {
      const queue = input.playbackQueueRef.current;
      const activeItemId = input.activeQueueItemIdRef.current;
      if (!activeItemId) {
        return;
      }

      const activeIndex = queue.items.findIndex((item) => item.id === activeItemId);
      const targetIndex = activeIndex + offset;
      if (activeIndex < 0 || targetIndex < 0 || targetIndex >= queue.items.length) {
        return;
      }

      await playPlaybackQueueItemAt(targetIndex, queue);
    },
    [input.activeQueueItemIdRef, input.playbackQueueRef, playPlaybackQueueItemAt]
  );

  const playRelativeDetailEpisode = useCallback(
    async (offset: -1 | 1) => {
      const session = input.playbackSessionRef.current;
      const targetDetail = input.detail;
      if (!session || !targetDetail) {
        return;
      }

      const lineEntries = currentPlaybackLineEntries(targetDetail, session.episode);
      const activeIndex = lineEntries.findIndex((entry) => entry.episode.id === session.episode.id);
      const targetIndex = activeIndex + offset;
      if (activeIndex < 0 || targetIndex < 0 || targetIndex >= lineEntries.length) {
        return;
      }

      await input.playEpisodeRef.current?.(lineEntries[targetIndex]!.episode, {
        detail: targetDetail,
        preserveQueueItem: true
      });
    },
    [input]
  );

  const playEpisodeByNumber = useCallback(
    (episodeNumber: number): boolean => {
      const targetIndex = Math.floor(episodeNumber) - 1;
      if (targetIndex < 0) {
        return false;
      }

      const activeQueueItemId = input.activeQueueItemIdRef.current;
      if (activeQueueItemId) {
        const queue = input.playbackQueueRef.current;
        if (targetIndex >= queue.items.length) {
          input.setPlaybackStatus(`没有第 ${episodeNumber} 集`);
          return true;
        }

        void playPlaybackQueueItemAt(targetIndex, queue);
        return true;
      }

      const session = input.playbackSessionRef.current;
      const targetDetail = input.detail;
      if (!session || !targetDetail) {
        return false;
      }

      const lineEntries = currentPlaybackLineEntries(targetDetail, session.episode);
      const episodeEntry = lineEntries[targetIndex];
      if (!episodeEntry) {
        input.setPlaybackStatus(`没有第 ${episodeNumber} 集`);
        return true;
      }

      void input.playEpisodeRef.current?.(episodeEntry.episode, {
        detail: targetDetail,
        preserveQueueItem: true
      });
      return true;
    },
    [input, playPlaybackQueueItemAt]
  );

  const continuePlaybackQueueAfterEnd = useCallback(async (): Promise<boolean> => {
    const queue = input.playbackQueueRef.current;
    const action = resolvePlaybackQueueEndAction(queue, input.activeQueueItemIdRef.current);
    if (action.type === "not-queue") {
      return false;
    }

    if (action.type === "stop") {
      input.activeQueueItemIdRef.current = null;
      input.setPlaybackStatus("播放列表已结束");
      const stoppedStatus = {
        ...input.playerStatusRef.current,
        paused: false,
        running: false
      };
      input.playerPausedRef.current = false;
      input.playerStatusRef.current = stoppedStatus;
      input.setPlayerStatus(stoppedStatus);
      return true;
    }

    await playPlaybackQueueItemAt(action.index, queue);
    return true;
  }, [input, playPlaybackQueueItemAt]);

  const continueDetailEpisodeAfterEnd = useCallback(async (): Promise<boolean> => {
    const session = input.playbackSessionRef.current;
    if (!session || !input.detail) {
      return false;
    }

    const lineEntries = currentPlaybackLineEntries(input.detail, session.episode);
    const currentEpisodeIndex = lineEntries.findIndex((entry) => entry.episode.id === session.episode.id);
    const nextEpisodeEntry = currentEpisodeIndex >= 0 && currentEpisodeIndex < lineEntries.length - 1 ? lineEntries[currentEpisodeIndex + 1] : undefined;
    if (!nextEpisodeEntry) {
      return false;
    }

    await input.playEpisodeRef.current?.(nextEpisodeEntry.episode, {
      detail: input.detail,
      preserveQueueItem: true
    });
    return true;
  }, [input.detail, input.playEpisodeRef, input.playbackSessionRef]);

  const continuePlaybackAfterEnd = useCallback(async () => {
    const didContinueQueue = await continuePlaybackQueueAfterEnd();
    if (didContinueQueue) {
      return;
    }

    const didContinueEpisode = await continueDetailEpisodeAfterEnd();
    if (didContinueEpisode) {
      return;
    }

    const stoppedStatus = {
      ...input.playerStatusRef.current,
      paused: false,
      running: false
    };
    input.playerPausedRef.current = false;
    input.playerStatusRef.current = stoppedStatus;
    input.setPlayerStatus(stoppedStatus);
    input.setPlaybackStatus("播放结束");
  }, [continueDetailEpisodeAfterEnd, continuePlaybackQueueAfterEnd, input]);

  const handlePlaybackRemoteKey = useCallback(
    (key: RemoteControlKey, view: ViewMode): boolean => {
      if (!isPlaybackRemoteKey(key)) {
        return false;
      }

      const episodeNumber = episodeNumberFromKey(key);
      if (episodeNumber !== null) {
        return playEpisodeByNumber(episodeNumber);
      }

      if (key === "ContextMenu" || key === "Menu") {
        if (view !== "player") {
          return false;
        }
        input.dispatchKeyboardEvent?.(key);
        return true;
      }

      if (view !== "player") {
        if (key === "MediaPlayPause") {
          void input.togglePlayerPaused?.();
          return true;
        }
        if (key === "MediaFastForward" || key === "MediaRewind") {
          void input.seekPlayer?.(key === "MediaFastForward" ? 30 : -10);
          return true;
        }
        if (key === "MediaTrackNext" || key === "MediaTrackPrevious") {
          const offset = key === "MediaTrackNext" ? 1 : -1;
          if (input.activeQueueItemIdRef.current) {
            void playRelativePlaybackQueueItem(offset);
          } else {
            void playRelativeDetailEpisode(offset);
          }
          return true;
        }
        if (key === "EpisodeSelector") {
          input.openEpisodeSelector?.();
          return true;
        }

        return true;
      }

      input.dispatchKeyboardEvent?.(key === "MediaPlayPause" ? "Enter" : key);
      return true;
    },
    [input, playEpisodeByNumber, playRelativeDetailEpisode, playRelativePlaybackQueueItem]
  );

  const activePlaybackQueueItemId = input.activeQueueItemIdRef.current;
  const activePlaybackQueueIndex = activePlaybackQueueItemId ? input.playbackQueue.items.findIndex((item) => item.id === activePlaybackQueueItemId) : -1;
  const isPlaybackQueueActive = activePlaybackQueueIndex >= 0;
  const canPlayPreviousQueueItem = isPlaybackQueueActive && activePlaybackQueueIndex > 0;
  const canPlayNextQueueItem = isPlaybackQueueActive && activePlaybackQueueIndex < input.playbackQueue.items.length - 1;
  const playbackEpisodeSelectorEpisodes = useMemo(
    () =>
      isPlaybackQueueActive
        ? input.playbackQueue.items.map((item) => ({
            id: item.id,
            mediaId: item.mediaId,
            playFrom: item.playFrom,
            playUrl: item.playUrl,
            title: item.episodeTitle
          }))
        : undefined,
    [input.playbackQueue.items, isPlaybackQueueActive]
  );

  return {
    activePlaybackQueueIndex,
    canPlayNextQueueItem,
    canPlayPreviousQueueItem,
    continuePlaybackAfterEnd,
    handlePlaybackRemoteKey,
    isPlaybackQueueActive,
    playEpisodeByNumber,
    playPlaybackQueueItem,
    playPlaybackQueueItemAt,
    playRelativePlaybackQueueItem,
    playbackEpisodeSelectorEpisodes,
    readBrowserResumePositionSeconds,
    saveCurrentPlaybackProgress,
    savePlaybackProgressSnapshot,
    savePlaybackProgressSnapshotWhenNeeded
  };
}
