import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

const MAX_PLAYBACK_REDIRECTS = 5;

function normalizeRequestHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const normalized = new Headers(headers);
  if (!normalized.has("accept-encoding")) {
    // Node 原生请求不会像 fetch 一样自动解压响应，直播清单代理统一要求上游返回原始内容。
    normalized.set("accept-encoding", "identity");
  }
  return Object.fromEntries(normalized.entries());
}

function createPlaybackResponse(upstream: import("node:http").IncomingMessage, responseUrl: string): Response {
  const headers = new Headers();
  for (let index = 0; index < upstream.rawHeaders.length; index += 2) {
    const name = upstream.rawHeaders[index];
    const value = upstream.rawHeaders[index + 1];
    if (name && value !== undefined) {
      headers.append(name, value);
    }
  }

  const status = upstream.statusCode ?? 502;
  const hasBody = status !== 204 && status !== 205 && status !== 304;
  const body = hasBody ? (Readable.toWeb(upstream) as ReadableStream<Uint8Array>) : null;
  const response = new Response(body, {
    headers,
    status,
    statusText: upstream.statusMessage
  });
  // Response 构造器不接收最终 URL，代理改写相对 HLS 地址时需要保留重定向后的真实地址。
  Object.defineProperty(response, "url", { value: responseUrl });
  return response;
}

function fetchWithoutTlsVerification(targetUrl: string, init: RequestInit, redirectsRemaining = MAX_PLAYBACK_REDIRECTS): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (error: unknown) {
      reject(error);
      return;
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      reject(new Error("直播代理只支持 HTTP 或 HTTPS 地址"));
      return;
    }

    const handleResponse = (upstream: import("node:http").IncomingMessage): void => {
      const status = upstream.statusCode ?? 0;
      const location = upstream.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        upstream.resume();
        if (redirectsRemaining <= 0) {
          reject(new Error("直播源重定向次数过多"));
          return;
        }
        let redirectUrl: string;
        try {
          redirectUrl = new URL(location, parsedUrl).toString();
        } catch (error: unknown) {
          reject(error);
          return;
        }
        fetchWithoutTlsVerification(redirectUrl, init, redirectsRemaining - 1).then(resolve, reject);
        return;
      }
      resolve(createPlaybackResponse(upstream, parsedUrl.toString()));
    };

    const requestOptions = {
      headers: normalizeRequestHeaders(init.headers),
      method: "GET",
      signal: init.signal ?? undefined
    };
    // 仅此直播请求关闭证书校验；HTTP 重定向仍复用相同的请求与中止语义。
    const request =
      parsedUrl.protocol === "https:"
        ? httpsRequest(parsedUrl, { ...requestOptions, rejectUnauthorized: false }, handleResponse)
        : httpRequest(parsedUrl, requestOptions, handleResponse);
    request.once("error", reject);
    request.end();
  });
}

export function fetchPlaybackResource(input: string | URL | Request, init: RequestInit, allowInsecureTls = false): Promise<Response> {
  if (!allowInsecureTls) {
    return fetch(input, init);
  }

  const targetUrl = typeof input === "string" || input instanceof URL ? input.toString() : input.url;
  return fetchWithoutTlsVerification(targetUrl, init);
}
