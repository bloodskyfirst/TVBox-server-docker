import { act, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { BrowserPlaybackType, Episode, LiveStream, MediaDetail, PlaybackQueueItem, PlaybackSession, PlayerStatus, Source } from "../../src/shared/media";
import {
  resolvePlaybackExecutionPlan,
  type PlaybackExecutionPlan,
  type PlaybackIntent,
  type PlaybackPlan,
  type PlaybackTarget
} from "../../src/shared/playbackPolicy";
import { DEFAULT_PLAYBACK_PREFERENCES, type PlaybackPreferences, type PlaybackSurface } from "../../src/shared/settings";
import type { ViewMode } from "../../src/tv/navigation";
import { STOPPED_PLAYER_STATUS, type PlayerFailure } from "../../src/tv/playbackState";
import type { DetailSourceMatch } from "../../src/tv/sourceSwitching";
import { useEpisodePlayback, type BrowserPlaybackRequest, type EpisodePlaybackApi, type UseEpisodePlaybackResult } from "../../src/tv/hooks/useEpisodePlayback";

const sourceA: Source = {
  enabled: true,
  id: "source-a",
  name: "源 A",
  type: "tvbox2"
};

const sourceB: Source = {
  enabled: true,
  id: "source-b",
  name: "源 B",
  type: "tvbox2"
};

const episode1: Episode = {
  id: "ep-1",
  mediaId: "movie-1",
  playFrom: "线路一",
  playUrl: "https://play.example/source-a/ep-1",
  title: "第 1 集"
};

const episode2: Episode = {
  id: "ep-2",
  mediaId: "movie-1",
  playFrom: "线路一",
  playUrl: "https://play.example/source-a/ep-2",
  title: "第 2 集"
};

const detail: MediaDetail = {
  coverUrl: "https://image.example/movie.jpg",
  episodes: [episode1, episode2],
  id: "movie-1",
  sourceId: sourceA.id,
  subtitle: "科幻剧",
  tags: ["影视"],
  title: "三体"
};

const switchedEpisode: Episode = {
  id: "ep-b-2",
  mediaId: "movie-1-b",
  playFrom: "高清线",
  playUrl: "https://play.example/source-b/ep-2",
  title: "第 2 集"
};

const switchedDetail: MediaDetail = {
  coverUrl: "https://image.example/movie-b.jpg",
  episodes: [
    {
      id: "ep-b-1",
      mediaId: "movie-1-b",
      playFrom: "高清线",
      playUrl: "https://play.example/source-b/ep-1",
      title: "第 1 集"
    },
    switchedEpisode
  ],
  id: "movie-1-b",
  sourceId: sourceB.id,
  subtitle: "科幻剧",
  tags: ["影视"],
  title: "三体"
};

const browserStream: LiveStream = {
  channel: {
    group: "影视",
    id: "browser:movie-1:ep-1",
    name: "三体",
    url: "https://stream.example/movie.m3u8"
  },
  id: "browser-stream-1",
  playbackType: "hls",
  playlistUrl: "/api/player/browser-streams/browser-stream-1/index.m3u8",
  startedAt: "2026-07-07T00:00:00.000Z"
};

interface HarnessSnapshot {
  activePlaybackPlan: PlaybackExecutionPlan | PlaybackPlan | null;
  activeTarget: PlaybackTarget;
  actions: UseEpisodePlaybackResult;
  browserPlaybackRequest: BrowserPlaybackRequest | null;
  browserPlaybackStartPositionSeconds: number;
  browserPlaybackStreamType: BrowserPlaybackType;
  browserPlaybackStreamUrl: string;
  detail: MediaDetail | null;
  isLoadingLibrary: boolean;
  playbackSession: PlaybackSession | null;
  playbackStatus: string;
  playerFailure: PlayerFailure | null;
  playerMessage: string | null;
  playerStatus: PlayerStatus;
  queueItemId: string | null;
  view: ViewMode;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

function renderEpisodePlaybackHarness(
  options: {
    api?: Partial<EpisodePlaybackApi>;
    initialPlaybackSession?: PlaybackSession | null;
    initialQueueItemId?: string | null;
    onSourceResolveSettled?: () => void;
    onSourceSwitchQueueItem?: (input: {
      currentQueueItemId: string;
      detail: MediaDetail;
      episode: Episode;
    }) => Promise<PlaybackQueueItem | null> | PlaybackQueueItem | null;
    preferences?: PlaybackPreferences;
    resumePositionSeconds?: number;
    surfaceMode?: PlaybackSurface;
    view?: ViewMode;
  } = {}
) {
  const resolveEpisodePlayUrl = vi.fn(async () => ({
    headers: { Referer: "https://example.test/" },
    url: "https://stream.example/movie.m3u8"
  }));
  const preferences = options.preferences ?? DEFAULT_PLAYBACK_PREFERENCES;
  const fetchPlaybackExecutionPlan = vi.fn(async (intent: PlaybackIntent) => ({
    plan: resolvePlaybackExecutionPlan({
      intent,
      preferences
    }),
    result: { status: "planned" as const }
  }));
  const api: EpisodePlaybackApi = {
    fetchMediaDetail: vi.fn(async () => switchedDetail),
    fetchPlaybackExecutionPlan,
    resolveEpisodePlayUrl,
    startBrowserPlaybackStream: vi.fn(async () => browserStream),
    stopBrowserPlaybackStream: vi.fn(async () => undefined),
    ...options.api
  };
  let latest: HarnessSnapshot | undefined;
  const recordHistory = vi.fn(async () => undefined);
  const saveCurrentPlaybackProgress = vi.fn();
  const savePlaybackProgressSnapshot = vi.fn();

  function Harness() {
    const [view, setView] = useState<ViewMode>(options.view ?? "detail");
    const [currentDetail, setDetail] = useState<MediaDetail | null>(detail);
    const [activeTarget, setActivePlaybackTarget] = useState<PlaybackTarget>("browser");
    const [browserPlaybackStreamUrl, setBrowserPlaybackStreamUrl] = useState("");
    const [browserPlaybackStartPositionSeconds, setBrowserPlaybackStartPositionSeconds] = useState(0);
    const [browserPlaybackStreamType, setBrowserPlaybackStreamType] = useState<BrowserPlaybackType>("hls");
    const [playbackProgressBaseSeconds, setPlaybackProgressBaseSeconds] = useState(0);
    const [playerReturnView, setPlayerReturnView] = useState<"detail" | "home" | "live">("detail");
    const [playbackSession, setPlaybackSession] = useState<PlaybackSession | null>(options.initialPlaybackSession ?? null);
    const [playerStatus, setPlayerStatus] = useState<PlayerStatus>(STOPPED_PLAYER_STATUS);
    const [playbackStatus, setPlaybackStatus] = useState("");
    const [playerFailure, setPlayerFailure] = useState<PlayerFailure | null>(null);
    const [playerMessage, setPlayerMessage] = useState<string | null>(null);
    const [isLoadingLibrary, setIsLoadingLibrary] = useState(false);
    const activePlaybackPlanRef = useRef<PlaybackPlan | null>(null);
    const activeQueueItemIdRef = useRef<string | null>(options.initialQueueItemId ?? null);
    const browserPlaybackRequestRef = useRef<BrowserPlaybackRequest | null>(null);
    const playbackSessionRef = useRef<PlaybackSession | null>(options.initialPlaybackSession ?? null);
    const playbackIntentVersionRef = useRef(0);
    const playerControlVersionRef = useRef(0);
    const playerPausedRef = useRef(false);
    const playerStatusRef = useRef<PlayerStatus>(STOPPED_PLAYER_STATUS);

    const actions = useEpisodePlayback({
      activePlaybackPlanRef,
      activeQueueItemIdRef,
      api,
      browserPlaybackRequestRef,
      detail: currentDetail,
      playbackSession,
      playbackSessionRef,
      playbackIntentVersionRef,
      playerControlVersionRef,
      playerPausedRef,
      playerStatusRef,
      playerVolumePercent: 100,
      readBrowserResumePositionSeconds: () => options.resumePositionSeconds ?? 0,
      recordHistory,
      onSourceResolveSettled: options.onSourceResolveSettled,
      onSourceSwitchQueueItem: options.onSourceSwitchQueueItem,
      resetPlaybackStreams: () => {
        setBrowserPlaybackStreamUrl("");
        setBrowserPlaybackStartPositionSeconds(0);
        setPlaybackProgressBaseSeconds(0);
        setBrowserPlaybackStreamType("hls");
        browserPlaybackRequestRef.current = null;
      },
      saveCurrentPlaybackProgress,
      savePlaybackProgressSnapshot,
      selectedSourceName: sourceA.name,
      setActivePlaybackTarget,
      setBrowserPlaybackStartPositionSeconds,
      setBrowserPlaybackStreamType,
      setBrowserPlaybackStreamUrl,
      setDetail,
      setIsLoadingLibrary,
      setLivePlaybackChannel: vi.fn(),
      setPlaybackProgressBaseSeconds,
      setPlaybackSession,
      setPlaybackStatus,
      setPlayerFailure,
      setPlayerMessage,
      setPlayerReturnView,
      setPlayerStatus,
      setView,
      sources: [sourceA, sourceB],
      surfaceMode: options.surfaceMode ?? "display",
      view
    });

    latest = {
      activePlaybackPlan: activePlaybackPlanRef.current,
      activeTarget,
      actions,
      browserPlaybackRequest: browserPlaybackRequestRef.current,
      browserPlaybackStartPositionSeconds,
      browserPlaybackStreamType,
      browserPlaybackStreamUrl,
      detail: currentDetail,
      isLoadingLibrary,
      playbackSession,
      playbackStatus,
      playerFailure,
      playerMessage,
      playerStatus,
      queueItemId: activeQueueItemIdRef.current,
      view
    };
    void playbackProgressBaseSeconds;
    void playerReturnView;
    return null;
  }

  render(<Harness />);

  return {
    api,
    latest: () => {
      if (!latest) {
        throw new Error("harness did not render");
      }
      return latest;
    },
    recordHistory,
    saveCurrentPlaybackProgress,
    savePlaybackProgressSnapshot
  };
}

describe("useEpisodePlayback", () => {
  it("starts browser episode playback and enters the React player view", async () => {
    const harness = renderEpisodePlaybackHarness();

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(harness.api.resolveEpisodePlayUrl).toHaveBeenCalledWith(sourceA.id, episode1);
    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "video",
      kind: "episode",
      surface: "display"
    });
    expect(harness.api.startBrowserPlaybackStream).toHaveBeenCalledWith("https://stream.example/movie.m3u8", {
      episode: episode1,
      headers: { Referer: "https://example.test/" },
      item: detail,
      lineName: "线路一",
      sourceName: "源 A"
    });
    expect(harness.latest().view).toBe("player");
    expect(harness.latest().activeTarget).toBe("browser");
    expect(harness.latest().browserPlaybackRequest?.url).toBe("https://stream.example/movie.m3u8");
    expect(harness.latest().browserPlaybackStreamUrl).toBe(browserStream.playlistUrl);
    expect(harness.latest().browserPlaybackStreamType).toBe("hls");
    expect(harness.latest().playerStatus).toMatchObject({
      running: true,
      url: "https://stream.example/movie.m3u8"
    });
    expect(harness.latest().playbackSession?.episode.id).toBe(episode1.id);
    expect(harness.latest().playbackStatus).toBe("第 1 集");
    expect(harness.recordHistory).toHaveBeenCalledWith(detail, episode1);
  });

  it("uses playerContent position, artwork, and description when local progress is empty", async () => {
    const harness = renderEpisodePlaybackHarness({
      api: {
        resolveEpisodePlayUrl: vi.fn(async () => ({
          artworkUrl: "https://image.example/episode.jpg",
          description: "本集简介",
          positionSeconds: 125.5,
          url: "https://stream.example/movie.m3u8"
        }))
      },
      resumePositionSeconds: 0
    });

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(harness.latest().browserPlaybackStartPositionSeconds).toBe(125.5);
    expect(harness.latest().playbackSession?.item).toMatchObject({
      coverUrl: "https://image.example/episode.jpg",
      description: "本集简介"
    });
    expect(harness.api.startBrowserPlaybackStream).toHaveBeenCalledWith(
      "https://stream.example/movie.m3u8",
      expect.objectContaining({
        item: expect.objectContaining({ coverUrl: "https://image.example/episode.jpg", description: "本集简介" })
      })
    );
  });

  it("marks playback plan failures with a stable playback error code", async () => {
    const harness = renderEpisodePlaybackHarness({
      api: {
        fetchPlaybackExecutionPlan: vi.fn(async () => {
          throw new Error("计划接口失败");
        })
      }
    });

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(harness.api.resolveEpisodePlayUrl).not.toHaveBeenCalled();
    expect(harness.latest().view).toBe("player");
    expect(harness.latest().playbackStatus).toBe("播放计划失败");
    expect(harness.latest().playerFailure).toMatchObject({
      detail: "计划接口失败",
      errorCode: "playback_plan_failed",
      result: {
        errorCode: "playback_plan_failed",
        message: "计划接口失败",
        status: "failed"
      },
      title: "播放计划失败"
    });
  });

  it("marks resolve failures with a stable playback error code", async () => {
    const onSourceResolveSettled = vi.fn();
    const harness = renderEpisodePlaybackHarness({
      api: {
        resolveEpisodePlayUrl: vi.fn(async () => {
          throw new Error("源返回空播放地址");
        })
      },
      onSourceResolveSettled
    });

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(harness.latest().playerFailure).toMatchObject({
      detail: "源返回空播放地址",
      errorCode: "resolve_failed",
      message: "未取得可播放地址，请查看具体原因",
      result: {
        errorCode: "resolve_failed",
        message: "源返回空播放地址",
        status: "failed"
      },
      title: "解析失败"
    });
    expect(onSourceResolveSettled).toHaveBeenCalledTimes(1);
  });

  it("preserves a cloud login challenge for the player instead of showing a generic parse failure", async () => {
    const challenge = {
      action: "baotvbox-cloud-login:quark",
      mode: "qr" as const,
      provider: "quark" as const,
      providerName: "夸克"
    };
    const harness = renderEpisodePlaybackHarness({
      api: {
        resolveEpisodePlayUrl: vi.fn(async () => {
          throw Object.assign(new Error("需要先登录夸克网盘。"), { challenge });
        })
      }
    });

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(harness.latest().playerFailure).toMatchObject({
      detail: "需要先登录夸克网盘。",
      loginChallenge: challenge,
      message: "请完成夸克登录后继续播放",
      title: "需要登录夸克"
    });
    expect(harness.latest().playbackStatus).toBe("等待网盘登录");
  });

  it("refreshes source status after a successful resolve", async () => {
    const onSourceResolveSettled = vi.fn();
    const harness = renderEpisodePlaybackHarness({ onSourceResolveSettled });

    await act(async () => {
      await harness.latest().actions.playEpisode(episode1);
    });

    expect(onSourceResolveSettled).toHaveBeenCalledTimes(1);
  });

  it("resolves queue continuation playback through the backend plan", async () => {
    const harness = renderEpisodePlaybackHarness();

    await act(async () => {
      await harness.latest().actions.playEpisode(episode2, {
        detail,
        preserveQueueItem: true
      });
    });

    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "video",
      kind: "queue-continuation",
      surface: "display"
    });
    expect(harness.latest().playbackSession?.episode.id).toBe(episode2.id);
  });

  it("keeps the latest episode when an older browser stream starts later", async () => {
    const firstStream = createDeferred<LiveStream>();
    const secondStream: LiveStream = {
      ...browserStream,
      channel: { ...browserStream.channel, id: "browser:movie-1:ep-2" },
      id: "browser-stream-2",
      playlistUrl: "/api/player/browser-streams/browser-stream-2/index.m3u8"
    };
    const startBrowserPlaybackStream = vi.fn((url: string) => (url.includes("ep-1") ? firstStream.promise : Promise.resolve(secondStream)));
    const harness = renderEpisodePlaybackHarness({
      api: {
        resolveEpisodePlayUrl: vi.fn(async (_sourceId, episode) => ({
          url: `https://stream.example/${episode.id}.m3u8`
        })),
        startBrowserPlaybackStream
      }
    });

    let firstPlayback!: Promise<{ ok: boolean; message?: string }>;
    await act(async () => {
      firstPlayback = harness.latest().actions.playEpisode(episode1);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await harness.latest().actions.playEpisode(episode2);
    });
    await act(async () => {
      firstStream.resolve({
        ...browserStream,
        playlistUrl: "/api/player/browser-streams/browser-stream-1/index.m3u8"
      });
      await firstPlayback;
    });

    expect(harness.latest().playbackSession?.episode.id).toBe(episode2.id);
    expect(harness.latest().browserPlaybackStreamUrl).toBe(secondStream.playlistUrl);
    expect(harness.latest().playbackStatus).toBe(episode2.title);
    expect(harness.api.stopBrowserPlaybackStream).toHaveBeenCalledWith(browserStream.playlistUrl);
    expect(harness.recordHistory).toHaveBeenCalledTimes(1);
    expect(harness.recordHistory).toHaveBeenCalledWith(detail, episode2);
  });

  it("switches player source with the new detail and resumes the current position", async () => {
    const playbackSession: PlaybackSession = {
      episode: episode2,
      item: detail,
      lineName: episode2.playFrom,
      sourceName: sourceA.name,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const match: DetailSourceMatch = {
      item: switchedDetail,
      sourceId: sourceB.id,
      sourceName: sourceB.name
    };
    const harness = renderEpisodePlaybackHarness({
      initialPlaybackSession: playbackSession,
      resumePositionSeconds: 88,
      view: "player"
    });

    await act(async () => {
      await harness.latest().actions.switchEpisodeSource(match);
    });

    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "video",
      kind: "source-switch",
      surface: "display"
    });
    expect(harness.api.fetchMediaDetail).toHaveBeenCalledWith(sourceB.id, switchedDetail.id);
    expect(harness.api.resolveEpisodePlayUrl).toHaveBeenCalledWith(sourceB.id, switchedEpisode);
    expect(harness.latest().detail?.sourceId).toBe(sourceB.id);
    expect(harness.latest().playbackSession?.item.sourceId).toBe(sourceB.id);
    expect(harness.latest().playbackSession?.episode.id).toBe(switchedEpisode.id);
    expect(harness.latest().browserPlaybackStartPositionSeconds).toBe(88);
    expect(harness.latest().playerStatus.positionSeconds).toBe(88);
    expect(harness.latest().playbackStatus).toBe("第 2 集");
    expect(harness.latest().isLoadingLibrary).toBe(false);
  });

  it("updates the active playlist item when switching source during queue playback", async () => {
    const playbackSession: PlaybackSession = {
      episode: episode2,
      item: detail,
      lineName: episode2.playFrom,
      sourceName: sourceA.name,
      startedAt: "2026-07-07T00:00:00.000Z"
    };
    const replacementQueueItem: PlaybackQueueItem = {
      addedAt: "2026-07-07T00:00:00.000Z",
      episodeId: switchedEpisode.id,
      episodeTitle: switchedEpisode.title,
      id: "default:source-b:movie-1-b:ep-b-2",
      mediaId: switchedDetail.id,
      playFrom: switchedEpisode.playFrom,
      playUrl: switchedEpisode.playUrl,
      sourceId: sourceB.id,
      sourceName: sourceB.name,
      title: switchedDetail.title
    };
    const onSourceSwitchQueueItem = vi.fn(async () => replacementQueueItem);
    const match: DetailSourceMatch = {
      item: switchedDetail,
      sourceId: sourceB.id,
      sourceName: sourceB.name
    };
    const harness = renderEpisodePlaybackHarness({
      initialPlaybackSession: playbackSession,
      initialQueueItemId: "default:source-a:movie-1:ep-2",
      onSourceSwitchQueueItem,
      resumePositionSeconds: 33,
      view: "player"
    });

    await act(async () => {
      await harness.latest().actions.switchEpisodeSource(match);
    });

    expect(onSourceSwitchQueueItem).toHaveBeenCalledWith({
      currentQueueItemId: "default:source-a:movie-1:ep-2",
      detail: switchedDetail,
      episode: switchedEpisode
    });
    expect(harness.latest().queueItemId).toBe(replacementQueueItem.id);
    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "video",
      kind: "source-switch",
      surface: "display"
    });
  });
});
