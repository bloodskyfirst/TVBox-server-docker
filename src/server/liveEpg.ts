import { XMLParser } from "fast-xml-parser";
import type { LiveChannel, LiveProgram } from "../shared/media";
import { buildLiveCatchupUrl, resolveLiveResourceTemplate } from "./omnibox/tvbox2Live";

const MAX_EPG_RESPONSE_BYTES = 8 * 1024 * 1024;
const EPG_TIMEOUT_MS = 8_000;

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value && typeof value === "object" && "#text" in value) return stringValue((value as { "#text"?: unknown })["#text"]);
  return "";
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function zonedDateTimeParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    month: "numeric",
    second: "numeric",
    timeZone,
    year: "numeric"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    month: Number(values.month),
    second: Number(values.second),
    year: Number(values.year)
  };
}

function localDateParts(date: Date, timeZone?: string): { date: string; year: number; month: number; day: number } {
  if (timeZone) {
    try {
      const parts = zonedDateTimeParts(date, timeZone);
      if ([parts.year, parts.month, parts.day].every(Number.isFinite)) {
        return { date: `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`, ...parts };
      }
    } catch {
      // 无效 IANA 时区回退系统时区，保持节目单仍可加载。
    }
  }
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return { date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, year, month, day };
}

function dateFromTimeZone(parts: { year: number; month: number; day: number; hour: number; minute: number; second: number }, timeZone?: string): Date {
  if (!timeZone) return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  try {
    const utcGuess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const offsetAtGuess = (() => {
      const zoned = zonedDateTimeParts(new Date(utcGuess), timeZone);
      return Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute, zoned.second) - utcGuess;
    })();
    let resolved = utcGuess - offsetAtGuess;
    const zoned = zonedDateTimeParts(new Date(resolved), timeZone);
    const adjustedOffset = Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute, zoned.second) - resolved;
    if (adjustedOffset !== offsetAtGuess) resolved = utcGuess - adjustedOffset;
    return new Date(resolved);
  } catch {
    return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  }
}

function parseTime(value: unknown, date: Date, timeZone?: string): Date | undefined {
  const text = stringValue(value);
  if (!text) return undefined;
  const direct = new Date(text);
  if (Number.isFinite(direct.getTime()) && /[-T+Z]/i.test(text)) return direct;
  const time = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (time) {
    const { year, month, day } = localDateParts(date, timeZone);
    return dateFromTimeZone({ day, hour: Number(time[1]), minute: Number(time[2]), month, second: Number(time[3] ?? 0), year }, timeZone);
  }
  const xmlTv = text.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-])(\d{2})(\d{2}))?/);
  if (!xmlTv) return undefined;
  const utc = Date.UTC(Number(xmlTv[1]), Number(xmlTv[2]) - 1, Number(xmlTv[3]), Number(xmlTv[4]), Number(xmlTv[5]), Number(xmlTv[6] ?? 0));
  if (!xmlTv[7]) {
    return dateFromTimeZone(
      {
        day: Number(xmlTv[3]),
        hour: Number(xmlTv[4]),
        minute: Number(xmlTv[5]),
        month: Number(xmlTv[2]),
        second: Number(xmlTv[6] ?? 0),
        year: Number(xmlTv[1])
      },
      timeZone
    );
  }
  const offsetMinutes = (Number(xmlTv[8]) * 60 + Number(xmlTv[9])) * (xmlTv[7] === "+" ? 1 : -1);
  return new Date(utc - offsetMinutes * 60_000);
}

function createProgram(input: {
  channel: LiveChannel;
  date: Date;
  description?: unknown;
  end?: unknown;
  idHint: string;
  start?: unknown;
  title?: unknown;
}): LiveProgram | undefined {
  const start = parseTime(input.start, input.date, input.channel.timeZone);
  const end = parseTime(input.end, input.date, input.channel.timeZone);
  const title = stringValue(input.title);
  if (!start || !end || end <= start || !title) return undefined;
  const catchupUrl = end.getTime() <= Date.now() ? buildLiveCatchupUrl(input.channel, start, end) : undefined;
  return {
    ...(catchupUrl ? { catchupUrl } : {}),
    ...(stringValue(input.description) ? { description: stringValue(input.description) } : {}),
    endAt: end.toISOString(),
    id: `${input.idHint}:${start.getTime()}`,
    startAt: start.toISOString(),
    title
  };
}

function parseJsonPrograms(input: unknown, channel: LiveChannel, date: Date): LiveProgram[] {
  const root = recordValue(input);
  const payload = recordValue(root?.data) ?? root;
  const entries = arrayValue(payload?.epg_data ?? payload?.programmes ?? payload?.programs ?? payload?.list);
  return entries
    .map((value, index) => {
      const entry = recordValue(value);
      return createProgram({
        channel,
        date,
        description: entry?.desc ?? entry?.description ?? entry?.content,
        end: entry?.end ?? entry?.stop ?? entry?.endTime,
        idHint: `json:${index}`,
        start: entry?.start ?? entry?.begin ?? entry?.startTime,
        title: entry?.title ?? entry?.name ?? entry?.program
      });
    })
    .filter((program): program is LiveProgram => Boolean(program));
}

function parseXmlPrograms(input: string, channel: LiveChannel, date: Date): LiveProgram[] {
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, trimValues: true }).parse(input) as unknown;
  const root = recordValue(parsed);
  const programmes = arrayValue(recordValue(root?.tv)?.programme ?? root?.programme);
  const channelKeys = new Set(
    [channel.epgId, channel.epgName, channel.name].filter((value): value is string => Boolean(value)).map((value) => value.toLowerCase())
  );
  return programmes
    .map((value, index) => {
      const entry = recordValue(value);
      const entryChannel = stringValue(entry?.["@_channel"]);
      if (entryChannel && channelKeys.size > 0 && !channelKeys.has(entryChannel.toLowerCase())) return undefined;
      return createProgram({
        channel,
        date,
        description: entry?.desc,
        end: entry?.["@_stop"],
        idHint: `xml:${index}`,
        start: entry?.["@_start"],
        title: entry?.title
      });
    })
    .filter((program): program is LiveProgram => Boolean(program));
}

export function parseLiveEpgResponse(input: string, channel: LiveChannel, date = new Date()): LiveProgram[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  let programs: LiveProgram[];
  if (trimmed.startsWith("<")) {
    programs = parseXmlPrograms(trimmed, channel, date);
  } else {
    try {
      programs = parseJsonPrograms(JSON.parse(trimmed), channel, date);
    } catch {
      throw new Error("直播节目单返回格式无法识别");
    }
  }
  return programs.sort((left, right) => left.startAt.localeCompare(right.startAt));
}

export async function fetchLivePrograms(channel: LiveChannel, date = new Date(), fetchImpl: typeof fetch = fetch): Promise<LiveProgram[]> {
  if (!channel.epgUrl) return [];
  const targetUrl = resolveLiveResourceTemplate(channel.epgUrl, channel, date);
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    throw new Error("直播节目单地址无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("直播节目单仅支持 HTTP 或 HTTPS");

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("直播节目单连接超时")), EPG_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json,application/xml,text/xml,text/plain,*/*", ...(channel.headers ?? {}) },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`直播节目单返回 HTTP ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_EPG_RESPONSE_BYTES) throw new Error("直播节目单响应过大");
    return parseLiveEpgResponse(text, channel, date);
  } finally {
    clearTimeout(timeoutId);
  }
}
