import { spawn as nodeSpawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { EventEmitter } from "node:events";
import type { LiveChannel, LiveStream } from "../shared/media";
import { buildFfmpegLiveInputArgs, isSupportedLiveInputUrl } from "./liveInput";
import { redactPlaybackError } from "./playbackError";

interface LiveTranscoderProcess {
  killed?: boolean;
  stderr: Pick<EventEmitter, "on">;
  kill(signal?: NodeJS.Signals): void;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "exit", listener: (code: number | null) => void): unknown;
}

export type LiveTranscoderSpawn = (
  command: string,
  args: string[],
  options: { stdio: "pipe" }
) => LiveTranscoderProcess;

export interface FfmpegLiveTranscoderOptions {
  ffmpegBinary: string;
  outputRoot: string;
  idFactory?: (channel: LiveChannel) => string;
  idleTimeoutMs?: number;
  now?: () => Date;
  playlistPollIntervalMs?: number;
  playlistTimeoutMs?: number;
  spawn?: LiveTranscoderSpawn;
  stopKillTimeoutMs?: number;
}

interface ActiveLiveStream {
  directory: string;
  exited: boolean;
  exitPromise: Promise<void>;
  generation: number;
  process: LiveTranscoderProcess;
  idleTimer?: ReturnType<typeof setTimeout>;
  stream: LiveStream;
}

const DEFAULT_PLAYLIST_TIMEOUT_MS = 10000;
const DEFAULT_PLAYLIST_POLL_INTERVAL_MS = 120;
const DEFAULT_STOP_KILL_TIMEOUT_MS = 1500;
const DEFAULT_IDLE_TIMEOUT_MS = 45000;

const defaultSpawn: LiveTranscoderSpawn = (command, args, options) => nodeSpawn(command, args, options);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForPromiseWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timeoutId = setTimeout(() => resolve(false), timeoutMs);
      })
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

function sanitizeStreamId(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "live-stream").slice(0, 96);
}

function defaultStreamId(channel: LiveChannel): string {
  return sanitizeStreamId(`${Date.now()}-${channel.id}`);
}

function createRedactedFfmpegError(message: string): Error {
  return new Error(redactPlaybackError(message));
}

export function isSafeLiveStreamFileName(fileName: string): boolean {
  return fileName === "index.m3u8" || /^segment\d{3,6}\.ts$/.test(fileName);
}

export function isSafeLiveStreamId(streamId: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(streamId);
}

function buildFfmpegArgs(
  channel: LiveChannel,
  playlistPath: string,
  segmentPattern: string,
  headers?: Record<string, string>
): string[] {
  // 纯 API 网关架构：视频解码由客户端（LG webOS 等）完成，服务端 FFmpeg 只做音频兜底
  // （DTS/TrueHD → AAC），不再重编码视频。-vn 丢弃视频流，CPU 占用从 x264 编码降为纯音频转码。
  return [
    "-hide_banner",
    "-loglevel",
    "warning",
    "-y",
    ...buildFfmpegLiveInputArgs(channel.url, headers),
    "-map",
    "0:a:0?",
    "-vn",
    "-sn",
    "-dn",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ac",
    "2",
    "-threads",
    "1",
    "-max_muxing_queue_size",
    "1024",
    "-f",
    "hls",
    "-hls_time",
    "2",
    "-hls_list_size",
    "6",
    "-hls_flags",
    "delete_segments+append_list+omit_endlist",
    "-hls_segment_filename",
    segmentPattern,
    playlistPath
  ];
}

export class FfmpegLiveTranscoder {
  private active?: ActiveLiveStream;
  private generation = 0;
  private readonly idFactory: (channel: LiveChannel) => string;
  private lifecycleQueue: Promise<void> = Promise.resolve();
  private readonly now: () => Date;
  private readonly idleTimeoutMs: number;
  private outputRootReady = false;
  private readonly playlistPollIntervalMs: number;
  private readonly playlistTimeoutMs: number;
  private readonly spawnProcess: LiveTranscoderSpawn;
  private readonly stopKillTimeoutMs: number;

  constructor(private readonly options: FfmpegLiveTranscoderOptions) {
    this.idFactory = options.idFactory ?? defaultStreamId;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.playlistPollIntervalMs = options.playlistPollIntervalMs ?? DEFAULT_PLAYLIST_POLL_INTERVAL_MS;
    this.playlistTimeoutMs = options.playlistTimeoutMs ?? DEFAULT_PLAYLIST_TIMEOUT_MS;
    this.spawnProcess = options.spawn ?? defaultSpawn;
    this.stopKillTimeoutMs = options.stopKillTimeoutMs ?? DEFAULT_STOP_KILL_TIMEOUT_MS;
  }

  async start(channel: LiveChannel, headers?: Record<string, string>): Promise<LiveStream> {
    if (!isSupportedLiveInputUrl(channel.url)) {
      throw new Error("unsupported live input protocol");
    }

    const generation = ++this.generation;
    return this.enqueueLifecycle(() => this.startExclusive(channel, headers, generation));
  }

  stop(streamId?: string): Promise<void> {
    const target = this.active;
    if (streamId) {
      if (!target || target.stream.id !== streamId) {
        return Promise.resolve();
      }
      return this.enqueueLifecycle(async () => {
        if (this.active === target) {
          await this.terminateAndCleanup(target);
        }
      });
    }

    // 无作用域停止表示应用退出或整体切换，必须让所有尚未完成的启动请求失效。
    this.generation += 1;
    return this.enqueueLifecycle(async () => {
      if (this.active) {
        await this.terminateAndCleanup(this.active);
      }
    });
  }

  isRunning(): boolean {
    return Boolean(this.active && !this.active.exited);
  }

  resolveFile(streamId: string, fileName: string): string | undefined {
    if (!isSafeLiveStreamId(streamId) || !isSafeLiveStreamFileName(fileName)) {
      return undefined;
    }
    if (this.active?.stream.id === streamId) {
      this.refreshIdleTimer(this.active);
    }

    return join(this.options.outputRoot, streamId, fileName);
  }

  private enqueueLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const request = this.lifecycleQueue.then(operation, operation);
    this.lifecycleQueue = request.then(
      () => undefined,
      () => undefined
    );
    return request;
  }

  private assertCurrentGeneration(generation: number): void {
    if (generation !== this.generation) {
      throw new Error("ffmpeg start superseded");
    }
  }

  private async prepareOutputRoot(): Promise<void> {
    if (!this.outputRootReady) {
      // 容器异常退出可能留下旧 HLS 切片；首次启动前统一清掉，避免误把旧列表当成新流。
      await rm(this.options.outputRoot, { recursive: true, force: true });
      this.outputRootReady = true;
    }
    await mkdir(this.options.outputRoot, { recursive: true });
  }

  private async startExclusive(
    channel: LiveChannel,
    headers: Record<string, string> | undefined,
    generation: number
  ): Promise<LiveStream> {
    this.assertCurrentGeneration(generation);

    const activeStream = this.active?.stream;
    if (activeStream?.channel.id === channel.id && activeStream.channel.url === channel.url) {
      try {
        await stat(join(this.options.outputRoot, activeStream.id, "index.m3u8"));
        this.assertCurrentGeneration(generation);
        if (this.active) {
          this.active.generation = generation;
        }
        this.refreshIdleTimer(this.active);
        return activeStream;
      } catch {
        if (this.active) {
          await this.terminateAndCleanup(this.active);
        }
      }
    } else if (this.active) {
      await this.terminateAndCleanup(this.active);
    }

    this.assertCurrentGeneration(generation);
    await this.prepareOutputRoot();
    this.assertCurrentGeneration(generation);
    const streamId = sanitizeStreamId(this.idFactory(channel));
    const streamDir = join(this.options.outputRoot, streamId);
    await rm(streamDir, { recursive: true, force: true });
    await mkdir(streamDir, { recursive: true });
    this.assertCurrentGeneration(generation);

    const playlistPath = join(streamDir, "index.m3u8");
    const segmentPattern = join(streamDir, "segment%03d.ts");
    let process: LiveTranscoderProcess;
    try {
      process = this.spawnProcess(
        this.options.ffmpegBinary,
        buildFfmpegArgs(channel, playlistPath, segmentPattern, headers),
        { stdio: "pipe" }
      );
    } catch (error: unknown) {
      await rm(streamDir, { recursive: true, force: true });
      throw createRedactedFfmpegError(error instanceof Error ? error.message : "ffmpeg spawn failed");
    }
    const stream: LiveStream = {
      channel,
      id: streamId,
      playbackType: "transcoded",
      playlistUrl: `/api/live/streams/${encodeURIComponent(streamId)}/index.m3u8`,
      startedAt: this.now().toISOString()
    };
    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const active: ActiveLiveStream = {
      directory: streamDir,
      exited: false,
      exitPromise,
      generation,
      process,
      stream
    };
    this.active = active;
    this.refreshIdleTimer(active);

    let stderrBuffer = "";
    let exitError: Error | null = null;
    const markExited = () => {
      if (active.exited) {
        return;
      }
      active.exited = true;
      this.clearIdleTimer(active);
      resolveExit();
      if (this.active === active) {
        this.active = undefined;
      }
      void rm(active.directory, { recursive: true, force: true }).catch(() => undefined);
    };
    process.stderr.on("data", (chunk: Buffer | string) => {
      stderrBuffer = `${stderrBuffer}${chunk.toString()}`.slice(-2400);
    });
    process.once("error", (error) => {
      exitError = createRedactedFfmpegError(error.message);
      markExited();
    });
    process.once("exit", (code) => {
      if (code !== null && code !== 0) {
        const detail = stderrBuffer.trim().split("\n").filter(Boolean).slice(-3).join(" ");
        exitError = createRedactedFfmpegError(detail ? `ffmpeg exited with code ${code}: ${detail}` : `ffmpeg exited with code ${code}`);
      } else {
        exitError = new Error("ffmpeg stopped before live playlist was ready");
      }
      markExited();
    });

    try {
      await this.waitForPlaylist(playlistPath, () => exitError, generation);
      this.assertCurrentGeneration(generation);
      return stream;
    } catch (error) {
      await this.terminateAndCleanup(active);
      throw error;
    }
  }

  private async terminateAndCleanup(active: ActiveLiveStream): Promise<void> {
    if (this.active === active) {
      this.active = undefined;
    }
    this.clearIdleTimer(active);

    if (!active.exited) {
      try {
        active.process.kill("SIGTERM");
      } catch {
        // 进程可能恰好退出，继续等待 exitPromise 或进入强制清理。
      }
      await waitForPromiseWithTimeout(active.exitPromise, this.stopKillTimeoutMs);
    }

    if (!active.exited) {
      try {
        active.process.kill("SIGKILL");
      } catch {
        // 强杀失败也必须继续删除切片，关闭流程不能永久挂起。
      }
      await waitForPromiseWithTimeout(active.exitPromise, this.stopKillTimeoutMs);
    }

    await rm(active.directory, { recursive: true, force: true });
  }

  private clearIdleTimer(active: ActiveLiveStream): void {
    if (active.idleTimer) {
      clearTimeout(active.idleTimer);
      active.idleTimer = undefined;
    }
  }

  private refreshIdleTimer(active?: ActiveLiveStream): void {
    if (!active || active.exited) {
      return;
    }

    this.clearIdleTimer(active);
    active.idleTimer = setTimeout(() => {
      if (this.active === active && !active.exited) {
        // 定时器没有调用方可接收 Promise；清理失败在下一次显式停止时仍会重试，避免形成未处理拒绝。
        void this.stop(active.stream.id).catch(() => undefined);
      }
    }, this.idleTimeoutMs);
  }

  private async waitForPlaylist(
    playlistPath: string,
    readExitError: () => Error | null,
    generation: number
  ): Promise<void> {
    const deadline = Date.now() + this.playlistTimeoutMs;
    while (Date.now() < deadline) {
      this.assertCurrentGeneration(generation);
      const exitError = readExitError();
      if (exitError) {
        throw exitError;
      }

      try {
        const fileStat = await stat(playlistPath);
        if (fileStat.size > 0) {
          this.assertCurrentGeneration(generation);
          return;
        }
      } catch {
        // ffmpeg 需要先拉流和写入第一个 HLS 列表，这里短轮询等待即可。
      }
      await delay(this.playlistPollIntervalMs);
    }

    throw new Error("ffmpeg did not create live playlist in time");
  }
}

// 浏览器页面播放的转码入口也复用同一套 FFmpeg HLS 实现；保留旧类名兼容直播调用。
export class FfmpegBrowserStreamTranscoder extends FfmpegLiveTranscoder {}
