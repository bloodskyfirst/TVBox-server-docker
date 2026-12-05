import { execFile as nodeExecFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { normalizeAudioDevice, normalizeAudioDriver } from "../shared/system";

export const AUDIO_TEST_DESCRIPTION = "约 16 秒钢琴测试音";

const DEFAULT_AUDIO_TEST_FILE = resolve(process.cwd(), "assets/audio/audio-device-test.mp3");

export interface AudioTestPlaybackInput {
  audioDevice: string;
  audioDriver: string;
  ffmpegBinary?: string;
}

export type AudioTestPlayer = (input: AudioTestPlaybackInput) => Promise<void>;

export type AudioTestCommandRunner = (binary: string, args: string[]) => Promise<{ stderr: string; stdout: string }>;

interface PlayAudioTestOptions extends AudioTestPlaybackInput {
  audioFile?: string;
  run?: AudioTestCommandRunner;
}

const execFileAsync = promisify(nodeExecFile);

const defaultRunner: AudioTestCommandRunner = async (binary, args) => {
  const result = await execFileAsync(binary, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024,
    timeout: 30_000
  });
  return {
    stderr: String(result.stderr ?? ""),
    stdout: String(result.stdout ?? "")
  };
};

function commandFailureMessage(error: unknown): string {
  const commandError = error as NodeJS.ErrnoException & { stderr?: Buffer | string; stdout?: Buffer | string };
  if (commandError?.code === "ENOENT") {
    return "ffplay 未安装，无法播放测试音";
  }

  const output = `${commandError?.stderr ?? ""}\n${commandError?.stdout ?? ""}`.trim();
  const fallback = error instanceof Error && error.message.trim() ? error.message.trim() : "未知错误";
  return `测试音播放失败：${output || fallback}`;
}

/** mpv 风格设备 ID（alsa/hdmi:CARD=PCH,DEV=0）→ ALSA 设备名（hdmi:CARD=PCH,DEV=0）。 */
export function toAlsaDeviceName(audioDevice: string): string {
  const normalized = normalizeAudioDevice(audioDevice);
  if (normalized === "auto") {
    return "default";
  }
  return normalized.startsWith("alsa/") ? normalized.slice("alsa/".length) : normalized;
}

/** ffplay 二进制名：与 ffmpeg 同目录发布，支持自定义路径与命名后缀（如 ffmpeg-test → ffplay-test）。 */
export function ffplayBinaryFor(ffmpegBinary: string): string {
  const trimmed = ffmpegBinary.trim() || "ffmpeg";
  const index = trimmed.lastIndexOf("ffmpeg");
  return index >= 0 ? `${trimmed.slice(0, index)}ffplay${trimmed.slice(index + "ffmpeg".length)}` : "ffplay";
}

export function buildAudioTestFfplayArgs(input: { audioDevice: string; audioDriver: string; audioFile: string }): string[] {
  const audioDevice = toAlsaDeviceName(input.audioDevice);
  const audioDriver = normalizeAudioDriver(input.audioDriver);
  return [
    "-nodisp",
    "-autoexit",
    "-loglevel",
    "warning",
    // 音频资产已预先限制到安全响度；85% 留出余量，与旧 mpv 测试音听感一致。
    "-volume",
    "85",
    "-af",
    "aformat=channel_layouts=stereo",
    ...(audioDriver === "auto" ? [] : ["-audio_driver", audioDriver]),
    ...(audioDevice === "default" ? [] : ["-audio_device", audioDevice]),
    "-i",
    input.audioFile
  ];
}

export async function playAudioTest(options: PlayAudioTestOptions): Promise<void> {
  const run = options.run ?? defaultRunner;
  try {
    // 纯 API 网关：mpv 已退役，测试音改用 FFmpeg 发行版自带的 ffplay（仅音频输出，无视频窗口）。
    await run(
      ffplayBinaryFor(options.ffmpegBinary ?? "ffmpeg"),
      buildAudioTestFfplayArgs({
        audioDevice: options.audioDevice,
        audioDriver: options.audioDriver,
        audioFile: options.audioFile ?? DEFAULT_AUDIO_TEST_FILE
      })
    );
  } catch (error: unknown) {
    throw new Error(commandFailureMessage(error));
  }
}

export const defaultAudioTestPlayer: AudioTestPlayer = async (input) => playAudioTest(input);
