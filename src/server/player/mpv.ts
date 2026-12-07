import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createConnection } from "node:net";
import type { PlaybackSubtitle } from "../../shared/media";
import { redactPlaybackError } from "../playbackError";

export interface MpvArgsInput {
  ipcSocket: string;
  extraArgs: string[];
  url: string;
  headers?: Record<string, string>;
  isLive?: boolean;
  subtitles?: PlaybackSubtitle[];
  volumePercent?: number;
}

export type MpvSpawn = (command: string, args: string[], options: { stdio: "pipe" }) => ChildProcessWithoutNullStreams;

export type MpvSeekMode = "absolute" | "relative";

export type MpvExitReason = "eof" | "error" | "unknown" | "user-stop";

export interface MpvStatus {
  durationSeconds: number;
  endReason?: MpvExitReason;
  error?: string;
  paused: boolean;
  positionSeconds: number;
  running: boolean;
  url: string;
}

export type MpvIpcCommand = Array<string | number | boolean>;

export type MpvIpcRequest = (socketPath: string, command: MpvIpcCommand) => Promise<unknown>;

interface MpvStatusPropertyRead {
  error?: string;
  value: unknown;
}

interface ActiveMpvProcess {
  child: ChildProcessWithoutNullStreams;
  exitPromise: Promise<void>;
  forcedError?: string;
  outputBuffer: string;
  rejectSpawn(error: Error): void;
  requestedEndReason?: MpvExitReason;
  resolveExit(): void;
  resolveSpawn(): void;
  settled: boolean;
  spawnPromise: Promise<void>;
  spawned: boolean;
}

export interface MpvLifecycleOptions {
  killTimeoutMs?: number;
  startupGraceMs?: number;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
}

const defaultSpawn: MpvSpawn = (command, args, options) => nodeSpawn(command, args, options);

const allowedHeaderNames = new Set(["accept", "cookie", "origin", "range", "referer", "user-agent"]);
const ansiPattern = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const tvQuietArgs = ["--quiet", "--osc=no", "--osd-level=0", "--term-osd=no", "--term-status-msg=", "--background=#000000", "--force-media-title=BaoTvBox"];
const MPV_USER_STOP_EXIT_CODE = 20;
const MPV_NATURAL_EOF_EXIT_CODE = 21;
const defaultLifecycleOptions: Required<MpvLifecycleOptions> = {
  killTimeoutMs: 250,
  startupGraceMs: 75,
  startupTimeoutMs: 2000,
  stopTimeoutMs: 1500
};

function isMpvTerminalProgressLine(value: string): boolean {
  return /\bA-V:\s*-?\d+(?:\.\d+)?/.test(value) && /\bCache:/.test(value);
}

function summarizeMpvOutput(value: string): string {
  const lines = value
    .replace(ansiPattern, "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isMpvTerminalProgressLine(line));
  return redactPlaybackError(lines.slice(-3).join(" "));
}

function isSafeHeaderValue(value: string): boolean {
  return value.trim().length > 0 && !/[\r\n,]/.test(value);
}

function isSafeDedicatedHeaderValue(value: string): boolean {
  return value.trim().length > 0 && !/[\r\n]/.test(value);
}

function buildHeaderArgs(headers: Record<string, string> | undefined): string[] {
  if (!headers) {
    return [];
  }

  const args: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    const headerName = key.trim();
    const normalizedHeaderName = headerName.toLowerCase();
    if (!allowedHeaderNames.has(normalizedHeaderName)) {
      continue;
    }

    if (normalizedHeaderName === "referer" && isSafeDedicatedHeaderValue(value)) {
      args.push(`--referrer=${value.trim()}`);
      continue;
    }

    if (normalizedHeaderName === "user-agent" && isSafeDedicatedHeaderValue(value)) {
      args.push(`--user-agent=${value.trim()}`);
      continue;
    }

    if (isSafeHeaderValue(value)) {
      args.push(`--http-header-fields-add=${headerName}: ${value.trim()}`);
    }
  }

  return args;
}

function parseNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

function clampVolumePercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 100)));
}

function waitForPromiseWithTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<{ completed: false } | { completed: true; value: T }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ completed: false }), Math.max(0, milliseconds));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve({ completed: true, value });
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function classifyMpvExitReason(input: {
  code?: number | null;
  error?: Error;
  output: string;
  requestedEndReason?: MpvExitReason;
  signal?: NodeJS.Signals | null;
}): MpvExitReason {
  if (input.requestedEndReason) {
    return input.requestedEndReason;
  }
  if (input.code === MPV_USER_STOP_EXIT_CODE) {
    return "user-stop";
  }
  if (input.code === MPV_NATURAL_EOF_EXIT_CODE) {
    return "eof";
  }
  if (input.error || (typeof input.code === "number" && input.code !== 0) || input.signal) {
    return "error";
  }
  if (/Exiting\.\.\.\s*\(End of file\)/i.test(input.output)) {
    return "eof";
  }
  if (/Exiting\.\.\.\s*\((?:Quit|Quit \(Watch Later\))\)/i.test(input.output)) {
    return "user-stop";
  }
  return "unknown";
}

export function requestMpvIpc(socketPath: string, command: MpvIpcCommand): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const client = createConnection(socketPath);
    const timeout = setTimeout(() => {
      client.destroy();
      reject(new Error("mpv ipc request timed out"));
    }, 1500);
    let buffer = "";
    let settled = false;

    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      callback();
      client.end();
    };

    client.on("connect", () => {
      client.write(`${JSON.stringify({ command })}\n`);
    });

    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const line = buffer.split("\n").find((item) => item.trim().length > 0);
      if (!line) {
        return;
      }

      settle(() => {
        try {
          const response = JSON.parse(line) as { data?: unknown; error?: string };
          if (response.error && response.error !== "success") {
            reject(new Error(response.error));
            return;
          }
          resolve(response.data);
        } catch {
          reject(new Error("mpv ipc response is invalid"));
        }
      });
    });

    client.on("error", (error) => {
      settle(() => reject(error));
    });
  });
}

export function buildMpvArgs(input: MpvArgsInput): string[] {
  return [
    "--fs",
    "--idle=no",
    "--force-window=yes",
    ...tvQuietArgs,
    `--input-ipc-server=${input.ipcSocket}`,
    ...buildHeaderArgs(input.headers),
    ...(input.subtitles ?? []).slice(0, 16).map((subtitle) => `--sub-file=${subtitle.url}`),
    ...(input.isLive ? ["--script-opts=baotvbox-live=yes"] : []),
    ...input.extraArgs,
    ...(typeof input.volumePercent === "number" ? [`--volume=${clampVolumePercent(input.volumePercent)}`] : []),
    input.url
  ];
}

export class MpvPlayer {
  private activeProcess?: ActiveMpvProcess;
  private currentUrl = "";
  private lastError = "";
  private lastExitReason?: MpvExitReason;
  private operationVersion = 0;
  private readonly lifecycleOptions: Required<MpvLifecycleOptions>;

  constructor(
    private readonly mpvBinary: string,
    private readonly ipcSocket: string,
    private readonly extraArgs: string[],
    private readonly spawnProcess: MpvSpawn = defaultSpawn,
    private readonly ipcRequest: MpvIpcRequest = requestMpvIpc,
    lifecycleOptions: MpvLifecycleOptions = {}
  ) {
    this.lifecycleOptions = { ...defaultLifecycleOptions, ...lifecycleOptions };
  }

  async play(url: string, headers?: Record<string, string>, volumePercent?: number, isLive?: boolean, subtitles?: PlaybackSubtitle[]): Promise<void> {
    const operationVersion = ++this.operationVersion;
    if (this.activeProcess) {
      await this.terminateProcess(this.activeProcess, "user-stop");
    }
    if (operationVersion !== this.operationVersion) {
      throw new Error("mpv play request superseded");
    }

    this.lastError = "";
    this.lastExitReason = undefined;
    let childProcess: ChildProcessWithoutNullStreams;
    try {
      childProcess = this.spawnProcess(
        this.mpvBinary,
        buildMpvArgs({ ipcSocket: this.ipcSocket, extraArgs: this.extraArgs, url, headers, isLive, subtitles, volumePercent }),
        {
          stdio: "pipe"
        }
      );
    } catch (error: unknown) {
      const message = redactPlaybackError(error instanceof Error ? error.message : "mpv spawn failed");
      this.lastError = message;
      this.lastExitReason = "error";
      throw new Error(message);
    }

    let resolveExit!: () => void;
    let resolveSpawn!: () => void;
    let rejectSpawn!: (error: Error) => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const spawnPromise = new Promise<void>((resolve, reject) => {
      resolveSpawn = resolve;
      rejectSpawn = reject;
    });
    const activeProcess: ActiveMpvProcess = {
      child: childProcess,
      exitPromise,
      outputBuffer: "",
      rejectSpawn,
      resolveExit,
      resolveSpawn,
      settled: false,
      spawned: false,
      spawnPromise
    };
    this.activeProcess = activeProcess;
    this.currentUrl = url;

    const collectOutput = (chunk: Buffer | string) => {
      activeProcess.outputBuffer = `${activeProcess.outputBuffer}${chunk.toString()}`.slice(-2000);
    };

    childProcess.stderr.on("data", collectOutput);
    childProcess.stdout.on("data", collectOutput);

    childProcess.once("spawn", () => {
      activeProcess.spawned = true;
      activeProcess.resolveSpawn();
    });
    childProcess.once("exit", (code, signal) => {
      this.finishProcess(activeProcess, { code, signal });
      if (!activeProcess.spawned) {
        activeProcess.rejectSpawn(new Error(this.lastError || "mpv exited before startup"));
      }
    });
    childProcess.once("error", (error) => {
      this.finishProcess(activeProcess, { error });
      activeProcess.rejectSpawn(new Error(this.lastError || redactPlaybackError(error.message)));
    });

    const spawnResult = await waitForPromiseWithTimeout(activeProcess.spawnPromise, this.lifecycleOptions.startupTimeoutMs);
    if (!spawnResult.completed) {
      await this.terminateProcess(activeProcess, "error", "mpv startup timed out");
      throw new Error("mpv startup timed out");
    }

    const exitedDuringGrace = await this.waitForProcessExit(activeProcess, this.lifecycleOptions.startupGraceMs);
    if (operationVersion !== this.operationVersion) {
      throw new Error("mpv play request superseded");
    }
    if (exitedDuringGrace || this.activeProcess !== activeProcess) {
      const message = this.lastError || "mpv exited before startup";
      if (!this.lastError) {
        this.lastError = message;
        this.lastExitReason = "error";
      }
      throw new Error(message);
    }
  }

  async stop(): Promise<void> {
    this.operationVersion += 1;
    const activeProcess = this.activeProcess;
    if (activeProcess) {
      await this.terminateProcess(activeProcess, "user-stop");
      return;
    }
    this.currentUrl = "";
    this.lastError = "";
    this.lastExitReason = "user-stop";
  }

  isRunning(): boolean {
    return Boolean(this.activeProcess && !this.activeProcess.settled && this.activeProcess.child.exitCode === null);
  }

  async getStatus(): Promise<MpvStatus> {
    if (!this.isRunning()) {
      const status: MpvStatus = {
        durationSeconds: 0,
        paused: false,
        positionSeconds: 0,
        running: false,
        url: ""
      };
      if (this.lastExitReason) {
        status.endReason = this.lastExitReason;
      }
      if (this.lastError) {
        status.error = this.lastError;
      }
      return status;
    }

    const [paused, positionSeconds, durationSeconds, url] = await Promise.all([
      this.readStatusProperty(["get_property", "pause"], false),
      this.readStatusProperty(["get_property", "time-pos"], 0),
      this.readStatusProperty(["get_property", "duration"], 0),
      this.readStatusProperty(["get_property", "path"], this.currentUrl)
    ]);

    const reads = [paused, positionSeconds, durationSeconds, url];
    const status: MpvStatus = {
      durationSeconds: parseNumber(durationSeconds.value),
      paused: parseBoolean(paused.value),
      positionSeconds: parseNumber(positionSeconds.value),
      running: true,
      url: parseString(url.value)
    };
    const failedReads = reads.filter((item) => item.error);
    // mpv 启动初期可能只有部分属性暂不可读；只有全部 IPC 读取失败时才认为状态通道异常，避免误报。
    if (failedReads.length === reads.length) {
      status.error = `mpv ipc status unavailable: ${failedReads[0]?.error ?? "unknown error"}`;
    }
    return status;
  }

  private async readStatusProperty(command: MpvIpcCommand, fallback: unknown): Promise<MpvStatusPropertyRead> {
    try {
      return { value: await this.ipcRequest(this.ipcSocket, command) };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "mpv ipc read failed";
      return { error: redactPlaybackError(message), value: fallback };
    }
  }

  private finishProcess(activeProcess: ActiveMpvProcess, input: { code?: number | null; error?: Error; signal?: NodeJS.Signals | null }): void {
    if (activeProcess.settled) {
      return;
    }
    activeProcess.settled = true;
    const outputSummary = summarizeMpvOutput(activeProcess.outputBuffer);
    const endReason = classifyMpvExitReason({
      ...input,
      output: activeProcess.outputBuffer,
      requestedEndReason: activeProcess.requestedEndReason
    });

    if (this.activeProcess === activeProcess) {
      this.lastExitReason = endReason;
      if (activeProcess.forcedError) {
        this.lastError = redactPlaybackError(activeProcess.forcedError);
      } else if (input.error) {
        const errorMessage = redactPlaybackError(input.error.message);
        this.lastError = outputSummary ? `${errorMessage}: ${outputSummary}` : errorMessage;
      } else if (endReason === "error" && typeof input.code === "number" && input.code !== 0) {
        this.lastError = outputSummary ? `mpv exited with code ${input.code}: ${outputSummary}` : `mpv exited with code ${input.code}`;
      } else if (input.signal && endReason === "error") {
        this.lastError = outputSummary ? `mpv exited with signal ${input.signal}: ${outputSummary}` : `mpv exited with signal ${input.signal}`;
      } else {
        this.lastError = "";
      }
      this.activeProcess = undefined;
      this.currentUrl = "";
    }
    activeProcess.resolveExit();
  }

  private async waitForProcessExit(activeProcess: ActiveMpvProcess, timeoutMs: number): Promise<boolean> {
    if (activeProcess.settled) {
      return true;
    }
    return (await waitForPromiseWithTimeout(activeProcess.exitPromise, timeoutMs)).completed;
  }

  private async terminateProcess(activeProcess: ActiveMpvProcess, endReason: MpvExitReason, forcedError?: string): Promise<void> {
    if (activeProcess.settled) {
      return;
    }
    activeProcess.requestedEndReason = endReason;
    activeProcess.forcedError = forcedError;
    activeProcess.child.kill("SIGTERM");
    if (await this.waitForProcessExit(activeProcess, this.lifecycleOptions.stopTimeoutMs)) {
      return;
    }

    activeProcess.child.kill("SIGKILL");
    if (await this.waitForProcessExit(activeProcess, this.lifecycleOptions.killTimeoutMs)) {
      return;
    }

    // 极端情况下 Node 未收到 exit 事件；SIGKILL 已发出，主动释放内部所有权，避免后续播放永久阻塞。
    this.finishProcess(activeProcess, { signal: "SIGKILL" });
  }

  async pause(): Promise<void> {
    await this.sendControlCommand(["set_property", "pause", true]);
  }

  async resume(): Promise<void> {
    await this.sendControlCommand(["set_property", "pause", false]);
  }

  async seek(seconds: number, mode: MpvSeekMode): Promise<void> {
    await this.sendControlCommand(["seek", seconds, mode]);
  }

  async setVolume(volumePercent: number): Promise<void> {
    await this.sendControlCommand(["set_property", "volume", Math.max(0, Math.min(100, volumePercent))]);
  }

  private async sendControlCommand(command: MpvIpcCommand): Promise<void> {
    if (!this.isRunning()) {
      throw new Error("mpv is not running");
    }

    await this.ipcRequest(this.ipcSocket, command);
  }
}
