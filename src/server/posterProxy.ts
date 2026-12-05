import { resolve4 } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const POSTER_HEADERS = {
  accept: "image/avif,image/webp,image/*,*/*;q=0.8"
};
const MAX_POSTER_BYTES = 32 * 1024 * 1024;
const MAX_POSTER_REDIRECTS = 5;
const POSTER_REQUEST_TIMEOUT_MS = 12_000;
const RETRYABLE_POSTER_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET"
]);

export interface PosterResource {
  body: Buffer;
  contentType: string;
  resolvedAddress?: string;
  retried: boolean;
  status: number;
}

export interface PosterFetchDependencies {
  fetchAddress?: (targetUrl: string, address: string) => Promise<PosterResource>;
  fetchImpl?: typeof fetch;
  resolveAddresses?: (hostname: string) => Promise<string[]>;
}

function readErrorCodes(error: unknown): string[] {
  const codes: string[] = [];
  const visited = new Set<unknown>();
  let current = error;
  while (current && !visited.has(current) && visited.size < 5) {
    visited.add(current);
    if (typeof current === "object") {
      const value = current as { cause?: unknown; code?: unknown };
      if (typeof value.code === "string") codes.push(value.code.toUpperCase());
      current = value.cause;
    } else {
      break;
    }
  }
  return codes;
}

function isRetryablePosterError(error: unknown): boolean {
  return readErrorCodes(error).some((code) => RETRYABLE_POSTER_ERROR_CODES.has(code));
}

async function readFetchPosterResponse(response: Response): Promise<PosterResource> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    await response.body?.cancel().catch(() => undefined);
    return { body: Buffer.alloc(0), contentType, retried: false, status: response.status };
  }

  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength > MAX_POSTER_BYTES) {
    throw Object.assign(new Error("poster response exceeds 32 MiB"), { code: "ERR_POSTER_TOO_LARGE" });
  }
  return { body, contentType, retried: false, status: response.status };
}

async function defaultResolveAddresses(hostname: string): Promise<string[]> {
  if (isIP(hostname) === 4) return [hostname];
  const addresses = await resolve4(hostname);
  return Array.from(new Set(addresses));
}

function readNativePosterResponse(upstream: IncomingMessage, resolvedAddress: string): Promise<PosterResource> {
  return new Promise<PosterResource>((resolve, reject) => {
    const contentType = String(upstream.headers["content-type"] ?? "");
    const status = upstream.statusCode ?? 502;
    if (!contentType.toLowerCase().startsWith("image/")) {
      upstream.resume();
      resolve({ body: Buffer.alloc(0), contentType, resolvedAddress, retried: true, status });
      return;
    }

    const chunks: Buffer[] = [];
    let byteLength = 0;
    upstream.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      byteLength += buffer.byteLength;
      if (byteLength > MAX_POSTER_BYTES) {
        upstream.destroy(Object.assign(new Error("poster response exceeds 32 MiB"), { code: "ERR_POSTER_TOO_LARGE" }));
        return;
      }
      chunks.push(buffer);
    });
    upstream.once("error", reject);
    upstream.once("end", () => {
      resolve({ body: Buffer.concat(chunks), contentType, resolvedAddress, retried: true, status });
    });
  });
}

async function requestPosterAtAddress(
  targetUrl: string,
  address: string,
  resolveAddresses: (hostname: string) => Promise<string[]>,
  redirectsRemaining: number
): Promise<PosterResource> {
  const parsedUrl = new URL(targetUrl);
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("poster url must be http or https");
  }

  return new Promise<PosterResource>((resolve, reject) => {
    const requestOptions: RequestOptions = {
      headers: { ...POSTER_HEADERS, host: parsedUrl.host },
      hostname: address,
      method: "GET",
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80)
    };
    const handleResponse = (upstream: IncomingMessage): void => {
      const location = upstream.headers.location;
      const status = upstream.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        upstream.resume();
        if (redirectsRemaining <= 0) {
          reject(new Error("poster response redirected too many times"));
          return;
        }
        let redirectUrl: string;
        try {
          redirectUrl = new URL(location, parsedUrl).toString();
        } catch (error: unknown) {
          reject(error);
          return;
        }
        requestPosterWithResolvedAddresses(redirectUrl, resolveAddresses, redirectsRemaining - 1).then(resolve, reject);
        return;
      }
      readNativePosterResponse(upstream, address).then(resolve, reject);
    };

    const request =
      parsedUrl.protocol === "https:"
        ? httpsRequest({ ...requestOptions, servername: parsedUrl.hostname }, handleResponse)
        : httpRequest(requestOptions, handleResponse);
    request.setTimeout(POSTER_REQUEST_TIMEOUT_MS, () => {
      request.destroy(Object.assign(new Error("poster request timed out"), { code: "ETIMEDOUT" }));
    });
    request.once("error", reject);
    request.end();
  });
}

async function requestPosterWithResolvedAddresses(
  targetUrl: string,
  resolveAddresses: (hostname: string) => Promise<string[]>,
  redirectsRemaining = MAX_POSTER_REDIRECTS
): Promise<PosterResource> {
  const hostname = new URL(targetUrl).hostname;
  const addresses = await resolveAddresses(hostname);
  let lastError: unknown = new Error("poster hostname did not resolve to an IPv4 address");
  for (const address of addresses) {
    try {
      return await requestPosterAtAddress(targetUrl, address, resolveAddresses, redirectsRemaining);
    } catch (error: unknown) {
      lastError = error;
      if (!isRetryablePosterError(error)) throw error;
    }
  }
  throw lastError;
}

/**
 * 正常路径继续使用 Node fetch；只有连接复位、超时等网络错误才重新解析域名并轮询当前 A 记录。
 * 这里固定的是原始域名与证书 SNI，不保存任何 CDN 地址，避免上游换节点后继续命中过期 IP。
 */
export async function fetchPosterResource(targetUrl: string, dependencies: PosterFetchDependencies = {}): Promise<PosterResource> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const resolveAddresses = dependencies.resolveAddresses ?? defaultResolveAddresses;
  try {
    return await readFetchPosterResponse(
      await fetchImpl(targetUrl, {
        headers: POSTER_HEADERS
      })
    );
  } catch (error: unknown) {
    if (!isRetryablePosterError(error)) throw error;
    let addresses: string[];
    try {
      addresses = await resolveAddresses(new URL(targetUrl).hostname);
    } catch {
      throw error;
    }
    const fetchAddress =
      dependencies.fetchAddress ??
      ((url: string, address: string) => requestPosterAtAddress(url, address, resolveAddresses, MAX_POSTER_REDIRECTS));
    let lastError: unknown = error;
    for (const address of Array.from(new Set(addresses))) {
      try {
        const resource = await fetchAddress(targetUrl, address);
        return { ...resource, resolvedAddress: resource.resolvedAddress ?? address, retried: true };
      } catch (addressError: unknown) {
        lastError = addressError;
        if (!isRetryablePosterError(addressError)) throw addressError;
      }
    }
    throw lastError;
  }
}
