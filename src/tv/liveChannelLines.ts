import type { LiveChannel, LiveChannelLine } from "../shared/media";

export interface LiveChannelSource {
  id: string;
  lines: LiveChannelLine[];
  name: string;
}

export function getLiveChannelLines(channel: LiveChannel): LiveChannelLine[] {
  if (channel.lines && channel.lines.length > 0) {
    return channel.lines;
  }
  return [
    {
      ...(channel.catchup ? { catchup: channel.catchup } : {}),
      ...(channel.click ? { click: channel.click } : {}),
      ...(channel.drm ? { drm: channel.drm } : {}),
      ...(channel.epgId ? { epgId: channel.epgId } : {}),
      ...(channel.epgName ? { epgName: channel.epgName } : {}),
      ...(channel.epgUrl ? { epgUrl: channel.epgUrl } : {}),
      ...(channel.format ? { format: channel.format } : {}),
      id: `live-line:${channel.id}`,
      ...(channel.logoUrl ? { logoUrl: channel.logoUrl } : {}),
      name: channel.name,
      ...(channel.number ? { number: channel.number } : {}),
      ...(channel.parse !== undefined ? { parse: channel.parse } : {}),
      ...(channel.timeZone ? { timeZone: channel.timeZone } : {}),
      sourceName: channel.sourceName ?? "直播源",
      ...(channel.headers ? { headers: channel.headers } : {}),
      url: channel.url
    }
  ];
}

export function liveChannelForLine(channel: LiveChannel, line: LiveChannelLine): LiveChannel {
  return {
    ...channel,
    catchup: line.catchup ?? channel.catchup,
    click: line.click ?? channel.click,
    drm: line.drm ?? channel.drm,
    epgId: line.epgId ?? channel.epgId,
    epgName: line.epgName ?? channel.epgName,
    epgUrl: line.epgUrl ?? channel.epgUrl,
    format: line.format ?? channel.format,
    headers: line.headers ?? channel.headers,
    logoUrl: line.logoUrl ?? channel.logoUrl,
    number: line.number ?? channel.number,
    parse: line.parse ?? channel.parse,
    timeZone: line.timeZone ?? channel.timeZone,
    sourceName: line.sourceName,
    url: line.url
  };
}

export function findLiveChannelLine(channel: LiveChannel, lineId?: string): LiveChannelLine {
  const lines = getLiveChannelLines(channel);
  return lines.find((line) => line.id === lineId) ?? lines[0];
}

export function liveChannelSourceId(sourceName: string): string {
  const normalizedName = sourceName.trim().toLocaleLowerCase() || "直播源";
  return `live-source:${encodeURIComponent(normalizedName)}`;
}

export function getLiveChannelSources(channel: LiveChannel): LiveChannelSource[] {
  const sources = new Map<string, LiveChannelSource>();

  for (const line of getLiveChannelLines(channel)) {
    const name = line.sourceName.trim() || "直播源";
    const id = liveChannelSourceId(name);
    const source = sources.get(id);
    if (source) {
      source.lines.push(line);
      continue;
    }
    sources.set(id, { id, lines: [line], name });
  }

  return [...sources.values()];
}

export function findLiveChannelSource(channel: LiveChannel, sourceId?: string): LiveChannelSource {
  const sources = getLiveChannelSources(channel);
  return sources.find((source) => source.id === sourceId) ?? sources[0];
}

export function orderLiveChannelLines(channel: LiveChannel, options: { preferredLineId?: string; preferredSourceId?: string } = {}): LiveChannelLine[] {
  const sources = getLiveChannelSources(channel);
  const preferredLine = getLiveChannelLines(channel).find((line) => line.id === options.preferredLineId);
  const preferredSourceId = options.preferredSourceId ?? (preferredLine ? liveChannelSourceId(preferredLine.sourceName) : undefined);
  const preferredSourceIndex = sources.findIndex((source) => source.id === preferredSourceId);
  const orderedSources =
    preferredSourceIndex > 0 ? [sources[preferredSourceIndex], ...sources.slice(0, preferredSourceIndex), ...sources.slice(preferredSourceIndex + 1)] : sources;

  return orderedSources.flatMap((source) => {
    const preferredLineIndex = source.lines.findIndex((line) => line.id === options.preferredLineId);
    if (preferredLineIndex <= 0) {
      return source.lines;
    }
    return [source.lines[preferredLineIndex], ...source.lines.slice(0, preferredLineIndex), ...source.lines.slice(preferredLineIndex + 1)];
  });
}
