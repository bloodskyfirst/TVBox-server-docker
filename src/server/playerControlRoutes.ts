import type { FastifyInstance } from "fastify";
import type { PlayerStatus } from "../shared/media";
import { redactPlaybackError } from "./playbackError";
import {
  stopPlayerRouteResources,
  type BrowserStreamTranscoderController,
  type MpvSeekMode,
  type PlayerController,
  type PlayerRouteState
} from "./playbackRuntime";
import { readFiniteNumber, readString } from "./routeReaders";

interface RegisterPlayerControlRoutesOptions {
  app: FastifyInstance;
  browserStreamTranscoder: BrowserStreamTranscoderController;
  ipcSocket: string;
  player: PlayerController;
  state: PlayerRouteState;
}

function readSeekMode(value: unknown): MpvSeekMode | undefined {
  const mode = readString(value);
  if (!mode) {
    return "relative";
  }
  return mode === "absolute" || mode === "relative" ? mode : undefined;
}

function sanitizePlayerStatus(status: PlayerStatus): PlayerStatus {
  if (!status.error) {
    return status;
  }
  return {
    ...status,
    error: redactPlaybackError(status.error)
  };
}

export function registerPlayerControlRoutes(options: RegisterPlayerControlRoutesOptions): void {
  const { app, browserStreamTranscoder, player, state } = options;

  // 兼容层：服务端播放器已退役（DisabledPlayer 状态恒为未运行），这里只保留状态脱敏。
  const readPlayerStatus = async (): Promise<PlayerStatus> => sanitizePlayerStatus(await player.getStatus());

  app.post("/api/player/stop", async () => {
    await stopPlayerRouteResources(state, browserStreamTranscoder, player);
    return { ok: true };
  });

  app.get("/api/player/status", async () => ({
    ipcSocket: options.ipcSocket,
    status: await readPlayerStatus()
  }));

  app.get("/api/player/session", async () => ({
    session: state.currentSession,
    status: await readPlayerStatus()
  }));

  app.post("/api/player/pause", async (_request, reply) => {
    try {
      await player.pause();
      return { ok: true };
    } catch (error: unknown) {
      reply.code(409);
      return { error: error instanceof Error ? error.message : "播放器暂停失败" };
    }
  });

  app.post("/api/player/resume", async (_request, reply) => {
    try {
      await player.resume();
      return { ok: true };
    } catch (error: unknown) {
      reply.code(409);
      return { error: error instanceof Error ? error.message : "播放器继续失败" };
    }
  });

  app.post<{ Body: { mode?: unknown; seconds?: unknown } }>("/api/player/seek", async (request, reply) => {
    const seconds = readFiniteNumber(request.body?.seconds);
    if (seconds === undefined) {
      reply.code(400);
      return { error: "seconds must be a finite number" };
    }

    const mode = readSeekMode(request.body?.mode);
    if (!mode) {
      reply.code(400);
      return { error: "mode must be relative or absolute" };
    }

    try {
      await player.seek(seconds, mode);
      return { ok: true };
    } catch (error: unknown) {
      reply.code(409);
      return { error: error instanceof Error ? error.message : "播放器跳转失败" };
    }
  });

  app.post<{ Body: { volumePercent?: unknown } }>("/api/player/volume", async (request, reply) => {
    const volumePercent = readFiniteNumber(request.body?.volumePercent);
    if (volumePercent === undefined || volumePercent < 0 || volumePercent > 100) {
      reply.code(400);
      return { error: "volumePercent must be between 0 and 100" };
    }

    try {
      await player.setVolume(volumePercent);
      return { ok: true };
    } catch (error: unknown) {
      reply.code(409);
      return { error: error instanceof Error ? error.message : "播放器音量设置失败" };
    }
  });
}
