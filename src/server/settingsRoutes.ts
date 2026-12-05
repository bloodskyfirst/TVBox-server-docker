import type { FastifyReply } from "fastify";
import type { HomeShelfInput } from "../shared/media";
import {
  normalizePlaybackPreferences,
  normalizeSubscriptionKind,
  normalizeSubscriptionType,
  normalizeSubscriptionUrl,
  normalizeTvUiPreferences,
  normalizeUpdatePreferences,
  validateSubscriptionUrl,
  type Subscription,
  type SubscriptionType
} from "../shared/settings";
import type { SettingsRouteOptions } from "./routeContracts";
import { readErrorMessage, readString } from "./routeReaders";
import { TvBoxConfigNoticeError } from "./omnibox/tvboxConfig";

const FANTAIYING_COM_HOSTS = new Set(["xn--sss604efuw.com", "www.xn--sss604efuw.com"]);
const FANTAIYING_BACKUP_URL = "http://www.饭太硬.net/tv";

function nowIso(): string {
  return new Date().toISOString();
}

function errorChainText(error: unknown): string {
  const parts: string[] = [];
  let current = error;
  for (let depth = 0; depth < 3 && current && typeof current === "object"; depth += 1) {
    const value = current as { cause?: unknown; code?: unknown; message?: unknown };
    if (typeof value.message === "string") parts.push(value.message);
    if (typeof value.code === "string") parts.push(value.code);
    current = value.cause;
  }
  return parts.join(" ");
}

function isFantaiyingComUrl(url: string): boolean {
  try {
    return FANTAIYING_COM_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 网络层失败使用明确文案；业务格式错误仍保留解析器给出的具体原因。 */
function subscriptionProbeError(error: unknown, url: string, fallback: string): { alternateUrl?: string; error: string } {
  const detail = errorChainText(error);
  const isNetworkFailure = /abort|connect|eai_again|econn|enotfound|fetch failed|network|socket|timeout|timed out|超时/i.test(detail);
  if (!isNetworkFailure) {
    return { error: readErrorMessage(error, fallback) };
  }
  if (isFantaiyingComUrl(url)) {
    return {
      alternateUrl: FANTAIYING_BACKUP_URL,
      error: "源地址当前不可达：DNS 解析或网络连接失败；可尝试饭太硬备用地址"
    };
  }
  return { error: "源地址当前不可达：DNS 解析或网络连接失败" };
}

function readSubscriptionsUpdate(value: unknown): Subscription[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("订阅请求体必须是对象");
  }

  const items = (value as { subscriptions?: unknown }).subscriptions;
  if (!Array.isArray(items)) {
    throw new Error("subscriptions 必须是数组");
  }

  const subscriptions: Subscription[] = [];
  const seenIds = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`第 ${index + 1} 个订阅必须是对象`);
    }

    const input = item as Partial<Record<keyof Subscription, unknown>>;
    const id = typeof input.id === "string" ? input.id.trim() : "";
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!id) {
      throw new Error(`第 ${index + 1} 个订阅缺少 id`);
    }
    if (seenIds.has(id)) {
      throw new Error(`订阅 id 重复：${id}`);
    }
    if (!name) {
      throw new Error(`第 ${index + 1} 个订阅缺少 name`);
    }
    if (input.type !== "tvbox2") {
      throw new Error(`第 ${index + 1} 个订阅类型无效`);
    }
    if (typeof input.enabled !== "boolean") {
      throw new Error(`第 ${index + 1} 个订阅的 enabled 必须是布尔值`);
    }
    if (input.healthStatus !== "unknown" && input.healthStatus !== "healthy" && input.healthStatus !== "error") {
      throw new Error(`第 ${index + 1} 个订阅的 healthStatus 无效`);
    }
    if (typeof input.lastSyncAt !== "string") {
      throw new Error(`第 ${index + 1} 个订阅的 lastSyncAt 必须是字符串`);
    }
    if (typeof input.url !== "string" || !input.url.trim()) {
      throw new Error(`第 ${index + 1} 个订阅缺少 url`);
    }

    const kind = normalizeSubscriptionKind(input.kind);
    const parentId = typeof input.parentId === "string" ? input.parentId.trim() : "";
    if (parentId && kind !== "single") {
      throw new Error(`第 ${index + 1} 个订阅只有单仓可以设置 parentId`);
    }
    if (parentId === id) {
      throw new Error(`第 ${index + 1} 个订阅不能把自己设为父仓`);
    }

    // 数据库存用户输入的可读地址；真正探测或请求时再标准化为运行时 URL。
    const url = validateSubscriptionUrl(input.url, input.type);
    seenIds.add(id);
    subscriptions.push({
      enabled: input.enabled,
      healthStatus: input.healthStatus,
      id,
      kind,
      lastSyncAt: input.lastSyncAt.trim(),
      name,
      ...(parentId ? { parentId } : {}),
      type: input.type,
      url
    });
  }

  const subscriptionById = new Map(subscriptions.map((subscription) => [subscription.id, subscription]));
  for (const [index, subscription] of subscriptions.entries()) {
    if (!subscription.parentId) {
      continue;
    }

    const parent = subscriptionById.get(subscription.parentId);
    if (!parent || parent.kind !== "warehouse") {
      throw new Error(`第 ${index + 1} 个订阅的 parentId 必须指向同一列表中的多仓`);
    }
  }

  return subscriptions;
}

function readHomeShelfInput(value: unknown): HomeShelfInput | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const body = value as Partial<Record<keyof HomeShelfInput, unknown>>;
  const name = readString(body.name);
  const sourceId = readString(body.sourceId);
  const categoryId = readString(body.categoryId);
  const categoryName = readString(body.categoryName);
  const subscriptionId = readString(body.subscriptionId);
  if (!name || !sourceId || !categoryId || !categoryName) {
    return undefined;
  }

  return {
    name,
    subscriptionId: subscriptionId || undefined,
    sourceId,
    categoryId,
    categoryName,
    enabled: body.enabled !== false
  };
}

function readHomeShelfMoveDirection(value: unknown): "down" | "up" | undefined {
  const direction = readString(value);
  return direction === "up" || direction === "down" ? direction : undefined;
}

export function registerSettingsRoutes(options: SettingsRouteOptions): void {
  const {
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
  } = options;
  const readSettingsSubscription = async (
    subscriptionId: string,
    reply: FastifyReply
  ): Promise<{ settings: Awaited<ReturnType<typeof readEffectiveSettings>>; subscription: Subscription } | undefined> => {
    const safeSubscriptionId = readString(subscriptionId);
    if (!safeSubscriptionId) {
      reply.code(400);
      return undefined;
    }

    const settings = await readEffectiveSettings();
    const subscription = settings.subscriptions.find((item) => item.id === safeSubscriptionId);
    if (!subscription) {
      reply.code(404);
      return undefined;
    }

    return { settings, subscription };
  };
  const saveTestHealthStatus = async (subscription: Subscription, healthStatus: "error" | "healthy", reply: FastifyReply): Promise<boolean> => {
    // “测试连接”只验证当前地址，不等同于内容同步，因此保留上次同步时间，仅更新健康状态。
    const saved = await saveSubscriptionHealthIfCurrent(subscription, healthStatus, subscription.lastSyncAt);
    if (!saved) {
      clearSubscriptionAdapterCache();
      reply.code(409);
      return false;
    }
    // 健康状态会决定订阅是否参与聚合；写入后立即失效目录缓存。
    sourceCatalogCache.invalidateAll();
    return true;
  };

  app.get("/api/settings", async () => ({
    settings: await readEffectiveSettings()
  }));

  app.get("/api/settings/android-spider", { logLevel: "warn" }, async () => readAndroidSpiderStatus());

  app.post<{ Body: { type?: unknown; url?: unknown } }>("/api/settings/subscriptions/probe", async (request, reply) => {
    let type: SubscriptionType;
    let url: string;
    try {
      type = normalizeSubscriptionType(request.body?.type);
      url = normalizeSubscriptionUrl(readString(request.body?.url), type);
      if (!url) {
        throw new Error("订阅地址不能为空");
      }
    } catch (error: unknown) {
      reply.code(400);
      return { error: readErrorMessage(error, "订阅地址无效") };
    }

    try {
      const result = await probeSubscriptionDraft(url, type);
      return {
        ...(result.androidSpider ? { androidSpider: result.androidSpider } : {}),
        ...(result.configProfile ? { configProfile: result.configProfile } : {}),
        detectedKind: result.detectedKind,
        ...(result.notice ? { notice: result.notice } : {}),
        ok: true,
        scanComplete: result.scanComplete,
        sourceCount: result.sourceCount,
        ...(result.sourceTypes ? { sourceTypes: result.sourceTypes } : {})
      };
    } catch (error: unknown) {
      if (error instanceof TvBoxConfigNoticeError) {
        return { detectedKind: "single" as const, notice: error.notice, ok: false, sourceCount: 0 };
      }
      reply.code(502);
      return subscriptionProbeError(error, url, "订阅检测失败");
    }
  });

  app.put<{ Body: { type?: unknown; url?: unknown } }>("/api/settings/subscription", async (request, reply) => {
    // 兼容 0.2.x 早期单订阅客户端；当前电视端统一走 /api/settings/subscriptions。
    let subscriptionType: SubscriptionType;
    let normalizedUrl: string;
    try {
      subscriptionType = normalizeSubscriptionType(request.body?.type);
      normalizedUrl = validateSubscriptionUrl(readString(request.body?.url), subscriptionType);
    } catch (error: unknown) {
      reply.code(400);
      return { error: error instanceof Error ? error.message : "订阅地址无效" };
    }

    const settings = await runSubscriptionMutation(() => appStore.saveSubscriptionUrl(normalizedUrl, subscriptionType));
    clearSubscriptionAdapterCache();
    sourceCatalogCache.invalidateAll();
    return {
      settings: toEffectiveSettings(settings)
    };
  });

  app.put<{ Body: { subscriptions?: unknown } }>("/api/settings/subscriptions", async (request, reply) => {
    let subscriptions: Subscription[];
    try {
      subscriptions = readSubscriptionsUpdate(request.body);
    } catch (error: unknown) {
      reply.code(400);
      return { error: error instanceof Error ? error.message : "订阅列表无效" };
    }

    const nextSettings = await runSubscriptionMutation(() => appStore.saveSubscriptions(subscriptions));
    clearSubscriptionAdapterCache();
    sourceCatalogCache.invalidateAll();
    return {
      settings: toEffectiveSettings(nextSettings)
    };
  });

  app.post<{ Params: { subscriptionId: string } }>("/api/settings/subscriptions/:subscriptionId/test", async (request, reply) => {
    const entry = await readSettingsSubscription(request.params.subscriptionId, reply);
    if (!entry) {
      return { error: "订阅不存在" };
    }

    let result: Awaited<ReturnType<typeof probeSubscription>>;
    try {
      result = await probeSubscription(entry.subscription);
    } catch (error: unknown) {
      // 失败 adapter 可能保留半完成状态；先清理，再把失败状态写回数据库以暂停后续聚合。
      clearSubscriptionAdapterCache();
      const saved = await saveTestHealthStatus(entry.subscription, "error", reply);
      if (!saved) {
        return { error: "订阅已在测试期间修改，请重试" };
      }
      if (error instanceof TvBoxConfigNoticeError) {
        return {
          healthStatus: "error" as const,
          notice: error.notice,
          ok: false,
          sourceCount: 0
        };
      }
      reply.code(502);
      return subscriptionProbeError(error, entry.subscription.url, "订阅连接失败");
    }

    // 上游探测成功后再单独持久化，数据库异常不能被误报为订阅连接失败。
    const saved = await saveTestHealthStatus(entry.subscription, "healthy", reply);
    if (!saved) {
      return { error: "订阅已在测试期间修改，请重试" };
    }
    return {
      ...(result.androidSpider ? { androidSpider: result.androidSpider } : {}),
      ...(result.configProfile ? { configProfile: result.configProfile } : {}),
      healthStatus: "healthy" as const,
      ...(result.notice ? { notice: result.notice } : {}),
      ok: true,
      sourceCount: result.sourceCount,
      ...(result.sourceTypes ? { sourceTypes: result.sourceTypes } : {})
    };
  });

  app.post<{ Params: { subscriptionId: string } }>("/api/settings/subscriptions/:subscriptionId/sync", async (request, reply) => {
    const entry = await readSettingsSubscription(request.params.subscriptionId, reply);
    if (!entry) {
      return { error: "订阅不存在" };
    }

    // 同步必须绕过 adapter 内已有的订阅配置，让本次探测读取上游最新内容。
    clearSubscriptionAdapterCache();
    let probeResult: Awaited<ReturnType<typeof probeSubscription>>;
    try {
      probeResult = await probeSubscription(entry.subscription);
    } catch (error: unknown) {
      // 失败 adapter 可能仍带有半完成状态，后续请求必须重新创建。
      clearSubscriptionAdapterCache();
      const lastSyncAt = nowIso();
      const saved = await saveSubscriptionHealthIfCurrent(entry.subscription, "error", lastSyncAt);
      if (!saved) {
        clearSubscriptionAdapterCache();
        reply.code(409);
        return { error: "订阅已在同步期间修改，请重试" };
      }
      sourceCatalogCache.invalidateAll();
      if (error instanceof TvBoxConfigNoticeError) {
        // 公众号落地页不是可同步配置，但属于需要用户处理的可展示状态；返回结构化提示，
        // 避免前端只得到 502 而无法展示已校验目标域名和二维码风险说明。
        return {
          healthStatus: "error" as const,
          lastSyncAt,
          notice: error.notice,
          sourceCount: 0
        };
      }
      reply.code(502);
      return subscriptionProbeError(error, entry.subscription.url, "订阅同步失败");
    }

    // 上游探测与本地回写分开处理：数据库错误必须由 Fastify 按服务错误上报，不能伪装成订阅连接失败。
    const lastSyncAt = nowIso();
    const saved = await saveSubscriptionHealthIfCurrent(entry.subscription, "healthy", lastSyncAt, probeResult.warehouseEntries);
    if (!saved) {
      clearSubscriptionAdapterCache();
      reply.code(409);
      return { error: "订阅已在同步期间修改，请重试" };
    }
    sourceCatalogCache.invalidateAll();
    return {
      ...(probeResult.androidSpider ? { androidSpider: probeResult.androidSpider } : {}),
      ...(probeResult.configProfile ? { configProfile: probeResult.configProfile } : {}),
      ...(probeResult.notice ? { notice: probeResult.notice } : {}),
      healthStatus: "healthy" as const,
      lastSyncAt,
      sourceCount: probeResult.sourceCount,
      ...(probeResult.sourceTypes ? { sourceTypes: probeResult.sourceTypes } : {})
    };
  });

  app.put<{ Body: { categoryId?: unknown; sourceId?: unknown; subscriptionId?: unknown } }>("/api/settings/home-source", async (request, reply) => {
    const sourceId = readString(request.body?.sourceId);
    const categoryId = readString(request.body?.categoryId);
    const subscriptionId = readString(request.body?.subscriptionId);
    if (!sourceId) {
      reply.code(400);
      return { error: "sourceId must be a non-empty string" };
    }

    const settings = subscriptionId
      ? await appStore.saveHomeSourceId(sourceId, categoryId, subscriptionId)
      : await appStore.saveHomeSourceId(sourceId, categoryId);
    return {
      settings: toEffectiveSettings(settings)
    };
  });

  app.put<{ Body: unknown }>("/api/settings/ui", async (request) => {
    const preferences = normalizeTvUiPreferences(request.body);
    return {
      settings: toEffectiveSettings(await appStore.saveTvUiPreferences(preferences))
    };
  });

  app.put<{ Body: unknown }>("/api/settings/playback", async (request) => {
    const preferences = normalizePlaybackPreferences(request.body);
    return {
      settings: toEffectiveSettings(await appStore.savePlaybackPreferences(preferences))
    };
  });

  app.put<{ Body: unknown }>("/api/settings/update", async (request) => {
    const preferences = normalizeUpdatePreferences(request.body);
    return {
      settings: toEffectiveSettings(await appStore.saveUpdatePreferences(preferences))
    };
  });

  app.get("/api/home/shelves", async () => ({
    items: await appStore.listHomeShelves()
  }));

  app.post<{ Body: unknown }>("/api/home/shelves", async (request, reply) => {
    const input = readHomeShelfInput(request.body);
    if (!input) {
      reply.code(400);
      return { error: "home shelf must include name, sourceId and category" };
    }

    return {
      shelf: await appStore.saveHomeShelf(input)
    };
  });

  app.put<{ Body: unknown; Params: { id: string } }>("/api/home/shelves/:id", async (request, reply) => {
    const input = readHomeShelfInput(request.body);
    if (!input) {
      reply.code(400);
      return { error: "home shelf must include name, sourceId and category" };
    }

    const shelf = await appStore.updateHomeShelf(request.params.id, input);
    if (!shelf) {
      reply.code(404);
      return { error: "home shelf not found" };
    }

    return { shelf };
  });

  app.delete<{ Params: { id: string } }>("/api/home/shelves/:id", async (request) => {
    await appStore.deleteHomeShelf(request.params.id);
    return { ok: true };
  });

  app.post<{ Body: { direction?: unknown }; Params: { id: string } }>("/api/home/shelves/:id/move", async (request, reply) => {
    const direction = readHomeShelfMoveDirection(request.body?.direction);
    if (!direction) {
      reply.code(400);
      return { error: "direction must be up or down" };
    }

    return {
      items: await appStore.moveHomeShelf(request.params.id, direction)
    };
  });
}
