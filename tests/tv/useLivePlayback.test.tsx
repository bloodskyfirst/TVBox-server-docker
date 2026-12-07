import { act, render, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { BrowserPlaybackType, LiveChannel, LiveStream, PlaybackSession, PlaybackSkipRule, PlayerStatus } from "../../src/shared/media";
import {
  resolvePlaybackExecutionPlan,
  type PlaybackExecutionPlan,
  type PlaybackIntent,
  type PlaybackPlan,
  type PlaybackTarget
} from "../../src/shared/playbackPolicy";
import { DEFAULT_PLAYBACK_PREFERENCES, type PlaybackPreferences, type PlaybackSurface } from "../../src/shared/settings";
import type { LiveFocusArea, ViewMode } from "../../src/tv/navigation";
import { STOPPED_PLAYER_STATUS, type PlayerFailure } from "../../src/tv/playbackState";
import { useLivePlayback, type LivePlaybackApi, type LivePreviewRequest, type UseLivePlaybackResult } from "../../src/tv/hooks/useLivePlayback";
import { liveChannelSourceId } from "../../src/tv/liveChannelLines";

const channel: LiveChannel = {
  group: "央视",
  id: "text:央视:CCTV1综合:0",
  name: "CCTV1综合",
  sourceName: "咪咕",
  url: "https://live.example/cctv1.m3u8"
};

const liveStream: LiveStream = {
  channel,
  id: "live-cctv1",
  playbackType: "hls",
  playlistUrl: "/api/live/streams/live-cctv1/index.m3u8",
  startedAt: "2026-07-07T00:00:00.000Z"
};

const secondChannel: LiveChannel = {
  group: "央视",
  id: "text:央视:CCTV2财经:1",
  name: "CCTV2财经",
  sourceName: "咪咕",
  url: "https://live.example/cctv2.m3u8"
};

const secondLiveStream: LiveStream = {
  channel: secondChannel,
  id: "live-cctv2",
  playbackType: "hls",
  playlistUrl: "/api/live/streams/live-cctv2/index.m3u8",
  startedAt: "2026-07-07T00:00:00.000Z"
};

const aggregatedChannel: LiveChannel = {
  group: "央视",
  id: "live:cctv:1",
  lines: [
    {
      id: "line-migu",
      name: "CCTV1综合",
      sourceName: "咪咕",
      url: "https://live.example/migu-cctv1.m3u8"
    },
    {
      id: "line-omnibox",
      name: "CCTV-1高清",
      sourceName: "Omnibox直播",
      url: "https://live.example/omnibox-cctv1.m3u8"
    }
  ],
  name: "CCTV1 综合",
  sourceName: "咪咕",
  url: "https://live.example/migu-cctv1.m3u8"
};

const aggregatedFallbackStream: LiveStream = {
  channel: {
    ...aggregatedChannel,
    sourceName: "Omnibox直播",
    url: "https://live.example/omnibox-cctv1.m3u8"
  },
  id: "live-cctv1-omnibox",
  playbackType: "hls",
  playlistUrl: "/api/live/streams/live-cctv1-omnibox/index.m3u8",
  startedAt: "2026-07-07T00:00:00.000Z"
};

const sameSourceFallbackChannel: LiveChannel = {
  ...aggregatedChannel,
  lines: [
    aggregatedChannel.lines?.[0] as NonNullable<LiveChannel["lines"]>[number],
    {
      id: "line-migu-backup",
      name: "CCTV1综合备用",
      sourceName: "咪咕",
      url: "https://live.example/migu-cctv1-backup.m3u8"
    },
    aggregatedChannel.lines?.[1] as NonNullable<LiveChannel["lines"]>[number]
  ]
};

const sameSourceFallbackStream: LiveStream = {
  ...aggregatedFallbackStream,
  channel: {
    ...sameSourceFallbackChannel,
    sourceName: "咪咕",
    url: "https://live.example/migu-cctv1-backup.m3u8"
  },
  id: "live-cctv1-migu-backup"
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

interface HarnessSnapshot {
  activePlaybackPlan: PlaybackExecutionPlan | PlaybackPlan | null;
  activeTarget: PlaybackTarget;
  actions: UseLivePlaybackResult;
  focusIndex: number;
  liveFocusArea: LiveFocusArea;
  liveLineMessage: string | null;
  liveLineStatusById: UseLivePlaybackResult["liveLineStatusById"];
  livePlaybackChannel: LiveChannel | null;
  livePlaybackStreamType: BrowserPlaybackType;
  livePlaybackStreamUrl: string;
  playbackStatus: string;
  playerMessage: string | null;
  playerFailure: PlayerFailure | null;
  playerStatus: PlayerStatus;
  previewLiveChannelId: string;
  previewLiveLineId: string;
  previewLiveStream: LiveStream | null;
  view: ViewMode;
}

function renderLivePlaybackHarness(
  options: {
    api?: Partial<LivePlaybackApi>;
    liveChannels?: LiveChannel[];
    preferences?: PlaybackPreferences;
    previewLiveStream?: LiveStream | null;
    previewLiveChannelId?: string;
    surfaceMode?: PlaybackSurface;
    view?: ViewMode;
  } = {}
) {
  const api: LivePlaybackApi = {
    fetchPlaybackExecutionPlan: vi.fn(async (intent: PlaybackIntent) => ({
      plan: resolvePlaybackExecutionPlan({
        intent,
        preferences: options.preferences ?? DEFAULT_PLAYBACK_PREFERENCES
      }),
      result: { status: "planned" as const }
    })),
    startLiveStream: vi.fn(async () => liveStream),
    stopBrowserPlaybackStream: vi.fn(async () => undefined),
    ...options.api
  };
  let latest: HarnessSnapshot | undefined;

  function Harness() {
    const [view, setView] = useState<ViewMode>(options.view ?? "live");
    const [focusIndex, setFocusIndex] = useState(0);
    const [previewLiveChannelId, setPreviewLiveChannelId] = useState(options.previewLiveChannelId ?? "");
    const [previewLiveStream, setPreviewLiveStream] = useState<LiveStream | null>(options.previewLiveStream ?? null);
    const [liveFocusArea, setLiveFocusArea] = useState<LiveFocusArea>("groups");
    const [livePlaybackChannel, setLivePlaybackChannel] = useState<LiveChannel | null>(null);
    const [livePlaybackStreamUrl, setLivePlaybackStreamUrl] = useState("");
    const [livePlaybackStreamType, setLivePlaybackStreamType] = useState<BrowserPlaybackType>("hls");
    const [browserPlaybackStreamUrl, setBrowserPlaybackStreamUrl] = useState("");
    const [browserPlaybackStartPositionSeconds, setBrowserPlaybackStartPositionSeconds] = useState(0);
    const [browserPlaybackStreamType, setBrowserPlaybackStreamType] = useState<BrowserPlaybackType>("hls");
    const [playbackProgressBaseSeconds, setPlaybackProgressBaseSeconds] = useState(0);
    const [activeTarget, setActivePlaybackTarget] = useState<PlaybackTarget>("browser");
    const [playerReturnView, setPlayerReturnView] = useState<"detail" | "home" | "live">("home");
    const [playerStatus, setPlayerStatus] = useState<PlayerStatus>(STOPPED_PLAYER_STATUS);
    const [playbackStatus, setPlaybackStatus] = useState("");
    const [playbackSession, setPlaybackSession] = useState<PlaybackSession | null>(null);
    const [playbackSkipRule, setPlaybackSkipRule] = useState<PlaybackSkipRule | null>(null);
    const [playerFailure, setPlayerFailure] = useState<PlayerFailure | null>(null);
    const [playerMessage, setPlayerMessage] = useState<string | null>(null);
    const [livePreviewError, setLivePreviewError] = useState<string | null>(null);
    const [isPreparingLivePreview, setIsPreparingLivePreview] = useState(false);
    const activePlaybackPlanRef = useRef<PlaybackPlan | null>(null);
    const activeQueueItemIdRef = useRef<string | null>(null);
    const browserPlaybackRequestRef = useRef(null);
    const livePreviewRequestRef = useRef<LivePreviewRequest | null>(null);
    const playbackSessionRef = useRef<PlaybackSession | null>(null);
    const playbackIntentVersionRef = useRef(0);
    const playerControlVersionRef = useRef(0);
    const playerPausedRef = useRef(false);
    const playerStatusRef = useRef<PlayerStatus>(STOPPED_PLAYER_STATUS);

    const actions = useLivePlayback({
      activePlaybackPlanRef,
      activeQueueItemIdRef,
      api,
      liveChannels: options.liveChannels ?? [channel, secondChannel],
      livePreviewRequestRef,
      playbackSessionRef,
      playbackIntentVersionRef,
      playerControlVersionRef,
      playerPausedRef,
      playerStatusRef,
      playerVolumePercent: 100,
      previewLiveChannelId,
      previewLiveStream,
      resetPlaybackStreams: () => {
        setBrowserPlaybackStreamUrl("");
        setBrowserPlaybackStartPositionSeconds(0);
        setPlaybackProgressBaseSeconds(0);
        setLivePlaybackStreamUrl("");
        setBrowserPlaybackStreamType("hls");
        setLivePlaybackStreamType("hls");
        browserPlaybackRequestRef.current = null;
      },
      saveCurrentPlaybackProgress: vi.fn(),
      setActivePlaybackTarget,
      setFocusIndex,
      setIsPreparingLivePreview,
      setLiveFocusArea,
      setLivePlaybackChannel,
      setLivePlaybackStreamType,
      setLivePlaybackStreamUrl,
      setLivePreviewError,
      setPlaybackSession,
      setPlaybackSkipRule,
      setPlaybackStatus,
      setPlayerFailure,
      setPlayerMessage,
      setPlayerReturnView,
      setPlayerStatus,
      setPreviewLiveChannelId,
      setPreviewLiveStream,
      setView,
      surfaceMode: options.surfaceMode ?? "display",
      view
    });

    latest = {
      activePlaybackPlan: activePlaybackPlanRef.current,
      activeTarget,
      actions,
      focusIndex,
      liveFocusArea,
      liveLineMessage: actions.liveLineMessage,
      liveLineStatusById: actions.liveLineStatusById,
      livePlaybackChannel,
      livePlaybackStreamType,
      livePlaybackStreamUrl,
      playbackStatus,
      playerMessage,
      playerFailure,
      playerStatus,
      previewLiveChannelId,
      previewLiveLineId: actions.previewLiveLineId,
      previewLiveStream,
      view
    };
    void browserPlaybackStreamUrl;
    void browserPlaybackStartPositionSeconds;
    void browserPlaybackStreamType;
    void playbackProgressBaseSeconds;
    void playerReturnView;
    void playbackSession;
    void playbackSkipRule;
    void livePreviewError;
    void isPreparingLivePreview;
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
    }
  };
}

describe("useLivePlayback", () => {
  it("starts browser live playback and exposes the page player state", async () => {
    const harness = renderLivePlaybackHarness();

    await act(async () => {
      await harness.latest().actions.playLiveChannel(channel, 2);
    });

    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "live",
      kind: "live",
      surface: "display"
    });
    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledTimes(1);
    expect(harness.api.startLiveStream).toHaveBeenCalledWith(channel);
    expect(harness.latest().view).toBe("player");
    expect(harness.latest().activeTarget).toBe("browser");
    expect(harness.latest().focusIndex).toBe(2);
    expect(harness.latest().liveFocusArea).toBe("channels");
    expect(harness.latest().previewLiveChannelId).toBe(channel.id);
    expect(harness.latest().livePlaybackChannel?.id).toBe(channel.id);
    expect(harness.latest().livePlaybackStreamUrl).toBe(liveStream.playlistUrl);
    expect(harness.latest().livePlaybackStreamType).toBe("hls");
    expect(harness.latest().playerStatus).toMatchObject({
      running: true,
      url: liveStream.playlistUrl
    });
    expect(harness.latest().playbackStatus).toBe("CCTV1综合");
  });

  it("reuses an existing preview stream before starting browser live playback", async () => {
    const harness = renderLivePlaybackHarness({ previewLiveStream: liveStream });

    await act(async () => {
      await harness.latest().actions.playLiveChannel(channel, 0);
    });

    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "live",
      kind: "live",
      surface: "display"
    });
    expect(harness.api.startLiveStream).not.toHaveBeenCalled();
    expect(harness.latest().livePlaybackStreamUrl).toBe(liveStream.playlistUrl);
    expect(harness.latest().previewLiveStream?.id).toBe(liveStream.id);
  });

  it("tries the next aggregated line and records an explicit switch result", async () => {
    const startLiveStream = vi.fn(async (requestedChannel: LiveChannel) => {
      if (requestedChannel.url.includes("migu")) {
        throw new Error("咪咕连接超时");
      }
      return aggregatedFallbackStream;
    });
    const harness = renderLivePlaybackHarness({
      api: { startLiveStream },
      liveChannels: [aggregatedChannel],
      view: "home"
    });

    await act(async () => {
      await harness.latest().actions.playLiveChannel(aggregatedChannel, 0);
    });

    expect(startLiveStream.mock.calls.map(([requestedChannel]) => requestedChannel.url)).toEqual([
      "https://live.example/migu-cctv1.m3u8",
      "https://live.example/omnibox-cctv1.m3u8"
    ]);
    expect(harness.latest().previewLiveLineId).toBe("line-omnibox");
    expect(harness.latest().liveLineStatusById).toMatchObject({
      "line-migu": { error: "咪咕连接超时", state: "failed" },
      "line-omnibox": { state: "healthy" }
    });
    expect(harness.latest().liveLineMessage).toBe("咪咕失败，已切换 Omnibox直播");
    expect(harness.latest().livePlaybackChannel?.sourceName).toBe("Omnibox直播");
  });

  it("tries another candidate in the selected source before switching sources", async () => {
    const startLiveStream = vi.fn(async (requestedChannel: LiveChannel) => {
      if (requestedChannel.url.endsWith("migu-cctv1.m3u8")) {
        throw new Error("咪咕首选地址超时");
      }
      if (requestedChannel.url.endsWith("migu-cctv1-backup.m3u8")) {
        return sameSourceFallbackStream;
      }
      throw new Error("不应提前切换到其他来源");
    });
    const harness = renderLivePlaybackHarness({
      api: { startLiveStream },
      liveChannels: [sameSourceFallbackChannel],
      view: "home"
    });

    await act(async () => {
      await harness.latest().actions.playLiveSource(sameSourceFallbackChannel, liveChannelSourceId("咪咕"), 0);
    });

    expect(startLiveStream.mock.calls.map(([requestedChannel]) => requestedChannel.url)).toEqual([
      "https://live.example/migu-cctv1.m3u8",
      "https://live.example/migu-cctv1-backup.m3u8"
    ]);
    expect(harness.latest().actions.previewLiveSourceId).toBe(liveChannelSourceId("咪咕"));
    expect(harness.latest().actions.liveSourceStatusById[liveChannelSourceId("咪咕")]).toEqual({ state: "healthy" });
    expect(harness.latest().actions.liveSourceMessage).toBe("咪咕首选地址失败，已使用备用地址");
  });

  it("plays a manually selected line before the configured source order", async () => {
    const startLiveStream = vi.fn(async () => aggregatedFallbackStream);
    const harness = renderLivePlaybackHarness({
      api: { startLiveStream },
      liveChannels: [aggregatedChannel],
      view: "home"
    });

    await act(async () => {
      await harness.latest().actions.playLiveLine(aggregatedChannel, "line-omnibox", 0);
    });

    expect(startLiveStream).toHaveBeenCalledOnce();
    expect(startLiveStream).toHaveBeenCalledWith(expect.objectContaining({ sourceName: "Omnibox直播", url: "https://live.example/omnibox-cctv1.m3u8" }));
    expect(harness.latest().previewLiveLineId).toBe("line-omnibox");
  });

  it("resolves live preview streams through the backend preview plan", async () => {
    const harness = renderLivePlaybackHarness({ previewLiveChannelId: channel.id });

    await waitFor(() => expect(harness.latest().previewLiveStream?.id).toBe(liveStream.id));

    expect(harness.api.fetchPlaybackExecutionPlan).toHaveBeenCalledWith({
      contentType: "live",
      kind: "preview",
      surface: "display"
    });
  });

  it("marks live playback plan failures with a stable playback error code", async () => {
    const harness = renderLivePlaybackHarness({
      api: {
        fetchPlaybackExecutionPlan: vi.fn(async () => {
          throw new Error("计划接口失败");
        })
      },
      surfaceMode: "display"
    });

    await act(async () => {
      await harness.latest().actions.playLiveChannel(channel, 1);
    });

    expect(harness.api.startLiveStream).not.toHaveBeenCalled();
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

  it("clears live playback state without touching generic player state", async () => {
    const harness = renderLivePlaybackHarness();

    await act(async () => {
      await harness.latest().actions.playLiveChannel(channel, 0);
      harness.latest().actions.stopLivePlayback();
    });

    expect(harness.latest().livePlaybackChannel).toBeNull();
    expect(harness.latest().livePlaybackStreamUrl).toBe("");
    expect(harness.latest().livePlaybackStreamType).toBe("hls");
    expect(harness.latest().playerStatus.running).toBe(true);
  });

  it("keeps the latest live channel when an older stream starts later", async () => {
    const firstStream = createDeferred<LiveStream>();
    const harness = renderLivePlaybackHarness({
      api: {
        startLiveStream: vi.fn((requestedChannel) => (requestedChannel.id === channel.id ? firstStream.promise : Promise.resolve(secondLiveStream)))
      },
      view: "home"
    });

    let firstPlayback!: Promise<void>;
    await act(async () => {
      firstPlayback = harness.latest().actions.playLiveChannel(channel, 0);
      await Promise.resolve();
    });
    await act(async () => {
      await harness.latest().actions.playLiveChannel(secondChannel, 1);
    });
    await act(async () => {
      firstStream.resolve(liveStream);
      await firstPlayback;
    });

    expect(harness.latest().livePlaybackChannel?.id).toBe(secondChannel.id);
    expect(harness.latest().livePlaybackStreamUrl).toBe(secondLiveStream.playlistUrl);
    expect(harness.latest().playbackStatus).toBe(secondChannel.name);
    expect(harness.api.stopBrowserPlaybackStream).toHaveBeenCalledWith(liveStream.playlistUrl);
  });

  it("does not restore live playback when a pending stream finishes after stop", async () => {
    const pendingStream = createDeferred<LiveStream>();
    const startLiveStream = vi.fn(() => pendingStream.promise);
    const harness = renderLivePlaybackHarness({
      api: { startLiveStream },
      view: "home"
    });

    let playback!: Promise<void>;
    await act(async () => {
      playback = harness.latest().actions.playLiveChannel(channel, 0);
    });
    await waitFor(() => expect(startLiveStream).toHaveBeenCalledWith(channel));
    await act(async () => {
      harness.latest().actions.stopLivePlayback();
    });
    await act(async () => {
      pendingStream.resolve(liveStream);
      await playback;
    });

    expect(harness.latest().livePlaybackChannel).toBeNull();
    expect(harness.latest().livePlaybackStreamUrl).toBe("");
    expect(harness.latest().view).toBe("home");
    expect(harness.api.stopBrowserPlaybackStream).toHaveBeenCalledWith(liveStream.playlistUrl);
  });
});
