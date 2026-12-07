import { validateSubscriptionUrl } from "../shared/settings";
import { normalizeRuntimeDisplaySettings } from "../shared/system";
import { DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG, type TitleSuggestionSyncConfig } from "./titleSuggestionSync";

export interface BaoTvBoxConfig {
  androidSpider: {
    serviceUrl: string;
    timeoutMs: number;
    token: string;
  };
  port: number;
  remoteHost?: string;
  dataDir: string;
  omnibox: {
    baseUrl: string;
    subscriptionId: string;
    subscriptionUrl: string;
    subscriptionUrls: string[];
    token: string;
  };
  drpy: {
    serviceUrl: string;
    socketPath: string;
    timeoutMs: number;
    token: string;
  };
  titleSuggestions?: TitleSuggestionSyncConfig;
  player: {
    ffmpegBinary: string;
    /** 历史 IPC 路径保留兼容：DisabledPlayer 状态回显仍读取该字段。 */
    ipcSocket: string;
    audioDevice: string;
    audioDriver: string;
  };
}

const DEFAULT_OMNIBOX_BASE_URL = "http://192.168.0.200:7023";
const DEFAULT_ANDROID_SPIDER_TIMEOUT_MS = 30_000;
const DEFAULT_DRPY_TIMEOUT_MS = 15_000;
const PORT_ERROR = "BAOTVBOX_PORT must be an integer between 1 and 65535.";
const OMNIBOX_URL_ERROR = "OMNIBOX_BASE_URL must be a valid http or https URL.";

/** 安装向导允许在一个字段里填多个订阅地址，支持英文逗号、分号、换行或空白分隔；单个非法地址跳过，不影响其余地址。 */
function parseSubscriptionUrls(value: string | undefined): string[] {
  const urls: string[] = [];
  for (const part of (value ?? "").split(/[,;\s]+/)) {
    try {
      const url = validateSubscriptionUrl(part);
      if (url && !urls.includes(url)) {
        urls.push(url);
      }
    } catch {
      continue;
    }
  }
  return urls;
}
const DRPY_URL_ERROR = "BAOTVBOX_DRPY_URL must be a valid http or https URL.";
const ANDROID_SPIDER_URL_ERROR = "BAOTVBOX_ANDROID_SPIDER_URL must be a valid http or https URL.";

export function redactSecret(value: string): string {
  if (value.length < 12) {
    return "[redacted]";
  }
  return `${value.slice(0, 4)}...[redacted]`;
}

function parsePort(value: string | undefined): number {
  const port = Number(value ?? "8088");

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(PORT_ERROR);
  }

  return port;
}

function normalizeOmniboxBaseUrl(value: string | undefined): string {
  const trimmedValue = value?.trim() ?? "";
  const baseUrl = (trimmedValue || DEFAULT_OMNIBOX_BASE_URL).replace(/\/+$/, "");

  try {
    const parsedUrl = new URL(baseUrl);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(OMNIBOX_URL_ERROR);
    }
  } catch {
    throw new Error(OMNIBOX_URL_ERROR);
  }

  return baseUrl;
}

function normalizeOptionalHttpUrl(value: string | undefined, errorMessage: string): string {
  const normalized = value?.trim().replace(/\/+$/, "") ?? "";
  if (!normalized) {
    return "";
  }
  try {
    const url = new URL(normalized);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(errorMessage);
    }
  } catch {
    throw new Error(errorMessage);
  }
  return normalized;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseEnabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  return /^(1|true|yes|on)$/i.test(value.trim());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BaoTvBoxConfig {
  const port = parsePort(env.BAOTVBOX_PORT);
  const subscriptionUrls = parseSubscriptionUrls(env.OMNIBOX_SUBSCRIPTION_URL);
  // 纯 API 网关：显示/遥控/解码环境变量已退役，运行时设置只保留音频诊断两项。
  const runtimeDisplaySettings = normalizeRuntimeDisplaySettings({
    mpvAudioDevice: env.BAOTVBOX_MPV_AUDIO_DEVICE,
    mpvAudioDriver: env.BAOTVBOX_MPV_AUDIO_DRIVER
  });
  const androidSpiderServiceUrl = normalizeOptionalHttpUrl(env.BAOTVBOX_ANDROID_SPIDER_URL, ANDROID_SPIDER_URL_ERROR);
  // 兼容手工 Docker 部署：未提供启用开关但显式配置 URL 时沿用旧行为；FPK 始终传入 0/1，关闭时不创建执行器。
  const androidSpiderEnabled = parseEnabled(env.BAOTVBOX_ANDROID_SPIDER_ENABLED, Boolean(androidSpiderServiceUrl));

  return {
    androidSpider: {
      serviceUrl: androidSpiderEnabled ? androidSpiderServiceUrl : "",
      timeoutMs: parsePositiveInteger(env.BAOTVBOX_ANDROID_SPIDER_TIMEOUT_MS, DEFAULT_ANDROID_SPIDER_TIMEOUT_MS),
      token: env.BAOTVBOX_ANDROID_SPIDER_TOKEN?.trim() ?? ""
    },
    port,
    remoteHost: env.BAOTVBOX_REMOTE_HOST?.trim() ?? "",
    dataDir: env.BAOTVBOX_DATA_DIR ?? "./data",
    omnibox: {
      baseUrl: normalizeOmniboxBaseUrl(env.OMNIBOX_BASE_URL),
      subscriptionId: env.OMNIBOX_SUBSCRIPTION_ID?.trim() ?? "",
      subscriptionUrl: subscriptionUrls[0] ?? "",
      subscriptionUrls,
      token: env.OMNIBOX_TOKEN?.trim() ?? ""
    },
    drpy: {
      serviceUrl: normalizeOptionalHttpUrl(env.BAOTVBOX_DRPY_URL, DRPY_URL_ERROR),
      socketPath: env.BAOTVBOX_DRPY_SOCKET?.trim() ?? "",
      timeoutMs: parsePositiveInteger(env.BAOTVBOX_DRPY_TIMEOUT_MS, DEFAULT_DRPY_TIMEOUT_MS),
      token: env.BAOTVBOX_DRPY_TOKEN?.trim() ?? ""
    },
    titleSuggestions: {
      maxRemoteWords: parsePositiveInteger(env.BAOTVBOX_IME_MAX_REMOTE_WORDS, DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG.maxRemoteWords),
      omniboxMaxCategoriesPerSource: parseNonNegativeInteger(
        env.BAOTVBOX_IME_OMNIBOX_MAX_CATEGORIES_PER_SOURCE,
        DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG.omniboxMaxCategoriesPerSource
      ),
      omniboxMaxPagesPerCategory: parseNonNegativeInteger(
        env.BAOTVBOX_IME_OMNIBOX_MAX_PAGES_PER_CATEGORY,
        DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG.omniboxMaxPagesPerCategory
      ),
      omniboxMaxSources: parseNonNegativeInteger(env.BAOTVBOX_IME_OMNIBOX_MAX_SOURCES, DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG.omniboxMaxSources)
    },
    player: {
      ffmpegBinary: env.BAOTVBOX_FFMPEG_BINARY ?? "ffmpeg",
      ipcSocket: env.BAOTVBOX_MPV_IPC ?? "/tmp/baotvbox-mpv.sock",
      audioDevice: runtimeDisplaySettings.mpvAudioDevice,
      audioDriver: runtimeDisplaySettings.mpvAudioDriver
    }
  };
}
