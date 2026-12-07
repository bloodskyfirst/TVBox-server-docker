import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import { isPcSpeakerAudioDevice, type AudioOutputDeviceInfo, type AudioOutputDeviceKind } from "../shared/system";

export interface AudioDeviceProbeReport {
  devices: AudioOutputDeviceInfo[];
  error: string;
}

export type AudioDeviceProbe = () => Promise<AudioDeviceProbeReport>;

export type AudioDeviceProbeRunner = (binary: string, args: string[]) => Promise<{ stderr?: string; stdout: string }>;

interface ProbeAudioDevicesOptions {
  run?: AudioDeviceProbeRunner;
}

const execFileAsync = promisify(nodeExecFile);
const AUTO_AUDIO_DEVICE: AudioOutputDeviceInfo = {
  description: "自动选择",
  id: "auto",
  kind: "auto"
};

function classifyAudioDevice(id: string, description: string): AudioOutputDeviceKind {
  if (id === "auto") {
    return "auto";
  }

  const searchable = `${id} ${description}`;
  if (/hdmi|display[ -]?port|\bdp\b/i.test(searchable)) {
    return "hdmi";
  }
  if (/analog|headphone|headset|speaker|line[ -]?out|3\.5\s*mm/i.test(searchable)) {
    return "analog";
  }
  return "other";
}

const defaultRunner: AudioDeviceProbeRunner = async (binary, args) => {
  const result = await execFileAsync(binary, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024,
    timeout: 3000
  });
  return {
    stderr: String(result.stderr ?? ""),
    stdout: String(result.stdout ?? "")
  };
};

/**
 * 解析 /proc/asound/pcm 行（`00-03: HDMI 0 : HDMI 0 : playback 1`），
 * 生成 `alsa/hw:CARD=N,DEV=M` 风格的设备列表。
 * 纯 API 网关镜像不再安装 mpv，设备诊断直接读取内核声卡表。
 */
export function parseAlsaPcmDevices(output: string): AudioOutputDeviceInfo[] {
  const devices: AudioOutputDeviceInfo[] = [AUTO_AUDIO_DEVICE];
  const seenIds = new Set<string>([AUTO_AUDIO_DEVICE.id]);

  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)-(\d+):\s*(.+?)\s*:\s*(.+?)\s*:\s*playback\s+\d+/i);
    if (!match) {
      continue;
    }
    const card = match[1];
    const device = match[2];
    const shortName = (match[3] || "").trim();
    const description = (match[4] || shortName || "").trim();
    const id = `alsa/hw:CARD=${Number(card)},DEV=${Number(device)}`;
    // /proc/asound/pcm 只有声卡序号；短名 pcsp 是内核蜂鸣设备的稳定标识，与 CARD=pcsp 设备名同样过滤。
    if (seenIds.has(id) || shortName.toLowerCase() === "pcsp" || isPcSpeakerAudioDevice(id, description)) {
      continue;
    }
    seenIds.add(id);
    devices.push({
      description: description || id,
      id,
      kind: classifyAudioDevice(id, description)
    });
  }

  return devices;
}

async function probeAlsaPcmDevices(run: AudioDeviceProbeRunner): Promise<AudioDeviceProbeReport | undefined> {
  try {
    const result = await run("cat", ["/proc/asound/pcm"]);
    const devices = parseAlsaPcmDevices(result.stdout);
    if (devices.length > 1) {
      return { devices, error: "" };
    }
  } catch {
    // 非 Linux 或声卡表不可读时保持原有错误语义。
  }
  return undefined;
}

export async function probeAudioDevices(options: ProbeAudioDevicesOptions = {}): Promise<AudioDeviceProbeReport> {
  const run = options.run ?? defaultRunner;
  // HDMI/DP 音频在 Linux 中属于 ALSA 声卡；直接读取内核声卡表，避免按声卡型号猜测设备名。
  const report = await probeAlsaPcmDevices(run);
  if (report) {
    return report;
  }

  return {
    devices: [AUTO_AUDIO_DEVICE],
    error: "未检测到 ALSA 声卡播放设备"
  };
}

export const defaultAudioDeviceProbe: AudioDeviceProbe = async () => probeAudioDevices();
