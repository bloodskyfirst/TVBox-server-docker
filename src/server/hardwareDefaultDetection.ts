import { execFile as nodeExecFile } from "node:child_process";
import { readdir as nodeReaddir, readFile as nodeReadFile, realpath as nodeRealpath } from "node:fs/promises";
import type { AudioDeviceProbe, AudioDeviceProbeReport } from "./audioDiagnostics";
import { defaultAudioDeviceProbe } from "./audioDiagnostics";
import { readRuntimeDisplaySettings, writeRuntimeDisplaySettings } from "./runtimeDisplaySettings";
import {
  isPcSpeakerAudioDevice,
  type AudioOutputDeviceInfo,
  type RuntimeDisplaySettings
} from "../shared/system";

export interface ActiveAlsaEldEndpoint {
  cardId: string;
  eldIndex: string;
  monitorName: string;
  path: string;
}

export interface ActiveHdmiPcmEndpoint {
  cardId: string;
  inputName: string;
  inputPath: string;
  pcmDevice: number;
}

export interface AlsaEldProbeAdapter {
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
}

export interface HdmiPcmProbeAdapter {
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
  realpath(path: string): Promise<string>;
  runEvtestQuery(path: string): Promise<number>;
}

export interface HardwareDefaultDecision {
  candidates: string[];
  reason: string;
  selected: string;
}

export interface HardwareDefaultDetectionResult {
  audio: HardwareDefaultDecision;
  audioChanged: boolean;
  changed: boolean;
  settings: RuntimeDisplaySettings;
}

type RuntimeSettingsReader = (dataDir: string, fallback: RuntimeDisplaySettings) => Promise<RuntimeDisplaySettings>;
type RuntimeSettingsWriter = (dataDir: string, input: Partial<RuntimeDisplaySettings>, fallback: RuntimeDisplaySettings) => Promise<RuntimeDisplaySettings>;

export interface DetectHardwareDefaultsOptions {
  activeEldProbe?: () => Promise<ActiveAlsaEldEndpoint[]>;
  activeHdmiPcmProbe?: () => Promise<ActiveHdmiPcmEndpoint[]>;
  audioDeviceProbe?: AudioDeviceProbe;
  dataDir: string;
  fallbackSettings: RuntimeDisplaySettings;
  readSettings?: RuntimeSettingsReader;
  writeSettings?: RuntimeSettingsWriter;
}

interface SelectAutomaticAudioDeviceOptions {
  activeElds: ActiveAlsaEldEndpoint[];
  activePcms: ActiveHdmiPcmEndpoint[];
  devices: AudioOutputDeviceInfo[];
}

const defaultEldAdapter: AlsaEldProbeAdapter = {
  readdir: async (path) => nodeReaddir(path),
  readFile: async (path) => nodeReadFile(path, "utf8")
};

const CONTAINER_ALSA_PROC_ROOT = "/proc/asound";
const DEFAULT_HOST_ALSA_PROC_ROOT = "/host/proc/asound";

function alsaProcRoots(): string[] {
  const configuredHostRoot = (process.env.BAOTVBOX_HOST_ASOUND_ROOT ?? DEFAULT_HOST_ALSA_PROC_ROOT).trim().replace(/\/+$/, "");
  return Array.from(new Set([CONTAINER_ALSA_PROC_ROOT, configuredHostRoot || DEFAULT_HOST_ALSA_PROC_ROOT]));
}

function runEvtestHdmiJackQuery(path: string): Promise<number> {
  return new Promise((resolve) => {
    nodeExecFile("evtest", ["--query", path, "EV_SW", "SW_LINEOUT_INSERT"], { timeout: 2000 }, (error) => {
      if (!error) {
        resolve(0);
        return;
      }
      // evtest 查询模式约定：0 表示开关未置位，10 表示已置位，其他值都视为探测失败。
      resolve(typeof error.code === "number" ? error.code : -1);
    });
  });
}

const defaultHdmiPcmAdapter: HdmiPcmProbeAdapter = {
  readdir: async (path) => nodeReaddir(path),
  readFile: async (path) => nodeReadFile(path, "utf8"),
  realpath: async (path) => nodeRealpath(path),
  runEvtestQuery: runEvtestHdmiJackQuery
};

function skippedDecision(reason: string): HardwareDefaultDecision {
  return {
    candidates: [],
    reason,
    selected: ""
  };
}

function readEldValue(text: string, key: string): string {
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([a-z0-9_]+)\s+(.+?)\s*$/i);
    if (match?.[1] === key) {
      return match[2] ?? "";
    }
  }
  return "";
}

function isActiveEld(text: string): boolean {
  return readEldValue(text, "monitor_present") === "1" && readEldValue(text, "eld_valid") === "1";
}

async function safeReadDirectory(adapter: AlsaEldProbeAdapter, path: string): Promise<string[]> {
  try {
    return await adapter.readdir(path);
  } catch {
    return [];
  }
}

export async function probeActiveAlsaEldEndpoints(adapter: AlsaEldProbeAdapter = defaultEldAdapter): Promise<ActiveAlsaEldEndpoint[]> {
  const endpoints: ActiveAlsaEldEndpoint[] = [];
  let alsaProcRoot = "";
  let cardNames: string[] = [];

  // Docker 默认可能屏蔽容器自身的 /proc/asound；此时读取 FPK 只读挂载的宿主机 ALSA 状态。
  // 只在前一个路径没有任何声卡目录时回退，避免同一块声卡被重复探测。
  for (const candidateRoot of alsaProcRoots()) {
    const candidateCards = (await safeReadDirectory(adapter, candidateRoot))
      .filter((name) => /^card\d+$/.test(name))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    if (candidateCards.length === 0) {
      continue;
    }
    alsaProcRoot = candidateRoot;
    cardNames = candidateCards;
    break;
  }

  for (const cardName of cardNames) {
    const cardPath = `${alsaProcRoot}/${cardName}`;
    const cardId = (await adapter.readFile(`${cardPath}/id`).catch(() => "")).trim();
    if (!cardId) {
      continue;
    }

    const eldNames = (await safeReadDirectory(adapter, cardPath))
      .filter((name) => /^eld#\d+\.\d+$/.test(name))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    for (const eldName of eldNames) {
      const path = `${cardPath}/${eldName}`;
      const text = await adapter.readFile(path).catch(() => "");
      if (!isActiveEld(text)) {
        continue;
      }
      endpoints.push({
        cardId,
        // 该编号是 HDA codec/pin 索引，不是 ALSA PCM DEV；只能用于日志，不能直接映射音频设备。
        eldIndex: eldName.slice(4),
        monitorName: readEldValue(text, "monitor_name"),
        path
      });
    }
  }

  return endpoints;
}

async function safeReadHdmiPcmDirectory(adapter: HdmiPcmProbeAdapter, path: string): Promise<string[]> {
  try {
    return await adapter.readdir(path);
  } catch {
    return [];
  }
}

async function readAlsaCardId(adapter: HdmiPcmProbeAdapter, cardNumber: string): Promise<string> {
  for (const alsaProcRoot of alsaProcRoots()) {
    const cardId = (await adapter.readFile(`${alsaProcRoot}/card${cardNumber}/id`).catch(() => "")).trim();
    if (cardId) {
      return cardId;
    }
  }
  return "";
}

export async function probeActiveHdmiPcmEndpoints(adapter: HdmiPcmProbeAdapter = defaultHdmiPcmAdapter): Promise<ActiveHdmiPcmEndpoint[]> {
  const endpoints: ActiveHdmiPcmEndpoint[] = [];
  const eventNames = (await safeReadHdmiPcmDirectory(adapter, "/dev/input"))
    .filter((name) => /^event\d+$/.test(name))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));

  for (const eventName of eventNames) {
    const inputPath = `/dev/input/${eventName}`;
    const inputName = (await adapter.readFile(`/sys/class/input/${eventName}/device/name`).catch(() => "")).trim();
    const pcmMatch = inputName.match(/\bHDMI\/DP,pcm=(\d+)\b/i);
    if (!pcmMatch) {
      continue;
    }

    // ALSA 为每个 HDMI PCM 创建一个 jack 输入设备；SW_LINEOUT_INSERT=1 才表示该 PCM 当前真正接通。
    if ((await adapter.runEvtestQuery(inputPath).catch(() => -1)) !== 10) {
      continue;
    }
    const sysfsPath = await adapter.realpath(`/sys/class/input/${eventName}/device`).catch(() => "");
    const cardMatch = sysfsPath.match(/\/sound\/card(\d+)(?:\/|$)/);
    if (!cardMatch) {
      continue;
    }
    // sysfs 只给出声卡编号；卡 ID 仍需从 ALSA proc 状态读取，并兼容宿主机只读挂载路径。
    const cardId = await readAlsaCardId(adapter, cardMatch[1]);
    const pcmDevice = Number.parseInt(pcmMatch[1], 10);
    if (!cardId || !Number.isInteger(pcmDevice)) {
      continue;
    }
    endpoints.push({
      cardId,
      inputName,
      inputPath,
      pcmDevice
    });
  }

  return endpoints;
}

function parseDirectAlsaPcmDevice(id: string): { cardId: string; pcmDevice: number; priority: number } | undefined {
  const match = id.match(/^alsa\/(plughw|hw):CARD=([^,]+),DEV=(\d+)$/i);
  if (!match) {
    return undefined;
  }
  return {
    cardId: match[2],
    pcmDevice: Number.parseInt(match[3], 10),
    // plughw 保留软件格式转换，比直接 hw 更适合作为不同电视的通用默认值。
    priority: match[1].toLowerCase() === "plughw" ? 0 : 1
  };
}

export function selectAutomaticAudioDevice(options: SelectAutomaticAudioDeviceOptions): HardwareDefaultDecision {
  if (options.activeElds.length === 0) {
    return skippedDecision("未检测到活动 ALSA ELD 音频端点");
  }

  const activeEldCards = new Set(options.activeElds.map((endpoint) => endpoint.cardId));
  const activePcms = options.activePcms.filter((endpoint) => activeEldCards.has(endpoint.cardId));
  if (activePcms.length === 0) {
    return skippedDecision("ALSA ELD 已激活，但未检测到已接通的 HDMI PCM 插孔");
  }

  const candidates = Array.from(
    new Set(
      activePcms.flatMap((activePcm) => {
        const matches = options.devices
          .flatMap((device) => {
            const parsed = parseDirectAlsaPcmDevice(device.id);
            // ALSA 设备描述常只包含电视型号（例如 Mi TV），未必带有 HDMI 字样。
            // 此处已有活动 ELD 和 HDMI jack 两重证据，只按精确 CARD/DEV 匹配比依赖名称分类更可靠。
            return parsed && parsed.cardId === activePcm.cardId && parsed.pcmDevice === activePcm.pcmDevice
              ? [{ id: device.id, priority: parsed.priority }]
              : [];
          })
          .sort((left, right) => left.priority - right.priority);
        return matches[0] ? [matches[0].id] : [];
      })
    )
  );

  if (candidates.length === 1) {
    return {
      candidates,
      reason: "唯一活动 HDMI/DP 音频端点",
      selected: candidates[0]
    };
  }
  if (candidates.length > 1) {
    return {
      candidates,
      reason: "检测到多个活动 HDMI/DP 音频端点，无法可靠判断电视对应接口",
      selected: ""
    };
  }
  return {
    candidates,
    reason: "活动 HDMI PCM 未匹配到直接的 ALSA 音频设备",
    selected: ""
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : "未知探测错误";
}

async function probeAudioDefaults(options: DetectHardwareDefaultsOptions): Promise<HardwareDefaultDecision> {
  if (options.fallbackSettings.mpvAudioDriver === "pipewire") {
    return skippedDecision("用户已显式选择 PipeWire，跳过 ALSA HDMI 自动选择");
  }

  const audioDeviceProbe = options.audioDeviceProbe ?? defaultAudioDeviceProbe;
  const activeEldProbe = options.activeEldProbe ?? (() => probeActiveAlsaEldEndpoints());
  const activeHdmiPcmProbe = options.activeHdmiPcmProbe ?? (() => probeActiveHdmiPcmEndpoints());
  const [audioReport, activeElds, activePcms] = await Promise.all([
    audioDeviceProbe().catch((error: unknown): AudioDeviceProbeReport => ({ devices: [], error: errorMessage(error) })),
    activeEldProbe().catch(() => []),
    activeHdmiPcmProbe().catch(() => [])
  ]);
  if (audioReport.error) {
    return skippedDecision(`音频设备探测失败：${audioReport.error}`);
  }
  return selectAutomaticAudioDevice({ activeElds, activePcms, devices: audioReport.devices });
}

export async function detectAndPersistHardwareDefaults(options: DetectHardwareDefaultsOptions): Promise<HardwareDefaultDetectionResult> {
  const readSettings = options.readSettings ?? readRuntimeDisplaySettings;
  const writeSettings = options.writeSettings ?? writeRuntimeDisplaySettings;
  const current = await readSettings(options.dataDir, options.fallbackSettings);
  const pcSpeakerSelected = isPcSpeakerAudioDevice(current.mpvAudioDevice);
  const shouldSelectAudioAutomatically = current.mpvAudioDevice === "auto" || pcSpeakerSelected;

  // 纯 API 网关：自动探测只剩 HDMI 音频设备选择（供音频诊断与测试音使用）。
  const probedAudio = shouldSelectAudioAutomatically
    ? await probeAudioDefaults({ ...options, fallbackSettings: current })
    : skippedDecision("用户已选择音频设备，不执行自动覆盖");
  const audio = pcSpeakerSelected ? { ...probedAudio, reason: `已过滤 PC-Speaker；${probedAudio.reason}` } : probedAudio;
  const audioChanged = shouldSelectAudioAutomatically && (Boolean(audio.selected) || pcSpeakerSelected);

  if (!audioChanged) {
    return {
      audio,
      audioChanged,
      changed: false,
      settings: current
    };
  }

  const settings = await writeSettings(
    options.dataDir,
    {
      ...current,
      mpvAudioDevice: audio.selected || (pcSpeakerSelected ? "auto" : current.mpvAudioDevice)
    },
    current
  );
  return {
    audio,
    audioChanged,
    changed: true,
    settings
  };
}

export function applyHardwareDefaultsToEnvironment(
  env: NodeJS.ProcessEnv,
  settings: RuntimeDisplaySettings,
  changes: Pick<HardwareDefaultDetectionResult, "audioChanged">
): void {
  if (changes.audioChanged) {
    env.BAOTVBOX_MPV_AUDIO_DEVICE = settings.mpvAudioDevice;
  }
}