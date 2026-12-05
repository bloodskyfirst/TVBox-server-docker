import type { Episode, LiveChannel, MediaItem, TvBoxDrm } from "../shared/media";
import { isPlaybackIntent, type PlaybackIntent } from "../shared/playbackPolicy";
import { isSupportedLiveInputUrl } from "./liveInput";

export function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function readHeaderString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? readString(value[0]) : readString(value);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function readFiniteNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseFloat(readString(value));
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function readPlaybackIntent(value: unknown): PlaybackIntent | undefined {
  // 播放计划接口只接收意图字段，具体播放目标必须由后端偏好决策。
  return isPlaybackIntent(value) ? value : undefined;
}

export function readMediaItem(value: unknown): MediaItem | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const item = value as Partial<MediaItem>;
  if (typeof item.id !== "string" || typeof item.sourceId !== "string" || typeof item.title !== "string") {
    return undefined;
  }

  return {
    action: typeof item.action === "string" ? item.action : undefined,
    id: item.id,
    subscriptionId: typeof item.subscriptionId === "string" ? item.subscriptionId : undefined,
    sourceId: item.sourceId,
    title: item.title,
    subtitle: typeof item.subtitle === "string" ? item.subtitle : undefined,
    coverUrl: typeof item.coverUrl === "string" ? item.coverUrl : undefined,
    description: typeof item.description === "string" ? item.description : undefined,
    kind: item.kind === "folder" || item.kind === "media" ? item.kind : undefined,
    style:
      item.style && (item.style.type === "list" || item.style.type === "oval" || item.style.type === "rect") && Number.isFinite(item.style.ratio)
        ? { ratio: item.style.ratio, type: item.style.type }
        : undefined,
    tags: readStringArray(item.tags),
    year: typeof item.year === "string" ? item.year : undefined,
    rating: typeof item.rating === "number" ? item.rating : undefined
  };
}

export function readLiveChannel(value: unknown): LiveChannel | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const channel = value as Partial<LiveChannel>;
  const url = typeof channel.url === "string" ? channel.url.trim() : "";
  // 直播播放入口只接受后端明确支持的协议，避免把 javascript/file 等危险地址交给播放器或代理。
  if (typeof channel.id !== "string" || typeof channel.name !== "string" || typeof channel.group !== "string" || !isSupportedLiveInputUrl(url)) {
    return undefined;
  }

  return {
    ...(channel.catchup && typeof channel.catchup.source === "string"
      ? {
          catchup: {
            ...(typeof channel.catchup.days === "number" ? { days: channel.catchup.days } : {}),
            ...(typeof channel.catchup.regex === "string" ? { regex: channel.catchup.regex } : {}),
            ...(typeof channel.catchup.replace === "string" ? { replace: channel.catchup.replace } : {}),
            source: channel.catchup.source,
            ...(channel.catchup.type === "append" || channel.catchup.type === "default" ? { type: channel.catchup.type } : {})
          }
        }
      : {}),
    ...(typeof channel.click === "string" ? { click: channel.click } : {}),
    ...(readPlaybackDrm(channel.drm) ? { drm: readPlaybackDrm(channel.drm) } : {}),
    ...(typeof channel.epgId === "string" ? { epgId: channel.epgId } : {}),
    ...(typeof channel.epgName === "string" ? { epgName: channel.epgName } : {}),
    ...(typeof channel.epgUrl === "string" ? { epgUrl: channel.epgUrl } : {}),
    ...(typeof channel.format === "string" ? { format: channel.format } : {}),
    id: channel.id,
    name: channel.name,
    group: channel.group,
    url,
    ...(readPlaybackHeaders(channel.headers) ? { headers: readPlaybackHeaders(channel.headers) } : {}),
    ...(typeof channel.logoUrl === "string" ? { logoUrl: channel.logoUrl } : {}),
    ...(typeof channel.number === "string" ? { number: channel.number } : {}),
    ...(typeof channel.parse === "number" ? { parse: channel.parse } : {}),
    ...(typeof channel.timeZone === "string" ? { timeZone: channel.timeZone } : {}),
    sourceName: typeof channel.sourceName === "string" ? channel.sourceName : undefined
  };
}

export function readEpisode(value: unknown): Episode | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const episode = value as Partial<Episode>;
  if (typeof episode.id !== "string" || typeof episode.mediaId !== "string" || typeof episode.title !== "string") {
    return undefined;
  }

  return {
    id: episode.id,
    mediaId: episode.mediaId,
    title: episode.title,
    season: typeof episode.season === "number" ? episode.season : undefined,
    episode: typeof episode.episode === "number" ? episode.episode : undefined,
    playUrl: typeof episode.playUrl === "string" ? episode.playUrl : "",
    playFrom: typeof episode.playFrom === "string" ? episode.playFrom : undefined
  };
}

export function readPlaybackHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const headers = Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([key, headerValue]) => [key, headerValue])
  );
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function readPlaybackDrm(value: unknown): TvBoxDrm | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const drm = value as Partial<TvBoxDrm>;
  const key = readString(drm.key);
  const type = readString(drm.type).toLowerCase();
  // TVBox 同时允许远程许可证地址和内联 ClearKey JSON；播放器即使暂不支持，也必须保留元数据并明确报错，不能静默当作无 DRM 播放。
  if (!key || key.length > 16_384 || !type) return undefined;
  return {
    ...(drm.forceKey === true ? { forceKey: true } : {}),
    ...(readPlaybackHeaders(drm.headers) ? { headers: readPlaybackHeaders(drm.headers) } : {}),
    key,
    type
  };
}

export function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}
