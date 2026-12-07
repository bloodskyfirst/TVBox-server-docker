import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS, normalizeRuntimeDisplaySettings, type RuntimeDisplaySettings } from "../shared/system";

export { DEFAULT_RUNTIME_DISPLAY_SETTINGS } from "../shared/system";

const RUNTIME_SETTINGS_FILE = "runtime-settings.env";

// 纯 API 网关：显示与遥控设置已退役，运行时文件只保留音频诊断相关键；
// 旧文件里残留的其它键在解析时会被自然忽略。
const runtimeSettingKeys: Record<string, keyof RuntimeDisplaySettings> = {
  BAOTVBOX_MPV_AUDIO_DEVICE: "mpvAudioDevice",
  BAOTVBOX_MPV_AUDIO_DRIVER: "mpvAudioDriver"
};

export function runtimeDisplaySettingsPath(dataDir: string): string {
  return join(dataDir, RUNTIME_SETTINGS_FILE);
}

function parseRuntimeSettingsEnv(text: string): Partial<RuntimeDisplaySettings> {
  const settings: Partial<RuntimeDisplaySettings> = {};
  for (const line of text.split(/\n+/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmedLine.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = trimmedLine.slice(0, separatorIndex).trim();
    const settingKey = runtimeSettingKeys[key];
    if (!settingKey) {
      continue;
    }

    const value = trimmedLine.slice(separatorIndex + 1).trim();
    switch (settingKey) {
      case "mpvAudioDevice":
        settings.mpvAudioDevice = value;
        break;
      case "mpvAudioDriver":
        settings.mpvAudioDriver = value;
        break;
    }
  }

  return settings;
}

function stringifyRuntimeSettingsEnv(settings: RuntimeDisplaySettings): string {
  // 这里故意只写简单 KEY=value，不写 shell 引号，入口脚本按文本解析，避免 source 用户可写文件。
  return [
    "BAOTVBOX_MPV_AUDIO_DEVICE=" + settings.mpvAudioDevice,
    "BAOTVBOX_MPV_AUDIO_DRIVER=" + settings.mpvAudioDriver,
    ""
  ].join("\n");
}

export async function readRuntimeDisplaySettings(
  dataDir: string,
  fallback: RuntimeDisplaySettings = DEFAULT_RUNTIME_DISPLAY_SETTINGS
): Promise<RuntimeDisplaySettings> {
  try {
    const text = await readFile(runtimeDisplaySettingsPath(dataDir), "utf8");
    return normalizeRuntimeDisplaySettings(parseRuntimeSettingsEnv(text), fallback);
  } catch {
    return fallback;
  }
}

export async function writeRuntimeDisplaySettings(
  dataDir: string,
  input: Partial<RuntimeDisplaySettings>,
  fallback: RuntimeDisplaySettings = DEFAULT_RUNTIME_DISPLAY_SETTINGS
): Promise<RuntimeDisplaySettings> {
  const settings = normalizeRuntimeDisplaySettings(input, fallback);
  await mkdir(dataDir, { recursive: true });
  await writeFile(runtimeDisplaySettingsPath(dataDir), stringifyRuntimeSettingsEnv(settings), "utf8");
  return settings;
}
