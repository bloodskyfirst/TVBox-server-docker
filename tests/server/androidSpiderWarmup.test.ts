import { describe, expect, it, vi } from "vitest";
import type { AndroidSpiderExecutor } from "../../src/server/androidSpiderExecutor";
import { startAndroidSpiderWarmup } from "../../src/server/androidSpiderWarmup";
import type { SourceAdapter } from "../../src/server/sourceAdapterRegistry";
import type { Source } from "../../src/shared/media";

function createSource(overrides: Partial<Source> & Pick<Source, "id">): Source {
  return {
    enabled: true,
    name: overrides.id,
    type: "tvbox2",
    ...overrides
  };
}

function createAdapter(sources: Source[], listCategories = vi.fn(async () => [])) {
  return {
    adapter: { listCategories, listSources: vi.fn(async () => sources) } as unknown as SourceAdapter,
    listCategories
  };
}

function createLogger() {
  const info = vi.fn();
  const warn = vi.fn();
  return { info, logger: { info, warn }, warn };
}

describe("android spider warmup", () => {
  it("waits for the bridge and warms the first enabled android source", async () => {
    const states = ["starting", "starting", "ready"];
    const executor = {
      getRuntimeState: vi.fn(async () => states.shift() ?? "ready")
    } as unknown as AndroidSpiderExecutor;
    const { adapter, listCategories } = createAdapter([
      createSource({ enabled: false, id: "disabled", runtime: "android-spider" }),
      createSource({ id: "android-ok", runtime: "android-spider" }),
      createSource({ id: "http-source", runtime: "http" })
    ]);
    const { info, logger } = createLogger();
    const completed = new Promise<void>((resolve) => {
      info.mockImplementation((_data: unknown, message?: string) => {
        if (message === "android spider warmup completed") resolve();
      });
    });

    const handle = startAndroidSpiderWarmup({
      executor,
      initialDelayMs: 1,
      logger,
      pollIntervalMs: 1,
      readyTimeoutMs: 5_000,
      resolveAdapter: async () => adapter,
      retryDelayMs: 1
    });

    await completed;
    handle.stop();

    expect(executor.getRuntimeState).toHaveBeenCalledTimes(3);
    expect(listCategories).toHaveBeenCalledTimes(1);
    expect(listCategories).toHaveBeenCalledWith("android-ok", expect.any(AbortSignal));
  });

  it("retries a failed warmup and gives up without throwing", async () => {
    const executor = { getRuntimeState: vi.fn(async () => "ready") } as unknown as AndroidSpiderExecutor;
    const listCategories = vi.fn(async () => {
      throw new Error("Android Spider 执行失败：源超时");
    });
    const { adapter } = createAdapter([createSource({ id: "android-ok", runtime: "android-spider" })], listCategories);
    const { logger, warn } = createLogger();
    const gaveUp = new Promise<void>((resolve) => {
      warn.mockImplementation((_data: unknown, message?: string) => {
        if (message === "android spider warmup gave up") resolve();
      });
    });

    const handle = startAndroidSpiderWarmup({
      executor,
      initialDelayMs: 1,
      logger,
      pollIntervalMs: 1,
      readyTimeoutMs: 5_000,
      resolveAdapter: async () => adapter,
      retryDelayMs: 1,
      warmAttempts: 2
    });

    await gaveUp;
    handle.stop();

    expect(listCategories).toHaveBeenCalledTimes(2);
  });

  it("skips warmup when the subscription has no android source", async () => {
    const executor = { getRuntimeState: vi.fn(async () => "ready") } as unknown as AndroidSpiderExecutor;
    const { adapter, listCategories } = createAdapter([createSource({ id: "http-source", runtime: "http" })]);
    const { info, logger } = createLogger();
    const skipped = new Promise<void>((resolve) => {
      info.mockImplementation((_data: unknown, message?: string) => {
        if (message === "android spider warmup skipped: no android source") resolve();
      });
    });

    const handle = startAndroidSpiderWarmup({
      executor,
      initialDelayMs: 1,
      logger,
      pollIntervalMs: 1,
      readyTimeoutMs: 5_000,
      resolveAdapter: async () => adapter
    });

    await skipped;
    handle.stop();

    expect(listCategories).not.toHaveBeenCalled();
  });

  it("does nothing after stop", async () => {
    const executor = { getRuntimeState: vi.fn(async () => "ready") } as unknown as AndroidSpiderExecutor;
    const { adapter, listCategories } = createAdapter([createSource({ id: "android-ok", runtime: "android-spider" })]);
    const { logger } = createLogger();

    const handle = startAndroidSpiderWarmup({
      executor,
      initialDelayMs: 5,
      logger,
      pollIntervalMs: 1,
      readyTimeoutMs: 5_000,
      resolveAdapter: async () => adapter
    });
    handle.stop();

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(executor.getRuntimeState).not.toHaveBeenCalled();
    expect(listCategories).not.toHaveBeenCalled();
  });

  it("does not start when disabled", async () => {
    const executor = { getRuntimeState: vi.fn(async () => "ready") } as unknown as AndroidSpiderExecutor;
    const { adapter, listCategories } = createAdapter([createSource({ id: "android-ok", runtime: "android-spider" })]);
    const { logger } = createLogger();

    const handle = startAndroidSpiderWarmup({
      enabled: false,
      executor,
      initialDelayMs: 1,
      logger,
      resolveAdapter: async () => adapter
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.stop();

    expect(executor.getRuntimeState).not.toHaveBeenCalled();
    expect(listCategories).not.toHaveBeenCalled();
  });
});
