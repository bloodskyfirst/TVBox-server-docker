import type { AndroidSpiderRuntimeState } from "../shared/settings";
import type { SourceActionInteractionCommand } from "../shared/media";

const DEFAULT_ANDROID_SPIDER_TIMEOUT_MS = 30_000;
const MAX_ANDROID_SPIDER_RESPONSE_BYTES = 6 * 1024 * 1024;
const DEFAULT_STARTUP_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 10_000] as const;
const ANDROID_SPIDER_HEALTH_TIMEOUT_MS = 2_500;

export type AndroidSpiderOperation = "action" | "category" | "detail" | "home" | "homeVideo" | "live" | "play" | "search";

export interface AndroidSpiderSourceDescriptor {
  api: string;
  ext: string;
  jar: string;
  sourceKey: string;
}

export interface AndroidSpiderExecuteInput {
  args: unknown[];
  operation: AndroidSpiderOperation;
  source: AndroidSpiderSourceDescriptor;
}

export interface AndroidSpiderProxyInput {
  params: Record<string, string>;
  source: AndroidSpiderSourceDescriptor;
}

export interface AndroidSpiderInteractionInput {
  command: SourceActionInteractionCommand;
  sessionId: string;
  source: AndroidSpiderSourceDescriptor;
}

interface AndroidSpiderServicePayload {
  error?: unknown;
  result?: unknown;
}

export interface AndroidSpiderExecutor {
  readonly proxyBaseUrl?: string;
  execute(input: AndroidSpiderExecuteInput, signal?: AbortSignal): Promise<unknown>;
  interact?(input: AndroidSpiderInteractionInput, signal?: AbortSignal): Promise<unknown>;
  proxy(input: AndroidSpiderProxyInput, signal?: AbortSignal): Promise<Response>;
  getRuntimeState?(signal?: AbortSignal): Promise<Exclude<AndroidSpiderRuntimeState, "disabled">>;
  isReady?(signal?: AbortSignal): Promise<boolean>;
}

export interface AndroidSpiderServiceExecutorOptions {
  fetchImpl?: typeof fetch;
  startupRetryDelaysMs?: readonly number[];
  serviceUrl: string;
  timeoutMs?: number;
  token?: string;
}

async function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw signal.reason ?? new Error("Android Spider 请求已取消");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Android Spider 请求已取消"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function readLimitedResponseText(response: Response): Promise<string> {
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      const buffer = Buffer.from(chunk.value);
      byteLength += buffer.byteLength;
      if (byteLength > MAX_ANDROID_SPIDER_RESPONSE_BYTES) {
        await reader.cancel("Android Spider 服务响应过大");
        throw new Error("Android Spider 服务响应过大");
      }
      chunks.push(buffer);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseServicePayload(body: string, statusCode: number): AndroidSpiderServicePayload {
  let payload: AndroidSpiderServicePayload;
  try {
    payload = JSON.parse(body) as AndroidSpiderServicePayload;
  } catch {
    throw new Error(`Android Spider 服务返回了无效响应，HTTP ${statusCode}`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`Android Spider 服务返回了无效响应，HTTP ${statusCode}`);
  }
  if (statusCode < 200 || statusCode >= 300 || typeof payload.error === "string") {
    const reason = typeof payload.error === "string" && payload.error ? payload.error : `HTTP ${statusCode}`;
    throw new Error(`Android Spider 执行失败：${reason}`);
  }
  return payload;
}

function readServiceErrorReason(body: string, statusCode: number): string {
  try {
    const payload = JSON.parse(body) as AndroidSpiderServicePayload;
    return typeof payload?.error === "string" && payload.error.trim() ? payload.error.trim() : `HTTP ${statusCode}`;
  } catch {
    return `HTTP ${statusCode}`;
  }
}

function createRequestController(
  signal: AbortSignal | undefined,
  timeoutMs: number
): {
  controller: AbortController;
  dispose(): void;
} {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("Android Spider 执行超时")), timeoutMs);
  timeoutId.unref?.();
  const forwardAbort = () => controller.abort(signal?.reason ?? new Error("Android Spider 请求已取消"));
  signal?.addEventListener("abort", forwardAbort, { once: true });
  if (signal?.aborted) {
    forwardAbort();
  }
  return {
    controller,
    dispose() {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", forwardAbort);
    }
  };
}

export class AndroidSpiderServiceExecutor implements AndroidSpiderExecutor {
  private bridgeWasReady = false;
  private readonly fetchImpl: typeof fetch;
  private readonly serviceUrl: string;
  private readonly startupRetryDelaysMs: readonly number[];
  private readonly timeoutMs: number;
  private readonly token: string;
  /**
   * Android bridge 侧只有 1 个 JAR 执行 worker（SpiderExecutionGuard.WORKER_COUNT=1）。
   * 前端并发搜索会把多路 csp_* 请求同时压到这里，超过 bridge 的 8 个排队位后触发
   * "当前请求过多"，进而 45s 看门狗杀进程、误隔离无辜源。这里在服务端把发往 bridge 的
   * 执行请求收敛成单路：与 bridge 的真实能力匹配，队列永不溢出。HTTP/DRPY 源不经过
   * 本 executor，不受影响。代理请求拿到响应头即释放闸门，不会让长流阻塞后续调用。
   */
  private executionTail: Promise<void> = Promise.resolve();
  readonly proxyBaseUrl: string;

  constructor(options: AndroidSpiderServiceExecutorOptions) {
    const url = new URL(options.serviceUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Android Spider 服务地址必须使用 HTTP 或 HTTPS");
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.serviceUrl = url.toString().replace(/\/+$/, "");
    this.proxyBaseUrl = this.serviceUrl;
    this.timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_ANDROID_SPIDER_TIMEOUT_MS;
    this.token = options.token?.trim() ?? "";
    this.startupRetryDelaysMs = options.startupRetryDelaysMs ?? DEFAULT_STARTUP_RETRY_DELAYS_MS;
  }

  private requestHeaders(): Record<string, string> {
    return {
      accept: "application/json",
      authorization: this.token ? `Bearer ${this.token}` : "",
      "content-type": "application/json"
    };
  }

  /** 把一次 bridge 调用挂到串行链尾，无论成功失败都释放下一个等待者。 */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.executionTail.then(operation, operation);
    this.executionTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async fetchWithStartupRetry(url: string, init: RequestInit, signal: AbortSignal, allowRetry = true): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await this.fetchImpl(url, { ...init, signal });
        const bridgeStarting = response.status === 503 && response.headers.get("x-baotvbox-android-gateway") === "unavailable";
        if (!allowRetry || !bridgeStarting || attempt >= this.startupRetryDelaysMs.length) {
          return response;
        }
        // 固定网关会早于 ReDroid 就绪；明确标记的 503 与连接拒绝等价，可以安全重试尚未到达 JAR 的请求。
        await response.body?.cancel();
        await waitForRetry(Math.max(0, Number(this.startupRetryDelaysMs[attempt]) || 0), signal);
      } catch (error) {
        // ReDroid 首次启动通常晚于主服务；仅对“尚未建立 HTTP 响应”的网络失败重试，
        // 一旦拿到 HTTP 状态码就交给上层处理，避免重复执行已经到达 JAR 的请求。
        if (!allowRetry || signal.aborted || attempt >= this.startupRetryDelaysMs.length) {
          throw error;
        }
        await waitForRetry(Math.max(0, Number(this.startupRetryDelaysMs[attempt]) || 0), signal);
      }
    }
  }

  private async diagnoseInterruptedAction(source: AndroidSpiderSourceDescriptor, signal: AbortSignal): Promise<string> {
    try {
      const response = await this.fetchWithStartupRetry(
        `${this.serviceUrl}/v1/spider/failure`,
        {
          body: JSON.stringify({ source }),
          headers: this.requestHeaders(),
          method: "POST"
        },
        signal,
        true
      );
      const body = await readLimitedResponseText(response);
      const result = parseServicePayload(body, response.status).result;
      if (result && typeof result === "object" && !Array.isArray(result) && typeof (result as { failure?: unknown }).failure === "string") {
        return (result as { failure: string }).failure.trim();
      }
    } catch {
      // 诊断接口只用于补充原始 action 失败原因，不能遮蔽最初的连接异常。
    }
    return "";
  }

  async getRuntimeState(signal?: AbortSignal): Promise<Exclude<AndroidSpiderRuntimeState, "disabled">> {
    const request = createRequestController(signal, ANDROID_SPIDER_HEALTH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(`${this.serviceUrl}/health`, {
        headers: { accept: "application/json" },
        method: "GET",
        signal: request.controller.signal
      });
      if (response.ok) {
        this.bridgeWasReady = true;
        return "ready";
      }
      const gatewayUnavailable = response.headers.get("x-baotvbox-android-gateway") === "unavailable";
      if (!gatewayUnavailable) {
        // APK 能返回健康检查但受控出口或运行环境异常，不能再误报成“正在启动”。
        return "unhealthy";
      }
      const gatewayState = response.headers.get("x-baotvbox-android-state");
      return this.bridgeWasReady || gatewayState === "unhealthy" ? "unhealthy" : "starting";
    } catch {
      // 配置已开启但固定网关尚不可达时，通常仍处于飞牛拉镜像或创建容器阶段。
      return "downloading";
    } finally {
      request.dispose();
    }
  }

  async isReady(signal?: AbortSignal): Promise<boolean> {
    return (await this.getRuntimeState(signal)) === "ready";
  }

  async execute(input: AndroidSpiderExecuteInput, signal?: AbortSignal): Promise<unknown> {
    // 只有一个 Bridge 调用能进入"建连+读取结果"阶段；其余在服务端排队，避免打满 bridge 单 worker。
    // 客户端取消的等待者仍在队列里占位，但拿到执行权后会立刻感知 signal 并快速失败。
    return this.serialize(async () => {
      if (signal?.aborted) throw signal.reason ?? new Error("Android Spider 请求已取消");
      const request = createRequestController(signal, this.timeoutMs);
      try {
        let response: Response;
        try {
          response = await this.fetchWithStartupRetry(
            `${this.serviceUrl}/v1/spider/execute`,
            {
              body: JSON.stringify(input),
              headers: this.requestHeaders(),
              method: "POST"
            },
            request.controller.signal,
            input.operation !== "action"
          );
        } catch (error) {
          if (input.operation !== "action" || request.controller.signal.aborted) throw error;
          const reason = error instanceof Error && error.message ? error.message : "Android 进程或连接异常退出";
          const diagnosed = this.bridgeWasReady ? await this.diagnoseInterruptedAction(input.source, request.controller.signal) : "";
          // action 可能已经清理 Cookie、提交登录或触发授权，连接中断后绝不能自动重放副作用。
          throw new Error(`Android Spider 登录动作中断：${diagnosed || reason}；为避免重复操作，本次不会自动重试`);
        }
        if (response.ok) this.bridgeWasReady = true;
        const body = await readLimitedResponseText(response);
        if (input.operation === "action" && response.status === 503 && response.headers.get("x-baotvbox-android-gateway") === "unavailable") {
          const reason = readServiceErrorReason(body, response.status);
          const diagnosed = this.bridgeWasReady ? await this.diagnoseInterruptedAction(input.source, request.controller.signal) : "";
          throw new Error(`Android Spider 登录动作中断：${diagnosed || reason}；为避免重复操作，本次不会自动重试`);
        }
        return parseServicePayload(body, response.status).result;
      } finally {
        request.dispose();
      }
    });
  }

  async interact(input: AndroidSpiderInteractionInput, signal?: AbortSignal): Promise<unknown> {
    return this.serialize(async () => {
      if (signal?.aborted) throw signal.reason ?? new Error("Android Spider 请求已取消");
      const request = createRequestController(signal, this.timeoutMs);
      try {
        const response = await this.fetchWithStartupRetry(
          `${this.serviceUrl}/v1/spider/interaction`,
          {
            body: JSON.stringify(input),
            headers: this.requestHeaders(),
            method: "POST"
          },
          request.controller.signal,
          false
        );
        if (response.ok) this.bridgeWasReady = true;
        const body = await readLimitedResponseText(response);
        return parseServicePayload(body, response.status).result;
      } finally {
        request.dispose();
      }
    });
  }

  async proxy(input: AndroidSpiderProxyInput, signal?: AbortSignal): Promise<Response> {
    return this.serialize(async () => {
      if (signal?.aborted) throw signal.reason ?? new Error("Android Spider 请求已取消");
      const request = createRequestController(signal, this.timeoutMs);
      try {
        return await this.fetchWithStartupRetry(
          `${this.serviceUrl}/v1/spider/proxy`,
          {
            body: JSON.stringify(input),
            headers: this.requestHeaders(),
            method: "POST"
          },
          request.controller.signal
        );
      } finally {
        // 只限制建立代理响应的时间；拿到响应头即释放串行闸门，媒体响应体由主服务直接流式转发。
        request.dispose();
      }
    });
  }
}
