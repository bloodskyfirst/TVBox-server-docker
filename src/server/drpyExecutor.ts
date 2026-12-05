import { request as httpRequest } from "node:http";
import type { DrpyExecuteRequest, DrpyServiceResponse } from "../drpy/protocol";

const DEFAULT_DRPY_TIMEOUT_MS = 15_000;
const MAX_DRPY_RESPONSE_BYTES = 6 * 1024 * 1024;

export interface DrpyExecutor {
  execute(input: DrpyExecuteRequest, signal?: AbortSignal): Promise<unknown>;
}

export interface DrpyServiceExecutorOptions {
  fetchImpl?: typeof fetch;
  serviceUrl?: string;
  socketPath?: string;
  timeoutMs?: number;
  token?: string;
}

function responseError(statusCode: number, payload: DrpyServiceResponse): Error {
  const reason = typeof payload.error === "string" && payload.error ? payload.error : `HTTP ${statusCode}`;
  return new Error(`DRPY 执行失败：${reason}`);
}

function parseServiceResponse(body: string, statusCode: number): DrpyServiceResponse {
  let payload: DrpyServiceResponse;
  try {
    payload = JSON.parse(body) as DrpyServiceResponse;
  } catch {
    throw new Error(`DRPY 服务返回了无效响应，HTTP ${statusCode}`);
  }
  if (statusCode < 200 || statusCode >= 300 || payload.error) {
    throw responseError(statusCode, payload);
  }
  return payload;
}

function requestThroughSocket(socketPath: string, token: string, body: string, signal: AbortSignal): Promise<DrpyServiceResponse> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("DRPY 请求已取消"));
  }

  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        headers: {
          accept: "application/json",
          authorization: token ? `Bearer ${token}` : "",
          "content-length": Buffer.byteLength(body),
          "content-type": "application/json"
        },
        method: "POST",
        path: "/execute",
        socketPath
      },
      (response) => {
        const chunks: Buffer[] = [];
        let byteLength = 0;
        response.on("data", (chunk: Buffer) => {
          byteLength += chunk.byteLength;
          if (byteLength > MAX_DRPY_RESPONSE_BYTES) {
            request.destroy(new Error("DRPY 服务响应过大"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            resolve(parseServiceResponse(Buffer.concat(chunks).toString("utf8"), response.statusCode ?? 500));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    const abort = () => request.destroy(signal.reason instanceof Error ? signal.reason : new Error("DRPY 请求已取消"));
    signal.addEventListener("abort", abort, { once: true });
    request.once("close", () => signal.removeEventListener("abort", abort));
    request.once("error", reject);
    request.end(body);
  });
}

export class DrpyServiceExecutor implements DrpyExecutor {
  private readonly fetchImpl: typeof fetch;
  private readonly serviceUrl: string;
  private readonly socketPath: string;
  private readonly timeoutMs: number;
  private readonly token: string;

  constructor(options: DrpyServiceExecutorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.serviceUrl = options.serviceUrl?.replace(/\/+$/, "") ?? "";
    this.socketPath = options.socketPath?.trim() ?? "";
    this.timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_DRPY_TIMEOUT_MS;
    this.token = options.token?.trim() ?? "";
    if (!this.socketPath && !this.serviceUrl) {
      throw new Error("DRPY 服务地址未配置");
    }
  }

  async execute(input: DrpyExecuteRequest, signal?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error("DRPY 执行超时")), this.timeoutMs);
    timeoutId.unref?.();
    const forwardAbort = () => controller.abort(signal?.reason ?? new Error("DRPY 请求已取消"));
    signal?.addEventListener("abort", forwardAbort, { once: true });
    if (signal?.aborted) {
      forwardAbort();
    }

    try {
      const body = JSON.stringify(input);
      if (this.socketPath) {
        return (await requestThroughSocket(this.socketPath, this.token, body, controller.signal)).result;
      }

      const response = await this.fetchImpl(`${this.serviceUrl}/execute`, {
        body,
        headers: {
          accept: "application/json",
          authorization: this.token ? `Bearer ${this.token}` : "",
          "content-type": "application/json"
        },
        method: "POST",
        signal: controller.signal
      });
      const text = await response.text();
      if (Buffer.byteLength(text) > MAX_DRPY_RESPONSE_BYTES) {
        throw new Error("DRPY 服务响应过大");
      }
      return parseServiceResponse(text, response.status).result;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", forwardAbort);
    }
  }
}
