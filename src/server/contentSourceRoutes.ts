import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  LiveChannel,
  LiveGroup,
  MediaDetail,
  MediaItem,
  MediaPage,
  Source,
  SourceActionInteractionCommand,
  SourcePreference,
  SourcePreferenceInput
} from "../shared/media";
import { buildSourceScopeKey, getSearchRuntimeConcurrency, getSearchRuntimeLane, isQuickSearchableMediaSource } from "../shared/media";
import { buildAggregatedSearchResult, type BuildSearchBucketInput } from "../shared/searchRanking";
import { DEFAULT_SUBSCRIPTION_ID } from "../shared/settings";
import { aggregateLiveChannels, filterAggregatedLiveChannels, listAggregatedLiveGroups } from "./liveAggregation";
import { fetchLivePrograms } from "./liveEpg";
import type { AdapterRequestContext, ContentSourceRouteOptions } from "./routeContracts";
import { readErrorMessage, readFiniteNumber, readLiveChannel, readString } from "./routeReaders";

const AGGREGATE_SEARCH_CONCURRENCY = 10;
const AGGREGATE_SEARCH_MAX_ITEMS_PER_SOURCE = 40;
const AGGREGATE_SEARCH_SOURCE_TIMEOUT_MS = 15_000;
const AGGREGATE_SEARCH_SOURCE_TIMEOUT_MESSAGE = "搜索源超时";
const CLIENT_DISCONNECTED_MESSAGE = "客户端已断开";

function readPage(value: unknown): number {
  const parsed = Number.parseInt(readString(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function readQueryBoolean(value: unknown): boolean {
  const normalized = readString(value).toLowerCase();
  return normalized === "1" || normalized === "true";
}

function readLiveGroupPassword(request: FastifyRequest): string | undefined {
  // 密码通过请求头传递，避免进入访问日志、浏览器历史和代理 URL。
  return readString(request.headers["x-baotvbox-live-password"]) || undefined;
}

function readMediaFilters(value: unknown): Record<string, string> | undefined {
  const text = readString(value);
  if (!text) return undefined;
  if (Buffer.byteLength(text) > 8 * 1024) {
    throw new Error("分类筛选参数过大");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("分类筛选参数不是有效 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("分类筛选参数必须是对象");
  }
  const entries = Object.entries(parsed)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([key, filterValue]) => [key.trim().slice(0, 128), filterValue.trim().slice(0, 512)] as const)
    .filter(([key]) => Boolean(key))
    .slice(0, 32);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function readActionInteractionCommand(value: unknown): SourceActionInteractionCommand | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const command = value as Record<string, unknown>;
  const type = readString(command.type);
  if (type === "refresh") return { type };
  if (type === "tap") {
    const x = readFiniteNumber(command.x);
    const y = readFiniteNumber(command.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || Number(x) < 0 || Number(y) < 0 || Number(x) > 4096 || Number(y) > 4096) return undefined;
    return { type, x: Number(x), y: Number(y) };
  }
  if (type === "text") {
    const text = typeof command.text === "string" ? command.text : "";
    // 网盘 Cookie 往往包含多个百度域名下的完整凭证，实际长度可能超过 4KB。
    // 与凭证服务及前端输入框保持一致，允许最多 16KB，同时继续拒绝空文本和异常超长内容。
    return text && text.length <= 16_384 ? { type, text } : undefined;
  }
  if (type === "key") {
    const key = readString(command.key);
    if (key === "back" || key === "down" || key === "enter" || key === "left" || key === "right" || key === "up") {
      return { key, type };
    }
  }
  return undefined;
}

function stripLegacySourceAlias(source: Source): Source {
  // Source 自身只保留 id；媒体、分类、历史等业务对象仍继续使用 sourceId 做作用域键。
  const { sourceId: _legacySourceId, ...normalizedSource } = source as Source & { sourceId?: unknown };
  return normalizedSource;
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function normalizeSourceGroup(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  return value.trim().replace(/\s+/g, " ").slice(0, 24);
}

function readSourcePreferenceInput(sourceId: string, subscriptionId: string, value: unknown): SourcePreferenceInput | undefined {
  const safeSourceId = sourceId.trim();
  if (!safeSourceId || !value || typeof value !== "object") {
    return undefined;
  }

  const body = value as Partial<SourcePreferenceInput>;
  const input: SourcePreferenceInput = {
    sourceId: safeSourceId
  };
  if (subscriptionId) {
    input.subscriptionId = subscriptionId;
  }
  const enabled = readOptionalBoolean(body.enabled);
  const pinned = readOptionalBoolean(body.pinned);
  const favorite = readOptionalBoolean(body.favorite);
  const group = normalizeSourceGroup(body.group);
  if (enabled !== undefined) {
    input.enabled = enabled;
  }
  if (pinned !== undefined) {
    input.pinned = pinned;
  }
  if (favorite !== undefined) {
    input.favorite = favorite;
  }
  if (group !== undefined) {
    input.group = group;
  }

  return input;
}

function applySourcePreferences(sources: Source[], preferences: SourcePreference[]): Source[] {
  const preferenceBySourceId = new Map(preferences.map((preference) => [buildSourceScopeKey(preference.sourceId, preference.subscriptionId), preference]));
  return sources
    .map((source, index) => {
      const preference = preferenceBySourceId.get(buildSourceScopeKey(source.id, source.subscriptionId));
      const originalEnabled = source.enabled;
      return {
        ...source,
        enabled: originalEnabled && preference?.enabled !== false,
        favorite: preference?.favorite ?? false,
        group: preference?.group ?? "",
        lastResolveAt: preference?.lastResolveAt,
        lastResolveError: preference?.lastResolveError,
        originalEnabled,
        pinned: preference?.pinned ?? false,
        preferenceUpdatedAt: preference?.updatedAt,
        resolveFailureCount: preference?.resolveFailureCount ?? 0,
        resolveSuccessCount: preference?.resolveSuccessCount ?? 0,
        __sourceOrder: index
      };
    })
    .sort((left, right) => comparePreferredSourceOrder(left, right))
    .map(({ __sourceOrder: _sourceOrder, ...source }) => source);
}

function comparePreferredSourceOrder(left: Source & { __sourceOrder?: number }, right: Source & { __sourceOrder?: number }): number {
  if (left.enabled !== right.enabled) {
    return left.enabled ? -1 : 1;
  }
  if (Boolean(left.pinned) !== Boolean(right.pinned)) {
    return left.pinned ? -1 : 1;
  }
  if (Boolean(left.favorite) !== Boolean(right.favorite)) {
    return left.favorite ? -1 : 1;
  }
  const leftGroup = left.group || "";
  const rightGroup = right.group || "";
  if (leftGroup && rightGroup && leftGroup !== rightGroup) {
    return leftGroup.localeCompare(rightGroup, "zh-Hans-CN");
  }
  if (leftGroup !== rightGroup) {
    return leftGroup ? -1 : 1;
  }
  return (left.__sourceOrder ?? 0) - (right.__sourceOrder ?? 0);
}

function prioritizeSearchSources(sources: Source[], currentSourceId: string, currentSubscriptionId?: string): Source[] {
  if (!currentSourceId) {
    return sources;
  }

  const requestedSourceKey = buildSourceScopeKey(currentSourceId, currentSubscriptionId);
  const currentSource =
    sources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === requestedSourceKey) ??
    (currentSubscriptionId ? undefined : sources.find((source) => source.id === currentSourceId));
  if (!currentSource) {
    return sources;
  }

  const currentSourceKey = buildSourceScopeKey(currentSource.id, currentSource.subscriptionId);
  return [currentSource, ...sources.filter((source) => buildSourceScopeKey(source.id, source.subscriptionId) !== currentSourceKey)];
}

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

interface AbortScope {
  cleanup(): void;
  signal: AbortSignal;
}

function createRequestAbortScope(request: FastifyRequest, timeoutMs?: number, timeoutMessage = CLIENT_DISCONNECTED_MESSAGE): AbortScope {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const onRequestClose = () => {
    if (request.raw.aborted && !controller.signal.aborted) {
      controller.abort(new Error(CLIENT_DISCONNECTED_MESSAGE));
    }
  };

  request.raw.once("close", onRequestClose);
  if (request.raw.aborted) {
    onRequestClose();
  }
  if (timeoutMs !== undefined) {
    timeoutId = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error(timeoutMessage));
      }
    }, timeoutMs);
    timeoutId.unref?.();
  }

  return {
    cleanup: () => {
      request.raw.removeListener("close", onRequestClose);
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    },
    signal: controller.signal
  };
}

function createChildAbortScope(parentSignal: AbortSignal, timeoutMs: number, timeoutMessage: string): AbortScope {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(signalError(parentSignal, timeoutMessage));
    }
  };

  if (parentSignal.aborted) {
    onParentAbort();
  } else {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
    timeoutId = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error(timeoutMessage));
      }
    }, timeoutMs);
    timeoutId.unref?.();
  }

  return {
    cleanup: () => {
      parentSignal.removeEventListener("abort", onParentAbort);
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    },
    signal: controller.signal
  };
}

interface MapWithConcurrencyOptions<T, R> {
  getConcurrencyKey?: (item: T) => string;
  getConcurrencyLimit?: (key: string) => number;
  onSkipped: (item: T, index: number) => R;
  signal: AbortSignal;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  options: MapWithConcurrencyOptions<T, R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const completed = new Array<boolean>(items.length).fill(false);
  const pendingIndexes = items.map((_item, index) => index);
  const activeCountByKey = new Map<string, number>();
  let activeCount = 0;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const launchNext = () => {
      if ((pendingIndexes.length === 0 || options.signal.aborted) && activeCount === 0) {
        finish();
        return;
      }
      if (options.signal.aborted) {
        return;
      }

      while (activeCount < limit && pendingIndexes.length > 0) {
        const pendingOffset = pendingIndexes.findIndex((index) => {
          const key = options.getConcurrencyKey?.(items[index]) ?? "default";
          const laneLimit = options.getConcurrencyLimit?.(key) ?? limit;
          return (activeCountByKey.get(key) ?? 0) < laneLimit;
        });
        if (pendingOffset < 0) {
          break;
        }

        const [index] = pendingIndexes.splice(pendingOffset, 1);
        const key = options.getConcurrencyKey?.(items[index]) ?? "default";
        activeCount += 1;
        activeCountByKey.set(key, (activeCountByKey.get(key) ?? 0) + 1);
        void worker(items[index], index)
          .then((result) => {
            results[index] = result;
            completed[index] = true;
          })
          .finally(() => {
            activeCount -= 1;
            const remainingKeyCount = (activeCountByKey.get(key) ?? 1) - 1;
            if (remainingKeyCount > 0) {
              activeCountByKey.set(key, remainingKeyCount);
            } else {
              activeCountByKey.delete(key);
            }
            launchNext();
          });
      }
    };

    launchNext();
  });

  // 客户端断开时，尚未开始或尚未完成的源也生成取消 bucket，保证响应形状完整。
  for (let index = 0; index < items.length; index += 1) {
    if (!completed[index]) {
      results[index] = options.onSkipped(items[index], index);
    }
  }

  return results;
}

export function registerContentSourceRoutes(options: ContentSourceRouteOptions): void {
  const {
    adapterContextForRequest,
    adapterContextsForSourceCatalog,
    app,
    appStore,
    enqueueSourceCatalogWarmup,
    readEffectiveSettings,
    readRequestSubscriptionId,
    sourceCatalogCache,
    titleSuggestionService
  } = options;
  const listPreferredSources = async (
    context: Pick<AdapterRequestContext, "adapter" | "subscriptionId">,
    preferences?: SourcePreference[],
    signal?: AbortSignal
  ): Promise<Source[]> => {
    const sources = signal ? await context.adapter.listSources(signal) : await context.adapter.listSources();
    return applySourcePreferences(
      sources.map((source) => ({
        ...stripLegacySourceAlias(source),
        capabilities: source.capabilities ?? context.adapter.capabilities,
        subscriptionId: context.subscriptionId
      })),
      preferences ?? (await appStore.listSourcePreferences())
    );
  };
  const attachSubscriptionToMediaItems = (items: MediaItem[], sourceId: string, subscriptionId: string): MediaItem[] =>
    items.map((item) => ({
      ...item,
      sourceId: item.sourceId || sourceId,
      subscriptionId: item.subscriptionId ?? subscriptionId
    }));
  const attachSubscriptionToMediaDetail = (detail: MediaDetail, sourceId: string, subscriptionId: string): MediaDetail => ({
    ...detail,
    sourceId: detail.sourceId || sourceId,
    subscriptionId: detail.subscriptionId ?? subscriptionId
  });
  const queryTitleSuggestions = (query: { input?: unknown; limit?: unknown; page?: unknown }) =>
    titleSuggestionService.querySuggestions({
      input: readString(query.input),
      limit: readFiniteNumber(query.limit),
      page: readFiniteNumber(query.page)
    });
  const syncTitleSuggestions = () => titleSuggestionService.refreshNow();

  app.get<{ Querystring: { input?: unknown; limit?: unknown; page?: unknown } }>("/api/search/title-suggestions", async (request) =>
    queryTitleSuggestions(request.query)
  );

  app.post("/api/search/title-suggestions/sync", async () => syncTitleSuggestions());

  // 兼容旧版搜索页接口；新代码只应调用 /api/search/title-suggestions。
  app.get<{ Querystring: { input?: unknown; limit?: unknown; page?: unknown } }>("/api/ime/candidates", async (request) =>
    queryTitleSuggestions(request.query)
  );

  // 兼容旧版手动刷新接口；新代码只应调用 /api/search/title-suggestions/sync。
  app.post("/api/ime/sync", async () => syncTitleSuggestions());

  app.get("/api/sources", async (request, reply) => {
    const contexts = await adapterContextsForSourceCatalog(request, reply);
    if (contexts.length === 0) {
      return { error: "invalid OmniBox subscription URL" };
    }

    const preferences = await appStore.listSourcePreferences();
    const results = await Promise.allSettled(contexts.map((context) => listPreferredSources(context, preferences)));
    const sources = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    if (sources.length === 0) {
      const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failure) {
        throw failure.reason;
      }
    }
    return { sources };
  });

  app.put<{ Body: unknown; Params: { sourceId: string }; Querystring: { subscriptionId?: unknown } }>(
    "/api/sources/:sourceId/preference",
    async (request, reply) => {
      const input = readSourcePreferenceInput(request.params.sourceId, readRequestSubscriptionId(request), request.body);
      if (!input) {
        reply.code(400);
        return { error: "source preference payload is invalid" };
      }

      const preference = await appStore.saveSourcePreference(input);
      if (input.enabled !== undefined) {
        const subscriptionId = preference.subscriptionId ?? input.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
        sourceCatalogCache.invalidateSource(subscriptionId, input.sourceId);
        if (preference.enabled) {
          // 设置保存先返回；单源预热进入受限队列，不能让上游源速度拖慢设置操作。
          enqueueSourceCatalogWarmup({ sourceId: input.sourceId, subscriptionId });
        }
      }

      return { preference };
    }
  );

  app.get<{ Params: { sourceId: string } }>("/api/sources/:sourceId/categories", async (request, reply) => {
    const context = await adapterContextForRequest(request, reply);
    return context
      ? {
          categories: await sourceCatalogCache.getCategories(context.cacheScope, context.adapter, request.params.sourceId, {
            subscriptionId: context.subscriptionId
          })
        }
      : { error: "invalid OmniBox subscription URL" };
  });

  app.get("/api/live/groups", async (request, reply) => {
    const contexts = await adapterContextsForSourceCatalog(request, reply);
    if (contexts.length === 0) {
      return { error: "invalid OmniBox subscription URL" };
    }

    // 分组数量必须以聚合后的频道为准，不能把同一频道的多条来源线路重复计数。
    const results = await Promise.allSettled(contexts.map(async (context) => ({ context, channels: await context.adapter.listLiveChannels() })));
    const rawChannels = results.flatMap((result) =>
      result.status === "fulfilled"
        ? result.value.channels.map((channel) => ({
            ...channel,
            id: contexts.length > 1 ? `${result.value.context.subscriptionId}:${channel.id}` : channel.id
          }))
        : []
    );
    if (rawChannels.length === 0 && results.every((result) => result.status === "rejected")) {
      const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failure) {
        throw failure.reason;
      }
    }

    const groups: LiveGroup[] = listAggregatedLiveGroups(aggregateLiveChannels(rawChannels), readLiveGroupPassword(request));
    return { groups };
  });

  app.get<{ Querystring: { group?: unknown; keyword?: unknown } }>("/api/live/channels", async (request, reply) => {
    const contexts = await adapterContextsForSourceCatalog(request, reply);
    if (contexts.length === 0) {
      return { error: "invalid OmniBox subscription URL" };
    }

    const filter = {
      group: readString(request.query.group) || undefined,
      keyword: readString(request.query.keyword) || undefined,
      password: readLiveGroupPassword(request)
    };
    // 先读取完整原始列表再做别名聚合，确保关键词可以命中规范名、原始名和来源名。
    const results = await Promise.allSettled(contexts.map(async (context) => ({ context, channels: await context.adapter.listLiveChannels() })));
    const rawChannels: LiveChannel[] = results.flatMap((result) =>
      result.status === "fulfilled"
        ? result.value.channels.map((channel) => ({
            ...channel,
            id: contexts.length > 1 ? `${result.value.context.subscriptionId}:${channel.id}` : channel.id
          }))
        : []
    );
    if (rawChannels.length === 0 && results.every((result) => result.status === "rejected")) {
      const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failure) {
        throw failure.reason;
      }
    }
    const channels = filterAggregatedLiveChannels(aggregateLiveChannels(rawChannels), filter).map((channel) => {
      // 密码只用于当前请求的服务端过滤，绝不能随频道数据返回浏览器。
      const { groupPassword: _groupPassword, ...publicChannel } = channel;
      return publicChannel;
    });
    return { channels };
  });

  app.post<{ Body: { channel?: unknown; date?: unknown } }>("/api/live/epg", async (request, reply) => {
    const channel = readLiveChannel(request.body?.channel);
    if (!channel) {
      reply.code(400);
      return { error: "channel must be a valid live channel" };
    }
    if (!channel.epgUrl) return { programs: [] };
    const dateText = readString(request.body?.date);
    const date = dateText ? new Date(`${dateText}T12:00:00`) : new Date();
    if (!Number.isFinite(date.getTime())) {
      reply.code(400);
      return { error: "date must be a valid calendar date" };
    }
    try {
      return { programs: await fetchLivePrograms(channel, date) };
    } catch (error: unknown) {
      reply.code(502);
      return { error: readErrorMessage(error, "直播节目单加载失败") };
    }
  });

  app.get<{ Params: { sourceId: string }; Querystring: { categoryId?: unknown; filters?: unknown; page?: unknown } }>(
    "/api/sources/:sourceId/media",
    async (request, reply) => {
      const context = await adapterContextForRequest(request, reply);
      return context
        ? {
            items: attachSubscriptionToMediaItems(
              await sourceCatalogCache.getMedia(
                context.cacheScope,
                context.adapter,
                {
                  sourceId: request.params.sourceId,
                  categoryId: readString(request.query.categoryId) || undefined,
                  filters: readMediaFilters(request.query.filters),
                  page: readPage(request.query.page)
                },
                {
                  subscriptionId: context.subscriptionId
                }
              ),
              request.params.sourceId,
              context.subscriptionId
            )
          }
        : { error: "invalid OmniBox subscription URL" };
    }
  );

  app.get<{ Params: { sourceId: string }; Querystring: { categoryId?: unknown } }>("/api/sources/:sourceId/actions", async (request, reply) => {
    const context = await adapterContextForRequest(request, reply);
    if (!context) {
      return { error: "invalid OmniBox subscription URL" };
    }
    if (!context.adapter.listActions) {
      reply.code(501);
      return { error: "当前源协议不支持 TVBox action 列表" };
    }

    const requestScope = createRequestAbortScope(request);
    try {
      const items = await waitForAbortSignal(
        context.adapter.listActions(request.params.sourceId, readString(request.query.categoryId) || undefined, requestScope.signal),
        requestScope.signal,
        CLIENT_DISCONNECTED_MESSAGE
      );
      return {
        items: attachSubscriptionToMediaItems(items, request.params.sourceId, context.subscriptionId)
      };
    } finally {
      requestScope.cleanup();
    }
  });

  app.post<{ Body: unknown; Params: { sourceId: string } }>("/api/sources/:sourceId/actions/execute", async (request, reply) => {
    const context = await adapterContextForRequest(request, reply);
    if (!context) {
      return { error: "invalid OmniBox subscription URL" };
    }
    if (!context.adapter.executeAction) {
      reply.code(501);
      return { error: "当前源协议不支持 TVBox action 操作" };
    }

    const action = readString(request.body && typeof request.body === "object" ? (request.body as { action?: unknown }).action : undefined);
    if (!action || action.length > 8_192) {
      reply.code(400);
      return { error: "action must be a non-empty string no longer than 8192 characters" };
    }

    const requestScope = createRequestAbortScope(request);
    try {
      return {
        result: await waitForAbortSignal(
          context.adapter.executeAction(request.params.sourceId, action, requestScope.signal),
          requestScope.signal,
          CLIENT_DISCONNECTED_MESSAGE
        )
      };
    } finally {
      requestScope.cleanup();
    }
  });

  app.post<{ Body: unknown; Params: { sourceId: string } }>("/api/sources/:sourceId/actions/interact", async (request, reply) => {
    const context = await adapterContextForRequest(request, reply);
    if (!context) return { error: "invalid OmniBox subscription URL" };
    if (!context.adapter.interactAction) {
      reply.code(501);
      return { error: "当前源协议不支持 Android 登录交互" };
    }

    const body = request.body && typeof request.body === "object" && !Array.isArray(request.body) ? (request.body as Record<string, unknown>) : {};
    const sessionId = readString(body.sessionId);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(sessionId)) {
      reply.code(400);
      return { error: "登录会话参数无效，请重新打开登录窗口" };
    }
    const command = readActionInteractionCommand(body.command);
    if (!command) {
      reply.code(400);
      const commandType =
        body.command && typeof body.command === "object" && !Array.isArray(body.command) ? readString((body.command as Record<string, unknown>).type) : "";
      return {
        error: commandType === "text" ? "网盘凭证为空、过长或格式无效（最多 16384 字符）" : "登录交互参数无效"
      };
    }

    const requestScope = createRequestAbortScope(request);
    try {
      return {
        result: await waitForAbortSignal(
          context.adapter.interactAction(request.params.sourceId, sessionId, command, requestScope.signal),
          requestScope.signal,
          CLIENT_DISCONNECTED_MESSAGE
        )
      };
    } finally {
      requestScope.cleanup();
    }
  });

  app.get<{ Querystring: { keyword?: unknown; page?: unknown; sourceId?: unknown } }>("/api/search", async (request, reply) => {
    const keyword = readString(request.query.keyword);
    if (!keyword) {
      reply.code(400);
      return { error: "keyword must be a non-empty string" };
    }

    const searchStartedAt = Date.now();
    // 聚合搜索不设置总时限；单源独立超时，客户端断开时再由请求级信号终止全部子任务。
    const searchScope = createRequestAbortScope(request);
    try {
      const contexts = await adapterContextsForSourceCatalog(request, reply);
      if (contexts.length === 0) {
        return { error: "invalid OmniBox subscription URL" };
      }

      const requestedSourceId = readString(request.query.sourceId);
      const page = readPage(request.query.page);
      const settings = await readEffectiveSettings();
      const preferredSourceId = requestedSourceId || settings.homeSourceId;
      const preferredSubscriptionId = requestedSourceId ? undefined : settings.homeSubscriptionId;
      const preferences = await appStore.listSourcePreferences();
      const sourceGroups = await Promise.allSettled(
        contexts.map(async (context) => ({
          context,
          sources: await waitForAbortSignal(listPreferredSources(context, preferences, searchScope.signal), searchScope.signal, CLIENT_DISCONNECTED_MESSAGE)
        }))
      );
      const scopedSources = sourceGroups.flatMap((result) =>
        result.status === "fulfilled" ? result.value.sources.map((source) => ({ context: result.value.context, source })) : []
      );
      const preferredSources = prioritizeSearchSources(
        scopedSources.map((entry) => entry.source).filter(isQuickSearchableMediaSource),
        preferredSourceId,
        preferredSubscriptionId
      );
      const scopedSourceByKey = new Map(scopedSources.map((entry) => [buildSourceScopeKey(entry.source.id, entry.source.subscriptionId), entry]));
      const sources = preferredSources
        .map((source) => scopedSourceByKey.get(buildSourceScopeKey(source.id, source.subscriptionId)))
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
      const results = await mapWithConcurrency<(typeof sources)[number], BuildSearchBucketInput>(
        sources,
        AGGREGATE_SEARCH_CONCURRENCY,
        async ({ context, source }) => {
          const startedAt = Date.now();
          const sourceScope = createChildAbortScope(searchScope.signal, AGGREGATE_SEARCH_SOURCE_TIMEOUT_MS, AGGREGATE_SEARCH_SOURCE_TIMEOUT_MESSAGE);
          try {
            const items = await waitForAbortSignal(
              context.adapter.searchMedia({ sourceId: source.id, keyword, page, quick: true, signal: sourceScope.signal }),
              sourceScope.signal,
              AGGREGATE_SEARCH_SOURCE_TIMEOUT_MESSAGE
            );
            return {
              items: attachSubscriptionToMediaItems(items.slice(0, AGGREGATE_SEARCH_MAX_ITEMS_PER_SOURCE), source.id, context.subscriptionId),
              keyword,
              responseTimeMs: Date.now() - startedAt,
              source
            };
          } catch (error: unknown) {
            return {
              error: readErrorMessage(error, "搜索源失败"),
              keyword,
              responseTimeMs: Date.now() - startedAt,
              source
            };
          } finally {
            sourceScope.cleanup();
          }
        },
        {
          getConcurrencyKey: ({ source }) => getSearchRuntimeLane(source),
          getConcurrencyLimit: (key) => getSearchRuntimeConcurrency(key as ReturnType<typeof getSearchRuntimeLane>),
          onSkipped: ({ source }) => ({
            error: readErrorMessage(searchScope.signal.reason, CLIENT_DISCONNECTED_MESSAGE),
            keyword,
            responseTimeMs: Date.now() - searchStartedAt,
            source
          }),
          signal: searchScope.signal
        }
      );

      return buildAggregatedSearchResult(keyword, results);
    } finally {
      searchScope.cleanup();
    }
  });

  app.get<{ Params: { sourceId: string }; Querystring: { keyword?: unknown; page?: unknown; quick?: unknown } }>(
    "/api/sources/:sourceId/search",
    async (request, reply) => {
      const context = await adapterContextForRequest(request, reply);
      if (!context) {
        return { error: "invalid OmniBox subscription URL" };
      }

      const keyword = readString(request.query.keyword);
      if (!keyword) {
        reply.code(400);
        return { error: "keyword must be a non-empty string" };
      }

      const requestScope = createRequestAbortScope(request);
      try {
        const page = readPage(request.query.page);
        const searchInput = {
          sourceId: request.params.sourceId,
          keyword,
          page,
          quick: readQueryBoolean(request.query.quick),
          signal: requestScope.signal
        };
        const result: MediaPage = await waitForAbortSignal(
          context.adapter.searchMediaPage
            ? context.adapter.searchMediaPage(searchInput)
            : context.adapter.searchMedia(searchInput).then((items) => ({ items, page })),
          requestScope.signal,
          CLIENT_DISCONNECTED_MESSAGE
        );
        return {
          items: attachSubscriptionToMediaItems(result.items, request.params.sourceId, context.subscriptionId),
          page: result.page,
          ...(result.pageCount !== undefined ? { pageCount: result.pageCount } : {}),
          ...(result.total !== undefined ? { total: result.total } : {})
        };
      } finally {
        requestScope.cleanup();
      }
    }
  );

  const readMediaDetailForRequest = async (sourceId: string, mediaId: string, request: FastifyRequest, reply: FastifyReply) => {
    const context = await adapterContextForRequest(request, reply);
    if (!context) {
      return { error: "invalid OmniBox subscription URL" };
    }

    const detail = await context.adapter.getMediaDetail(sourceId, mediaId);
    if (!detail) {
      reply.code(404);
      return { error: "media detail not found" };
    }

    return { detail: attachSubscriptionToMediaDetail(detail, sourceId, context.subscriptionId) };
  };

  app.get<{ Params: { sourceId: string }; Querystring: { mediaId?: unknown } }>("/api/sources/:sourceId/detail", async (request, reply) => {
    const mediaId = readString(request.query.mediaId);
    if (!mediaId) {
      reply.code(400);
      return { error: "mediaId must be a non-empty string" };
    }

    return readMediaDetailForRequest(request.params.sourceId, mediaId, request, reply);
  });

  app.get<{ Params: { sourceId: string; mediaId: string } }>("/api/sources/:sourceId/media/:mediaId", async (request, reply) => {
    return readMediaDetailForRequest(request.params.sourceId, request.params.mediaId, request, reply);
  });
}
