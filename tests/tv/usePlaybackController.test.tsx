import { act, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Episode, MediaDetail, PlaybackProgress, PlaybackQueue, PlaybackSession, PlayerStatus } from "../../src/shared/media";
import type { PlaybackTarget } from "../../src/shared/playbackPolicy";
import { STOPPED_PLAYER_STATUS } from "../../src/tv/playbackState";
import { usePlaybackController, type PlayEpisodeFromController, type UsePlaybackControllerResult } from "../../src/tv/hooks/usePlaybackController";

const episode1: Episode = {
  id: "ep-1",
  mediaId: "movie-1",
  playFrom: "线路一",
  playUrl: "https://play.example/movie-1/ep-1",
  title: "第 1 集"
};

const episode2: Episode = {
  id: "ep-2",
  mediaId: "movie-1",
  playFrom: "线路一",
  playUrl: "https://play.example/movie-1/ep-2",
  title: "第 2 集"
};

const episode3: Episode = {
  id: "ep-3",
  mediaId: "movie-1",
  playFrom: "线路一",
  playUrl: "https://play.example/movie-1/ep-3",
  title: "第 3 集"
};

const detail: MediaDetail = {
  episodes: [episode1, episode2, episode3],
  id: "movie-1",
  sourceId: "source-a",
  tags: ["影视"],
  title: "三体"
};

const queueItem1 = {
  addedAt: "2026-07-07T00:00:00.000Z",
  episodeId: "queue-ep-1",
  episodeTitle: "队列第 1 集",
  id: "queue-1",
  mediaId: "queue-movie",
  playFrom: "线路一",
  playUrl: "https://play.example/queue/1",
  sourceId: "source-a",
  sourceName: "影视大全",
  title: "队列影片"
};

const queueItem2 = {
  ...queueItem1,
  episodeId: "queue-ep-2",
  episodeTitle: "队列第 2 集",
  id: "queue-2",
  playUrl: "https://play.example/queue/2"
};

function createQueue(activeIndex = 0): PlaybackQueue {
  return {
    currentIndex: activeIndex,
    items: [queueItem1, queueItem2],
    mode: "sequence",
    updatedAt: "2026-07-07T00:00:00.000Z"
  };
}

interface HarnessSnapshot {
  activeQueueItemId: string | null;
  actions: UsePlaybackControllerResult;
  detail: MediaDetail | null;
  playbackStatus: string;
  playerStatus: PlayerStatus;
}

function renderPlaybackControllerHarness(
  options: {
    activePlaybackTarget?: PlaybackTarget;
    activeQueueItemId?: string | null;
    detail?: MediaDetail | null;
    dispatchKeyboardEvent?: (key: string) => void;
    openEpisodeSelector?: () => void;
    playbackProgress?: PlaybackProgress[];
    playbackQueue?: PlaybackQueue;
    playbackSession?: PlaybackSession | null;
    persistPlaybackQueue?: (queue: PlaybackQueue) => Promise<PlaybackQueue | void>;
    playerStatus?: PlayerStatus;
    seekPlayer?: (seconds: number) => void;
    togglePlayerPaused?: () => void;
  } = {}
) {
  const recordPlaybackProgress = vi.fn(async () => undefined);
  const persistPlaybackQueue = vi.fn(options.persistPlaybackQueue ?? (async () => undefined));
  const playEpisode = vi.fn(async () => ({ ok: true }));
  let latest: HarnessSnapshot | undefined;

  function Harness() {
    const [currentDetail, setDetail] = useState<MediaDetail | null>(options.detail ?? detail);
    const [playbackStatus, setPlaybackStatus] = useState("");
    const [playerStatus, setPlayerStatus] = useState<PlayerStatus>(options.playerStatus ?? STOPPED_PLAYER_STATUS);
    const activeQueueItemIdRef = useRef<string | null>(options.activeQueueItemId ?? null);
    const playbackProgressSaveRef = useRef<{ key: string; positionSeconds: number } | null>(null);
    const playbackIntentVersionRef = useRef(0);
    const playbackQueueRef = useRef<PlaybackQueue>(options.playbackQueue ?? createQueue());
    const playbackSessionRef = useRef<PlaybackSession | null>(options.playbackSession ?? null);
    const playEpisodeRef = useRef<PlayEpisodeFromController | null>(playEpisode);
    const playerPausedRef = useRef(false);
    const playerStatusRef = useRef<PlayerStatus>(options.playerStatus ?? STOPPED_PLAYER_STATUS);

    const actions = usePlaybackController({
      activePlaybackTarget: options.activePlaybackTarget ?? "browser",
      activeQueueItemIdRef,
      detail: currentDetail,
      dispatchKeyboardEvent: options.dispatchKeyboardEvent,
      openEpisodeSelector: options.openEpisodeSelector,
      persistPlaybackQueue,
      playbackProgress: options.playbackProgress ?? [],
      playbackProgressSaveRef,
      playbackIntentVersionRef,
      playbackQueue: options.playbackQueue ?? createQueue(),
      playbackQueueRef,
      playbackSessionRef,
      playEpisodeRef,
      playerPausedRef,
      playerStatusRef,
      recordPlaybackProgress,
      seekPlayer: options.seekPlayer,
      setDetail,
      setPlaybackStatus,
      setPlayerStatus,
      togglePlayerPaused: options.togglePlayerPaused
    });

    latest = {
      activeQueueItemId: activeQueueItemIdRef.current,
      actions,
      detail: currentDetail,
      playbackStatus,
      playerStatus
    };
    return null;
  }

  render(<Harness />);

  return {
    latest: () => {
      if (!latest) {
        throw new Error("harness did not render");
      }
      return latest;
    },
    persistPlaybackQueue,
    playEpisode,
    recordPlaybackProgress
  };
}

describe("usePlaybackController", () => {
  it("saves playback progress only after meaningful position changes", async () => {
    const session: PlaybackSession = {
      episode: episode1,
      item: detail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const harness = renderPlaybackControllerHarness({ playbackSession: session });

    await act(async () => {
      harness.latest().actions.savePlaybackProgressSnapshotWhenNeeded(session, {
        ...STOPPED_PLAYER_STATUS,
        durationSeconds: 120,
        positionSeconds: 10
      });
      harness.latest().actions.savePlaybackProgressSnapshotWhenNeeded(session, {
        ...STOPPED_PLAYER_STATUS,
        durationSeconds: 120,
        positionSeconds: 13
      });
      harness.latest().actions.savePlaybackProgressSnapshotWhenNeeded(session, {
        ...STOPPED_PLAYER_STATUS,
        durationSeconds: 120,
        positionSeconds: 16
      });
    });

    expect(harness.recordPlaybackProgress).toHaveBeenCalledTimes(2);
    expect(harness.recordPlaybackProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        durationSeconds: 120,
        episodeId: episode1.id,
        mediaId: detail.id,
        positionSeconds: 16
      })
    );
  });

  it("plays the next playback queue item and persists the queue index", async () => {
    const harness = renderPlaybackControllerHarness({
      activeQueueItemId: queueItem1.id,
      playbackQueue: createQueue(0)
    });

    await act(async () => {
      await harness.latest().actions.playRelativePlaybackQueueItem(1);
    });

    expect(harness.latest().activeQueueItemId).toBe(queueItem2.id);
    expect(harness.latest().detail).toMatchObject({
      id: queueItem2.mediaId,
      sourceId: queueItem2.sourceId,
      title: queueItem2.title
    });
    expect(harness.persistPlaybackQueue).toHaveBeenCalledWith(expect.objectContaining({ currentIndex: 1 }));
    expect(harness.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({
        id: queueItem2.episodeId,
        title: queueItem2.episodeTitle
      }),
      expect.objectContaining({
        preserveQueueItem: true
      })
    );
  });

  it("does not start an older queue item after a newer selection persists first", async () => {
    const pendingResolvers = new Map<number, () => void>();
    const harness = renderPlaybackControllerHarness({
      playbackQueue: createQueue(0),
      persistPlaybackQueue: (queue) =>
        new Promise<void>((resolve) => {
          pendingResolvers.set(queue.currentIndex, resolve);
        })
    });

    let olderRequest!: Promise<void>;
    let newerRequest!: Promise<void>;
    await act(async () => {
      olderRequest = harness.latest().actions.playPlaybackQueueItemAt(0);
      newerRequest = harness.latest().actions.playPlaybackQueueItemAt(1);
    });

    await act(async () => {
      pendingResolvers.get(1)?.();
      await newerRequest;
      pendingResolvers.get(0)?.();
      await olderRequest;
    });

    expect(harness.playEpisode).toHaveBeenCalledOnce();
    expect(harness.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: queueItem2.episodeId }),
      expect.objectContaining({ intentVersion: 2, preserveQueueItem: true })
    );
  });

  it("stops queue playback when sequence reaches the last item", async () => {
    const runningStatus = {
      ...STOPPED_PLAYER_STATUS,
      paused: false,
      running: true,
      url: "https://stream.example/queue-2.m3u8"
    };
    const harness = renderPlaybackControllerHarness({
      activeQueueItemId: queueItem2.id,
      playbackQueue: createQueue(1),
      playerStatus: runningStatus
    });

    await act(async () => {
      await harness.latest().actions.continuePlaybackAfterEnd();
    });

    expect(harness.latest().activeQueueItemId).toBeNull();
    expect(harness.latest().playbackStatus).toBe("播放列表已结束");
    expect(harness.latest().playerStatus.running).toBe(false);
    expect(harness.playEpisode).not.toHaveBeenCalled();
  });

  it("continues to the next detail episode after non-queue playback ends", async () => {
    const session: PlaybackSession = {
      episode: episode1,
      item: detail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const harness = renderPlaybackControllerHarness({
      activeQueueItemId: null,
      detail,
      playbackSession: session
    });

    await act(async () => {
      await harness.latest().actions.continuePlaybackAfterEnd();
    });

    expect(harness.playEpisode).toHaveBeenCalledWith(episode2, {
      detail,
      preserveQueueItem: true
    });
  });

  it("does not cross into another play line when the current line ends", async () => {
    const lineTwoEpisode1: Episode = {
      ...episode1,
      id: "line-two-ep-1",
      playFrom: "线路二",
      playUrl: "https://play.example/line-two/ep-1"
    };
    const lineTwoEpisode2: Episode = {
      ...episode2,
      id: "line-two-ep-2",
      playFrom: "线路二",
      playUrl: "https://play.example/line-two/ep-2"
    };
    const multiLineDetail: MediaDetail = {
      ...detail,
      episodes: [episode1, episode2, lineTwoEpisode1, lineTwoEpisode2]
    };
    const session: PlaybackSession = {
      episode: episode2,
      item: multiLineDetail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const harness = renderPlaybackControllerHarness({
      activeQueueItemId: null,
      detail: multiLineDetail,
      playbackSession: session
    });

    await act(async () => {
      await harness.latest().actions.continuePlaybackAfterEnd();
    });

    expect(harness.playEpisode).not.toHaveBeenCalled();
    expect(harness.latest().playerStatus.running).toBe(false);
  });

  it("uses the current line for remote episode numbers and track navigation", async () => {
    const lineTwoEpisode1: Episode = {
      ...episode1,
      id: "line-two-ep-1",
      playFrom: "线路二",
      playUrl: "https://play.example/line-two/ep-1"
    };
    const lineTwoEpisode2: Episode = {
      ...episode2,
      id: "line-two-ep-2",
      playFrom: "线路二",
      playUrl: "https://play.example/line-two/ep-2"
    };
    const multiLineDetail: MediaDetail = {
      ...detail,
      episodes: [episode1, episode2, lineTwoEpisode1, lineTwoEpisode2]
    };
    const session: PlaybackSession = {
      episode: lineTwoEpisode2,
      item: multiLineDetail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const harness = renderPlaybackControllerHarness({
      activeQueueItemId: null,
      detail: multiLineDetail,
      playbackSession: session
    });

    expect(harness.latest().actions.playEpisodeByNumber(1)).toBe(true);
    expect(harness.playEpisode).toHaveBeenCalledWith(lineTwoEpisode1, {
      detail: multiLineDetail,
      preserveQueueItem: true
    });

    harness.playEpisode.mockClear();
    expect(harness.latest().actions.handlePlaybackRemoteKey("MediaTrackNext", "detail")).toBe(true);
    expect(harness.playEpisode).not.toHaveBeenCalled();
  });

  it("handles playback remote keys from player and non-player views", async () => {
    const dispatchKeyboardEvent = vi.fn();
    const openEpisodeSelector = vi.fn();
    const seekPlayer = vi.fn();
    const togglePlayerPaused = vi.fn();
    const session: PlaybackSession = {
      episode: episode1,
      item: detail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const harness = renderPlaybackControllerHarness({
      activePlaybackTarget: "browser",
      dispatchKeyboardEvent,
      openEpisodeSelector,
      playbackSession: session,
      seekPlayer,
      togglePlayerPaused
    });

    expect(harness.latest().actions.handlePlaybackRemoteKey("MediaPlayPause", "player")).toBe(true);
    expect(dispatchKeyboardEvent).toHaveBeenCalledWith("Enter");

    expect(harness.latest().actions.handlePlaybackRemoteKey("Menu", "player")).toBe(true);
    expect(dispatchKeyboardEvent).toHaveBeenCalledWith("Menu");
    expect(harness.latest().actions.handlePlaybackRemoteKey("Menu", "detail")).toBe(false);

    expect(harness.latest().actions.handlePlaybackRemoteKey("MediaPlayPause", "detail")).toBe(true);
    expect(togglePlayerPaused).toHaveBeenCalledOnce();

    expect(harness.latest().actions.handlePlaybackRemoteKey("MediaFastForward", "detail")).toBe(true);
    expect(seekPlayer).toHaveBeenCalledWith(30);

    await act(async () => {
      expect(harness.latest().actions.handlePlaybackRemoteKey("MediaTrackNext", "detail")).toBe(true);
      await Promise.resolve();
    });
    expect(harness.playEpisode).toHaveBeenCalledWith(episode2, {
      detail,
      preserveQueueItem: true
    });

    expect(harness.latest().actions.handlePlaybackRemoteKey("EpisodeSelector", "detail")).toBe(true);
    expect(openEpisodeSelector).toHaveBeenCalledOnce();

    expect(harness.latest().actions.handlePlaybackRemoteKey("ArrowRight", "player")).toBe(false);
  });

  it("plays the requested detail or queue episode from numeric remote keys", async () => {
    const session: PlaybackSession = {
      episode: episode1,
      item: detail,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const detailHarness = renderPlaybackControllerHarness({
      playbackSession: session
    });

    await act(async () => {
      expect(detailHarness.latest().actions.handlePlaybackRemoteKey("3", "player")).toBe(true);
      await Promise.resolve();
    });
    expect(detailHarness.playEpisode).toHaveBeenCalledWith(episode3, {
      detail,
      preserveQueueItem: true
    });

    detailHarness.playEpisode.mockClear();
    await act(async () => {
      expect(detailHarness.latest().actions.handlePlaybackRemoteKey("0", "player")).toBe(true);
      await Promise.resolve();
    });
    expect(detailHarness.playEpisode).not.toHaveBeenCalled();
    expect(detailHarness.latest().playbackStatus).toBe("没有第 10 集");

    const queueHarness = renderPlaybackControllerHarness({
      activeQueueItemId: queueItem1.id,
      playbackQueue: createQueue(0)
    });
    await act(async () => {
      expect(queueHarness.latest().actions.handlePlaybackRemoteKey("2", "detail")).toBe(true);
      await Promise.resolve();
    });

    expect(queueHarness.latest().activeQueueItemId).toBe(queueItem2.id);
    expect(queueHarness.persistPlaybackQueue).toHaveBeenCalledWith(expect.objectContaining({ currentIndex: 1 }));
  });
});
