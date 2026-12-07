import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SystemLogEntry, SystemLogLevel } from "../shared/logs";
import { readErrorMessage } from "./routeReaders";

const DEFAULT_LOG_LIMIT = 50;
const MAX_LOG_LIMIT = 80;
const MAX_ERROR_DETAIL_LENGTH = 2_000;
const sensitiveQueryKeyPattern = /(token|key|secret|password)/i;
const routinePollingPaths = new Set(["/api/health"]);

export function isRoutinePollingRequest(value: string): boolean {
  try {
    return routinePollingPaths.has(new URL(value, "http://baotvbox.local").pathname);
  } catch {
    return routinePollingPaths.has(value.split("?", 1)[0] ?? value);
  }
}

export class SystemLogBuffer {
  private readonly items: SystemLogEntry[] = [];
  private nextId = 0;

  constructor(private readonly capacity = MAX_LOG_LIMIT) {}

  append(input: Omit<SystemLogEntry, "createdAt" | "id"> & { createdAt?: string }): SystemLogEntry {
    this.nextId += 1;
    const item = {
      ...input,
      createdAt: input.createdAt ?? new Date().toISOString(),
      id: this.nextId
    };
    this.items.push(item);
    while (this.items.length > this.capacity) {
      this.items.shift();
    }
    return item;
  }

  list(limit = DEFAULT_LOG_LIMIT): SystemLogEntry[] {
    // 限制诊断接口返回规模，避免电视端设置页一次渲染过多历史日志。
    const safeLimit = Math.max(1, Math.min(MAX_LOG_LIMIT, Math.floor(Number.isFinite(limit) ? limit : DEFAULT_LOG_LIMIT)));
    return this.items.slice(-safeLimit).reverse();
  }
}

export function redactLogPath(value: string): string {
  try {
    const url = new URL(value, "http://baotvbox.local");
    // 手动拼回查询串，保留 [redacted] 的可读形态，避免 URLSearchParams 自动编码方括号。
    const query = url.search
      .slice(1)
      .split("&")
      .filter(Boolean)
      .map((part) => {
        const [key = "", ...rest] = part.split("=");
        return sensitiveQueryKeyPattern.test(decodeURIComponent(key)) ? `${key}=[redacted]` : [key, ...rest].join("=");
      })
      .join("&");
    return `${url.pathname}${query ? `?${query}` : ""}`;
  } catch {
    return value.replace(/([?&][^=&#]*(?:token|key|secret|password)[^=&#]*=)([^&#]*)/gi, "$1[redacted]");
  }
}

function logLevelForStatus(statusCode: number): SystemLogLevel {
  if (statusCode >= 500) {
    return "error";
  }
  if (statusCode >= 400) {
    return "warn";
  }
  return "info";
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/([?&](?:[^=&#]*(?:token|key|secret|password)[^=&#]*)=)([^&#\s;]*)/gi, "$1[redacted]")
    .replace(/((?:token|key|secret|password)\s*[=:]\s*)([^\s,;]+)/gi, "$1[redacted]");
}

function normalizeErrorDetail(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    return "";
  }
  return redactSensitiveText(
    String(value)
      .replace(/[\r\n\t]+/g, " ")
      .trim()
  ).slice(0, MAX_ERROR_DETAIL_LENGTH);
}

function readResponseErrorDetail(payload: unknown): string {
  const raw = Buffer.isBuffer(payload) ? payload.toString("utf8") : typeof payload === "string" ? payload : "";
  if (!raw.trim()) {
    return "";
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return normalizeErrorDetail(raw);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return normalizeErrorDetail(parsed);
  }

  const record = parsed as Record<string, unknown>;
  const details: string[] = [];
  const summaryKey = ["error", "message", "detail"].find((key) => normalizeErrorDetail(record[key]));
  if (summaryKey) {
    details.push(normalizeErrorDetail(record[summaryKey]));
  }
  // 失败响应中的错误码、播放地址和源信息对真机排查很关键；敏感键仍只记录脱敏占位符。
  for (const [key, value] of Object.entries(record)) {
    if (key === summaryKey || key === "statusCode") {
      continue;
    }
    const normalized = normalizeErrorDetail(value);
    if (!normalized) {
      continue;
    }
    details.push(`${key}=${sensitiveQueryKeyPattern.test(key) ? "[redacted]" : normalized}`);
  }
  return details.join("; ").slice(0, MAX_ERROR_DETAIL_LENGTH);
}

export function registerSystemLogHooks(app: FastifyInstance, logBuffer: SystemLogBuffer): void {
  const startedAtByRequest = new WeakMap<FastifyRequest, number>();
  const errorLoggedRequests = new WeakSet<FastifyRequest>();
  const responseErrorByRequest = new WeakMap<FastifyRequest, string>();

  app.addHook("onRequest", (request, _reply, done) => {
    startedAtByRequest.set(request, Date.now());
    done();
  });

  app.addHook("onResponse", (request, reply, done) => {
    recordResponseLog(logBuffer, request, reply);
    done();
  });

  app.addHook("onSend", (request, reply, payload, done) => {
    if (reply.statusCode >= 400) {
      responseErrorByRequest.set(request, readResponseErrorDetail(payload));
    }
    done(null, payload);
  });

  app.addHook("onError", (request, reply, error, done) => {
    const path = redactLogPath(request.url);
    const statusCode = reply.statusCode >= 400 ? reply.statusCode : 500;
    // Fastify 异常请求仍会进入 onResponse，这里标记后只保留带异常摘要的日志。
    errorLoggedRequests.add(request);
    const errorSummary = redactSensitiveText(readErrorMessage(error, "request failed"));
    const durationMs = Date.now() - (startedAtByRequest.get(request) ?? Date.now());
    logBuffer.append({
      durationMs,
      level: "error",
      message: `${request.method} ${path} ${statusCode} ${errorSummary}`,
      method: request.method,
      path,
      statusCode
    });
    app.log.error({ durationMs, err: error, error: errorSummary, method: request.method, path, statusCode }, "BaoTvBox request failed");
    done();
  });

  function recordResponseLog(buffer: SystemLogBuffer, request: FastifyRequest, reply: FastifyReply): void {
    if (errorLoggedRequests.has(request)) {
      return;
    }

    const path = redactLogPath(request.url);
    const statusCode = reply.statusCode;
    const error = responseErrorByRequest.get(request) ?? "";
    const durationMs = Date.now() - (startedAtByRequest.get(request) ?? Date.now());
    // 健康检查和遥控事件属于高频轮询；成功响应没有排障价值，只保留 4xx/5xx 失败详情。
    if (statusCode < 400 && isRoutinePollingRequest(request.url)) {
      return;
    }
    buffer.append({
      durationMs,
      level: logLevelForStatus(statusCode),
      message: `${request.method} ${path} ${statusCode}${error ? ` ${error}` : ""}`,
      method: request.method,
      path,
      statusCode
    });
    if (statusCode >= 500) {
      app.log.error({ durationMs, error, method: request.method, path, statusCode }, "BaoTvBox request failed");
    } else if (statusCode >= 400) {
      app.log.warn({ durationMs, error, method: request.method, path, statusCode }, "BaoTvBox request rejected");
    }
  }
}
