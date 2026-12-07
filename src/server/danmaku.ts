import { XMLParser } from "fast-xml-parser";
import type { DanmakuComment } from "../shared/media";

const DANMAKU_TIMEOUT_MS = 8_000;
const MAX_DANMAKU_BYTES = 6 * 1024 * 1024;

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value && typeof value === "object" && "#text" in value) return stringValue((value as { "#text"?: unknown })["#text"]);
  return "";
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseColor(value: unknown): string | undefined {
  const text = stringValue(value);
  if (!text) return undefined;
  const numeric = Number.parseInt(text, 10);
  if (Number.isFinite(numeric)) return `#${Math.max(0, Math.min(0xffffff, numeric)).toString(16).padStart(6, "0")}`;
  return /^#[a-f\d]{6}$/i.test(text) ? text : undefined;
}

function parseMode(value: unknown): NonNullable<DanmakuComment["mode"]> {
  const mode = Number.parseInt(stringValue(value), 10);
  if (mode === 4) return "bottom";
  if (mode === 5) return "top";
  return "scroll";
}

function parseXmlDanmaku(input: string): DanmakuComment[] {
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, trimValues: true }).parse(input) as unknown;
  const root = recordValue(parsed);
  const rawEntries = recordValue(root?.i)?.d ?? root?.d;
  const entries = Array.isArray(rawEntries) ? rawEntries : rawEntries ? [rawEntries] : [];
  return entries
    .map<DanmakuComment | undefined>((value, index) => {
      const entry = recordValue(value);
      const attributes = stringValue(entry?.["@_p"]).split(",");
      const timeSeconds = Number.parseFloat(attributes[0] ?? "");
      const text = stringValue(entry?.["#text"] ?? value);
      if (!Number.isFinite(timeSeconds) || timeSeconds < 0 || !text) return undefined;
      return {
        ...(parseColor(attributes[3]) ? { color: parseColor(attributes[3]) } : {}),
        id: stringValue(attributes[7]) || `xml:${index}:${timeSeconds}`,
        mode: parseMode(attributes[1]),
        text: text.slice(0, 500),
        timeSeconds
      } satisfies DanmakuComment;
    })
    .filter((entry): entry is DanmakuComment => Boolean(entry));
}

function parseJsonDanmaku(input: unknown): DanmakuComment[] {
  const root = recordValue(input);
  const rawEntries = root?.comments ?? root?.danmaku ?? root?.list ?? root?.data ?? input;
  const entries = Array.isArray(rawEntries) ? rawEntries : recordValue(rawEntries)?.list;
  if (!Array.isArray(entries)) return [];
  return entries
    .map<DanmakuComment | undefined>((value, index) => {
      if (Array.isArray(value)) {
        const timeSeconds = Number.parseFloat(stringValue(value[0]));
        const text = stringValue(value[1] ?? value[4]);
        if (!Number.isFinite(timeSeconds) || timeSeconds < 0 || !text) return undefined;
        return { id: `json:${index}:${timeSeconds}`, mode: "scroll" as const, text: text.slice(0, 500), timeSeconds };
      }
      const entry = recordValue(value);
      const timeSeconds = Number.parseFloat(stringValue(entry?.time ?? entry?.progress ?? entry?.start ?? entry?.t));
      const text = stringValue(entry?.text ?? entry?.content ?? entry?.msg ?? entry?.m);
      if (!Number.isFinite(timeSeconds) || timeSeconds < 0 || !text) return undefined;
      return {
        ...(parseColor(entry?.color) ? { color: parseColor(entry?.color) } : {}),
        id: stringValue(entry?.id ?? entry?.cid) || `json:${index}:${timeSeconds}`,
        mode: parseMode(entry?.mode ?? entry?.type),
        text: text.slice(0, 500),
        timeSeconds: timeSeconds > 100_000 ? timeSeconds / 1000 : timeSeconds
      } satisfies DanmakuComment;
    })
    .filter((entry): entry is DanmakuComment => Boolean(entry));
}

export function parseDanmakuResponse(input: string): DanmakuComment[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const comments = trimmed.startsWith("<") ? parseXmlDanmaku(trimmed) : parseJsonDanmaku(JSON.parse(trimmed));
  return comments.sort((left, right) => left.timeSeconds - right.timeSeconds).slice(0, 100_000);
}

export async function fetchDanmakuComments(urlText: string, fetchImpl: typeof fetch = fetch): Promise<DanmakuComment[]> {
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    throw new Error("弹幕地址无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("弹幕仅支持 HTTP 或 HTTPS 地址");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("弹幕连接超时")), DANMAKU_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    const response = await fetchImpl(url, { headers: { accept: "application/json,application/xml,text/xml,text/plain,*/*" }, signal: controller.signal });
    if (!response.ok) throw new Error(`弹幕服务返回 HTTP ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_DANMAKU_BYTES) throw new Error("弹幕响应过大");
    return parseDanmakuResponse(text);
  } finally {
    clearTimeout(timeoutId);
  }
}

