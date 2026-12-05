import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { BrowserPlaybackType, LiveChannel, LiveChannelLine, LiveStream, PlaybackSession, PlaybackSkipRule, PlayerStatus } from "../../shared/media";
import type { PlaybackExecutionPlan, PlaybackIntentKind, PlaybackPlan, PlaybackTarget } from "../../shared/playbackPolicy";
import type { PlaybackSurface } from "../../shared/settings";
import {
  fetchPlaybackExecutionPlan as fetchPlaybackExecutionPlanApi,
  startLiveStream as startLiveStreamApi,
  stopBrowserPlaybackStream as stopBrowserPlaybackStreamApi,
  type LiveStreamOptions
} from "../api";
import type { LiveFocusArea, ViewMode } from "../navigation";
import { createPlayerFailure, readErrorMessage, STOPPED_PLAYER_STATUS, type PlayerFailure } from "../playbackState";
import {
  findLiveChannelLine,
  findLiveChannelSource,
  getLiveChannelLines,
  getLiveChannelSources,
  liveChannelForLine,
  liveChannelSourceId,
  orderLiveChannelLines,
  type LiveChannelSource
} from "../liveChannelLines";

export interface LivePlaybackApi {
  fetchPlaybackExecutionPlan(intent: { contentType: "live"; kind: PlaybackIntentKind; surface: PlaybackSurface }): Promise<{ plan: PlaybackExecutionPlan }>;
  startLiveStream(channel: LiveChannel, options?: LiveStreamOptions): Promise<LiveStream>;
  stopBrowserPlaybackStream(playlistUrl?: string): Promise<void>;
}

export interface LivePreviewRequest {
  key: string;
  promise: Promise<LiveStream>;
}

export interface UseLivePlaybackInput {
  activePlaybackPlanRef: MutableRefObject<PlaybackPlan | null>;
  activeQueueItemIdRef: MutableRefObject<string | null>;
  api?: Partial<LivePlaybackApi>;
  liveChannels: LiveChannel[];
  livePreviewRequestRef: MutableRefObject<LivePreviewRequest | null>;
  playbackIntentVersionRef: MutableRefObject<number>;
  playbackSessionRef: MutableRefObject<PlaybackSession | null>;
  playerControlVersionRef: MutableRefObject<number>;
  playerPausedRef: MutableRefObject<boolean>;
  playerStatusRef: MutableRefObject<PlayerStatus>;
  playerVolumePercent: number;
  previewLiveChannelId: string;
  previewLiveStream: LiveStream | null;
  resetPlaybackStreams(): void;
  saveCurrentPlaybackProgress(): void;
  setActivePlaybackTarget: Dispatch<SetStateAction<PlaybackTarget>>;
  setFocusIndex: Dispatch<SetStateAction<number>>;
  setIsPreparingLivePreview: Dispatch<SetStateAction<boolean>>;
  setLiveFocusArea: Dispatch<SetStateAction<LiveFocusArea>>;
  setLivePlaybackChannel: Dispatch<SetStateAction<LiveChannel | null>>;
  setLivePlaybackStreamType: Dispatch<SetStateAction<BrowserPlaybackType>>;
  setLivePlaybackStreamUrl: Dispatch<SetStateAction<string>>;
  setLivePreviewError: Dispatch<SetStateAction<string | null>>;
  setPlaybackSession: Dispatch<SetStateAction<PlaybackSession | null>>;
  setPlaybackSkipRule: Dispatch<SetStateAction<PlaybackSkipRule | null>>;
  setPlaybackStatus: Dispatch<SetStateAction<string>>;
  setPlayerFailure: Dispatch<SetStateAction<PlayerFailure | null>>;
  setPlayerMessage: Dispatch<SetStateAction<string | null>>;
  setPlayerReturnView: Dispatch<SetStateAction<"detail" | "home" | "live">>;
  setPlayerStatus: Dispatch<SetStateAction<PlayerStatus>>;
  setPreviewLiveChannelId: Dispatch<SetStateAction<string>>;
  setPreviewLiveStream: Dispatch<SetStateAction<LiveStream | null>>;
  setView: Dispatch<SetStateAction<ViewMode>>;
  surfaceMode: PlaybackSurface;
  view: ViewMode;
}

export interface UseLivePlaybackResult {
  playLiveChannel(channel: LiveChannel, index: number, options?: { message?: string; surface?: PlaybackSurface }): Promise<void>;
  playLiveLine(channel: LiveChannel, lineId: string, index: number): Promise<void>;
  playLiveSource(channel: LiveChannel, sourceId: string, index: number): Promise<void>;
  handlePreviewPlaybackError(message: string): void;
  liveLineMessage: string | null;
  liveLineStatusById: Record<string, LiveLineStatus>;
  liveSourceMessage: string | null;
  liveSourceStatusById: Record<string, LiveSourceStatus>;
  previewLiveChannel: LiveChannel | null;
  previewPlaybackChannel: LiveChannel | null;
  previewLiveChannelIndex: number;
  previewLiveLineId: string;
  previewLiveLines: LiveChannelLine[];
  previewLiveSourceId: string;
  previewLiveSources: LiveChannelSource[];
  previewLiveStreamType?: BrowserPlaybackType;
  previewLiveStreamUrl?: string;
  selectLiveLine(channel: LiveChannel, lineId: string): void;
  selectLiveSource(channel: LiveChannel, sourceId: string): void;
  stopLivePlayback(): void;
}

export interface LiveLineStatus {
  error?: string;
  state: "failed" | "healthy" | "unknown";
}

export type LiveSourceStatus = LiveLineStatus;

interface LiveStreamSelection {
  channel: LiveChannel;
  line: LiveChannelLine;
  stream: LiveStream;
}

export function liveStreamKey(channel: LiveChannel): string {
  return `${channel.id}\n${channel.url}`;
}

function liveFallbackMessage(failedLines: LiveChannelLine[], selectedLine: LiveChannelLine): string | null {
  const failedLine = failedLines[0];
  if (!failedLine) {
    return null;
  }
  if (liveChannelSourceId(failedLine.sourceName) === liveChannelSourceId(selectedLine.sourceName)) {
    return `${selectedLine.sourceName}首选地址失败，已使用备用地址`;
  }
  return `${failedLine.sourceName}失败，已切换 ${selectedLine.sourceName}`;
}

export function useLivePlayback(input: UseLivePlaybackInput): UseLivePlaybackResult {
  const api = useMemo<LivePlaybackApi>(
    () => ({
      fetchPlaybackExecutionPlan: input.api?.fetchPlaybackExecutionPlan ?? fetchPlaybackExecutionPlanApi,
      startLiveStream: input.api?.startLiveStream ?? startLiveStreamApi,
      stopBrowserPlaybackStream: input.api?.stopBrowserPlaybackStream ?? stopBrowserPlaybackStreamApi
    }),
    [
      input.api?.fetchPlaybackExecutionPlan,
      input.api?.startLiveStream,
      input.api?.stopBrowserPlaybackStream
    ]
  );
  const browserPlaybackIntentRef = useRef<{ channelKey: string; version: number } | null>(null);
  const preferredLineIdByChannelRef = useRef<Record<string, string>>({});
  const liveLineStatusByIdRef = useRef<Record<string, LiveLineStatus>>({});
  const [preferredLineIdByChannel, setPreferredLineIdByChannel] = useState<Record<string, string>>({});
  const [liveLineStatusById, setLiveLineStatusById] = useState<Record<string, LiveLineStatus>>({});
  const [liveLineMessage, setLiveLineMessage] = useState<string | null>(null);
  const [lineSelectionRevision, setLineSelectionRevision] = useState(0);

  const rememberPreferredLine = useCallback((channelId: string, lineId: string) => {
    const next = { ...preferredLineIdByChannelRef.current, [channelId]: lineId };
    preferredLineIdByChannelRef.current = next;
    setPreferredLineIdByChannel(next);
  }, []);

  const markLineStatus = useCallback((line: LiveChannelLine, status: LiveLineStatus) => {
    const next = { ...liveLineStatusByIdRef.current, [line.id]: status };
    liveLineStatusByIdRef.current = next;
    setLiveLineStatusById(next);
  }, []);

  const orderedLinesForChannel = useCallback((channel: LiveChannel, preferredLineId?: string): LiveChannelLine[] => {
    const preferredId = preferredLineId ?? preferredLineIdByChannelRef.current[channel.id];
    return orderLiveChannelLines(channel, { preferredLineId: preferredId });
  }, []);

  const isLiveStreamForChannel = useCallback(
    (stream: LiveStream | null, channel: LiveChannel): boolean => Boolean(stream && liveStreamKey(stream.channel) === liveStreamKey(channel)),
    []
  );

  const resolveLivePlaybackPlan = useCallback(
    async (kind: PlaybackIntentKind, surface: PlaybackSurface = input.surfaceMode): Promise<PlaybackExecutionPlan> =>
      (
        await api.fetchPlaybackExecutionPlan({
          contentType: "live",
          kind,
          surface
        })
      ).plan,
    [api, input.surfaceMode]
  );

  const requestLiveLineStream = useCallback(
    async (channel: LiveChannel): Promise<LiveStream> => {
      if (isLiveStreamForChannel(input.previewLiveStream, channel)) {
        return input.previewLiveStream as LiveStream;
      }

      const key = liveStreamKey(channel);
      const activeRequest = input.livePreviewRequestRef.current;
      if (activeRequest?.key === key) {
        return activeRequest.promise;
      }

      const promise = api.startLiveStream(channel).finally(() => {
        const currentRequest = input.livePreviewRequestRef.current;
        if (currentRequest?.key === key && currentRequest.promise === promise) {
          input.livePreviewRequestRef.current = null;
        }
      });
      input.livePreviewRequestRef.current = { key, promise };
      return promise;
    },
    [api.startLiveStream, input.livePreviewRequestRef, input.previewLiveStream, isLiveStreamForChannel]
  );

  const requestLiveStream = useCallback(
    async (channel: LiveChannel, options: { preferredLineId?: string; resolvePreviewPlan?: boolean } = {}): Promise<LiveStreamSelection> => {
      if (options.resolvePreviewPlan !== false) {
        await resolveLivePlaybackPlan("preview");
      }

      const failedLines: LiveChannelLine[] = [];
      let lastError: unknown;
      for (const line of orderedLinesForChannel(channel, options.preferredLineId)) {
        const selectedChannel = liveChannelForLine(channel, line);
        try {
          const stream = await requestLiveLineStream(selectedChannel);
          markLineStatus(line, { state: "healthy" });
          rememberPreferredLine(channel.id, line.id);
          const fallbackMessage = liveFallbackMessage(failedLines, line);
          if (fallbackMessage) {
            setLiveLineMessage(fallbackMessage);
          }
          return { channel: selectedChannel, line, stream };
        } catch (error: unknown) {
          const errorMessage = readErrorMessage(error, "直播线路连接失败");
          failedLines.push(line);
          lastError = error;
          markLineStatus(line, { error: errorMessage, state: "failed" });
        }
      }

      throw lastError ?? new Error("没有可用直播线路");
    },
    [markLineStatus, orderedLinesForChannel, rememberPreferredLine, requestLiveLineStream, resolveLivePlaybackPlan]
  );

  useEffect(() => {
    if (input.view !== "live" || !input.previewLiveChannelId) {
      input.setIsPreparingLivePreview(false);
      input.setLivePreviewError(null);
      return;
    }

    const channel = input.liveChannels.find((item) => item.id === input.previewLiveChannelId);
    if (!channel) {
      input.setPreviewLiveStream(null);
      input.setIsPreparingLivePreview(false);
      input.setLivePreviewError(null);
      return;
    }
    const preferredLine = findLiveChannelLine(channel, preferredLineIdByChannelRef.current[channel.id]);
    const preferredChannel = liveChannelForLine(channel, preferredLine);
    if (isLiveStreamForChannel(input.previewLiveStream, preferredChannel)) {
      return;
    }

    let isCurrent = true;
    input.setIsPreparingLivePreview(true);
    input.setLivePreviewError(null);
    requestLiveStream(channel)
      .then((selection) => {
        if (isCurrent && selection.channel.id === channel.id) {
          input.setPreviewLiveStream(selection.stream);
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) {
          input.setLivePreviewError(readErrorMessage(error, "直播预览启动失败"));
          input.setPreviewLiveStream(null);
        }
      })
      .finally(() => {
        if (isCurrent) {
          input.setIsPreparingLivePreview(false);
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [
    input.liveChannels,
    input.previewLiveChannelId,
    input.previewLiveStream,
    input.setIsPreparingLivePreview,
    input.setLivePreviewError,
    input.setPreviewLiveStream,
    input.view,
    isLiveStreamForChannel,
    lineSelectionRevision,
    requestLiveStream
  ]);

  const playLiveInBrowser = useCallback(
    async (
      channel: LiveChannel,
      index: number,
      playbackPlan: PlaybackExecutionPlan,
      intentVersion: number,
      options: { message?: string; preferredLineId?: string; surface?: PlaybackSurface } = {}
    ) => {
      const isCurrentIntent = () => input.playbackIntentVersionRef.current === intentVersion;
      if (!isCurrentIntent()) {
        return;
      }
      const channelKey = channel.id;
      browserPlaybackIntentRef.current = { channelKey, version: intentVersion };
      input.saveCurrentPlaybackProgress();
      input.activeQueueItemIdRef.current = null;
      input.setLiveFocusArea("channels");
      input.setFocusIndex(index);
      input.setPreviewLiveChannelId(channel.id);
      input.setPlaybackStatus("启动中");
      input.setPlayerFailure(null);
      input.setPlayerMessage(null);
      input.resetPlaybackStreams();
      input.activePlaybackPlanRef.current = playbackPlan;
      input.setActivePlaybackTarget("browser");
      try {
        const selection = await requestLiveStream(channel, {
          preferredLineId: options.preferredLineId,
          resolvePreviewPlan: false
        });
        const { stream } = selection;
        if (!isCurrentIntent()) {
          const currentBrowserIntent = browserPlaybackIntentRef.current;
          const streamBelongsToNewerSameChannel = currentBrowserIntent?.version !== intentVersion && currentBrowserIntent?.channelKey === channelKey;
          if (!streamBelongsToNewerSameChannel) {
            void api.stopBrowserPlaybackStream(stream.playlistUrl).catch(() => undefined);
          }
          return;
        }
        const nextStatus = {
          ...STOPPED_PLAYER_STATUS,
          running: true,
          url: stream.playlistUrl
        };
        input.playerControlVersionRef.current += 1;
        input.playbackSessionRef.current = null;
        input.playerStatusRef.current = nextStatus;
        input.playerPausedRef.current = false;
        input.setPlaybackSession(null);
        input.setPlaybackSkipRule(null);
        input.setLivePlaybackChannel(selection.channel);
        input.setLivePlaybackStreamUrl(stream.playlistUrl);
        input.setLivePlaybackStreamType(stream.playbackType);
        input.setPreviewLiveStream(stream);
        input.setPlayerReturnView("live");
        input.setPlayerStatus(nextStatus);
        input.setPlaybackStatus(selection.channel.name);
        input.setPlayerMessage(options.message ?? null);
        input.setView("player");
      } catch (error: unknown) {
        if (!isCurrentIntent()) {
          return;
        }
        const detailMessage = readErrorMessage(error, "直播播放失败");
        const failedStatus = {
          ...STOPPED_PLAYER_STATUS,
          error: detailMessage,
          url: channel.url
        };
        input.playerControlVersionRef.current += 1;
        input.playbackSessionRef.current = null;
        input.playerStatusRef.current = failedStatus;
        input.playerPausedRef.current = false;
        input.setPlaybackSession(null);
        input.setPlaybackSkipRule(null);
        input.setLivePlaybackChannel(channel);
        input.setPlayerReturnView("live");
        input.setPlayerStatus(failedStatus);
        input.setPlayerFailure(
          createPlayerFailure({
            detail: detailMessage,
            errorCode: "browser_stream_failed",
            message: "页面播放器没有拿到可播放直播流",
            title: "播放启动失败"
          })
        );
        input.setPlaybackStatus("播放启动失败");
        input.setView("player");
      }
    },
    [api.stopBrowserPlaybackStream, input, requestLiveStream]
  );

  const failLivePlaybackPlan = useCallback(
    (channel: LiveChannel, index: number, intentVersion: number, error: unknown) => {
      if (input.playbackIntentVersionRef.current !== intentVersion) {
        return;
      }
      const detailMessage = readErrorMessage(error, "播放计划解析失败");
      const failedStatus = {
        ...STOPPED_PLAYER_STATUS,
        error: detailMessage,
        url: channel.url
      };
      input.saveCurrentPlaybackProgress();
      input.activeQueueItemIdRef.current = null;
      input.setLiveFocusArea("channels");
      input.setFocusIndex(index);
      input.setPreviewLiveChannelId(channel.id);
      input.setPlaybackStatus("播放计划失败");
      input.setPlayerMessage(null);
      input.resetPlaybackStreams();
      input.activePlaybackPlanRef.current = null;
      input.playerControlVersionRef.current += 1;
      input.playbackSessionRef.current = null;
      input.playerStatusRef.current = failedStatus;
      input.playerPausedRef.current = false;
      input.setPlaybackSession(null);
      input.setPlaybackSkipRule(null);
      input.setLivePlaybackChannel(channel);
      input.setPlayerReturnView("live");
      input.setPlayerStatus(failedStatus);
      input.setPlayerFailure(
        createPlayerFailure({
          detail: detailMessage,
          errorCode: "playback_plan_failed",
          message: "后端没有返回可执行直播播放计划",
          title: "播放计划失败"
        })
      );
      input.setView("player");
    },
    [input]
  );

  const playLive = useCallback(
    async (channel: LiveChannel, index: number, options: { message?: string; preferredLineId?: string; surface?: PlaybackSurface } = {}) => {
      input.playbackIntentVersionRef.current += 1;
      const intentVersion = input.playbackIntentVersionRef.current;
      const isCurrentIntent = () => input.playbackIntentVersionRef.current === intentVersion;
      browserPlaybackIntentRef.current = null;
      let livePlan: PlaybackExecutionPlan;
      try {
        livePlan = await resolveLivePlaybackPlan("live", options.surface);
        if (!isCurrentIntent()) {
          return;
        }
      } catch (error: unknown) {
        failLivePlaybackPlan(channel, index, intentVersion, error);
        return;
      }

      await playLiveInBrowser(channel, index, livePlan, intentVersion, {
        message: options.message,
        preferredLineId: options.preferredLineId,
        surface: options.surface
      });
    },
    [failLivePlaybackPlan, playLiveInBrowser, resolveLivePlaybackPlan]
  );

  const selectLiveLine = useCallback(
    (channel: LiveChannel, lineId: string) => {
      const line = findLiveChannelLine(channel, lineId);
      rememberPreferredLine(channel.id, line.id);
      setLiveLineMessage(`已选择 ${line.sourceName}`);
      input.setPreviewLiveChannelId(channel.id);
      input.setPreviewLiveStream(null);
      input.setLivePreviewError(null);
      setLineSelectionRevision((current) => current + 1);
    },
    [input.setLivePreviewError, input.setPreviewLiveChannelId, input.setPreviewLiveStream, rememberPreferredLine]
  );

  const playLiveLine = useCallback(
    async (channel: LiveChannel, lineId: string, index: number) => {
      const line = findLiveChannelLine(channel, lineId);
      rememberPreferredLine(channel.id, line.id);
      await playLive(channel, index, { preferredLineId: line.id });
    },
    [playLive, rememberPreferredLine]
  );

  const selectLiveSource = useCallback(
    (channel: LiveChannel, sourceId: string) => {
      const source = findLiveChannelSource(channel, sourceId);
      const rememberedLineId = preferredLineIdByChannelRef.current[channel.id];
      const line = source.lines.find((candidate) => candidate.id === rememberedLineId) ?? source.lines[0];
      rememberPreferredLine(channel.id, line.id);
      setLiveLineMessage(`已选择 ${source.name}`);
      input.setPreviewLiveChannelId(channel.id);
      input.setPreviewLiveStream(null);
      input.setLivePreviewError(null);
      setLineSelectionRevision((current) => current + 1);
    },
    [input.setLivePreviewError, input.setPreviewLiveChannelId, input.setPreviewLiveStream, rememberPreferredLine]
  );

  const playLiveSource = useCallback(
    async (channel: LiveChannel, sourceId: string, index: number) => {
      const source = findLiveChannelSource(channel, sourceId);
      const rememberedLineId = preferredLineIdByChannelRef.current[channel.id];
      const line = source.lines.find((candidate) => candidate.id === rememberedLineId) ?? source.lines[0];
      rememberPreferredLine(channel.id, line.id);
      await playLive(channel, index, { preferredLineId: line.id });
    },
    [playLive, rememberPreferredLine]
  );

  const handlePreviewPlaybackError = useCallback(
    (message: string) => {
      const channel = input.liveChannels.find((item) => item.id === input.previewLiveChannelId);
      if (!channel) {
        input.setLivePreviewError(message || "直播预览播放失败");
        return;
      }

      const lines = getLiveChannelLines(channel);
      const currentLine =
        lines.find((line) => line.url === input.previewLiveStream?.channel.url) ??
        findLiveChannelLine(channel, preferredLineIdByChannelRef.current[channel.id]);
      markLineStatus(currentLine, { error: message || "直播预览播放失败", state: "failed" });
      if (input.previewLiveStream?.playlistUrl) {
        void api.stopBrowserPlaybackStream(input.previewLiveStream.playlistUrl).catch(() => undefined);
      }

      const orderedLines = orderLiveChannelLines(channel, {
        preferredLineId: currentLine.id,
        preferredSourceId: liveChannelSourceId(currentLine.sourceName)
      });
      const followingLines = orderedLines.filter((line) => line.id !== currentLine.id);
      const nextLine = followingLines.find((line) => liveLineStatusByIdRef.current[line.id]?.state !== "failed");
      if (!nextLine) {
        setLiveLineMessage("所有线路均不可用");
        input.setLivePreviewError(message || "直播预览播放失败");
        return;
      }

      rememberPreferredLine(channel.id, nextLine.id);
      setLiveLineMessage(liveFallbackMessage([currentLine], nextLine));
      input.setLivePreviewError(null);
      input.setPreviewLiveStream(null);
      setLineSelectionRevision((current) => current + 1);
    },
    [api.stopBrowserPlaybackStream, input, markLineStatus, rememberPreferredLine]
  );

  const stopLivePlayback = useCallback(() => {
    input.playbackIntentVersionRef.current += 1;
    browserPlaybackIntentRef.current = null;
    input.setLivePlaybackChannel(null);
    input.setLivePlaybackStreamUrl("");
    input.setLivePlaybackStreamType("hls");
  }, [input]);

  const previewLiveChannelIndex = useMemo(() => {
    if (input.liveChannels.length === 0 || !input.previewLiveChannelId) {
      return -1;
    }

    const channelIndex = input.liveChannels.findIndex((channel) => channel.id === input.previewLiveChannelId);
    return channelIndex >= 0 ? channelIndex : -1;
  }, [input.liveChannels, input.previewLiveChannelId]);
  const previewLiveChannel = previewLiveChannelIndex >= 0 ? input.liveChannels[previewLiveChannelIndex] : null;
  // 未聚合频道没有显式 lines，getLiveChannelLines 会为它构造默认线路。
  // 必须稳定派生结果的引用，否则依赖当前线路的节目单副作用会把每次渲染误判成换台并反复清空状态。
  const previewLiveLines = useMemo(() => (previewLiveChannel ? getLiveChannelLines(previewLiveChannel) : []), [previewLiveChannel]);
  const previewLiveSources = useMemo(() => (previewLiveChannel ? getLiveChannelSources(previewLiveChannel) : []), [previewLiveChannel]);
  const preferredPreviewLineId = previewLiveChannel ? preferredLineIdByChannel[previewLiveChannel.id] : undefined;
  const previewLiveLine = useMemo(
    () => (previewLiveChannel ? findLiveChannelLine(previewLiveChannel, preferredPreviewLineId) : undefined),
    [preferredPreviewLineId, previewLiveChannel]
  );
  const previewLiveLineId = previewLiveLine?.id ?? "";
  const previewLiveSourceId = previewLiveLine ? liveChannelSourceId(previewLiveLine.sourceName) : "";
  const liveSourceStatusById = useMemo<Record<string, LiveSourceStatus>>(() => {
    const statusById: Record<string, LiveSourceStatus> = {};
    for (const source of previewLiveSources) {
      const statuses = source.lines.map((line) => liveLineStatusById[line.id]);
      if (statuses.some((status) => status?.state === "healthy")) {
        statusById[source.id] = { state: "healthy" };
        continue;
      }
      if (statuses.length > 0 && statuses.every((status) => status?.state === "failed")) {
        statusById[source.id] = {
          error: statuses.find((status) => status?.error)?.error,
          state: "failed"
        };
        continue;
      }
      statusById[source.id] = { state: "unknown" };
    }
    return statusById;
  }, [liveLineStatusById, previewLiveSources]);
  const previewPlaybackChannel = useMemo(
    () => (previewLiveChannel && previewLiveLine ? liveChannelForLine(previewLiveChannel, previewLiveLine) : null),
    [previewLiveChannel, previewLiveLine]
  );
  const previewLiveStreamUrl =
    previewPlaybackChannel && isLiveStreamForChannel(input.previewLiveStream, previewPlaybackChannel) ? input.previewLiveStream?.playlistUrl : undefined;
  const previewLiveStreamType =
    previewPlaybackChannel && isLiveStreamForChannel(input.previewLiveStream, previewPlaybackChannel) ? input.previewLiveStream?.playbackType : undefined;

  return {
    handlePreviewPlaybackError,
    liveLineMessage,
    liveLineStatusById,
    liveSourceMessage: liveLineMessage,
    liveSourceStatusById,
    playLiveChannel: playLive,
    playLiveLine,
    playLiveSource,
    previewLiveChannel,
    previewPlaybackChannel,
    previewLiveChannelIndex,
    previewLiveLineId,
    previewLiveLines,
    previewLiveSourceId,
    previewLiveSources,
    previewLiveStreamType,
    previewLiveStreamUrl,
    selectLiveLine,
    selectLiveSource,
    stopLivePlayback
  };
}
