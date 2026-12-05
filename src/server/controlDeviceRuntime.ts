import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createInterface, type Interface as ReadLineInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { RemoteControlKey } from "../shared/remote";

export interface ControlDeviceCommandOptions {
  cecBinary: string;
  displayEdidPath?: string;
  evtestBinary: string;
}

export interface ControlDeviceCommand {
  args: string[];
  binary: string;
  parser: "cec" | "evtest";
}

export interface ControlDeviceRuntimeLogger {
  error(data: unknown, message?: string): unknown;
  info(data: unknown, message?: string): unknown;
  warn(data: unknown, message?: string): unknown;
}

export interface ControlDeviceRuntimeStartOptions {
  deviceId: string;
  displayEdidPath?: string;
  logger: ControlDeviceRuntimeLogger;
  onKey(key: RemoteControlKey): void;
}

export interface ControlDeviceRuntimeController {
  start(options: ControlDeviceRuntimeStartOptions): Promise<void>;
  stop(): Promise<void>;
}

interface SpawnControlDeviceRuntimeOptions {
  cecBinary?: string;
  evtestBinary?: string;
  spawnProcess?: typeof spawn;
}

const CEC_COMMAND_KEYS: Record<string, RemoteControlKey> = {
  "0": "0",
  "1": "1",
  "2": "2",
  "3": "3",
  "4": "4",
  "5": "5",
  "6": "6",
  "7": "7",
  "8": "8",
  "9": "9",
  back: "Escape",
  "channel-down": "MediaTrackPrevious",
  "channel-up": "MediaTrackNext",
  "contents-menu": "Menu",
  down: "ArrowDown",
  exit: "Escape",
  left: "ArrowLeft",
  pause: "MediaPlayPause",
  play: "MediaPlayPause",
  "play-pause": "MediaPlayPause",
  right: "ArrowRight",
  "root-menu": "Home",
  select: "Enter",
  "setup-menu": "GoSettings",
  up: "ArrowUp",
  "volume-down": "VolumeDown",
  "volume-up": "VolumeUp"
};

const CEC_CODE_KEYS: Record<string, RemoteControlKey> = {
  "00": "Enter",
  "01": "ArrowUp",
  "02": "ArrowDown",
  "03": "ArrowLeft",
  "04": "ArrowRight",
  "09": "Home",
  "0d": "Escape",
  "20": "0",
  "21": "1",
  "22": "2",
  "23": "3",
  "24": "4",
  "25": "5",
  "26": "6",
  "27": "7",
  "28": "8",
  "29": "9",
  "30": "MediaTrackNext",
  "31": "MediaTrackPrevious",
  "41": "VolumeUp",
  "42": "VolumeDown",
  "44": "MediaPlayPause",
  "46": "MediaPlayPause",
  "49": "MediaFastForward",
  "48": "MediaRewind",
  "6b": "MediaPlayPause"
};

const EVTEST_KEYS: Record<string, RemoteControlKey> = {
  KEY_0: "0",
  KEY_1: "1",
  KEY_2: "2",
  KEY_3: "3",
  KEY_4: "4",
  KEY_5: "5",
  KEY_6: "6",
  KEY_7: "7",
  KEY_8: "8",
  KEY_9: "9",
  KEY_BACK: "Escape",
  KEY_BACKSPACE: "Escape",
  KEY_CHANNELDOWN: "MediaTrackPrevious",
  KEY_CHANNELUP: "MediaTrackNext",
  KEY_DOWN: "ArrowDown",
  KEY_ENTER: "Enter",
  KEY_ESC: "Escape",
  KEY_FASTFORWARD: "MediaFastForward",
  KEY_HOMEPAGE: "Home",
  KEY_HOME: "Home",
  KEY_LEFT: "ArrowLeft",
  KEY_MENU: "Menu",
  KEY_NEXT: "MediaTrackNext",
  KEY_OK: "Enter",
  KEY_PLAY: "MediaPlayPause",
  KEY_PLAYPAUSE: "MediaPlayPause",
  KEY_PREVIOUS: "MediaTrackPrevious",
  KEY_REWIND: "MediaRewind",
  KEY_RIGHT: "ArrowRight",
  KEY_SELECT: "Enter",
  KEY_UP: "ArrowUp",
  KEY_VOLUMEDOWN: "VolumeDown",
  KEY_VOLUMEUP: "VolumeUp"
};

function normalizedCecCommand(value: string): string {
  return value.trim().toLowerCase().replace(/[ _]+/g, "-");
}

export function parseCecRemoteLine(line: string): RemoteControlKey | undefined {
  // CEC 释放帧只有“松开”语义，不能重复发送上一次按键。
  if (/user.control.released|ui-cmd.*released/i.test(line)) {
    return undefined;
  }

  const namedMatch = line.match(/(?:ui[ -]?cmd|ui command)\s*:\s*['"]?([a-z0-9 _-]+)/i);
  if (namedMatch?.[1]) {
    const key = CEC_COMMAND_KEYS[normalizedCecCommand(namedMatch[1])];
    if (key) {
      return key;
    }
  }

  if (!/(?:ui[ -]?cmd|ui command)/i.test(line)) {
    return undefined;
  }

  // 一行可能同时包含 USER_CONTROL_PRESSED 操作码和按键码，只取最后一个 UI Command 码。
  const codeMatches = [...line.matchAll(/\(0x([0-9a-f]{2})\)/gi)];
  const code = codeMatches.at(-1)?.[1];
  return code ? CEC_CODE_KEYS[code.toLowerCase()] : undefined;
}

export function parseEvtestRemoteLine(line: string): RemoteControlKey | undefined {
  const match = line.match(/type\s+1\s+\(EV_KEY\),\s+code\s+\d+\s+\((KEY_[A-Z0-9_]+)\),\s+value\s+([012])\b/);
  if (!match || match[2] === "0") {
    return undefined;
  }
  return EVTEST_KEYS[match[1]];
}

export function buildControlDeviceCommand(deviceId: string, options: ControlDeviceCommandOptions): ControlDeviceCommand {
  // 运行时只接受枚举器能够产生的两类精确路径，避免设置值被用于读取其他宿主机设备。
  if (/^\/dev\/cec\d+$/.test(deviceId)) {
    // 关闭内核 RC passthrough，避免同一 CEC 按键同时经 input 和应用事件队列投递两次。
    const args = ["--device", deviceId, "--osd-name", "BaoTvBox", "--playback", "--no-rc-passthrough"];
    if (options.displayEdidPath) {
      args.push(`--phys-addr-from-edid=${options.displayEdidPath}`);
    }
    args.push("--monitor", "--monitor-time=0");
    return {
      args,
      binary: options.cecBinary,
      parser: "cec"
    };
  }

  if (/^\/dev\/input\/event\d+$/.test(deviceId)) {
    // 显式选择 event 节点代表由 BaoTvBox 独占接管；--grab 防止 Weston/Chromium 同时收到而执行两次。
    return {
      args: ["--grab", deviceId],
      binary: options.evtestBinary,
      parser: "evtest"
    };
  }

  throw new Error(`不支持的遥控设备：${deviceId}`);
}

function closeReader(reader: ReadLineInterface | undefined): void {
  try {
    reader?.close();
  } catch {
    // 子进程退出时流可能已关闭；关闭清理无需覆盖原始退出原因。
  }
}

export class ProcessControlDeviceRuntime implements ControlDeviceRuntimeController {
  private readonly cecBinary: string;
  private readonly evtestBinary: string;
  private readonly spawnProcess: typeof spawn;
  private child?: ChildProcessByStdio<null, Readable, Readable>;
  private readers: ReadLineInterface[] = [];
  private stopping = false;

  constructor(options: SpawnControlDeviceRuntimeOptions = {}) {
    this.cecBinary = options.cecBinary ?? "cec-ctl";
    this.evtestBinary = options.evtestBinary ?? "evtest";
    this.spawnProcess = options.spawnProcess ?? spawn;
  }

  async start(options: ControlDeviceRuntimeStartOptions): Promise<void> {
    await this.stop();
    if (options.deviceId === "auto" || options.deviceId === "disabled") {
      return;
    }

    const command = buildControlDeviceCommand(options.deviceId, {
      cecBinary: this.cecBinary,
      displayEdidPath: options.displayEdidPath,
      evtestBinary: this.evtestBinary
    });
    this.stopping = false;
    const child = this.spawnProcess(command.binary, command.args, {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    this.child = child;
    const parseLine = command.parser === "cec" ? parseCecRemoteLine : parseEvtestRemoteLine;
    const handleLine = (line: string) => {
      const key = parseLine(line);
      if (key) {
        options.logger.info({ deviceId: options.deviceId, key }, "BaoTvBox hardware remote key received");
        options.onKey(key);
      }
    };
    this.readers = [createInterface({ input: child.stdout }), createInterface({ input: child.stderr })];
    for (const reader of this.readers) {
      reader.on("line", handleLine);
    }
    child.once("error", (error) => {
      if (this.child === child) {
        this.child = undefined;
      }
      options.logger.error({ deviceId: options.deviceId, err: error }, "BaoTvBox hardware remote failed to start");
    });
    child.once("exit", (code, signal) => {
      for (const reader of this.readers) {
        closeReader(reader);
      }
      this.readers = [];
      if (this.child === child) {
        this.child = undefined;
      }
      if (!this.stopping) {
        options.logger.warn({ code, deviceId: options.deviceId, signal }, "BaoTvBox hardware remote exited unexpectedly");
      }
    });
    options.logger.info({ binary: command.binary, deviceId: options.deviceId, parser: command.parser }, "BaoTvBox hardware remote started");
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }

    this.stopping = true;
    this.child = undefined;
    for (const reader of this.readers) {
      closeReader(reader);
    }
    this.readers = [];
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(forceKillTimer);
        child.off("error", finish);
        child.off("exit", finish);
        resolve();
      };
      const forceKillTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
        finish();
      }, 1000);
      forceKillTimer.unref?.();
      child.once("error", finish);
      child.once("exit", finish);
      if (!child.kill("SIGTERM")) {
        finish();
      }
    });
  }
}
