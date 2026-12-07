import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { chmod, mkdir, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { DrpyExecuteRequest, DrpyWorkerRequest, DrpyWorkerResponse } from "./protocol";
import { isDrpyOperation } from "./protocol";

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_WORKER_OUTPUT_BYTES = 7 * 1024 * 1024;
const MAX_QUEUE_SIZE = 32;
const MAX_STATEFUL_SOURCES = 200;
const WORKER_TIMEOUT_MS = 12_000;

interface QueueItem<T> {
  operation: () => Promise<T>;
  reject: (error: unknown) => void;
  resolve: (value: T) => void;
}

function safeTokenMatch(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

async function readJsonBody(request: IncomingMessage): Promise<DrpyExecuteRequest> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > MAX_REQUEST_BYTES) {
      throw new Error("DRPY 任务过大");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as DrpyExecuteRequest;
}

function validateRequest(input: DrpyExecuteRequest): void {
  if (!input || typeof input !== "object" || !isDrpyOperation(input.operation)) {
    throw new Error("DRPY 操作无效");
  }
  if (typeof input.sourceKey !== "string" || !input.sourceKey || input.sourceKey.length > 200) {
    throw new Error("DRPY 源标识无效");
  }
  if (!Array.isArray(input.args)) {
    throw new Error("DRPY 参数无效");
  }
  if (typeof input.ext !== "string" && (!input.ext || typeof input.ext !== "object" || Array.isArray(input.ext))) {
    throw new Error("DRPY 规则无效");
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "content-length": Buffer.byteLength(payload),
    "content-type": "application/json; charset=utf-8"
  });
  response.end(payload);
}

function createTaskQueue(concurrency: number) {
  const pending: QueueItem<DrpyWorkerResponse>[] = [];
  let active = 0;

  const drain = () => {
    while (active < concurrency && pending.length > 0) {
      const item = pending.shift();
      if (!item) return;
      active += 1;
      void item
        .operation()
        .then(item.resolve, item.reject)
        .finally(() => {
          active -= 1;
          drain();
        });
    }
  };

  return (operation: () => Promise<DrpyWorkerResponse>): Promise<DrpyWorkerResponse> => {
    if (pending.length >= MAX_QUEUE_SIZE) {
      return Promise.reject(new Error("DRPY 任务队列已满"));
    }
    return new Promise((resolve, reject) => {
      pending.push({ operation, reject, resolve });
      drain();
    });
  };
}

function runRuntimeWorker(input: DrpyWorkerRequest): Promise<DrpyWorkerResponse> {
  const workerPath = resolve(dirname(fileURLToPath(import.meta.url)), "runtimeWorker.js");
  return new Promise((resolveWorker, rejectWorker) => {
    const child = spawn(process.execPath, ["--experimental-vm-modules", "--max-old-space-size=96", workerPath], {
      env: {
        BAOTVBOX_DRPY_EGRESS_URL: process.env.BAOTVBOX_DRPY_EGRESS_URL ?? "",
        NODE_ENV: "production",
        NODE_NO_WARNINGS: "1"
      },
      stdio: ["pipe", "pipe", "ignore"]
    });
    const chunks: Buffer[] = [];
    let byteLength = 0;
    let settled = false;
    const timeoutId = setTimeout(() => {
      child.kill("SIGKILL");
      if (!settled) {
        settled = true;
        rejectWorker(new Error("DRPY 执行超时"));
      }
    }, WORKER_TIMEOUT_MS);
    timeoutId.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      byteLength += chunk.byteLength;
      if (byteLength > MAX_WORKER_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutId);
        rejectWorker(error);
      }
    });
    child.once("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (byteLength > MAX_WORKER_OUTPUT_BYTES) {
        rejectWorker(new Error("DRPY 执行结果过大"));
        return;
      }
      try {
        const output = JSON.parse(Buffer.concat(chunks).toString("utf8")) as DrpyWorkerResponse;
        if (output.error) {
          rejectWorker(new Error(output.error));
          return;
        }
        resolveWorker(output);
      } catch {
        rejectWorker(new Error("DRPY worker 返回了无效响应"));
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export function createDrpyRuntimeServer(options: { concurrency?: number; token?: string } = {}) {
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
  const token = options.token?.trim() ?? "";
  const schedule = createTaskQueue(concurrency);
  const localStates = new Map<string, Record<string, string>>();

  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method !== "POST" || request.url !== "/execute") {
      sendJson(response, 404, { error: "not found" });
      return;
    }
    const authorization = request.headers.authorization ?? "";
    const actualToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (token && !safeTokenMatch(actualToken, token)) {
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }

    try {
      const input = await readJsonBody(request);
      validateRequest(input);
      const output = await schedule(() => runRuntimeWorker({ ...input, localState: localStates.get(input.sourceKey) }));
      if (output.localState) {
        if (!localStates.has(input.sourceKey) && localStates.size >= MAX_STATEFUL_SOURCES) {
          const oldestKey = localStates.keys().next().value as string | undefined;
          if (oldestKey) localStates.delete(oldestKey);
        }
        localStates.delete(input.sourceKey);
        localStates.set(input.sourceKey, output.localState);
      }
      sendJson(response, 200, { result: output.result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "DRPY 执行失败";
      sendJson(response, message.includes("队列已满") ? 429 : 400, { error: message });
    }
  });
}

export async function startDrpyRuntimeService(): Promise<void> {
  const socketPath = process.env.BAOTVBOX_DRPY_SOCKET?.trim() ?? "";
  const port = Number.parseInt(process.env.BAOTVBOX_DRPY_PORT ?? "5758", 10);
  const concurrency = Number.parseInt(process.env.BAOTVBOX_DRPY_CONCURRENCY ?? "2", 10);
  const server = createDrpyRuntimeServer({ concurrency, token: process.env.BAOTVBOX_DRPY_TOKEN });

  if (socketPath) {
    await mkdir(dirname(socketPath), { recursive: true });
    await unlink(socketPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    if (socketPath) {
      server.listen(socketPath, resolveListen);
    } else {
      server.listen(port, "0.0.0.0", resolveListen);
    }
  });
  if (socketPath) {
    await chmod(socketPath, 0o660);
  }
  const listenAddress = socketPath ? `unix://${socketPath}` : `http://0.0.0.0:${port}`;
  console.info(
    `[baotvbox-drpy] 服务已就绪; 监听=${listenAddress}; 并发=${Math.max(1, Math.min(4, concurrency || 2))}; 鉴权=${process.env.BAOTVBOX_DRPY_TOKEN?.trim() ? "已启用" : "未启用"}`
  );
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) {
  try {
    await startDrpyRuntimeService();
  } catch (error) {
    console.error("[baotvbox-drpy] 服务启动失败", error);
    process.exitCode = 1;
  }
}
