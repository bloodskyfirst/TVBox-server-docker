import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type RequestOptions,
  type Server,
  type ServerResponse
} from "node:http";
import { request as httpsRequest } from "node:https";
import { createConnection, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { resolvePublicAddresses, type PublicNetworkAddress } from "./egressPolicy";

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

export interface AndroidForwardProxyOptions {
  connectTimeoutMs?: number;
  resolveAddresses?: (hostname: string) => Promise<PublicNetworkAddress[]>;
}

export interface AndroidBridgeGatewayOptions {
  upstreamHost: string;
  upstreamPort: number;
}

interface Destroyable {
  readonly destroyed: boolean;
  destroy(error?: Error): void;
}

function destroyQuietly(target: Destroyable | null | undefined): void {
  if (!target || target.destroyed) return;
  try {
    target.destroy();
  } catch {
    // 关闭路径必须幂等；destroy() 本身不应再制造新的 error 事件。
  }
}

function filteredHeaders(input: IncomingHttpHeaders): IncomingHttpHeaders {
  const output: IncomingHttpHeaders = {};
  for (const [rawName, value] of Object.entries(input)) {
    const name = rawName.toLowerCase();
    if (!HOP_BY_HOP_HEADERS.has(name) && value !== undefined) {
      output[name] = value;
    }
  }
  return output;
}

function sendJsonError(response: ServerResponse, statusCode: number, message: string, extraHeaders: Record<string, string> = {}): void {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    destroyQuietly(response);
    return;
  }
  const payload = JSON.stringify({ error: message });
  response.writeHead(statusCode, {
    ...extraHeaders,
    "content-length": Buffer.byteLength(payload),
    "content-type": "application/json; charset=utf-8"
  });
  response.end(payload);
}

function isPrivateNetworkRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("内网") || message.includes("保留地址");
}

function pinnedLookup(record: PublicNetworkAddress): NonNullable<RequestOptions["lookup"]> {
  return (_hostname, _options, callback) => callback(null, record.address, record.family);
}

async function forwardHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  resolveAddresses: (hostname: string) => Promise<PublicNetworkAddress[]>
): Promise<void> {
  let target: URL;
  try {
    target = new URL(request.url ?? "");
  } catch {
    sendJsonError(response, 400, "Android 出口代理只接受绝对 HTTP/HTTPS 地址");
    return;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    sendJsonError(response, 400, "Android 出口代理只允许 HTTP 或 HTTPS 地址");
    return;
  }

  let records: PublicNetworkAddress[];
  try {
    records = await resolveAddresses(target.hostname);
  } catch (error: unknown) {
    sendJsonError(response, isPrivateNetworkRejection(error) ? 403 : 502, error instanceof Error ? error.message : "域名解析失败");
    return;
  }
  const record = records[0];
  if (!record) {
    sendJsonError(response, 502, "域名没有可用公网地址");
    return;
  }

  const headers = filteredHeaders(request.headers);
  headers.host = target.host;
  const options: RequestOptions = {
    family: record.family,
    headers,
    hostname: target.hostname,
    lookup: pinnedLookup(record),
    method: request.method,
    path: `${target.pathname}${target.search}`,
    port: target.port || undefined,
    protocol: target.protocol,
    ...(target.protocol === "https:" ? { servername: target.hostname } : {})
  };
  const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(options, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, filteredHeaders(upstreamResponse.headers));
    upstreamResponse.pipe(response);
  });
  let upstreamFailed = false;
  upstream.on("error", (error) => {
    if (upstreamFailed) return;
    upstreamFailed = true;
    sendJsonError(response, 502, `公网请求失败：${error.message}`);
  });
  request.on("aborted", () => destroyQuietly(upstream));
  response.on("close", () => {
    if (!response.writableEnded) destroyQuietly(upstream);
  });
  request.pipe(upstream);
}

function parseConnectAuthority(authority: string): { hostname: string; port: number } {
  if (!authority || /[\s/]/.test(authority)) {
    throw new Error("CONNECT 目标无效");
  }
  const target = new URL(`http://${authority}`);
  const port = target.port ? Number.parseInt(target.port, 10) : 443;
  if (!target.hostname || target.username || target.password || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("CONNECT 目标无效");
  }
  return { hostname: target.hostname, port };
}

function writeConnectError(socket: Duplex, statusCode: number, message: string): void {
  if (socket.destroyed) {
    return;
  }
  const reason = statusCode === 403 ? "Forbidden" : statusCode === 400 ? "Bad Request" : "Bad Gateway";
  const body = Buffer.from(message, "utf8");
  socket.end(
    `HTTP/1.1 ${statusCode} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.byteLength}\r\nConnection: close\r\n\r\n${message}`
  );
}

function connectToAddress(record: PublicNetworkAddress, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ family: record.family, host: record.address, port });
    const timeout = setTimeout(() => socket.destroy(new Error("连接公网目标超时")), timeoutMs);
    timeout.unref?.();
    let settled = false;
    socket.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    socket.on("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(socket);
    });
  });
}

async function connectToFirstAvailable(records: PublicNetworkAddress[], port: number, timeoutMs: number): Promise<Socket> {
  let lastError: unknown = new Error("域名没有可用公网地址");
  for (const record of records.slice(0, 3)) {
    try {
      return await connectToAddress(record, port, timeoutMs);
    } catch (error: unknown) {
      lastError = error;
    }
  }
  throw lastError;
}

async function openConnectTunnel(request: IncomingMessage, clientSocket: Duplex, head: Buffer, options: Required<AndroidForwardProxyOptions>): Promise<void> {
  clientSocket.on("error", () => destroyQuietly(clientSocket));
  let target: { hostname: string; port: number };
  try {
    target = parseConnectAuthority(request.url ?? "");
  } catch (error: unknown) {
    writeConnectError(clientSocket, 400, error instanceof Error ? error.message : "CONNECT 目标无效");
    return;
  }

  let records: PublicNetworkAddress[];
  try {
    records = await options.resolveAddresses(target.hostname);
  } catch (error: unknown) {
    writeConnectError(clientSocket, isPrivateNetworkRejection(error) ? 403 : 502, error instanceof Error ? error.message : "域名解析失败");
    return;
  }

  let upstream: Socket;
  try {
    upstream = await connectToFirstAvailable(records, target.port, options.connectTimeoutMs);
  } catch (error: unknown) {
    writeConnectError(clientSocket, 502, error instanceof Error ? error.message : "无法连接公网目标");
    return;
  }

  let tunnelClosed = false;
  const closeTunnel = (): void => {
    if (tunnelClosed) return;
    tunnelClosed = true;
    destroyQuietly(upstream);
    destroyQuietly(clientSocket);
  };
  upstream.on("error", closeTunnel);
  clientSocket.on("error", closeTunnel);
  upstream.on("close", closeTunnel);
  clientSocket.on("close", closeTunnel);

  clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: BaoTvBox-Android-Egress\r\n\r\n");
  if (head.byteLength > 0 && !upstream.destroyed) {
    upstream.write(head);
  }
  upstream.pipe(clientSocket);
  clientSocket.pipe(upstream);
}

/**
 * Android 侧只连接这一个标准 HTTP 代理。代理对域名解析结果进行私网校验并固定目标 IP，
 * 从而阻断 DNS 重绑定、回环、链路本地、RFC1918、CGNAT 和 IPv6 ULA 等内网访问。
 */
export function createAndroidForwardProxyServer(input: AndroidForwardProxyOptions = {}): Server {
  const options: Required<AndroidForwardProxyOptions> = {
    connectTimeoutMs:
      Number.isFinite(input.connectTimeoutMs) && Number(input.connectTimeoutMs) > 0 ? Number(input.connectTimeoutMs) : DEFAULT_CONNECT_TIMEOUT_MS,
    resolveAddresses: input.resolveAddresses ?? resolvePublicAddresses
  };
  const server = createServer((request, response) => {
    request.on("error", () => destroyQuietly(response));
    response.on("error", () => destroyQuietly(request));
    void forwardHttpRequest(request, response, options.resolveAddresses).catch((error: unknown) => {
      sendJsonError(response, 502, error instanceof Error ? error.message : "Android 公网代理失败");
    });
  });
  server.on("connect", (request, clientSocket, head) => {
    clientSocket.on("error", () => destroyQuietly(clientSocket));
    void openConnectTunnel(request, clientSocket, head, options).catch((error: unknown) => {
      writeConnectError(clientSocket, 502, error instanceof Error ? error.message : "Android CONNECT 代理失败");
    });
  });
  return server;
}

/**
 * 主 BaoTvBox 通过默认网络访问这个固定网关；网关只能转发到 Android Bridge，
 * 不接受目标 URL 参数，因此不能被滥用为访问其它 Android 或局域网地址的通用代理。
 */
export function createAndroidBridgeGatewayServer(options: AndroidBridgeGatewayOptions): Server {
  if (!options.upstreamHost.trim() || !Number.isInteger(options.upstreamPort) || options.upstreamPort < 1 || options.upstreamPort > 65_535) {
    throw new Error("Android Bridge 上游配置无效");
  }
  let upstreamWasReachable = false;
  const server = createServer((request, response) => {
    request.on("error", () => destroyQuietly(response));
    response.on("error", () => destroyQuietly(request));
    if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
      sendJsonError(response, 405, "Android Bridge 网关只允许 GET、HEAD 或 POST");
      return;
    }
    if (!request.url?.startsWith("/")) {
      sendJsonError(response, 400, "Android Bridge 路径无效");
      return;
    }
    const headers = filteredHeaders(request.headers);
    headers.host = `${options.upstreamHost}:${options.upstreamPort}`;
    const upstream = httpRequest(
      {
        headers,
        hostname: options.upstreamHost,
        method: request.method,
        path: request.url,
        port: options.upstreamPort
      },
      (upstreamResponse) => {
        upstreamWasReachable = true;
        response.writeHead(upstreamResponse.statusCode ?? 502, filteredHeaders(upstreamResponse.headers));
        upstreamResponse.pipe(response);
      }
    );
    upstream.once("socket", (socket) => {
      if (!socket.connecting) {
        upstreamWasReachable = true;
        return;
      }
      socket.once("connect", () => {
        upstreamWasReachable = true;
      });
    });
    let upstreamFailed = false;
    upstream.on("error", (error) => {
      if (upstreamFailed) return;
      upstreamFailed = true;
      sendJsonError(response, 503, `Android Spider 未就绪：${error.message}`, {
        "retry-after": "1",
        "x-baotvbox-android-gateway": "unavailable",
        "x-baotvbox-android-state": upstreamWasReachable ? "unhealthy" : "starting"
      });
    });
    request.on("aborted", () => destroyQuietly(upstream));
    response.on("close", () => {
      if (!response.writableEnded) destroyQuietly(upstream);
    });
    request.pipe(upstream);
  });
  server.on("connect", (_request, socket) => writeConnectError(socket, 405, "Android Bridge 网关不支持 CONNECT"));
  return server;
}
