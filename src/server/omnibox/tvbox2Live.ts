import type { LiveChannel, LiveGroup, TvBoxCatchup, TvBoxDrm } from "../../shared/media";
import { isSupportedLiveInputUrl } from "../liveInput";

interface LiveChannelFilterInput {
  group?: string;
  keyword?: string;
}

export interface TvBox2LiveSource {
  api?: unknown;
  catchup?: unknown;
  "catchup-regex"?: unknown;
  "catchup-replace"?: unknown;
  "catchup-source"?: unknown;
  click?: unknown;
  epg?: unknown;
  ext?: unknown;
  groups?: unknown;
  header?: unknown;
  jar?: unknown;
  logo?: unknown;
  name?: unknown;
  origin?: unknown;
  pass?: unknown;
  referer?: unknown;
  type?: unknown;
  timeZone?: unknown;
  ua?: unknown;
  url?: unknown;
}

export interface LiveParseDefaults {
  catchup?: TvBoxCatchup;
  click?: string;
  epgUrl?: string;
  headers?: Record<string, string>;
  logoUrl?: string;
  parseGroupPasswordSuffix?: boolean;
  timeZone?: string;
}

interface PendingM3uChannel {
  catchup?: TvBoxCatchup;
  click?: string;
  drm?: TvBoxDrm;
  epgId?: string;
  epgName?: string;
  group: string;
  groupPassword?: string;
  headers: Record<string, string>;
  format?: string;
  forceKey?: boolean;
  logoUrl?: string;
  name: string;
  number?: string;
  parse?: number;
  timeZone?: string;
}

interface TextLiveSettings {
  click?: string;
  drm?: TvBoxDrm;
  forceKey?: boolean;
  format?: string;
  headers: Record<string, string>;
  parse?: number;
}

function padDatePart(value: number): string {
  return String(value).padStart(2, "0");
}

function datePartsInTimeZone(date: Date, timeZone?: string): { day: number; month: number; year: number } {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "numeric", timeZone, year: "numeric" }).formatToParts(date);
      const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      const year = Number(values.year);
      const month = Number(values.month);
      const day = Number(values.day);
      if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) return { day, month, year };
    } catch {
      // 第三方配置可能声明无效时区；回退系统时区，不能让整个直播源加载失败。
    }
  }
  return { day: date.getDate(), month: date.getMonth() + 1, year: date.getFullYear() };
}

function formatDatePattern(date: Date, pattern: string): string {
  return pattern
    .replace(/yyyy/g, String(date.getFullYear()))
    .replace(/MM/g, padDatePart(date.getMonth() + 1))
    .replace(/dd/g, padDatePart(date.getDate()))
    .replace(/HH/g, padDatePart(date.getHours()))
    .replace(/mm/g, padDatePart(date.getMinutes()))
    .replace(/ss/g, padDatePart(date.getSeconds()));
}

function formatCompactCatchupDate(date: Date, pattern: string): string {
  const values: Record<string, string> = {
    Y: String(date.getFullYear()),
    m: padDatePart(date.getMonth() + 1),
    d: padDatePart(date.getDate()),
    H: padDatePart(date.getHours()),
    M: padDatePart(date.getMinutes()),
    S: padDatePart(date.getSeconds())
  };
  return [...pattern].map((token) => values[token] ?? token).join("");
}

/** 展开 TVBox 直播配置常见的 {name}/{date} 模板；替换值必须编码，避免频道名破坏查询参数。 */
export function resolveLiveResourceTemplate(
  template: string,
  channel: Pick<LiveChannel, "epgId" | "epgName" | "name" | "timeZone"> & { epg?: string; logo?: string },
  date = new Date()
): string {
  const name = channel.epgName || channel.epgId || channel.name;
  const dateParts = datePartsInTimeZone(date, channel.timeZone);
  return template
    .replaceAll("{name}", encodeURIComponent(name))
    .replaceAll("{id}", encodeURIComponent(channel.epgId || name))
    .replaceAll("{epg}", encodeURIComponent(channel.epg || ""))
    .replaceAll("{logo}", encodeURIComponent(channel.logo || ""))
    .replaceAll("{date}", `${dateParts.year}-${padDatePart(dateParts.month)}-${padDatePart(dateParts.day)}`);
}

/**
 * 按 IPTV catchup 约定生成指定节目时段的回看地址。
 * 同时兼容 Unix 时间戳、Kodi 日期字段和国内源常见的 ${(b)yyyyMMddHHmmss} 写法。
 */
export function buildLiveCatchupUrl(channel: LiveChannel, start: Date, end: Date, now = new Date()): string | undefined {
  const catchup = channel.catchup;
  if (!catchup?.source || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return undefined;
  const startSeconds = Math.floor(start.getTime() / 1000);
  const endSeconds = Math.floor(end.getTime() / 1000);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const duration = Math.max(1, endSeconds - startSeconds);
  let source = catchup.source
    .replace(/\$\{\(b\)([^}]+)\}/g, (_match, pattern: string) => formatDatePattern(start, pattern))
    .replace(/\$\{\(e\)([^}]+)\}/g, (_match, pattern: string) => formatDatePattern(end, pattern))
    .replace(/\{utc:([^}]+)\}/g, (_match, pattern: string) => formatCompactCatchupDate(start, pattern))
    .replace(/\$\{start:([^}]+)\}/g, (_match, pattern: string) => formatCompactCatchupDate(start, pattern))
    .replace(/\{duration:(\d+)\}/g, (_match, divider: string) => String(Math.floor(duration / Math.max(1, Number.parseInt(divider, 10)))))
    .replaceAll("${start}", String(startSeconds))
    .replaceAll("{utc}", String(startSeconds))
    .replaceAll("${end}", String(endSeconds))
    .replaceAll("{utcend}", String(endSeconds))
    .replaceAll("${now}", String(nowSeconds))
    .replaceAll("${timestamp}", String(nowSeconds))
    .replaceAll("{lutc}", String(nowSeconds))
    .replaceAll("${duration}", String(duration))
    .replaceAll("{duration}", String(duration))
    .replaceAll("{offset}", String(Math.max(0, nowSeconds - startSeconds)));
  const dateTokens: Record<string, string> = {
    Y: String(start.getFullYear()),
    m: padDatePart(start.getMonth() + 1),
    d: padDatePart(start.getDate()),
    H: padDatePart(start.getHours()),
    M: padDatePart(start.getMinutes()),
    S: padDatePart(start.getSeconds())
  };
  for (const [token, value] of Object.entries(dateTokens)) source = source.replaceAll(`{${token}}`, value);

  let baseUrl = channel.url;
  if (catchup.regex) {
    try {
      baseUrl = baseUrl.replace(new RegExp(catchup.regex), catchup.replace ?? "");
    } catch {
      // 第三方源正则无效时保留原直播地址，不能让整个直播列表解析失败。
    }
  }
  if (catchup.type === "append") return `${baseUrl}${source}`;
  try {
    return new URL(source, baseUrl).toString();
  } catch {
    return isSupportedLiveInputUrl(source) ? source : undefined;
  }
}

export function isTvBox2LiveSource(source: unknown): source is TvBox2LiveSource {
  return Boolean(source) && typeof source === "object";
}

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function finiteInteger(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseInt(stringValue(value), 10);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1 || stringValue(value).toLowerCase() === "true" || stringValue(value) === "1";
}

function normalizeLiveFormat(value: unknown): string | undefined {
  const format = stringValue(value).toLowerCase();
  if (!format) return undefined;
  if (format === "mpd" || format === "dash" || format === "application/dash+xml") return "application/dash+xml";
  if (format === "hls" || format === "m3u8" || format === "application/vnd.apple.mpegurl" || format === "application/x-mpegurl") {
    return "application/vnd.apple.mpegurl";
  }
  if (format === "flv" || format === "video/x-flv") return "video/x-flv";
  if (format === "mp4" || format === "video/mp4") return "video/mp4";
  return stringValue(value);
}

function parseCatchupValue(value: unknown, container?: Record<string, unknown>): TvBoxCatchup | undefined {
  const record = recordValue(value);
  const source = stringValue(record?.source ?? container?.["catchup-source"]);
  if (!source) return undefined;
  const days = finiteInteger(record?.days ?? container?.["catchup-days"]);
  const type = stringValue(record?.type ?? (record ? undefined : value)).toLowerCase();
  const regex = stringValue(record?.regex ?? container?.["catchup-regex"]);
  const replace = stringValue(record?.replace ?? container?.["catchup-replace"]);
  return {
    ...(days !== undefined && days > 0 ? { days } : {}),
    ...(regex ? { regex } : {}),
    ...(replace ? { replace } : {}),
    source,
    ...(type === "append" || type === "default" ? { type } : {})
  };
}

function parseDrmValue(value: unknown): TvBoxDrm | undefined {
  const record = recordValue(value);
  const key = stringValue(record?.key);
  const type = stringValue(record?.type);
  if (!key || !type) return undefined;
  const headers = parseLiveHeaders(record?.header ?? record?.headers);
  return {
    ...(booleanValue(record?.forceKey) ? { forceKey: true } : {}),
    ...(headers ? { headers } : {}),
    key,
    type
  };
}

function parseGroupIdentity(value: unknown, explicitPassword: unknown, parseSuffix = true): { name: string; password?: string } {
  const rawName = stringValue(value) || "其他";
  const explicit = stringValue(explicitPassword);
  if (explicit) return { name: rawName, password: explicit };
  const separator = rawName.indexOf("_");
  if (separator <= 0 || separator === rawName.length - 1) return { name: rawName };
  const name = rawName.slice(0, separator);
  const password = rawName.slice(separator + 1);
  return parseSuffix ? { name, password } : { name };
}

export function parseLiveHeaders(value: unknown): Record<string, string> | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return undefined;
    try {
      return parseLiveHeaders(JSON.parse(text));
    } catch {
      return undefined;
    }
  }
  const record = recordValue(value);
  if (!record) return undefined;
  const headers = Object.fromEntries(
    Object.entries(record)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([key, headerValue]) => [key.trim(), headerValue.trim()])
      .filter(([key, headerValue]) => Boolean(key && headerValue))
  );
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function liveParseDefaultsFromSource(source: TvBox2LiveSource): LiveParseDefaults {
  const headers: Record<string, string> = { ...(parseLiveHeaders(source.header) ?? {}) };
  const ua = stringValue(source.ua);
  const referer = stringValue(source.referer);
  const origin = stringValue(source.origin);
  if (ua) headers["User-Agent"] = ua;
  if (referer) headers.Referer = referer;
  if (origin) headers.Origin = origin;
  const catchup = parseCatchupValue(source.catchup, source as Record<string, unknown>);
  return {
    ...(catchup ? { catchup } : {}),
    ...(stringValue(source.click) ? { click: stringValue(source.click) } : {}),
    ...(stringValue(source.epg) ? { epgUrl: stringValue(source.epg) } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(stringValue(source.logo) ? { logoUrl: stringValue(source.logo) } : {}),
    parseGroupPasswordSuffix: !booleanValue(source.pass),
    ...(stringValue(source.timeZone) ? { timeZone: stringValue(source.timeZone) } : {})
  };
}

function splitUrlHeaders(value: string): { headers?: Record<string, string>; url: string } {
  const separator = value.indexOf("|");
  const rawUrl = (separator >= 0 ? value.slice(0, separator) : value).trim();
  if (separator < 0) return { url: rawUrl };
  const headers: Record<string, string> = {};
  const params = new URLSearchParams(value.slice(separator + 1));
  for (const [key, headerValue] of params) {
    const normalized = key.toLowerCase();
    if (normalized === "user-agent" || normalized === "ua") headers["User-Agent"] = headerValue;
    else if (normalized === "referer" || normalized === "referrer") headers.Referer = headerValue;
    else if (normalized === "origin") headers.Origin = headerValue;
    else if (normalized === "cookie") headers.Cookie = headerValue;
    else if (normalized === "authorization") headers.Authorization = headerValue;
    else if (key.trim()) headers[key.trim()] = headerValue;
  }
  return { ...(Object.keys(headers).length > 0 ? { headers } : {}), url: rawUrl };
}

function parseKodiHeaderParams(value: string, currentDrm?: TvBoxDrm): { drm?: TvBoxDrm; headers?: Record<string, string> } {
  const headers: Record<string, string> = {};
  let drm = currentDrm;
  for (const [key, headerValue] of new URLSearchParams(value.replaceAll("|", "&"))) {
    const name = key.trim();
    const normalized = name.toLowerCase();
    const normalizedValue = headerValue.trim();
    if (!name || !normalizedValue) continue;
    if (normalized === "drmscheme") {
      drm = { ...(drm ?? { key: "" }), type: normalizedValue };
    } else if (normalized === "drmlicense") {
      const license = splitUrlHeaders(normalizedValue);
      drm = {
        ...(drm ?? { type: "widevine" }),
        ...(Object.keys({ ...(drm?.headers ?? {}), ...(license.headers ?? {}) }).length > 0
          ? { headers: { ...(drm?.headers ?? {}), ...(license.headers ?? {}) } }
          : {}),
        key: license.url
      };
    } else {
      headers[name] = normalizedValue;
    }
  }
  return {
    ...(drm ? { drm } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {})
  };
}

function splitNameAndUrl(line: string): { headers?: Record<string, string>; name: string; url: string } | undefined {
  const separatorIndex = line.indexOf(",");
  if (separatorIndex <= 0 || separatorIndex === line.length - 1) return undefined;
  const name = line.slice(0, separatorIndex).trim();
  const parsed = splitUrlHeaders(line.slice(separatorIndex + 1).trim());
  return name && isSupportedLiveInputUrl(parsed.url) ? { ...parsed, name } : undefined;
}

function buildLiveChannelId(prefix: "inline" | "m3u" | "text", group: string, name: string, index: number): string {
  return `${prefix}:${group}:${name}:${index}`;
}

function parseM3uAttribute(line: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = line.match(new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`, "i"));
  if (quoted?.[1] !== undefined) return quoted[1].trim();
  return line.match(new RegExp(`(?:^|\\s)${escaped}=([^\\s,]+)`, "i"))?.[1]?.trim() ?? "";
}

function parseM3uName(line: string): string {
  const commaIndex = line.lastIndexOf(",");
  return commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : "";
}

function parseCatchup(line: string, fallback?: TvBoxCatchup): TvBoxCatchup | undefined {
  const mode = parseM3uAttribute(line, "catchup").toLowerCase();
  const timeshift = Number.parseInt(parseM3uAttribute(line, "timeshift"), 10);
  const source = parseM3uAttribute(line, "catchup-source") || (mode === "shift" || Number.isFinite(timeshift) ? "?utc={utc}&lutc={lutc}" : fallback?.source);
  if (!source) return fallback;
  const days = Number.parseInt(parseM3uAttribute(line, "catchup-days"), 10);
  const regex = parseM3uAttribute(line, "catchup-regex");
  const replace = parseM3uAttribute(line, "catchup-replace");
  const typeValue = parseM3uAttribute(line, "catchup").toLowerCase();
  return {
    ...(Number.isFinite(days) && days > 0
      ? { days }
      : Number.isFinite(timeshift) && timeshift > 0
        ? { days: timeshift }
        : fallback?.days
          ? { days: fallback.days }
          : {}),
    ...(regex ? { regex } : {}),
    ...(replace ? { replace } : {}),
    source,
    ...(typeValue === "append" || typeValue === "shift" || Number.isFinite(timeshift)
      ? { type: "append" as const }
      : { type: fallback?.type ?? ("default" as const) })
  };
}

function mergeHeaders(...values: Array<Record<string, string> | undefined>): Record<string, string> | undefined {
  const merged = Object.assign({}, ...values.filter(Boolean));
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function applyTextLiveSetting(line: string, settings: TextLiveSettings): boolean {
  const plainSetting = line.match(/^(ua|user-agent|parse|click|header|format|origin|referer|forceKey)=(.*)$/i);
  if (plainSetting) {
    const key = plainSetting[1].toLowerCase();
    const value = plainSetting[2].trim().replace(/^"|"$/g, "");
    if ((key === "ua" || key === "user-agent") && value) settings.headers["User-Agent"] = value;
    if (key === "parse") settings.parse = finiteInteger(value);
    if (key === "click" && value) settings.click = value;
    if (key === "format") settings.format = normalizeLiveFormat(value);
    if (key === "origin" && value) settings.headers.Origin = value;
    if (key === "referer" && value) settings.headers.Referer = value;
    if (key.toLowerCase() === "forcekey") settings.forceKey = booleanValue(value);
    if (key === "header") settings.headers = { ...settings.headers, ...(parseLiveHeaders(value) ?? {}) };
    return true;
  }
  if (line.startsWith("#EXTHTTP:")) {
    settings.headers = { ...settings.headers, ...(parseLiveHeaders(line.slice("#EXTHTTP:".length)) ?? {}) };
    return true;
  }
  if (line.startsWith("#EXTVLCOPT:")) {
    const [rawKey, ...parts] = line.slice("#EXTVLCOPT:".length).split("=");
    const value = parts.join("=").trim();
    const key = rawKey.trim().toLowerCase();
    if (key === "http-user-agent" && value) settings.headers["User-Agent"] = value;
    if ((key === "http-referrer" || key === "http-referer") && value) settings.headers.Referer = value;
    if (key === "http-origin" && value) settings.headers.Origin = value;
    return true;
  }
  if (!line.startsWith("#KODIPROP:")) return false;
  const property = line.slice("#KODIPROP:".length);
  const separator = property.indexOf("=");
  const key = property.slice(0, separator).trim().toLowerCase();
  const value = separator >= 0 ? property.slice(separator + 1).trim() : "";
  if (key.endsWith("license_type") && value) settings.drm = { key: settings.drm?.key ?? "", type: value };
  if (key.endsWith("license_key") && value) {
    const license = splitUrlHeaders(value);
    settings.drm = { ...(license.headers ? { headers: license.headers } : {}), key: license.url, type: settings.drm?.type ?? "widevine" };
  }
  if (key.endsWith("drm_legacy") && value.includes("|")) {
    const separator = value.indexOf("|");
    const type = value.slice(0, separator);
    const licenseValue = value.slice(separator + 1);
    const license = splitUrlHeaders(licenseValue);
    settings.drm = { ...(license.headers ? { headers: license.headers } : {}), key: license.url, type: type.trim() };
  }
  if (key.endsWith("manifest_type")) settings.format = normalizeLiveFormat(value);
  if (key.endsWith("stream_headers") || key.endsWith("common_headers")) {
    const parsed = parseKodiHeaderParams(value, settings.drm);
    settings.headers = { ...settings.headers, ...(parsed.headers ?? {}) };
    settings.drm = parsed.drm;
  }
  return true;
}

export function parseLiveChannelsFromM3u(input: string, defaults: LiveParseDefaults = {}): LiveChannel[] {
  const channels: LiveChannel[] = [];
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rootLine = lines.find((line) => line.startsWith("#EXTM3U"));
  const rootEpgUrl = rootLine ? parseM3uAttribute(rootLine, "x-tvg-url") || parseM3uAttribute(rootLine, "url-tvg") : "";
  const rootCatchup = rootLine ? parseCatchup(rootLine) : undefined;
  let pending: PendingM3uChannel | undefined;

  for (const line of lines) {
    if (line.startsWith("#EXTINF")) {
      const group = parseGroupIdentity(parseM3uAttribute(line, "group-title") || "其他", undefined, defaults.parseGroupPasswordSuffix !== false);
      pending = {
        catchup: parseCatchup(line, rootCatchup ?? defaults.catchup),
        click: defaults.click,
        epgId: parseM3uAttribute(line, "tvg-id") || undefined,
        epgName: parseM3uAttribute(line, "tvg-name") || undefined,
        group: group.name,
        ...(group.password ? { groupPassword: group.password } : {}),
        headers: { ...(defaults.headers ?? {}) },
        logoUrl: parseM3uAttribute(line, "tvg-logo") || defaults.logoUrl,
        name: parseM3uName(line),
        number: parseM3uAttribute(line, "tvg-chno") || parseM3uAttribute(line, "channel-number") || undefined,
        timeZone: defaults.timeZone
      };
      continue;
    }
    if (pending && line.startsWith("#EXTGRP:")) {
      const group = parseGroupIdentity(line.slice("#EXTGRP:".length), undefined, defaults.parseGroupPasswordSuffix !== false);
      pending.group = group.name;
      pending.groupPassword = group.password;
      continue;
    }
    if (pending && /^(?:ua|parse|click|header|format|origin|referer|forceKey)=/i.test(line)) {
      const separator = line.indexOf("=");
      const key = line.slice(0, separator).trim().toLowerCase();
      const settingValue = line
        .slice(separator + 1)
        .trim()
        .replace(/^"|"$/g, "");
      if (key === "ua" && settingValue) pending.headers["User-Agent"] = settingValue;
      if (key === "parse") pending.parse = finiteInteger(settingValue);
      if (key === "click" && settingValue) pending.click = settingValue;
      if (key === "format") pending.format = normalizeLiveFormat(settingValue);
      if (key === "origin" && settingValue) pending.headers.Origin = settingValue;
      if (key === "referer" && settingValue) pending.headers.Referer = settingValue;
      if (key === "forcekey") pending.forceKey = booleanValue(settingValue);
      if (key === "header") pending.headers = { ...pending.headers, ...(parseLiveHeaders(settingValue) ?? {}) };
      continue;
    }
    if (pending && line.startsWith("#EXTVLCOPT:")) {
      const option = line.slice("#EXTVLCOPT:".length);
      const separator = option.indexOf("=");
      const key = option.slice(0, separator).trim().toLowerCase();
      const optionValue = separator >= 0 ? option.slice(separator + 1).trim() : "";
      if (key === "http-user-agent" && optionValue) pending.headers["User-Agent"] = optionValue;
      if ((key === "http-referrer" || key === "http-referer") && optionValue) pending.headers.Referer = optionValue;
      if (key === "http-origin" && optionValue) pending.headers.Origin = optionValue;
      if (key === "http-cookie" && optionValue) pending.headers.Cookie = optionValue;
      if (key === "http-authorization" && optionValue) pending.headers.Authorization = optionValue;
      continue;
    }
    if (pending && line.startsWith("#EXTHTTP:")) {
      const headers = parseLiveHeaders(line.slice("#EXTHTTP:".length));
      if (headers) pending.headers = { ...pending.headers, ...headers };
      continue;
    }
    if (pending && line.startsWith("#KODIPROP:")) {
      const property = line.slice("#KODIPROP:".length);
      const separator = property.indexOf("=");
      const key = property.slice(0, separator).trim().toLowerCase();
      const propertyValue = separator >= 0 ? property.slice(separator + 1).trim() : "";
      if (key.endsWith("license_type") && propertyValue) {
        pending.drm = { key: pending.drm?.key ?? "", type: propertyValue };
      }
      if (key.endsWith("license_key") && propertyValue) {
        const license = splitUrlHeaders(propertyValue);
        pending.drm = {
          ...(license.headers ? { headers: license.headers } : {}),
          key: license.url,
          type: pending.drm?.type ?? "widevine"
        };
      }
      if (key.endsWith("drm_legacy") && propertyValue.includes("|")) {
        const separator = propertyValue.indexOf("|");
        const type = propertyValue.slice(0, separator);
        const licenseValue = propertyValue.slice(separator + 1);
        const license = splitUrlHeaders(licenseValue);
        pending.drm = {
          ...(license.headers ? { headers: license.headers } : {}),
          key: license.url,
          type: type.trim()
        };
      }
      if (key.endsWith("manifest_type") && propertyValue) pending.format = normalizeLiveFormat(propertyValue);
      if ((key.endsWith("stream_headers") || key.endsWith("common_headers")) && propertyValue) {
        const parsed = parseKodiHeaderParams(propertyValue, pending.drm);
        pending.headers = { ...pending.headers, ...(parsed.headers ?? {}) };
        pending.drm = parsed.drm;
      }
      continue;
    }
    if (line.startsWith("#")) continue;

    const parsed = splitUrlHeaders(line);
    if (!pending?.name || !isSupportedLiveInputUrl(parsed.url)) {
      pending = undefined;
      continue;
    }
    const headers = mergeHeaders(pending.headers, parsed.headers);
    const drm = pending.drm?.key && pending.drm.type ? { ...pending.drm, ...(pending.forceKey ? { forceKey: true } : {}) } : undefined;
    channels.push({
      ...(pending.catchup ? { catchup: pending.catchup } : {}),
      ...(pending.click ? { click: pending.click } : {}),
      ...(drm ? { drm } : {}),
      ...(pending.epgId ? { epgId: pending.epgId } : {}),
      ...(pending.epgName ? { epgName: pending.epgName } : {}),
      ...(rootEpgUrl || defaults.epgUrl ? { epgUrl: rootEpgUrl || defaults.epgUrl } : {}),
      ...(pending.format ? { format: pending.format } : {}),
      group: pending.group,
      ...(pending.groupPassword ? { groupPassword: pending.groupPassword } : {}),
      ...(headers ? { headers } : {}),
      id: buildLiveChannelId("m3u", pending.group, pending.name, channels.length),
      ...(pending.logoUrl
        ? { logoUrl: resolveLiveResourceTemplate(pending.logoUrl, { epgId: pending.epgId, epgName: pending.epgName, name: pending.name }) }
        : {}),
      name: pending.name,
      ...(pending.number ? { number: pending.number } : {}),
      ...(pending.parse !== undefined ? { parse: pending.parse } : {}),
      ...(pending.timeZone ? { timeZone: pending.timeZone } : {}),
      url: parsed.url
    });
    pending = undefined;
  }
  return channels;
}

export function parseLiveChannelsFromText(input: string, defaults: LiveParseDefaults = {}): LiveChannel[] {
  const channels: LiveChannel[] = [];
  let currentGroup = "其他";
  let currentGroupPassword: string | undefined;
  let settings: TextLiveSettings = { headers: {} };
  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (applyTextLiveSetting(line, settings)) continue;
    const groupMarker = line.match(/^(.+?),#genre#$/i);
    if (groupMarker?.[1]) {
      const group = parseGroupIdentity(groupMarker[1], undefined, defaults.parseGroupPasswordSuffix !== false);
      currentGroup = group.name;
      currentGroupPassword = group.password;
      settings = { headers: {} };
      continue;
    }
    if (line.startsWith("#")) continue;
    const entry = splitNameAndUrl(line);
    if (!entry) continue;
    const headers = mergeHeaders(defaults.headers, settings.headers, entry.headers);
    const drm = settings.drm?.key && settings.drm.type ? { ...settings.drm, ...(settings.forceKey ? { forceKey: true } : {}) } : undefined;
    channels.push({
      ...(defaults.catchup ? { catchup: defaults.catchup } : {}),
      ...(settings.click || defaults.click ? { click: settings.click || defaults.click } : {}),
      ...(drm ? { drm } : {}),
      ...(defaults.epgUrl ? { epgUrl: defaults.epgUrl } : {}),
      ...(settings.format ? { format: settings.format } : {}),
      group: currentGroup,
      ...(currentGroupPassword ? { groupPassword: currentGroupPassword } : {}),
      ...(headers ? { headers } : {}),
      id: buildLiveChannelId("text", currentGroup, entry.name, channels.length),
      ...(defaults.logoUrl ? { logoUrl: resolveLiveResourceTemplate(defaults.logoUrl, { name: entry.name }) } : {}),
      name: entry.name,
      ...(settings.parse !== undefined ? { parse: settings.parse } : {}),
      ...(defaults.timeZone ? { timeZone: defaults.timeZone } : {}),
      url: entry.url
    });
  }
  return channels;
}

export function parseInlineLiveGroups(input: unknown, defaults: LiveParseDefaults = {}): LiveChannel[] {
  const groups = Array.isArray(input) ? input : [];
  const channels: LiveChannel[] = [];
  for (const groupValue of groups) {
    const group = recordValue(groupValue);
    const groupIdentity = parseGroupIdentity(group?.name ?? group?.group, group?.pass, defaults.parseGroupPasswordSuffix !== false);
    const groupName = groupIdentity.name;
    const rawEntries = group?.channels ?? group?.channel ?? group?.list;
    const entries = Array.isArray(rawEntries) ? rawEntries : [];
    for (const entryValue of entries) {
      const entry = recordValue(entryValue);
      const name = stringValue(entry?.name ?? entry?.title);
      const rawUrls = entry?.urls ?? entry?.url;
      const urls = Array.isArray(rawUrls) ? rawUrls : rawUrls ? [rawUrls] : [];
      for (const rawUrl of urls) {
        const rawUrlRecord = recordValue(rawUrl);
        const parsed = splitUrlHeaders(stringValue(rawUrlRecord?.url ?? rawUrl));
        if (!name || !isSupportedLiveInputUrl(parsed.url)) continue;
        const channelHeaders: Record<string, string> = { ...(parseLiveHeaders(entry?.header) ?? {}) };
        const ua = stringValue(entry?.ua);
        const referer = stringValue(entry?.referer);
        const origin = stringValue(entry?.origin);
        if (ua) channelHeaders["User-Agent"] = ua;
        if (referer) channelHeaders.Referer = referer;
        if (origin) channelHeaders.Origin = origin;
        const headers = mergeHeaders(defaults.headers, channelHeaders, parseLiveHeaders(rawUrlRecord?.header), parsed.headers);
        const epgId = stringValue(entry?.epgId ?? entry?.tvgId ?? entry?.["tvg-id"]) || undefined;
        const epgName = stringValue(entry?.epgName ?? entry?.tvgName ?? entry?.["tvg-name"]) || undefined;
        const channelEpg = stringValue(entry?.epg);
        const catchup = parseCatchupValue(entry?.catchup, entry) ?? defaults.catchup;
        const drm = parseDrmValue(entry?.drm);
        const click = stringValue(entry?.click) || defaults.click;
        const format = normalizeLiveFormat(entry?.format);
        const parse = finiteInteger(entry?.parse);
        const number = stringValue(entry?.number ?? entry?.["tvg-chno"] ?? entry?.channelNumber);
        const timeZone = stringValue(entry?.timeZone) || defaults.timeZone;
        const resourceChannel = { epg: channelEpg, epgId, epgName, logo: stringValue(entry?.logo), name, timeZone };
        const epgUrl = /^https?:\/\//i.test(channelEpg)
          ? channelEpg
          : defaults.epgUrl
            ? resolveLiveResourceTemplate(defaults.epgUrl, resourceChannel)
            : channelEpg;
        const logoTemplate = /^https?:\/\//i.test(resourceChannel.logo) ? resourceChannel.logo : defaults.logoUrl || resourceChannel.logo;
        channels.push({
          ...(catchup ? { catchup } : {}),
          ...(click ? { click } : {}),
          ...(drm ? { drm } : {}),
          ...(epgId ? { epgId } : {}),
          ...(epgName ? { epgName } : {}),
          ...(epgUrl ? { epgUrl } : {}),
          ...(format ? { format } : {}),
          group: groupName,
          ...(groupIdentity.password ? { groupPassword: groupIdentity.password } : {}),
          ...(headers ? { headers } : {}),
          id: buildLiveChannelId("inline", groupName, name, channels.length),
          ...(logoTemplate
            ? {
                logoUrl: resolveLiveResourceTemplate(logoTemplate, resourceChannel)
              }
            : {}),
          name,
          ...(number ? { number } : {}),
          ...(parse !== undefined ? { parse } : {}),
          ...(timeZone ? { timeZone } : {}),
          url: parsed.url
        });
      }
    }
  }
  return channels;
}

export function parseLiveChannels(input: string, defaults: LiveParseDefaults = {}): LiveChannel[] {
  return input.trimStart().startsWith("#EXTM3U") ? parseLiveChannelsFromM3u(input, defaults) : parseLiveChannelsFromText(input, defaults);
}

/**
 * 统一解析静态直播正文和 Android Spider liveContent 返回值。
 * 原生 TVBox 的动态直播既可能返回 TXT/M3U，也可能返回以 channel/channels/list 表示频道的 JSON 分组。
 */
export function parseLiveSourceContent(input: unknown, defaults: LiveParseDefaults = {}): LiveChannel[] {
  if (Array.isArray(input)) return parseInlineLiveGroups(input, defaults);
  if (typeof input === "string") {
    const text = input.trim();
    if (!text) return [];
    if (text.startsWith("[") || text.startsWith("{")) {
      try {
        return parseLiveSourceContent(JSON.parse(text), defaults);
      } catch {
        // 第三方 TXT 可能以花括号开头但并非 JSON；继续按直播文本解析。
      }
    }
    return parseLiveChannels(text, defaults);
  }
  const record = recordValue(input);
  return parseInlineLiveGroups(record?.groups ?? record?.data ?? record?.list, defaults);
}

export function liveGroupsFromChannels(channels: LiveChannel[]): LiveGroup[] {
  const groupCounts = new Map<string, number>();
  for (const channel of channels) groupCounts.set(channel.group, (groupCounts.get(channel.group) ?? 0) + 1);
  return [...groupCounts.entries()].map(([name, channelCount]) => ({ channelCount, id: name, name }));
}

export function matchesLiveChannelFilter(channel: LiveChannel, input: LiveChannelFilterInput): boolean {
  const group = input.group?.trim();
  const keyword = input.keyword?.trim().toLowerCase();
  if (group && channel.group !== group) return false;
  if (keyword && ![channel.name, channel.epgName, channel.epgId, channel.number].some((value) => value?.toLowerCase().includes(keyword))) return false;
  return true;
}
