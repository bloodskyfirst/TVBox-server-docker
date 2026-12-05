import type { LiveChannel, LiveChannelLine, LiveGroup } from "../shared/media";

interface CanonicalLiveChannel {
  group: string;
  id: string;
  name: string;
}

interface LiveChannelFilter {
  group?: string;
  keyword?: string;
  password?: string;
}

const CCTV_NAMES: Record<number, string> = {
  1: "CCTV1 综合",
  2: "CCTV2 财经",
  3: "CCTV3 综艺",
  4: "CCTV4 中文国际",
  5: "CCTV5 体育",
  6: "CCTV6 电影",
  7: "CCTV7 国防军事",
  8: "CCTV8 电视剧",
  9: "CCTV9 纪录",
  10: "CCTV10 科教",
  11: "CCTV11 戏曲",
  12: "CCTV12 社会与法",
  13: "CCTV13 新闻",
  14: "CCTV14 少儿",
  15: "CCTV15 音乐",
  16: "CCTV16 奥林匹克",
  17: "CCTV17 农业农村"
};

const CHINESE_CCTV_NUMBERS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13,
  十四: 14,
  十五: 15,
  十六: 16,
  十七: 17
};

function isEventGroup(group: string): boolean {
  return /体育|赛事|足球|篮球|赛程|日期|昨日|今天|今日|明天|\d{1,2}\s*[-/.月]\s*\d{1,2}/i.test(group);
}

function stripQualitySuffix(value: string): string {
  let current = value;
  let next = current.replace(/(?:频道|高清|超清|蓝光|HD|FHD|UHD)$/iu, "");
  while (next !== current) {
    current = next;
    next = current.replace(/(?:频道|高清|超清|蓝光|HD|FHD|UHD)$/iu, "");
  }
  return current;
}

function canonicalizeCctv(name: string): CanonicalLiveChannel | undefined {
  const compactName = stripQualitySuffix(
    name
      .toUpperCase()
      .replace(/[\s_]+/g, "")
      .replace(/－/g, "-")
  );
  const chineseMatch = compactName.match(/^央视([一二三四五六七八九十]+|\d{1,2})套/);
  const latinMatch = compactName.match(/^CCTV-?(\d{1,2})(\+|PLUS)?(.*)$/);
  const channelNumber = chineseMatch
    ? Number.parseInt(chineseMatch[1] ?? "", 10) || CHINESE_CCTV_NUMBERS[chineseMatch[1] ?? ""]
    : Number.parseInt(latinMatch?.[1] ?? "", 10);

  if (!channelNumber || !CCTV_NAMES[channelNumber]) {
    return undefined;
  }

  const suffix = latinMatch?.[3] ?? "";
  // CCTV4K、CCTV8K 是独立超高清频道，不能误并到 CCTV4、CCTV8。
  if (/^[48]K/i.test(`${channelNumber}${suffix}`)) {
    return undefined;
  }

  if (channelNumber === 5 && latinMatch?.[2]) {
    return { group: "央视", id: "live:cctv:5-plus", name: "CCTV5+ 体育赛事" };
  }

  if (channelNumber === 4 && /欧洲/.test(suffix)) {
    return { group: "央视", id: "live:cctv:4-europe", name: "CCTV4 中文国际（欧洲）" };
  }
  if (channelNumber === 4 && /美洲/.test(suffix)) {
    return { group: "央视", id: "live:cctv:4-america", name: "CCTV4 中文国际（美洲）" };
  }

  return {
    group: "央视",
    id: `live:cctv:${channelNumber}`,
    name: CCTV_NAMES[channelNumber]
  };
}

function canonicalizeSatellite(name: string): CanonicalLiveChannel | undefined {
  const canonicalName = stripQualitySuffix(name.replace(/\s+/g, "").trim());
  if (!canonicalName.endsWith("卫视")) {
    return undefined;
  }

  return {
    group: "卫视",
    id: `live:satellite:${encodeURIComponent(canonicalName)}`,
    name: canonicalName
  };
}

function canonicalizeChannel(channel: LiveChannel): CanonicalLiveChannel | undefined {
  // 密码分组必须保持独立，不能与公开分组中的同名频道聚合后绕过访问过滤。
  if (channel.groupPassword) {
    return undefined;
  }
  if (isEventGroup(channel.group)) {
    return undefined;
  }
  return canonicalizeCctv(channel.name) ?? canonicalizeSatellite(channel.name);
}

function stableLineHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function buildLine(channel: LiveChannel): LiveChannelLine {
  const sourceName = channel.sourceName?.trim() || "直播源";
  return {
    ...(channel.catchup ? { catchup: channel.catchup } : {}),
    ...(channel.click ? { click: channel.click } : {}),
    ...(channel.drm ? { drm: channel.drm } : {}),
    ...(channel.epgId ? { epgId: channel.epgId } : {}),
    ...(channel.epgName ? { epgName: channel.epgName } : {}),
    ...(channel.epgUrl ? { epgUrl: channel.epgUrl } : {}),
    ...(channel.format ? { format: channel.format } : {}),
    ...(channel.headers ? { headers: channel.headers } : {}),
    id: `live-line:${stableLineHash(`${sourceName}\n${channel.name}\n${channel.url}`)}`,
    ...(channel.logoUrl ? { logoUrl: channel.logoUrl } : {}),
    name: channel.name,
    ...(channel.number ? { number: channel.number } : {}),
    ...(channel.parse !== undefined ? { parse: channel.parse } : {}),
    ...(channel.timeZone ? { timeZone: channel.timeZone } : {}),
    sourceName,
    url: channel.url
  };
}

function appendLine(channel: LiveChannel, line: LiveChannelLine): LiveChannel {
  const lines = channel.lines ?? [];
  if (
    lines.some(
      (item) => item.sourceName === line.sourceName && item.url === line.url && JSON.stringify(item.headers ?? {}) === JSON.stringify(line.headers ?? {})
    )
  ) {
    return channel;
  }
  return { ...channel, lines: [...lines, line] };
}

export function aggregateLiveChannels(channels: LiveChannel[]): LiveChannel[] {
  const aggregatedById = new Map<string, LiveChannel>();
  const result: LiveChannel[] = [];

  for (const channel of channels) {
    const canonical = canonicalizeChannel(channel);
    const line = buildLine(channel);
    if (!canonical) {
      result.push({ ...channel, lines: [line] });
      continue;
    }

    const existing = aggregatedById.get(canonical.id);
    if (existing) {
      const next = appendLine(existing, line);
      aggregatedById.set(canonical.id, next);
      const resultIndex = result.findIndex((item) => item.id === canonical.id);
      if (resultIndex >= 0) {
        result[resultIndex] = next;
      }
      continue;
    }

    const aggregated: LiveChannel = {
      group: canonical.group,
      id: canonical.id,
      lines: [line],
      name: canonical.name,
      sourceName: line.sourceName,
      url: line.url
    };
    aggregatedById.set(canonical.id, aggregated);
    result.push(aggregated);
  }

  return result;
}

export function filterAggregatedLiveChannels(channels: LiveChannel[], filter: LiveChannelFilter): LiveChannel[] {
  const group = filter.group?.trim();
  const keyword = filter.keyword?.trim().toLocaleLowerCase("zh-Hans-CN");
  return channels.filter((channel) => {
    if (channel.groupPassword && channel.groupPassword !== filter.password) {
      return false;
    }
    if (group && channel.group !== group) {
      return false;
    }
    if (!keyword) {
      return true;
    }
    return [channel.name, channel.group, ...(channel.lines ?? []).flatMap((line) => [line.name, line.sourceName])].some((value) =>
      value.toLocaleLowerCase("zh-Hans-CN").includes(keyword)
    );
  });
}

export function listAggregatedLiveGroups(channels: LiveChannel[], password?: string): LiveGroup[] {
  const groupCounts = new Map<string, number>();
  let lockedChannelCount = 0;
  for (const channel of channels) {
    if (channel.groupPassword && channel.groupPassword !== password) {
      lockedChannelCount += 1;
      continue;
    }
    groupCounts.set(channel.group, (groupCounts.get(channel.group) ?? 0) + 1);
  }
  const groups: LiveGroup[] = [...groupCounts.entries()].map(([name, channelCount]) => ({ id: name, name, channelCount }));
  if (lockedChannelCount > 0) groups.push({ channelCount: lockedChannelCount, id: "__locked__", locked: true, name: "隐藏分组" });
  return groups;
}
