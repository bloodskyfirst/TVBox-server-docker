import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { DrpyEgressRequest, DrpyEgressResponse } from "./protocol";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 12 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const MAX_TIMEOUT_MS = 8_000;
const MIN_TIMEOUT_MS = 500;

interface NormalizedRequestOptions {
  asBase64: boolean;
  body?: string;
  encoding: string;
  followRedirects: boolean;
  headers: Record<string, string>;
  method: "GET" | "HEAD" | "POST";
  timeoutMs: number;
}

export interface PublicNetworkAddress {
  address: string;
  family: 4 | 6;
}

function parseIpv4(address: string): number[] | undefined {
  const parts = address.split(".").map((part) => Number.parseInt(part, 10));
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : undefined;
}

export function isBlockedNetworkAddress(input: string): boolean {
  let address = input.trim().toLowerCase();
  if (address.startsWith("::ffff:")) {
    address = address.slice("::ffff:".length);
  }

  const ipv4 = parseIpv4(address);
  if (ipv4) {
    const [a, b] = ipv4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0) ||
      a >= 224
    );
  }

  if (isIP(address) === 6) {
    return (
      address === "::" ||
      address === "::1" ||
      address.startsWith("fc") ||
      address.startsWith("fd") ||
      /^fe[89ab]/.test(address) ||
      address.startsWith("ff") ||
      address.startsWith("2001:db8:")
    );
  }
  return true;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const blockedHeaders = new Set(["connection", "content-length", "host", "proxy-authorization", "transfer-encoding", "upgrade"]);
  const headers: Record<string, string> = {};
  let totalLength = 0;
  for (const [rawName, rawValue] of Object.entries(input)) {
    if (typeof rawValue !== "string") {
      continue;
    }
    const name = rawName.trim().toLowerCase();
    const value = rawValue.replace(/[\r\n]/g, " ").slice(0, 8_192);
    if (!name || blockedHeaders.has(name)) {
      continue;
    }
    totalLength += name.length + value.length;
    if (totalLength > 32 * 1024) {
      break;
    }
    headers[name] = value;
  }
  return headers;
}

function normalizeRequestOptions(input: Record<string, unknown> | undefined): NormalizedRequestOptions {
  const headers = normalizeHeaders(input?.headers);
  const rawMethod = readString(input?.method).toUpperCase();
  const method = rawMethod === "POST" || rawMethod === "HEAD" ? rawMethod : "GET";
  let body = readString(input?.body) || undefined;
  if (!body && input?.data && typeof input.data === "object") {
    const contentType = headers["content-type"] ?? "";
    body = contentType.includes("application/json")
      ? JSON.stringify(input.data)
      : new URLSearchParams(Object.entries(input.data as Record<string, unknown>).map(([key, value]) => [key, String(value ?? "")])).toString();
    if (!contentType) {
      headers["content-type"] = "application/x-www-form-urlencoded; charset=utf-8";
    }
  }
  const requestedTimeout = Number(input?.timeout);
  const timeoutMs = Number.isFinite(requestedTimeout) ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, requestedTimeout)) : MAX_TIMEOUT_MS;
  return {
    asBase64: Number(input?.buffer) === 2,
    body,
    encoding: readString(input?.encoding) || "utf-8",
    followRedirects: Number(input?.redirect) !== 0,
    headers,
    method,
    timeoutMs
  };
}

function normalizeResponseHeaders(input: IncomingHttpHeaders): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" || Array.isArray(value)) {
      result[key] = value;
    }
  }
  return result;
}

function decodeResponseBody(buffer: Buffer, headers: IncomingHttpHeaders, options: NormalizedRequestOptions): string {
  const contentEncoding = readString(headers["content-encoding"]).toLowerCase();
  let decoded = buffer;
  if (contentEncoding.includes("gzip")) {
    decoded = gunzipSync(buffer);
  } else if (contentEncoding.includes("deflate")) {
    decoded = inflateSync(buffer);
  } else if (contentEncoding.includes("br")) {
    decoded = brotliDecompressSync(buffer);
  }
  if (decoded.byteLength > MAX_DECOMPRESSED_BYTES) {
    throw new Error("上游响应解压后过大");
  }
  if (options.asBase64) {
    return decoded.toString("base64");
  }
  try {
    return new TextDecoder(options.encoding).decode(decoded);
  } catch {
    return decoded.toString("utf8");
  }
}

export async function tryPublicAddresses<T>(records: PublicNetworkAddress[], operation: (record: PublicNetworkAddress) => Promise<T>): Promise<T> {
  let lastError: unknown = new Error("域名没有可用公网地址");
  for (const record of records) {
    try {
      return await operation(record);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

export async function resolvePublicAddresses(hostname: string): Promise<PublicNetworkAddress[]> {
  if (isIP(hostname)) {
    if (isBlockedNetworkAddress(hostname)) {
      throw new Error("禁止访问内网或保留地址");
    }
    return [{ address: hostname, family: isIP(hostname) as 4 | 6 }];
  }

  const records = await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0 || records.some((record) => isBlockedNetworkAddress(record.address))) {
    throw new Error("域名解析到了内网或保留地址");
  }
  return records as PublicNetworkAddress[];
}

async function performRequestAtAddress(
  url: URL,
  options: NormalizedRequestOptions,
  resolved: PublicNetworkAddress
): Promise<{ body: Buffer; headers: IncomingHttpHeaders; statusCode: number }> {
  const body = options.body;
  const headers = {
    ...options.headers,
    host: url.host,
    ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {})
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (value: { body: Buffer; headers: IncomingHttpHeaders; statusCode: number }): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const requestOptions: RequestOptions = {
      family: resolved.family,
      headers,
      hostname: url.hostname,
      lookup: (_hostname, _lookupOptions, callback) => callback(null, resolved.address, resolved.family),
      method: options.method,
      path: `${url.pathname}${url.search}`,
      port: url.port || undefined,
      protocol: url.protocol,
      ...(url.protocol === "https:" ? { servername: url.hostname } : {})
    };
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(requestOptions, (response) => {
      const chunks: Buffer[] = [];
      let byteLength = 0;
      response.on("data", (chunk: Buffer) => {
        byteLength += chunk.byteLength;
        if (byteLength > MAX_RESPONSE_BYTES) {
          request.destroy(new Error("上游响应过大"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => succeed({ body: Buffer.concat(chunks), headers: response.headers, statusCode: response.statusCode ?? 500 }));
      response.on("error", fail);
    });
    request.setTimeout(options.timeoutMs, () => request.destroy(new Error("上游请求超时")));
    request.on("error", fail);
    request.end(body);
  });
}

async function performRequest(url: URL, options: NormalizedRequestOptions): Promise<{ body: Buffer; headers: IncomingHttpHeaders; statusCode: number }> {
  const records = (await resolvePublicAddresses(url.hostname)).slice(0, 3);
  const timeoutPerAddress = Math.max(MIN_TIMEOUT_MS, Math.floor(options.timeoutMs / records.length));
  return tryPublicAddresses(records, (record) => performRequestAtAddress(url, { ...options, timeoutMs: timeoutPerAddress }, record));
}

export async function fetchDrpyExternal(input: DrpyEgressRequest, redirectCount = 0): Promise<DrpyEgressResponse> {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error("上游地址无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只允许访问 HTTP 或 HTTPS 地址");
  }

  const options = normalizeRequestOptions(input.options);
  const response = await performRequest(url, options);
  const location = readString(response.headers.location);
  if (options.followRedirects && location && [301, 302, 303, 307, 308].includes(response.statusCode) && redirectCount < MAX_REDIRECTS) {
    return fetchDrpyExternal({ ...input, url: new URL(location, url).toString() }, redirectCount + 1);
  }
  if (location && redirectCount >= MAX_REDIRECTS) {
    throw new Error("上游重定向次数过多");
  }

  return {
    code: response.statusCode,
    content: decodeResponseBody(response.body, response.headers, options),
    headers: normalizeResponseHeaders(response.headers)
  };
}
