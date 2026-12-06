import type { AndroidSpiderExecutor } from "./androidSpiderExecutor";
import type { SourceAdapter } from "./sourceAdapterRegistry";

/**
 * Android Spider 冷启动预热。
 *
 * 背景：Android 容器重建后的第一次解析实测要 42 秒（ReDroid 启动 + APK 拉起 +
 * 控制桥同步代理 + JAR 内首次加载源），而热态只有 11~15 秒。把这段一次性成本
 * 挪到主服务启动阶段，用户第一次点击播放就不会踩到客户端超时。
 *
 * 预热只做两件事：等桥就绪，然后对一个 Android 源执行一次分类请求。
 * 不写任何解析统计、不改源偏好，失败只记日志。
 */

export interface AndroidSpiderWarmupLogger {
  info(data: unknown, message?: string): unknown;
  warn(data: unknown, message?: string): unknown;
}

export interface AndroidSpiderWarmupOptions {
  enabled?: boolean;
  executor: AndroidSpiderExecutor;
  /** 首次探测前的等待时间，避开主服务自身启动高峰。 */
  initialDelayMs?: number;
  logger: AndroidSpiderWarmupLogger;
  /** 桥就绪轮询间隔。 */
  pollIntervalMs?: number;
  /** 等待桥就绪的最长时间，超时后放弃预热。 */
  readyTimeoutMs?: number;
  resolveAdapter: () => Promise<SourceAdapter | undefined>;
  /** 单次预热失败后的重试间隔。 */
  retryDelayMs?: number;
  /** 预热执行的最大尝试次数。 */
  warmAttempts?: number;
}

export interface AndroidSpiderWarmupHandle {
  stop(): void;
}

const DEFAULT_INITIAL_DELAY_MS = 3_000;
const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_READY_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_RETRY_DELAY_MS = 5_000;
const DEFAULT_WARM_ATTEMPTS = 3;

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : String(error);
}

export function startAndroidSpiderWarmup(options: AndroidSpiderWarmupOptions): AndroidSpiderWarmupHandle {
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const warmAttempts = Math.max(1, options.warmAttempts ?? DEFAULT_WARM_ATTEMPTS);

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelPendingSleep: (() => void) | undefined;
  const controller = new AbortController();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    // 唤醒正在等待的 sleep，避免预热任务在关闭后永久挂起。
    cancelPendingSleep?.();
    cancelPendingSleep = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
    controller.abort(new Error("Android Spider 预热已取消"));
  };

  if (options.enabled === false) {
    return { stop };
  }

  const sleep = (delayMs: number): Promise<void> =>
    new Promise((resolve) => {
      if (stopped) {
        resolve();
        return;
      }
      const finish = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
        cancelPendingSleep = undefined;
        resolve();
      };
      cancelPendingSleep = finish;
      timer = setTimeout(finish, Math.max(0, delayMs));
      timer.unref?.();
    });

  const readRuntimeState = async (): Promise<string> => {
    try {
      if (options.executor.getRuntimeState) {
        return await options.executor.getRuntimeState();
      }
      if (options.executor.isReady) {
        return (await options.executor.isReady()) ? "ready" : "starting";
      }
      return "ready";
    } catch (error: unknown) {
      options.logger.warn({ err: error, reason: errorMessage(error) }, "android spider warmup health probe failed");
      return "starting";
    }
  };

  const waitForReady = async (): Promise<boolean> => {
    const deadline = Date.now() + readyTimeoutMs;
    while (!stopped && Date.now() < deadline) {
      if ((await readRuntimeState()) === "ready") return true;
      await sleep(pollIntervalMs);
    }
    return false;
  };

  const warmOnce = async (adapter: SourceAdapter, sourceId: string): Promise<void> => {
    await adapter.listCategories(sourceId, controller.signal);
  };

  const run = async (): Promise<void> => {
    const startedAt = Date.now();
    if (!(await waitForReady())) {
      options.logger.warn({ readyTimeoutMs }, "android spider warmup skipped: bridge not ready");
      return;
    }
    const readyElapsedMs = Date.now() - startedAt;

    const adapter = await options.resolveAdapter();
    if (!adapter) {
      options.logger.info({ readyElapsedMs }, "android spider warmup skipped: no subscription adapter");
      return;
    }

    let sources;
    try {
      sources = await adapter.listSources(controller.signal);
    } catch (error: unknown) {
      options.logger.warn({ err: error, reason: errorMessage(error) }, "android spider warmup skipped: source list failed");
      return;
    }

    const androidSources = sources.filter((source) => source.runtime === "android-spider");
    const target = androidSources.find((source) => source.enabled !== false) ?? androidSources[0];
    if (!target) {
      options.logger.info({ readyElapsedMs, sourceCount: sources.length }, "android spider warmup skipped: no android source");
      return;
    }

    for (let attempt = 1; attempt <= warmAttempts; attempt += 1) {
      if (stopped) return;
      const attemptStartedAt = Date.now();
      try {
        await warmOnce(adapter, target.id);
        options.logger.info(
          {
            attempt,
            elapsedMs: Date.now() - attemptStartedAt,
            readyElapsedMs,
            sourceId: target.id,
            sourceName: target.name
          },
          "android spider warmup completed"
        );
        return;
      } catch (error: unknown) {
        options.logger.warn({ attempt, err: error, reason: errorMessage(error), sourceId: target.id }, "android spider warmup attempt failed");
        if (attempt < warmAttempts) {
          await sleep(retryDelayMs);
        }
      }
    }
    options.logger.warn({ sourceId: target.id, warmAttempts }, "android spider warmup gave up");
  };

  timer = setTimeout(
    () => {
      timer = undefined;
      if (stopped) return;
      void run().catch((error: unknown) => {
        options.logger.warn({ err: error, reason: errorMessage(error) }, "android spider warmup crashed");
      });
    },
    Math.max(0, initialDelayMs)
  );
  timer.unref?.();

  return { stop };
}
