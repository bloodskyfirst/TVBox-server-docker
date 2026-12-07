import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { join } from "node:path";
import type { PlaybackProgress } from "../shared/media";
import {
  normalizePlaybackPreferences,
  normalizeSubscriptions,
  normalizeSubscriptionType,
  normalizeTvUiPreferences,
  normalizeUpdatePreferences,
  SUBSCRIPTION_ID_HEADER,
  SUBSCRIPTION_URL_HEADER,
  type AppSettings,
  type AndroidSpiderRequirementReport,
  type AndroidSpiderRuntimeStatus,
  type Subscription,
  type SubscriptionConfigProfile,
  type SubscriptionHealthStatus,
  type SubscriptionKind,
  type SubscriptionProbeNotice,
  type SubscriptionSourceTypeCounts,
  type SubscriptionType
} from "../shared/settings";
import type { BaoTvBoxConfig } from "./config";
import { registerContentSourceRoutes } from "./contentSourceRoutes";
import { registerDiagnosticsRoutes } from "./diagnosticsRoutes";
import { AndroidSpiderServiceExecutor, type AndroidSpiderExecutor } from "./androidSpiderExecutor";
import { startAndroidSpiderWarmup } from "./androidSpiderWarmup";
import { DefaultCloudDriveService } from "./cloudDriveService";
import { DrpyServiceExecutor, type DrpyExecutor } from "./drpyExecutor";
import { createIndirectPlayResolver } from "./indirectPlayResolver";
import { TitleSuggestionSyncService } from "./titleSuggestionSync";
import { FfmpegBrowserStreamTranscoder } from "./liveTranscoder";
import { registerLibraryStateRoutes } from "./libraryStateRoutes";
import { registerReleaseUpdateRoutes } from "./releaseUpdateRoutes";
import { buildOmniboxSubscriptionUrl, TvBox2Adapter } from "./omnibox/tvbox2";
import { TvBoxConfigNoticeError } from "./omnibox/tvboxConfig";
import { fetchTvBoxWarehouse, reconcileWarehouseSubscriptions, type TvBoxWarehouseEntry } from "./omnibox/tvboxWarehouse";
import { DisabledPlayer } from "./player/disabled";
import { createPlayerRouteState, stopPlayerRouteResources } from "./playbackRuntime";
import { registerPlayerRoutes } from "./playerRoutes";
import type { AdapterRequestContext, ProgressStore, RouteDependencies } from "./routeContracts";
import { readHeaderString, readString } from "./routeReaders";
import { registerSettingsRoutes } from "./settingsRoutes";
import { registerStreamRoutes } from "./streamRoutes";
import { registerSubscriptionDecryptRoutes } from "./subscriptionDecryptRoutes";
import { registerT4Routes } from "./t4Routes";
import { scheduleDailySourceCatalogPrewarm, SourceCatalogCache, type SourceCatalogPrewarmReport, type SourceCatalogWarmupInput } from "./sourceCatalogCache";
import { createDefaultSourceAdapterRegistry, type SourceAdapter } from "./sourceAdapterRegistry";
import { detectRemoteSubscriptionKind } from "./subscriptionDetection";
import { SqliteAppStore } from "./storage/sqliteStore";
import { registerSystemLogHooks, SystemLogBuffer } from "./systemLogs";

export type { RouteDependencies } from "./routeContracts";

const SUBSCRIPTION_PROBE_TIMEOUT_MS = 8000;
const WAREHOUSE_REQUIREMENT_PROBE_CONCURRENCY = 4;
const WAREHOUSE_REQUIREMENT_PROBE_LIMIT = 24;
const SOURCE_CATALOG_WARMUP_CONCURRENCY = 3;

type SelectedSubscription = Pick<Subscription, "id" | "kind" | "parentId" | "type" | "url"> & { cacheable?: boolean };

function signalError(signal: AbortSignal, fallbackMessage: string): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  return new Error(typeof signal.reason === "string" && signal.reason ? signal.reason : fallbackMessage);
}

function waitForAbortSignal<T>(operation: Promise<T>, signal: AbortSignal, fallbackMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => {
      settle(() => reject(signalError(signal, fallbackMessage)));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    );
    if (signal.aborted) {
      onAbort();
    }
  });
}

export async function registerRoutes(app: FastifyInstance, config: BaoTvBoxConfig, dependencies: RouteDependencies = {}): Promise<void> {
  const configuredAndroidSpiderExecutor: AndroidSpiderExecutor | undefined = config.androidSpider.serviceUrl
    ? new AndroidSpiderServiceExecutor({
        serviceUrl: config.androidSpider.serviceUrl,
        timeoutMs: config.androidSpider.timeoutMs,
        token: config.androidSpider.token
      })
    : undefined;
  const androidSpiderExecutor = dependencies.androidSpiderExecutor ?? configuredAndroidSpiderExecutor;
  const configuredDrpyExecutor: DrpyExecutor | undefined =
    config.drpy.socketPath || config.drpy.serviceUrl
      ? new DrpyServiceExecutor({
          serviceUrl: config.drpy.serviceUrl,
          socketPath: config.drpy.socketPath,
          timeoutMs: config.drpy.timeoutMs,
          token: config.drpy.token
        })
      : undefined;
  const drpyExecutor = dependencies.drpyExecutor ?? configuredDrpyExecutor;
  const cloudDriveService = new DefaultCloudDriveService({
    credentialFile: join(config.dataDir, "cloud-drive-credentials.json")
  });
  // 分享页、无扩展名媒体和需要网页解析的地址共用同一解析器，避免两个播放入口行为漂移。
  const indirectPlayResolver = dependencies.indirectPlayResolver ?? createIndirectPlayResolver();
  const defaultAdapter =
    dependencies.adapter ??
    new TvBox2Adapter({
      androidSpiderExecutor,
      baseUrl: config.omnibox.baseUrl,
      cloudDriveResolver: cloudDriveService,
      drpyExecutor,
      subscriptionId: config.omnibox.subscriptionId,
      subscriptionUrl: config.omnibox.subscriptionUrl,
      token: config.omnibox.token
    });
  // 纯 API 网关：视频解码由客户端完成，服务端不再启动 mpv 本地播放进程。
  const player = dependencies.player ?? new DisabledPlayer();
  const browserStreamTranscoder =
    dependencies.liveTranscoder ??
    new FfmpegBrowserStreamTranscoder({
      ffmpegBinary: config.player.ffmpegBinary,
      outputRoot: join(config.dataDir, "live-streams")
    });
  const appStore =
    dependencies.appStore ??
    new SqliteAppStore(join(config.dataDir, "baotvbox.sqlite"), {
      initialSubscriptionUrls: config.omnibox.subscriptionUrls
    });
  const sourceCatalogCache = dependencies.sourceCatalogCache ?? new SourceCatalogCache();
  const systemLogBuffer = dependencies.systemLogBuffer ?? new SystemLogBuffer();
  registerSystemLogHooks(app, systemLogBuffer);
  const sourceAdapterRegistry =
    dependencies.sourceAdapterRegistry ?? createDefaultSourceAdapterRegistry({ androidSpiderExecutor, cloudDriveResolver: cloudDriveService, drpyExecutor });
  // 所有路由共用这一份 adapter 缓存，订阅变更时由设置路由通过回调统一失效。
  const subscriptionAdapterCache = new Map<string, SourceAdapter>();
  const subscriptionAdapterFor = (type: SubscriptionType, kind: SubscriptionKind, subscriptionUrl: string): SourceAdapter => {
    const cacheKey = JSON.stringify([type, kind, subscriptionUrl]);
    const cached = subscriptionAdapterCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // factory 抛错时不写缓存；只有完整创建的 adapter 才能被后续请求复用。
    const adapter = sourceAdapterRegistry.create(type, { subscriptionKind: kind, subscriptionUrl });
    subscriptionAdapterCache.set(cacheKey, adapter);
    return adapter;
  };
  const clearSubscriptionAdapterCache = () => {
    subscriptionAdapterCache.clear();
  };
  let subscriptionMutationTail: Promise<void> = Promise.resolve();
  const runSubscriptionMutation = <T>(operation: () => Promise<T>): Promise<T> => {
    // 保存和同步回写共用一条串行队列，确保“读取最新值并合并”不会被同进程内的保存请求穿插覆盖。
    const result = subscriptionMutationTail.then(operation, operation);
    subscriptionMutationTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };
  const progressStore =
    dependencies.progressStore ??
    ({
      list: () => appStore.listPlaybackProgress(),
      save: (progress: PlaybackProgress) => appStore.savePlaybackProgress(progress)
    } satisfies ProgressStore);
  const configSubscriptionUrl = config.omnibox.subscriptionUrl || buildOmniboxSubscriptionUrl(config.omnibox);
  const playerRouteState = createPlayerRouteState();
  const toEffectiveSettings = (settings: AppSettings): AppSettings => {
    const subscriptionType = normalizeSubscriptionType(settings.subscriptionType, { fallback: true });
    const subscriptionUrl = settings.subscriptionUrl || configSubscriptionUrl;
    return {
      ...settings,
      playbackPreferences: normalizePlaybackPreferences(settings.playbackPreferences),
      subscriptions: normalizeSubscriptions(settings.subscriptions, {
        legacyType: subscriptionType,
        legacyUrl: subscriptionUrl
      }),
      subscriptionType,
      subscriptionUrl,
      tvUiPreferences: normalizeTvUiPreferences(settings.tvUiPreferences),
      updatePreferences: normalizeUpdatePreferences(settings.updatePreferences)
    };
  };
  const selectPrimarySubscription = (settings: AppSettings): SelectedSubscription => {
    const primarySubscription =
      settings.subscriptions.find((subscription) => subscription.enabled && subscription.kind !== "warehouse" && subscription.url) ??
      settings.subscriptions.find((subscription) => subscription.enabled && subscription.url) ??
      settings.subscriptions.find((subscription) => subscription.kind !== "warehouse" && subscription.url) ??
      settings.subscriptions.find((subscription) => subscription.url);
    if (primarySubscription?.url) {
      return {
        id: primarySubscription.id,
        kind: primarySubscription.kind,
        parentId: primarySubscription.parentId,
        type: primarySubscription.type,
        url: primarySubscription.url
      };
    }
    return {
      id: "default",
      kind: "single",
      type: settings.subscriptionType,
      url: settings.subscriptionUrl
    };
  };
  const readEffectiveSettings = async (): Promise<AppSettings> => {
    const settings = await appStore.readSettings();
    return toEffectiveSettings(settings);
  };
  const androidSpiderRequirement = async (sourceCount: number, scanComplete: boolean): Promise<AndroidSpiderRequirementReport | undefined> => {
    if (sourceCount <= 0) {
      return undefined;
    }
    const configured = Boolean(androidSpiderExecutor);
    const state = !androidSpiderExecutor
      ? "disabled"
      : androidSpiderExecutor.getRuntimeState
        ? await androidSpiderExecutor.getRuntimeState()
        : androidSpiderExecutor.isReady
          ? (await androidSpiderExecutor.isReady())
            ? "ready"
            : "starting"
          : "ready";
    return { configured, ready: state === "ready", scanComplete, sourceCount, state };
  };
  const readAndroidSpiderStatus = async (): Promise<AndroidSpiderRuntimeStatus> => {
    if (!androidSpiderExecutor) {
      return { configured: false, ready: false, state: "disabled" };
    }
    const state = androidSpiderExecutor.getRuntimeState
      ? await androidSpiderExecutor.getRuntimeState()
      : androidSpiderExecutor.isReady
        ? (await androidSpiderExecutor.isReady())
          ? "ready"
          : "starting"
        : "ready";
    return { configured: true, ready: state === "ready", state };
  };
  const emptySourceTypes = (): SubscriptionSourceTypeCounts => ({
    androidSpider: 0,
    cms: 0,
    drpy: 0,
    httpSpider: 0,
    live: 0,
    unsupported: 0
  });
  const addSourceTypes = (target: SubscriptionSourceTypeCounts, source?: SubscriptionSourceTypeCounts) => {
    if (!source) {
      return;
    }
    target.androidSpider += source.androidSpider;
    target.cms += source.cms;
    target.drpy += source.drpy;
    target.httpSpider += source.httpSpider;
    target.live += source.live;
    target.unsupported += source.unsupported;
  };
  const inspectWarehouseRequirements = async (
    warehouseEntries: TvBoxWarehouseEntry[],
    signal: AbortSignal
  ): Promise<{
    androidSpiderSourceCount: number;
    notice?: SubscriptionProbeNotice;
    scanComplete: boolean;
    sourceTypes?: SubscriptionSourceTypeCounts;
  }> => {
    const entries = warehouseEntries.slice(0, WAREHOUSE_REQUIREMENT_PROBE_LIMIT);
    let cursor = 0;
    let androidSpiderSourceCount = 0;
    let failedCount = 0;
    let notice: SubscriptionProbeNotice | undefined;
    const sourceTypes = emptySourceTypes();
    let hasSourceTypes = false;
    const worker = async () => {
      while (!signal.aborted) {
        const index = cursor;
        cursor += 1;
        const entry = entries[index];
        if (!entry) {
          return;
        }
        try {
          const adapter = subscriptionAdapterFor("tvbox2", "single", entry.url);
          const inspection = await adapter.inspectSubscription?.(signal);
          androidSpiderSourceCount += inspection?.androidSpiderSourceCount ?? 0;
          hasSourceTypes ||= Boolean(inspection?.sourceTypes);
          addSourceTypes(sourceTypes, inspection?.sourceTypes);
        } catch (error: unknown) {
          failedCount += 1;
          if (!notice && error instanceof TvBoxConfigNoticeError) {
            notice = error.notice;
          }
        }
      }
    };
    const workerCount = Math.min(WAREHOUSE_REQUIREMENT_PROBE_CONCURRENCY, entries.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return {
      androidSpiderSourceCount,
      ...(notice ? { notice } : {}),
      scanComplete: !signal.aborted && failedCount === 0 && entries.length === warehouseEntries.length,
      ...(hasSourceTypes ? { sourceTypes } : {})
    };
  };
  const probeSubscription = async (
    subscription: Subscription
  ): Promise<{
    androidSpider?: AndroidSpiderRequirementReport;
    configProfile?: SubscriptionConfigProfile;
    notice?: SubscriptionProbeNotice;
    scanComplete: boolean;
    sourceCount: number;
    sourceTypes?: SubscriptionSourceTypeCounts;
    warehouseEntries?: TvBoxWarehouseEntry[];
  }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort(new Error("订阅连接超时"));
    }, SUBSCRIPTION_PROBE_TIMEOUT_MS);
    timeoutId.unref?.();
    try {
      if (subscription.kind === "warehouse") {
        const warehouseEntries = await waitForAbortSignal(
          fetchTvBoxWarehouse(subscription.url, { signal: controller.signal }),
          controller.signal,
          "订阅连接超时"
        );
        const inspection = await inspectWarehouseRequirements(warehouseEntries, controller.signal);
        // 多仓扫描可能刚好耗尽 8 秒预算；Spider 健康检查有自己的短超时，不能复用已取消的订阅信号。
        const androidSpider = await androidSpiderRequirement(inspection.androidSpiderSourceCount, inspection.scanComplete);
        return {
          ...(androidSpider ? { androidSpider } : {}),
          ...(inspection.notice ? { notice: inspection.notice } : {}),
          scanComplete: inspection.scanComplete,
          sourceCount: warehouseEntries.length,
          ...(inspection.sourceTypes ? { sourceTypes: inspection.sourceTypes } : {}),
          warehouseEntries
        };
      }

      const adapter = dependencies.adapter ? defaultAdapter : subscriptionAdapterFor(subscription.type, subscription.kind, subscription.url);
      if (subscription.kind === "live") {
        const channels = await waitForAbortSignal(adapter.listLiveChannels(), controller.signal, "订阅连接超时");
        return { scanComplete: true, sourceCount: channels.length, sourceTypes: { ...emptySourceTypes(), live: channels.length } };
      }
      const sources = await waitForAbortSignal(adapter.listSources(controller.signal), controller.signal, "订阅连接超时");
      const inspection = await adapter.inspectSubscription?.(controller.signal);
      const androidSpider = await androidSpiderRequirement(inspection?.androidSpiderSourceCount ?? 0, true);
      return {
        ...(androidSpider ? { androidSpider } : {}),
        ...(inspection?.configProfile ? { configProfile: inspection.configProfile } : {}),
        scanComplete: true,
        sourceCount: sources.length,
        ...(inspection?.sourceTypes ? { sourceTypes: inspection.sourceTypes } : {})
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };
  const probeSubscriptionDraft = async (url: string, type: SubscriptionType) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error("订阅连接超时")), SUBSCRIPTION_PROBE_TIMEOUT_MS);
    timeoutId.unref?.();
    let detectedKind: SubscriptionKind;
    try {
      detectedKind = await detectRemoteSubscriptionKind(url, {
        fetchImpl: dependencies.subscriptionProbeFetch,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeoutId);
    }

    const result = await probeSubscription({
      enabled: true,
      healthStatus: "unknown",
      id: "draft-probe",
      kind: detectedKind,
      lastSyncAt: "",
      name: "待保存订阅",
      type,
      url
    });
    return { ...result, detectedKind };
  };
  const saveSubscriptionHealthIfCurrent = async (
    expected: Subscription,
    healthStatus: SubscriptionHealthStatus,
    lastSyncAt: string,
    warehouseEntries?: TvBoxWarehouseEntry[]
  ): Promise<boolean> =>
    runSubscriptionMutation(async () => {
      const latestSettings = await readEffectiveSettings();
      const latestSubscription = latestSettings.subscriptions.find((item) => item.id === expected.id);
      // 删除、换类型或换 URL 都表示用户已作出新决定，旧探测结果不能再回写。
      if (
        !latestSubscription ||
        latestSubscription.kind !== expected.kind ||
        latestSubscription.type !== expected.type ||
        latestSubscription.url !== expected.url
      ) {
        return false;
      }

      let nextSubscriptions = latestSettings.subscriptions.map((subscription) =>
        subscription.id === expected.id
          ? {
              ...subscription,
              healthStatus,
              lastSyncAt
            }
          : subscription
      );
      if (expected.kind === "warehouse" && warehouseEntries) {
        const updatedParent = nextSubscriptions.find((subscription) => subscription.id === expected.id);
        if (!updatedParent) {
          return false;
        }
        nextSubscriptions = reconcileWarehouseSubscriptions(nextSubscriptions, updatedParent, warehouseEntries);
      }

      await appStore.saveSubscriptions(nextSubscriptions);
      return true;
    });
  const readRequestSubscriptionId = (request: FastifyRequest): string => {
    const query = (request.query ?? {}) as { subscriptionId?: unknown };
    return readString(query.subscriptionId) || readHeaderString(request.headers[SUBSCRIPTION_ID_HEADER]);
  };
  const selectSubscriptionForRequest = (
    settings: AppSettings,
    request: FastifyRequest,
    reply: FastifyReply,
    subscriptionIdOverride?: string
  ): SelectedSubscription | undefined => {
    const subscriptionId = subscriptionIdOverride || readRequestSubscriptionId(request);
    const headerSubscriptionUrl = readHeaderString(request.headers[SUBSCRIPTION_URL_HEADER]);
    if (headerSubscriptionUrl) {
      return {
        cacheable: false,
        id: subscriptionId || "request-header",
        kind: "single",
        type: settings.subscriptionType,
        url: headerSubscriptionUrl
      };
    }
    if (subscriptionId) {
      const subscription = settings.subscriptions.find((item) => item.id === subscriptionId);
      if (!subscription?.url) {
        reply.code(404);
        return undefined;
      }
      return {
        id: subscription.id,
        kind: subscription.kind,
        parentId: subscription.parentId,
        type: subscription.type,
        url: subscription.url
      };
    }

    return selectPrimarySubscription(settings);
  };
  const adapterContextFromSubscription = (subscription: SelectedSubscription, onInvalid?: () => void): AdapterRequestContext | undefined => {
    if (!subscription.url) {
      return {
        adapter: defaultAdapter,
        cacheScope: "default-config",
        kind: subscription.kind,
        parentId: subscription.parentId,
        subscriptionId: subscription.id
      };
    }

    try {
      const adapter =
        subscription.cacheable === false
          ? sourceAdapterRegistry.create(subscription.type, {
              subscriptionKind: subscription.kind,
              subscriptionUrl: subscription.url
            })
          : subscriptionAdapterFor(subscription.type, subscription.kind, subscription.url);
      return {
        adapter,
        cacheScope: `${subscription.id}:${subscription.url}`,
        kind: subscription.kind,
        parentId: subscription.parentId,
        subscriptionId: subscription.id
      };
    } catch {
      onInvalid?.();
      return undefined;
    }
  };
  const adapterContextForRequest = async (
    request: FastifyRequest,
    reply: FastifyReply,
    subscriptionIdOverride?: string
  ): Promise<AdapterRequestContext | undefined> => {
    if (dependencies.adapter) {
      return { adapter: defaultAdapter, cacheScope: "dependency-adapter", kind: "single", subscriptionId: "default" };
    }

    const settings = await readEffectiveSettings();
    const subscription = selectSubscriptionForRequest(settings, request, reply, subscriptionIdOverride);
    if (!subscription) {
      return undefined;
    }

    return adapterContextFromSubscription(subscription, () => reply.code(400));
  };
  const adapterContextForSubscription = async (subscriptionId?: string): Promise<AdapterRequestContext | undefined> => {
    if (dependencies.adapter) {
      return { adapter: defaultAdapter, cacheScope: "dependency-adapter", kind: "single", subscriptionId: "default" };
    }

    const settings = await readEffectiveSettings();
    const safeSubscriptionId = subscriptionId?.trim();
    const subscription = safeSubscriptionId ? settings.subscriptions.find((item) => item.id === safeSubscriptionId) : selectPrimarySubscription(settings);
    return subscription ? adapterContextFromSubscription(subscription) : undefined;
  };
  const adapterForRequest = async (request: FastifyRequest, reply: FastifyReply, subscriptionIdOverride?: string): Promise<SourceAdapter | undefined> =>
    (await adapterContextForRequest(request, reply, subscriptionIdOverride))?.adapter;
  const adapterContextsForSourceCatalog = async (request: FastifyRequest, reply: FastifyReply): Promise<AdapterRequestContext[]> => {
    if (dependencies.adapter || readRequestSubscriptionId(request) || request.headers[SUBSCRIPTION_URL_HEADER]) {
      const context = await adapterContextForRequest(request, reply);
      return context ? [context] : [];
    }

    const settings = await readEffectiveSettings();
    const contentSubscriptions = settings.subscriptions.filter((subscription) => subscription.kind !== "warehouse" && subscription.url);
    const enabledSubscriptions = contentSubscriptions.filter((subscription) => subscription.enabled && subscription.healthStatus !== "error");
    if (enabledSubscriptions.length === 0) {
      // 已配置但停用或异常的订阅不能通过旧版默认订阅回退重新进入聚合；保留配置，等待用户启用或复测恢复。
      if (contentSubscriptions.length > 0) {
        return [];
      }
      const context = await adapterContextForRequest(request, reply);
      return context ? [context] : [];
    }

    return enabledSubscriptions.map((subscription) => ({
      adapter: subscriptionAdapterFor(subscription.type, subscription.kind, subscription.url),
      cacheScope: `${subscription.id}:${subscription.url}`,
      kind: subscription.kind,
      parentId: subscription.parentId,
      subscriptionId: subscription.id
    }));
  };
  const adapterContextForBackgroundSync = async (): Promise<AdapterRequestContext | undefined> => adapterContextForSubscription();
  const adapterForBackgroundSync = async (): Promise<SourceAdapter | undefined> => (await adapterContextForBackgroundSync())?.adapter;
  const titleSuggestionService =
    dependencies.titleSuggestionService ??
    new TitleSuggestionSyncService({
      appStore,
      dataDir: config.dataDir,
      logger: {
        error: (data, message) => app.log.error(data, message),
        info: (data, message) => app.log.info(data, message),
        warn: (data, message) => app.log.warn(data, message)
      },
      resolveAdapter: adapterForBackgroundSync,
      titleSuggestions: config.titleSuggestions
    });
  await titleSuggestionService.start?.();
  const logSourceCatalogPrewarmReport = (report: SourceCatalogPrewarmReport, action: string) => {
    if (report.errors.length > 0) {
      app.log.warn({ errors: report.errors }, `source catalog ${action} completed with errors`);
    }
  };
  const sourceCatalogPrewarmAbortController = new AbortController();
  const warmSourceCatalogCacheIfMissing = async () => {
    const context = await adapterContextForBackgroundSync();
    if (!context) {
      return;
    }

    const report = await sourceCatalogCache.warmTodayIfMissing(context.cacheScope, context.adapter, appStore, {
      signal: sourceCatalogPrewarmAbortController.signal,
      subscriptionId: context.subscriptionId
    });
    logSourceCatalogPrewarmReport(report, "startup warmup");
  };
  const refreshSourceCatalogCache = async () => {
    const context = await adapterContextForBackgroundSync();
    if (!context) {
      return;
    }

    const report = await sourceCatalogCache.refreshToday(context.cacheScope, context.adapter, appStore, {
      signal: sourceCatalogPrewarmAbortController.signal,
      subscriptionId: context.subscriptionId
    });
    logSourceCatalogPrewarmReport(report, "daily refresh");
  };
  let startupSourceCatalogPrewarmTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelSourceCatalogPrewarm: (() => void) | undefined;
  const sourceCatalogPrewarmTasks = new Set<Promise<void>>();
  const trackSourceCatalogPrewarm = (task: Promise<void>): Promise<void> => {
    const trackedTask = task.finally(() => {
      sourceCatalogPrewarmTasks.delete(trackedTask);
    });
    sourceCatalogPrewarmTasks.add(trackedTask);
    return trackedTask;
  };
  const sourceCatalogWarmupQueue: SourceCatalogWarmupInput[] = [];
  let activeSourceCatalogWarmups = 0;
  let acceptSourceCatalogWarmups = true;
  const drainSourceCatalogWarmupQueue = () => {
    while (acceptSourceCatalogWarmups && activeSourceCatalogWarmups < SOURCE_CATALOG_WARMUP_CONCURRENCY && sourceCatalogWarmupQueue.length > 0) {
      const input = sourceCatalogWarmupQueue.shift();
      if (!input) {
        return;
      }

      activeSourceCatalogWarmups += 1;
      const task = trackSourceCatalogPrewarm(
        (async () => {
          const context = await adapterContextForSubscription(input.subscriptionId);
          if (!context) {
            return;
          }
          const report = await sourceCatalogCache.warmSource(context.cacheScope, context.adapter, appStore, input, {
            signal: sourceCatalogPrewarmAbortController.signal
          });
          logSourceCatalogPrewarmReport(report, "source enable warmup");
        })()
      );
      void task
        .catch((error: unknown) => {
          app.log.warn({ err: error, sourceId: input.sourceId, subscriptionId: input.subscriptionId }, "source catalog enable warmup failed");
        })
        .finally(() => {
          activeSourceCatalogWarmups -= 1;
          drainSourceCatalogWarmupQueue();
        });
    }
  };
  const enqueueSourceCatalogWarmup = (input: SourceCatalogWarmupInput) => {
    if (!acceptSourceCatalogWarmups) {
      return;
    }
    sourceCatalogWarmupQueue.push(input);
    drainSourceCatalogWarmupQueue();
  };
  if (!dependencies.disableSourceCatalogPrewarm) {
    // 启动后异步补缓存，不阻塞 HTTP 服务启动；失败只写日志，前端仍可走接口懒加载。
    startupSourceCatalogPrewarmTimer = setTimeout(() => {
      void trackSourceCatalogPrewarm(warmSourceCatalogCacheIfMissing()).catch((error: unknown) => {
        app.log.warn({ err: error }, "source catalog startup warmup failed");
      });
    }, 0);
    startupSourceCatalogPrewarmTimer.unref?.();
    // 每天 03:00 刷新首页常用目录和媒体列表，减少切源/进首页时等待远端 TVBox 源。
    cancelSourceCatalogPrewarm = scheduleDailySourceCatalogPrewarm(
      async () => {
        await trackSourceCatalogPrewarm(refreshSourceCatalogCache());
      },
      {
        onError: (error: unknown) => {
          app.log.warn({ err: error }, "source catalog daily refresh failed");
        }
      }
    );
  }
  const stopPlayerResources = () => stopPlayerRouteResources(playerRouteState, browserStreamTranscoder, player);

  // Android 容器冷启动要 40 秒左右；启动后主动预热一次，把这段成本从用户第一次点播放挪到后台。
  // 注入 adapter 的场景（测试/离线）没有真实 Android 容器，直接跳过。
  const androidSpiderWarmupDisabled = process.env.BAOTVBOX_ANDROID_SPIDER_WARMUP === "0";
  const stopAndroidSpiderWarmup =
    androidSpiderExecutor && !dependencies.adapter && !dependencies.disableAndroidSpiderWarmup && !androidSpiderWarmupDisabled
      ? startAndroidSpiderWarmup({
          executor: androidSpiderExecutor,
          logger: {
            info: (data, message) => app.log.info(data, message),
            warn: (data, message) => app.log.warn(data, message)
          },
          resolveAdapter: adapterForBackgroundSync
        })
      : undefined;

  // 关闭顺序保持为：标题服务 -> 预热任务 -> 播放器资源 -> SQLite。
  app.addHook("onClose", async () => {
    let shutdownError: unknown;
    if (startupSourceCatalogPrewarmTimer) {
      clearTimeout(startupSourceCatalogPrewarmTimer);
    }
    cancelSourceCatalogPrewarm?.();
    stopAndroidSpiderWarmup?.stop();
    acceptSourceCatalogWarmups = false;
    sourceCatalogWarmupQueue.length = 0;
    sourceCatalogPrewarmAbortController.abort(new Error("source catalog prewarm cancelled during shutdown"));
    try {
      titleSuggestionService.close?.();
    } catch (error: unknown) {
      shutdownError ??= error;
    }
    // 在关闭 SQLite 前等待已经启动的预热任务收口，避免后台任务继续访问已关闭数据库。
    await Promise.allSettled([...sourceCatalogPrewarmTasks]);
    try {
      await stopPlayerResources();
    } catch (error: unknown) {
      shutdownError ??= error;
    }
    try {
      appStore.close?.();
    } catch (error: unknown) {
      shutdownError ??= error;
    }
    if (shutdownError) {
      throw shutdownError;
    }
  });

  registerDiagnosticsRoutes({
    app,
    audioDeviceProbe: dependencies.audioDeviceProbe,
    audioTestPlayer: dependencies.audioTestPlayer,
    config,
    diagnosticArchiveService: dependencies.diagnosticArchiveService,
    player,
    sourceCatalogCache,
    systemLogBuffer
  });

  registerPlayerRoutes({
    adapterForRequest,
    app,
    browserStreamTranscoder,
    ipcSocket: config.player.ipcSocket,
    indirectPlayResolver,
    player,
    port: config.port,
    recordSourceResolveResult: (input) => appStore.recordSourceResolveResult(input),
    readEffectiveSettings,
    state: playerRouteState
  });

  registerSettingsRoutes({
    app,
    appStore,
    clearSubscriptionAdapterCache,
    probeSubscription,
    probeSubscriptionDraft,
    readAndroidSpiderStatus,
    readEffectiveSettings,
    runSubscriptionMutation,
    saveSubscriptionHealthIfCurrent,
    sourceCatalogCache,
    toEffectiveSettings
  });
  registerReleaseUpdateRoutes({ app, fetchImpl: dependencies.releaseFetch });
  registerContentSourceRoutes({
    adapterContextForRequest,
    adapterContextsForSourceCatalog,
    app,
    appStore,
    enqueueSourceCatalogWarmup,
    readEffectiveSettings,
    readRequestSubscriptionId,
    sourceCatalogCache,
    titleSuggestionService
  });
  registerLibraryStateRoutes({ app, appStore, progressStore });
  // T4 协议端点与视频流反代：供 LG webOS（LG-TVbox）等仅支持 type=4 的客户端消费内部聚合源。
  registerT4Routes({
    adapterContextForRequest,
    adapterContextsForSourceCatalog,
    app,
    indirectPlayResolver,
    port: config.port,
    remoteHost: config.remoteHost
  });
  registerStreamRoutes({ app, port: config.port, remoteHost: config.remoteHost });
  // 加密/导航类订阅的解密中转：把密文/导航地址转成明文 TVBox 配置供订阅探测解析。
  registerSubscriptionDecryptRoutes({ app });
}
