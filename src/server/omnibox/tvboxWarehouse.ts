import { createHash } from "node:crypto";
import type { Subscription } from "../../shared/settings";
import { readTvBoxConfigNotice, TvBoxConfigNoticeError } from "./tvboxConfig";

const MAX_WAREHOUSE_ENTRIES = 100;

export interface TvBoxWarehouseEntry {
  name: string;
  url: string;
}

interface FetchTvBoxWarehouseOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

function stripJsonComments(input: string): string {
  let output = "";
  let inString = false;
  let escaped = false;

  for (let index = 0; index < input.length; index += 1) {
    const current = input[index];
    const next = input[index + 1];
    if (inString) {
      output += current;
      if (escaped) {
        escaped = false;
      } else if (current === "\\") {
        escaped = true;
      } else if (current === '"') {
        inString = false;
      }
      continue;
    }

    if (current === '"') {
      inString = true;
      output += current;
      continue;
    }
    if (current === "/" && next === "/") {
      while (index < input.length && input[index] !== "\n") {
        index += 1;
      }
      output += "\n";
      continue;
    }
    if (current === "/" && next === "*") {
      index += 2;
      while (index < input.length - 1 && !(input[index] === "*" && input[index + 1] === "/")) {
        if (input[index] === "\n") {
          output += "\n";
        }
        index += 1;
      }
      index += 1;
      continue;
    }
    output += current;
  }

  return output;
}

function readWarehouseEntry(input: unknown): TvBoxWarehouseEntry | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return undefined;
  }

  const value = input as Record<string, unknown>;
  const rawUrl = [value.url, value.sourceUrl, value.api].find((candidate): candidate is string => typeof candidate === "string")?.trim() ?? "";
  if (!rawUrl) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }

  const rawName = [value.name, value.sourceName, value.title].find((candidate): candidate is string => typeof candidate === "string")?.trim() ?? "";
  return {
    name: rawName || url.hostname || "未命名子仓",
    url: url.toString()
  };
}

function readWarehouseItems(input: unknown): unknown[] {
  if (Array.isArray(input)) {
    return input;
  }
  if (!input || typeof input !== "object") {
    return [];
  }

  const value = input as Record<string, unknown>;
  for (const key of ["urls", "storeHouse", "warehouses", "subscriptions"]) {
    if (Array.isArray(value[key])) {
      return value[key] as unknown[];
    }
  }
  return [];
}

export function parseTvBoxWarehouseText(input: string): TvBoxWarehouseEntry[] {
  const trimmed = input.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    throw new Error("多仓配置为空");
  }
  if (trimmed.startsWith("<")) {
    const notice = readTvBoxConfigNotice(trimmed);
    if (notice) {
      throw new TvBoxConfigNoticeError(notice);
    }
    throw new Error("多仓地址返回了网页，仓库目录必须是 JSON");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(trimmed)) as unknown;
  } catch {
    throw new Error("多仓配置不是有效 JSON；JavaScript 解析规则应放在子仓 TVBox 配置中");
  }

  const entries: TvBoxWarehouseEntry[] = [];
  const seenUrls = new Set<string>();
  for (const item of readWarehouseItems(parsed)) {
    const entry = readWarehouseEntry(item);
    if (!entry || seenUrls.has(entry.url)) {
      continue;
    }
    seenUrls.add(entry.url);
    entries.push(entry);
    if (entries.length >= MAX_WAREHOUSE_ENTRIES) {
      break;
    }
  }
  if (entries.length === 0) {
    throw new Error("多仓配置未找到可用子仓");
  }
  return entries;
}

export async function fetchTvBoxWarehouse(url: string, options: FetchTvBoxWarehouseOptions = {}): Promise<TvBoxWarehouseEntry[]> {
  const response = await (options.fetchImpl ?? fetch)(url, {
    headers: { accept: "application/json,text/plain,*/*" },
    ...(options.signal ? { signal: options.signal } : {})
  });
  if (!response.ok) {
    throw new Error(`多仓请求失败，HTTP ${response.status}`);
  }
  return parseTvBoxWarehouseText(await response.text());
}

function createWarehouseChildId(parentId: string, url: string): string {
  const suffix = createHash("sha256").update(`${parentId}\u0000${url}`).digest("hex").slice(0, 12);
  return `${parentId}-child-${suffix}`;
}

export function reconcileWarehouseSubscriptions(subscriptions: Subscription[], parent: Subscription, entries: TvBoxWarehouseEntry[]): Subscription[] {
  const existingChildren = subscriptions.filter((subscription) => subscription.parentId === parent.id);
  const existingByUrl = new Map(existingChildren.map((subscription) => [subscription.url, subscription]));
  const children = entries.map((entry): Subscription => {
    const existing = existingByUrl.get(entry.url);
    if (existing) {
      // URL 未变时保留用户手动启停和健康记录，只接受上游更新后的显示名。
      return {
        ...existing,
        kind: "single",
        name: entry.name,
        parentId: parent.id,
        type: parent.type,
        url: entry.url
      };
    }

    return {
      enabled: parent.enabled,
      healthStatus: "unknown",
      id: createWarehouseChildId(parent.id, entry.url),
      kind: "single",
      lastSyncAt: "",
      name: entry.name,
      parentId: parent.id,
      type: parent.type,
      url: entry.url
    };
  });

  const result: Subscription[] = [];
  let inserted = false;
  for (const subscription of subscriptions) {
    if (subscription.parentId === parent.id) {
      continue;
    }
    result.push(subscription);
    if (subscription.id === parent.id) {
      result.push(...children);
      inserted = true;
    }
  }
  if (!inserted) {
    result.push(parent, ...children);
  }
  return result;
}
