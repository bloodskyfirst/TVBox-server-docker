export type HardwareProfile = "web-only";

export type AudioOutputDeviceKind = "analog" | "auto" | "hdmi" | "other";

export interface AudioOutputDeviceInfo {
  description: string;
  id: string;
  kind: AudioOutputDeviceKind;
}

export interface RuntimeDisplaySettings {
  mpvAudioDevice: string;
  mpvAudioDriver: string;
}

export interface SystemDisplayReport {
  audioDeviceProbeError: string;
  audioDevices: AudioOutputDeviceInfo[];
  audioDriverOptions: string[];
  runtimeFile: string;
  settings: RuntimeDisplaySettings;
}

export const AUDIO_DRIVER_OPTIONS = ["auto", "alsa", "pipewire"];

export const DEFAULT_RUNTIME_DISPLAY_SETTINGS: RuntimeDisplaySettings = {
  mpvAudioDevice: "auto",
  mpvAudioDriver: "alsa"
};

function normalizeSafeToken(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isPcSpeakerAudioDevice(id: unknown, description: unknown = ""): boolean {
  const deviceId = normalizeSafeToken(id);
  const deviceDescription = normalizeSafeToken(description);

  // ALSA 的 pcsp 卡来自内核 PC-Speaker 蜂鸣器驱动，不是可承载电视声音的 HDMI/DP 端点。
  // 只匹配稳定的 CARD=pcsp 标识或明确的 PC-Speaker 描述，不能按 speaker 泛化，避免误伤 USB/模拟音箱。
  return /\bCARD=pcsp(?:,|$)/i.test(deviceId) || (/\bPC[- ]Speaker\b/i.test(deviceDescription) && /(?:^|[\s,(])pcsp(?:[\s,/)]|$)/i.test(deviceDescription));
}

export function normalizeAudioDriver(value: unknown, fallback = DEFAULT_RUNTIME_DISPLAY_SETTINGS.mpvAudioDriver): string {
  const driver = normalizeSafeToken(value);
  return AUDIO_DRIVER_OPTIONS.includes(driver) ? driver : fallback;
}

export function normalizeAudioDevice(value: unknown, fallback = DEFAULT_RUNTIME_DISPLAY_SETTINGS.mpvAudioDevice): string {
  const device = normalizeSafeToken(value);
  if (device === "auto") {
    return device;
  }

  // 设备名会写入运行时配置并参与音频测试命令拼接；拒绝空白和 shell 元字符，避免用户配置拆成额外参数。
  return /^[A-Za-z0-9_./:=,+@-]+$/.test(device) ? device : fallback;
}

export function normalizeRuntimeDisplaySettings(
  value: Partial<RuntimeDisplaySettings>,
  fallback: RuntimeDisplaySettings = DEFAULT_RUNTIME_DISPLAY_SETTINGS
): RuntimeDisplaySettings {
  return {
    mpvAudioDevice: normalizeAudioDevice(value.mpvAudioDevice, fallback.mpvAudioDevice),
    mpvAudioDriver: normalizeAudioDriver(value.mpvAudioDriver, fallback.mpvAudioDriver)
  };
}