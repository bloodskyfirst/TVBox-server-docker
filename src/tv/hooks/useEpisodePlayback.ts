import { useCallback, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type {
  BrowserPlaybackType,
  CloudDriveLoginChallenge,
  Episode,
  LiveChannel,
  LiveStream,
  MediaDetail,
  PlaybackQueueItem,
  PlaybackSession,
  PlayerStatus,
  ResolvedPlay,
  Source
} from "../../shared/media";
import {
  inferPlaybackContentType,
  type PlaybackExecutionPlan,
  type PlaybackIntentKind,
  type PlayableMediaContentType,
  type PlaybackPlan,
  type PlaybackTarget
} from "../../shared/playbackPolicy";
import type { PlaybackContentType, PlaybackSurface } from "../../shared/settings";
import {
  fetchMediaDetail as fetchMediaDetailApi,
  fetchPlaybackExecutionPlan as fetchPlaybackExecutionPlanApi,
  type PlayUrlOptions,
  resolvePlayUrl,
  startBrowserPlaybackStream as startBrowserPlaybackStreamApi,
  stopBrowserPlaybackStream as stopBrowserPlaybackStreamApi
} from "../api";
import type { ViewMode } from "../navigation";
import { createPlayerFailure, readErrorMessage, STOPPED_PLAYER_STATUS, type PlayerFailure } from "../playbackState";
import type { DetailSourceMatch } from "../sourceSwitching";

export interface BrowserPlaybackRequest {
  options: PlayUrlOptions;
  url: string;
}

export interface EpisodePlayOptions {
  detail?: MediaDetail;
  intentVersion?: number;
  intentKind?: PlaybackIntentKind;
  preserveQueueItem?: boolean;
  startPositionSeconds?: number;
  surface?: PlaybackSurface;
}

function readCloudDriveLoginChallenge(error: unknown): CloudDriveLoginChallenge | undefined {
  if (!error || typeof error !== "object") return undefined;
  const challenge = (error as { challenge?: unknown }).challenge;
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge)) return undefined;
  const value = challenge as Partial<CloudDriveLoginChallenge>;
  if (
    typeof value.action !== "string" ||
    typeof value.provider !== "string" ||
    typeof value.providerName !== "string" ||
    !value.providerName.trim() ||
    (value.mode !== "credential" && value.mode !== "qr")
  ) {
    return undefined;
  }
  return value as CloudDriveLoginChallenge;
}

export interface EpisodePlaybackApi {
  fetchPlaybackExecutionPlan(intent: {
    contentType: PlaybackContentType;
    kind: PlaybackIntentKind;
    surface: PlaybackSurface;
  }): Promise<{ plan: PlaybackExecutionPlan }>;
  fetchMediaDetail(sourceId: string, mediaId: string, subscriptionId?: string): Promise<MediaDetail>;
  resolveEpisodePlayUrl(sourceId: string, episode: Episode, subscriptionId?: string): Promise<ResolvedPlay>;
  startBrowserPlaybackStream(url: string, options?: PlayUrlOptions): Promise<LiveStream>;
  stopBrowserPlaybackStream(playlistUrl?: string): Promise<void>;
}

export interface UseEpisodePlaybackInput {
  activePlaybackPlanRef: MutableRefObject<PlaybackPlan | null>;
  activeQueueItemIdRef: MutableRefObject<string | null>;
  api?: Partial<EpisodePlaybackApi>;
  browserPlaybackRequestRef: MutableRefObject<BrowserPlaybackRequest | null>;
  detail: MediaDetail | null;
  playbackSession: PlaybackSession | null;
  playbackSessionRef: MutableRefObject<PlaybackSession | null>;
  playbackIntentVersionRef: MutableRefObject<number>;
  playerControlVersionRef: MutableRefObject<number>;
  playerPausedRef: MutableRefObject<boolean>;
  playerStatusRef: MutableRefObject<PlayerStatus>;
  playerVolumePercent: number;
  readBrowserResumePositionSeconds(): number;
  recordHistory(item: MediaDetail, episode: Episode): Promise<void>;
  onSourceResolveSettled?(): void;
  onSourceSwitchQueueItem?(input: {
    currentQueueItemId: string;
    detail: MediaDetail;
    episode: Episode;
  }): Promise<PlaybackQueueItem | null> | PlaybackQueueItem | null;
  resetPlaybackStreams(): void;
  saveCurrentPlaybackProgress(): void;
  savePlaybackProgressSnapshot(session: PlaybackSession, status: PlayerStatus): void;
  selectedSourceName?: string;
  setActivePlaybackTarget: Dispatch<SetStateAction<PlaybackTarget>>;
  setBrowserPlaybackStartPositionSeconds: Dispatch<SetStateAction<number>>;
  setBrowserPlaybackStreamType: Dispatch<SetStateAction<BrowserPlaybackType>>;
  setBrowserPlaybackStreamUrl: Dispatch<SetStateAction<string>>;
  setDetail: Dispatch<SetStateAction<MediaDetail | null>>;
  setIsLoadingLibrary: Dispatch<SetStateAction<boolean>>;
  setLivePlaybackChannel: Dispatch<SetStateAction<LiveChannel | null>>;
  setPlaybackProgressBaseSeconds: Dispatch<SetStateAction<number>>;
  setPlaybackSession: Dispatch<SetStateAction<PlaybackSession | null>>;
  setPlaybackStatus: Dispatch<SetStateAction<string>>;
  setPlayerFailure: Dispatch<SetStateAction<PlayerFailure | null>>;
  setPlayerMessage: Dispatch<SetStateAction<string | null>>;
  setPlayerReturnView: Dispatch<SetStateAction<"detail" | "home" | "live">>;
  setPlayerStatus: Dispatch<SetStateAction<PlayerStatus>>;
  setView: Dispatch<SetStateAction<ViewMode>>;
  sources: Source[];
  surfaceMode: PlaybackSurface;
  view: ViewMode;
}

export interface UseEpisodePlaybackResult {
  playEpisode(episode: Episode, options?: EpisodePlayOptions): Promise<EpisodePlaybackResult>;
  retryEpisodePlayback(): Promise<void>;
  switchEpisodeSource(match: DetailSourceMatch): Promise<void>;
}

export interface EpisodePlaybackResult {
  canceled?: boolean;
  message?: string;
  ok: boolean;
}

function defaultResolveEpisodePlayUrl(sourceId: string, episode: Episode, subscriptionId?: string): Promise<ResolvedPlay> {
  return resolvePlayUrl(sourceId, episode.playUrl, episode.playFrom, subscriptionId);
}

function readSafeStartPosition(value: number | undefined): number {
  return Math.max(0, Number.isFinite(value) ? (value as number) : 0);
}

export function useEpisodePlayback(input: UseEpisodePlaybackInput): UseEpisodePlaybackResult {
  const api = useMemo<EpisodePlaybackApi>(
    () => ({
      fetchMediaDetail: input.api?.fetchMediaDetail ?? fetchMediaDetailApi,
      fetchPlaybackExecutionPlan: input.api?.fetchPlaybackExecutionPlan ?? fetchPlaybackExecutionPlanApi,
      resolveEpisodePlayUrl: input.api?.resolveEpisodePlayUrl ?? defaultResolveEpisodePlayUrl,
      startBrowserPlaybackStream: input.api?.startBrowserPlaybackStream ?? startBrowserPlaybackStreamApi,
      stopBrowserPlaybackStream: input.api?.stopBrowserPlaybackStream ?? stopBrowserPlaybackStreamApi
    }),
    [
      input.api?.fetchMediaDetail,
      input.api?.fetchPlaybackExecutionPlan,
      input.api?.resolveEpisodePlayUrl,
      input.api?.startBrowserPlaybackStream,
      input.api?.stopBrowserPlaybackStream
    ]
  );

  const startEpisodePlayback = useCallback(
    async (
      targetDetail: MediaDetail,
      episode: Episode,
      startPositionSeconds: number,
      intentVersion: number,
      options: { intentKind?: PlaybackIntentKind; surface?: PlaybackSurface } = {}
    ): Promise<EpisodePlaybackResult> => {
      const isCurrentIntent = () => input.playbackIntentVersionRef.current === intentVersion;
      const canceledResult: EpisodePlaybackResult = { canceled: true, ok: false };
      if (!isCurrentIntent()) {
        return canceledResult;
      }
      input.saveCurrentPlaybackProgress();
      input.setPlaybackStatus("解析中");
      input.setPlayerFailure(null);
      input.setPlayerMessage(null);
      input.setLivePlaybackChannel(null);
      input.resetPlaybackStreams();
      const contentType: PlayableMediaContentType = inferPlaybackContentType(targetDetail);
      const surface = options.surface ?? input.surfaceMode;
      const sourceName =
        input.sources.find((source) => source.id === targetDetail.sourceId && source.subscriptionId === targetDetail.subscriptionId)?.name ??
        input.selectedSourceName;
      const lineName = episode.playFrom || undefined;
      const startedAt = new Date().toISOString();
      let playbackDetail = targetDetail;
      let session: PlaybackSession = {
        episode,
        item: targetDetail,
        lineName,
        sourceName,
        startedAt
      };
      let safeStartPosition = readSafeStartPosition(startPositionSeconds);
      input.setPlaybackProgressBaseSeconds(safeStartPosition);
      let playbackPlan: PlaybackExecutionPlan;
      try {
        const response = await api.fetchPlaybackExecutionPlan({
          contentType,
          kind: options.intentKind ?? "episode",
          surface
        });
        if (!isCurrentIntent()) {
          return canceledResult;
        }
        playbackPlan = response.plan;
      } catch (error: unknown) {
        if (!isCurrentIntent()) {
          return canceledResult;
        }
        const detailMessage = readErrorMessage(error, "播放计划解析失败");
        const failedSession = { ...session, error: detailMessage };
        const failedStatus = {
          ...STOPPED_PLAYER_STATUS,
          error: detailMessage
        };
        input.playerControlVersionRef.current += 1;
        input.setPlayerReturnView("detail");
        input.playbackSessionRef.current = failedSession;
        input.setPlaybackSession(failedSession);
        input.playerStatusRef.current = failedStatus;
        input.setPlayerStatus(failedStatus);
        input.playerPausedRef.current = false;
        input.setPlayerFailure(
          createPlayerFailure({
            detail: detailMessage,
            errorCode: "playback_plan_failed",
            message: "后端没有返回可执行播放计划",
            title: "播放计划失败"
          })
        );
        input.setPlaybackStatus("播放计划失败");
        input.setView("player");
        return { ok: false, message: `播放计划失败：${detailMessage}` };
      }

      input.activePlaybackPlanRef.current = playbackPlan;
      input.setActivePlaybackTarget(playbackPlan.target);

      try {
        let resolved: ResolvedPlay;
        try {
          resolved = targetDetail.subscriptionId
            ? await api.resolveEpisodePlayUrl(targetDetail.sourceId, episode, targetDetail.subscriptionId)
            : await api.resolveEpisodePlayUrl(targetDetail.sourceId, episode);
        } finally {
          // 后端会在解析成功或失败后更新源健康统计；及时刷新可让首页和设置页立即显示或清除异常标记。
          input.onSourceResolveSettled?.();
        }
        if (!isCurrentIntent()) {
          return canceledResult;
        }
        if (
          safeStartPosition === 0 &&
          typeof resolved.positionSeconds === "number" &&
          Number.isFinite(resolved.positionSeconds) &&
          resolved.positionSeconds > 0
        ) {
          safeStartPosition = readSafeStartPosition(resolved.positionSeconds);
          input.setPlaybackProgressBaseSeconds(safeStartPosition);
        }
        if (resolved.description || resolved.artworkUrl) {
          playbackDetail = {
            ...targetDetail,
            ...(resolved.artworkUrl ? { coverUrl: resolved.artworkUrl } : {}),
            ...(resolved.description ? { description: resolved.description } : {})
          };
          session = { ...session, item: playbackDetail };
        }
        input.setPlaybackStatus("启动中");
        const playOptions: PlayUrlOptions = {
          danmaku: resolved.danmaku,
          drm: resolved.drm,
          episode,
          format: resolved.format,
          headers: resolved.headers,
          item: playbackDetail,
          lineName,
          sourceName,
          subtitles: resolved.subtitles
        };

        const startBrowserPlayback = async (message?: string): Promise<EpisodePlaybackResult> => {
          if (!isCurrentIntent()) {
            return canceledResult;
          }
          input.setActivePlaybackTarget("browser");
          input.browserPlaybackRequestRef.current = { options: playOptions, url: resolved.url };
          try {
            const stream = await api.startBrowserPlaybackStream(resolved.url, playOptions);
            if (!isCurrentIntent()) {
              void api.stopBrowserPlaybackStream(stream.playlistUrl).catch(() => undefined);
              return canceledResult;
            }
            const nextStatus = {
              ...STOPPED_PLAYER_STATUS,
              positionSeconds: safeStartPosition,
              running: true,
              url: resolved.url
            };
            input.playerControlVersionRef.current += 1;
            input.setPlayerReturnView("detail");
            input.playbackSessionRef.current = session;
            input.setPlaybackSession(session);
            input.setBrowserPlaybackStreamUrl(stream.playlistUrl);
            input.setBrowserPlaybackStartPositionSeconds(safeStartPosition);
            input.setBrowserPlaybackStreamType(stream.playbackType);
            input.playerStatusRef.current = nextStatus;
            input.setPlayerStatus(nextStatus);
            input.playerPausedRef.current = false;
            input.savePlaybackProgressSnapshot(session, nextStatus);
            input.setView("player");
            try {
              await input.recordHistory(playbackDetail, episode);
              if (!isCurrentIntent()) {
                return canceledResult;
              }
              input.setPlaybackStatus(episode.title);
              input.setPlayerMessage(message ?? null);
            } catch {
              if (!isCurrentIntent()) {
                return canceledResult;
              }
              input.setPlaybackStatus("播放中，历史保存失败");
              input.setPlayerMessage(message ?? null);
            }
            return { ok: true };
          } catch (error: unknown) {
            if (!isCurrentIntent()) {
              return canceledResult;
            }
            const detailMessage = readErrorMessage(error, "页面播放启动失败");
            const failedSession = { ...session, error: detailMessage };
            const failedStatus = {
              ...STOPPED_PLAYER_STATUS,
              error: detailMessage,
              url: resolved.url
            };
            input.playerControlVersionRef.current += 1;
            input.setPlayerReturnView("detail");
            input.playbackSessionRef.current = failedSession;
            input.setPlaybackSession(failedSession);
            input.playerStatusRef.current = failedStatus;
            input.setPlayerStatus(failedStatus);
            input.playerPausedRef.current = false;
            input.setPlayerFailure(
              createPlayerFailure({
                detail: detailMessage,
                errorCode: "browser_stream_failed",
                message: "页面播放器没有拿到可播放视频流",
                title: "播放启动失败"
              })
            );
            input.setPlaybackStatus("播放启动失败");
            input.setView("player");
            return { ok: false, message: `页面播放启动失败：${detailMessage}` };
          }
        };

        return startBrowserPlayback();
      } catch (error: unknown) {
        if (!isCurrentIntent()) {
          return canceledResult;
        }
        const detailMessage = readErrorMessage(error, "解析源失败");
        const loginChallenge = readCloudDriveLoginChallenge(error);
        const failedSession = { ...session, error: detailMessage };
        const failedStatus = {
          ...STOPPED_PLAYER_STATUS,
          error: detailMessage
        };
        input.setPlayerReturnView("detail");
        input.playbackSessionRef.current = failedSession;
        input.setPlaybackSession(failedSession);
        input.playerStatusRef.current = failedStatus;
        input.setPlayerStatus(failedStatus);
        input.playerPausedRef.current = false;
        input.setPlayerFailure(
          createPlayerFailure({
            detail: detailMessage,
            errorCode: "resolve_failed",
            ...(loginChallenge ? { loginChallenge } : {}),
            message: loginChallenge ? `请完成${loginChallenge.providerName}登录后继续播放` : "未取得可播放地址，请查看具体原因",
            title: loginChallenge ? `需要登录${loginChallenge.providerName}` : "解析失败"
          })
        );
        input.setPlaybackStatus(loginChallenge ? "等待网盘登录" : "解析失败");
        input.setView("player");
        return { ok: false, message: `解析失败：${detailMessage}` };
      }
    },
    [api, input]
  );

  const playEpisode = useCallback(
    async (episode: Episode, options: EpisodePlayOptions = {}) => {
      const targetDetail = options.detail ?? input.detail;
      if (!targetDetail) {
        return { ok: false, message: "没有可播放详情" };
      }
      const intentVersion = options.intentVersion ?? input.playbackIntentVersionRef.current + 1;
      if (options.intentVersion !== undefined && input.playbackIntentVersionRef.current !== intentVersion) {
        return { canceled: true, ok: false };
      }
      if (!options.preserveQueueItem) {
        input.activeQueueItemIdRef.current = null;
      }
      input.playbackIntentVersionRef.current = intentVersion;
      return startEpisodePlayback(targetDetail, episode, options.startPositionSeconds ?? 0, intentVersion, {
        intentKind: options.intentKind ?? (options.preserveQueueItem ? "queue-continuation" : "episode"),
        surface: options.surface
      });
    },
    [input, startEpisodePlayback]
  );

  const retryEpisodePlayback = useCallback(async () => {
    if (input.playbackSession && input.detail) {
      input.playbackIntentVersionRef.current += 1;
      await startEpisodePlayback(input.detail, input.playbackSession.episode, 0, input.playbackIntentVersionRef.current);
    }
  }, [input, startEpisodePlayback]);

  const switchEpisodeSource = useCallback(
    async (match: DetailSourceMatch) => {
      input.playbackIntentVersionRef.current += 1;
      const intentVersion = input.playbackIntentVersionRef.current;
      const isCurrentIntent = () => input.playbackIntentVersionRef.current === intentVersion;
      const resumePositionSeconds = input.readBrowserResumePositionSeconds();
      const currentQueueItemId = input.activeQueueItemIdRef.current;
      input.saveCurrentPlaybackProgress();
      if (!currentQueueItemId) {
        input.activeQueueItemIdRef.current = null;
      }
      input.setIsLoadingLibrary(true);
      input.setPlaybackStatus("换源中");
      input.setPlayerFailure(null);
      input.setPlayerMessage(null);
      try {
        const subscriptionId = match.sourceSubscriptionId ?? match.item.subscriptionId;
        const nextDetail = subscriptionId
          ? await api.fetchMediaDetail(match.item.sourceId, match.item.id, subscriptionId)
          : await api.fetchMediaDetail(match.item.sourceId, match.item.id);
        if (!isCurrentIntent()) {
          return;
        }
        const currentEpisodeIndex = input.detail?.episodes.findIndex((episode) => episode.id === input.playbackSession?.episode.id) ?? -1;
        const nextEpisode =
          nextDetail.episodes.find((episode) => episode.title === input.playbackSession?.episode.title) ??
          (currentEpisodeIndex >= 0 ? nextDetail.episodes[currentEpisodeIndex] : undefined) ??
          nextDetail.episodes[0];
        if (!nextEpisode) {
          input.setPlayerMessage("该源没有可播放剧集");
          return;
        }

        input.setDetail(nextDetail);
        if (currentQueueItemId && input.onSourceSwitchQueueItem) {
          const replacement = await input.onSourceSwitchQueueItem({
            currentQueueItemId,
            detail: nextDetail,
            episode: nextEpisode
          });
          if (!isCurrentIntent()) {
            return;
          }
          input.activeQueueItemIdRef.current = replacement?.id ?? currentQueueItemId;
        }
        await startEpisodePlayback(nextDetail, nextEpisode, resumePositionSeconds, intentVersion, {
          intentKind: "source-switch"
        });
      } catch (error: unknown) {
        if (!isCurrentIntent()) {
          return;
        }
        const message = readErrorMessage(error, "换源失败");
        input.setPlayerMessage(message);
        input.setPlaybackStatus(message);
      } finally {
        if (isCurrentIntent()) {
          input.setIsLoadingLibrary(false);
        }
      }
    },
    [api, input, startEpisodePlayback]
  );

  return {
    playEpisode,
    retryEpisodePlayback,
    switchEpisodeSource
  };
}
