import {
  buildSourceScopeKey,
  isBrowsableMediaSource,
  type HomeShelf,
  type MediaCategory,
  type MediaItem,
  type Source,
  type SourcePreference
} from "../shared/media";
import { DEFAULT_SUBSCRIPTION_ID, type AppSettings } from "../shared/settings";
import type { ListMediaInput } from "./omnibox/tvbox2";

const DEFAULT_CATALOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PREWARM_HOUR = 3;

interface CatalogSourceAdapter {
  listSources(signal?: AbortSignal): Promise<Source[]>;
  listCategories(sourceId: string, signal?: AbortSignal): Promise<MediaCategory[]>;
  listMedia(input: ListMediaInput, signal?: AbortSignal): Promise<MediaItem[]>;
}

interface CatalogAppStore {
  listHomeShelves(): Promise<HomeShelf[]>;
  listSourcePreferences(): Promise<SourcePreference[]>;
  readSettings(): Promise<AppSettings>;
}

interface CatalogCacheEntry<T> {
  expiresAtMs: number;
  value: T;
}

export interface SourceCatalogCacheOptions {
  now?: () => number;
  ttlMs?: number;
}

export interface SourceCatalogWarmupInput {
  sourceId: string;
  subscriptionId?: string;
}

interface CatalogCacheRequestOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  sourceGeneration?: number;
  subscriptionId?: string;
}

interface SourceCatalogPrewarmOptions {
  forceRefresh: boolean;
  generation: number;
  signal?: AbortSignal;
  sourceGenerations?: ReadonlyMap<string, number>;
  sourceStateGeneration?: number;
  subscriptionId: string;
}

export interface SourceCatalogPrewarmReport {
  categoryCount: number;
  errors: string[];
  mediaCount: number;
  skipped: boolean;
}

export interface ScheduleDailySourceCatalogPrewarmOptions {
  hour?: number;
  minute?: number;
  now?: () => Date;
  onError?: (error: unknown) => void;
  setTimer?: typeof setTimeout;
}

function normalizeMediaPage(page?: number): number {
  return Number.isFinite(page) && page && page > 0 ? page : 1;
}

function categoryCacheKey(scope: string, sourceId: string): string {
  return JSON.stringify([scope, sourceId]);
}

function mediaCacheKey(scope: string, input: ListMediaInput): string {
  const filters = Object.entries(input.filters ?? {}).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([scope, input.sourceId, input.categoryId ?? "", normalizeMediaPage(input.page), filters]);
}

function normalizeSubscriptionId(subscriptionId?: string): string {
  return subscriptionId?.trim() || DEFAULT_SUBSCRIPTION_ID;
}

function sourceGenerationKey(subscriptionId: string, sourceId: string): string {
  return JSON.stringify([normalizeSubscriptionId(subscriptionId), sourceId]);
}

function readCatalogCacheScopeAndSource(key: string): [scope: string, sourceId: string] | undefined {
  try {
    const parts = JSON.parse(key) as unknown;
    if (!Array.isArray(parts) || typeof parts[0] !== "string" || typeof parts[1] !== "string") {
      return undefined;
    }
    return [parts[0], parts[1]];
  } catch {
    return undefined;
  }
}

function sourceIsEnabled(source: Source, subscriptionId: string, preferenceBySourceKey: Map<string, SourcePreference>): boolean {
  const preference = preferenceBySourceKey.get(buildSourceScopeKey(source.id, subscriptionId));
  return source.enabled && preference?.enabled !== false;
}

function localDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function warmupKey(scope: string, timestampMs: number): string {
  return `${scope}:${localDayKey(timestampMs)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("source catalog prewarm cancelled");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

function waitForAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return operation;
  }
  if (signal.aborted) {
    return Promise.reject(abortError(signal));
  }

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
    const onAbort = () => settle(() => reject(abortError(signal)));

    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    );
  });
}

export function millisecondsUntilNextDailySourceCatalogPrewarm(now: Date, hour = DEFAULT_PREWARM_HOUR, minute = 0): number {
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime() - now.getTime();
}

export function scheduleDailySourceCatalogPrewarm(run: () => Promise<void>, options: ScheduleDailySourceCatalogPrewarmOptions = {}): () => void {
  const hour = options.hour ?? DEFAULT_PREWARM_HOUR;
  const minute = options.minute ?? 0;
  const now = options.now ?? (() => new Date());
  const onError = options.onError ?? (() => undefined);
  const setTimer = options.setTimer ?? setTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;

  const scheduleNext = () => {
    if (cancelled) {
      return;
    }

    timer = setTimer(
      () => {
        void run()
          .catch((error: unknown) => {
            try {
              onError(error);
            } catch {
              // 错误回调不能反过来打断下一次定时调度。
            }
          })
          .finally(scheduleNext);
      },
      millisecondsUntilNextDailySourceCatalogPrewarm(now(), hour, minute)
    );
    timer.unref?.();
  };

  scheduleNext();
  return () => {
    cancelled = true;
    if (timer) {
      clearTimeout(timer);
    }
  };
}

export class SourceCatalogCache {
  private readonly categoryEntries = new Map<string, CatalogCacheEntry<MediaCategory[]>>();
  private readonly mediaEntries = new Map<string, CatalogCacheEntry<MediaItem[]>>();
  private readonly pendingCategories = new Map<string, Promise<MediaCategory[]>>();
  private readonly pendingMedia = new Map<string, Promise<MediaItem[]>>();
  private readonly sourceGenerations = new Map<string, number>();
  private readonly subscriptionIdByCacheScope = new Map<string, string>();
  private readonly warmedDays = new Set<string>();
  private generation = 0;
  private sourceStateGeneration = 0;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: SourceCatalogCacheOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_CATALOG_CACHE_TTL_MS;
  }

  invalidateAll(): void {
    // 先推进代次，再清空容器；旧请求即使稍后完成，也不能向新代缓存写回数据。
    this.generation += 1;
    this.sourceStateGeneration += 1;
    this.categoryEntries.clear();
    this.mediaEntries.clear();
    this.pendingCategories.clear();
    this.pendingMedia.clear();
    this.sourceGenerations.clear();
    this.subscriptionIdByCacheScope.clear();
    this.warmedDays.clear();
  }

  invalidateSource(subscriptionId: string | undefined, sourceId: string): void {
    const normalizedSourceId = sourceId.trim();
    if (!normalizedSourceId) {
      return;
    }

    const normalizedSubscriptionId = normalizeSubscriptionId(subscriptionId);
    const generationKey = sourceGenerationKey(normalizedSubscriptionId, normalizedSourceId);
    this.sourceGenerations.set(generationKey, this.readSourceGeneration(generationKey) + 1);
    this.sourceStateGeneration += 1;

    // 删除缓存和 pending 引用后，新请求可以立即重新加载；旧 Promise 依靠源代次检查无法回写。
    this.deleteSourceEntries(this.categoryEntries, normalizedSubscriptionId, normalizedSourceId);
    this.deleteSourceEntries(this.mediaEntries, normalizedSubscriptionId, normalizedSourceId);
    this.deleteSourceEntries(this.pendingCategories, normalizedSubscriptionId, normalizedSourceId);
    this.deleteSourceEntries(this.pendingMedia, normalizedSubscriptionId, normalizedSourceId);
  }

  async getCategories(scope: string, adapter: CatalogSourceAdapter, sourceId: string, options: CatalogCacheRequestOptions = {}): Promise<MediaCategory[]> {
    throwIfAborted(options.signal);
    const subscriptionId = normalizeSubscriptionId(options.subscriptionId);
    this.subscriptionIdByCacheScope.set(scope, subscriptionId);
    const generationKey = sourceGenerationKey(subscriptionId, sourceId);
    const requestedSourceGeneration = options.sourceGeneration ?? this.readSourceGeneration(generationKey);
    this.assertSourceGeneration(generationKey, requestedSourceGeneration);
    // 分类按订阅作用域和 sourceId 缓存，避免不同订阅里同名 sourceId 串数据。
    const key = categoryCacheKey(scope, sourceId);
    return waitForAbort(
      this.getOrLoad(this.categoryEntries, this.pendingCategories, key, generationKey, requestedSourceGeneration, options.forceRefresh === true, () =>
        options.signal ? adapter.listCategories(sourceId, options.signal) : adapter.listCategories(sourceId)
      ),
      options.signal
    );
  }

  async getMedia(scope: string, adapter: CatalogSourceAdapter, input: ListMediaInput, options: CatalogCacheRequestOptions = {}): Promise<MediaItem[]> {
    throwIfAborted(options.signal);
    const subscriptionId = normalizeSubscriptionId(options.subscriptionId);
    this.subscriptionIdByCacheScope.set(scope, subscriptionId);
    const generationKey = sourceGenerationKey(subscriptionId, input.sourceId);
    const requestedSourceGeneration = options.sourceGeneration ?? this.readSourceGeneration(generationKey);
    this.assertSourceGeneration(generationKey, requestedSourceGeneration);
    // 媒体列表按 sourceId、categoryId、page 缓存；用户进入非预热分类时，首次请求也会写入这里。
    const normalizedInput = { ...input, page: normalizeMediaPage(input.page) };
    const key = mediaCacheKey(scope, normalizedInput);
    return waitForAbort(
      this.getOrLoad(this.mediaEntries, this.pendingMedia, key, generationKey, requestedSourceGeneration, options.forceRefresh === true, () =>
        options.signal ? adapter.listMedia(normalizedInput, options.signal) : adapter.listMedia(normalizedInput)
      ),
      options.signal
    );
  }

  async warmTodayIfMissing(
    scope: string,
    adapter: CatalogSourceAdapter,
    appStore: CatalogAppStore,
    options: { signal?: AbortSignal; subscriptionId?: string } = {}
  ): Promise<SourceCatalogPrewarmReport> {
    throwIfAborted(options.signal);
    const subscriptionId = normalizeSubscriptionId(options.subscriptionId);
    this.subscriptionIdByCacheScope.set(scope, subscriptionId);
    // 启动补偿只检查当天是否已预热，避免容器重启后必须等到凌晨 3 点才有缓存。
    const key = warmupKey(scope, this.now());
    if (this.warmedDays.has(key)) {
      return {
        categoryCount: 0,
        errors: [],
        mediaCount: 0,
        skipped: true
      };
    }

    const prewarmGeneration = this.generation;
    const prewarmSourceStateGeneration = this.sourceStateGeneration;
    const report = await this.prewarmHomeCatalog(scope, adapter, appStore, {
      forceRefresh: false,
      generation: prewarmGeneration,
      signal: options.signal,
      sourceStateGeneration: prewarmSourceStateGeneration,
      subscriptionId
    });
    // invalidateAll 发生后，旧代预热不能把“当天已完成”标记写回。
    if (report.errors.length === 0 && this.generation === prewarmGeneration && this.sourceStateGeneration === prewarmSourceStateGeneration) {
      this.warmedDays.add(key);
    }
    return report;
  }

  async refreshToday(
    scope: string,
    adapter: CatalogSourceAdapter,
    appStore: CatalogAppStore,
    options: { signal?: AbortSignal; subscriptionId?: string } = {}
  ): Promise<SourceCatalogPrewarmReport> {
    const subscriptionId = normalizeSubscriptionId(options.subscriptionId);
    this.subscriptionIdByCacheScope.set(scope, subscriptionId);
    // 3 点定时刷新要绕过旧缓存，把首页关键数据更新到新的 24 小时缓存周期。
    const prewarmGeneration = this.generation;
    const prewarmSourceStateGeneration = this.sourceStateGeneration;
    const report = await this.prewarmHomeCatalog(scope, adapter, appStore, {
      forceRefresh: true,
      generation: prewarmGeneration,
      signal: options.signal,
      sourceStateGeneration: prewarmSourceStateGeneration,
      subscriptionId
    });
    if (report.errors.length === 0 && this.generation === prewarmGeneration && this.sourceStateGeneration === prewarmSourceStateGeneration) {
      this.warmedDays.add(warmupKey(scope, this.now()));
    }
    return report;
  }

  async warmSource(
    scope: string,
    adapter: CatalogSourceAdapter,
    appStore: CatalogAppStore,
    input: SourceCatalogWarmupInput,
    options: { signal?: AbortSignal } = {}
  ): Promise<SourceCatalogPrewarmReport> {
    const sourceId = input.sourceId.trim();
    if (!sourceId) {
      return { categoryCount: 0, errors: [], mediaCount: 0, skipped: true };
    }

    const subscriptionId = normalizeSubscriptionId(input.subscriptionId);
    this.subscriptionIdByCacheScope.set(scope, subscriptionId);
    const generation = this.generation;
    const generationKey = sourceGenerationKey(subscriptionId, sourceId);
    const sourceGeneration = this.readSourceGeneration(generationKey);
    const [sources, settings, shelves, preferences] = await Promise.all([
      waitForAbort(options.signal ? adapter.listSources(options.signal) : adapter.listSources(), options.signal),
      waitForAbort(appStore.readSettings(), options.signal),
      waitForAbort(appStore.listHomeShelves(), options.signal),
      waitForAbort(appStore.listSourcePreferences(), options.signal)
    ]);
    const prewarmOptions: SourceCatalogPrewarmOptions = {
      forceRefresh: false,
      generation,
      signal: options.signal,
      sourceGenerations: new Map([[sourceId, sourceGeneration]]),
      subscriptionId
    };
    this.assertPrewarmSourceActive(prewarmOptions, sourceId, sourceGeneration);

    const preferenceBySourceKey = new Map(preferences.map((preference) => [buildSourceScopeKey(preference.sourceId, preference.subscriptionId), preference]));
    const source = sources.find((item) => item.id === sourceId);
    if (!source || !isBrowsableMediaSource(source) || !sourceIsEnabled(source, subscriptionId, preferenceBySourceKey)) {
      return { categoryCount: 0, errors: [], mediaCount: 0, skipped: true };
    }

    return this.prewarmSources(scope, adapter, [source], settings, shelves, prewarmOptions);
  }

  private async getOrLoad<T>(
    entries: Map<string, CatalogCacheEntry<T>>,
    pending: Map<string, Promise<T>>,
    key: string,
    generationKey: string,
    requestSourceGeneration: number,
    forceRefresh: boolean,
    load: () => Promise<T>
  ): Promise<T> {
    const cached = entries.get(key);
    if (!forceRefresh && cached && cached.expiresAtMs > this.now()) {
      return cached.value;
    }

    const pendingLoad = pending.get(key);
    if (pendingLoad) {
      return pendingLoad;
    }

    const requestGeneration = this.generation;
    const request = load()
      .then((value) => {
        if (this.generation === requestGeneration && this.readSourceGeneration(generationKey) === requestSourceGeneration) {
          entries.set(key, {
            expiresAtMs: this.now() + this.ttlMs,
            value
          });
        }
        return value;
      })
      .finally(() => {
        // 全局或单源失效后的旧请求，都不得删除同 key 上已经建立的新 pending。
        if (this.generation === requestGeneration && this.readSourceGeneration(generationKey) === requestSourceGeneration && pending.get(key) === request) {
          pending.delete(key);
        }
      });
    pending.set(key, request);
    return request;
  }

  private async prewarmHomeCatalog(
    scope: string,
    adapter: CatalogSourceAdapter,
    appStore: CatalogAppStore,
    options: SourceCatalogPrewarmOptions
  ): Promise<SourceCatalogPrewarmReport> {
    this.assertPrewarmActive(options);
    // 预热范围保持克制：每个启用源的首个/默认分类、设置里的首页分类、以及用户配置的首页分类。
    const [sources, settings, shelves, preferences] = await Promise.all([
      waitForAbort(options.signal ? adapter.listSources(options.signal) : adapter.listSources(), options.signal),
      waitForAbort(appStore.readSettings(), options.signal),
      waitForAbort(appStore.listHomeShelves(), options.signal),
      waitForAbort(appStore.listSourcePreferences(), options.signal)
    ]);
    this.assertPrewarmActive(options);
    const preferenceBySourceKey = new Map(preferences.map((preference) => [buildSourceScopeKey(preference.sourceId, preference.subscriptionId), preference]));
    const enabledSources = sources.filter((source) => isBrowsableMediaSource(source) && sourceIsEnabled(source, options.subscriptionId, preferenceBySourceKey));
    return this.prewarmSources(scope, adapter, enabledSources, settings, shelves, options);
  }

  private async prewarmSources(
    scope: string,
    adapter: CatalogSourceAdapter,
    sources: Source[],
    settings: AppSettings,
    shelves: HomeShelf[],
    options: SourceCatalogPrewarmOptions
  ): Promise<SourceCatalogPrewarmReport> {
    const mediaInputs = new Map<string, { input: ListMediaInput; sourceGeneration: number; sourceName: string }>();
    const errors: string[] = [];
    let categoryCount = 0;
    let mediaCount = 0;
    const sourceGenerationById = new Map(
      sources.map((source) => [
        source.id,
        options.sourceGenerations?.get(source.id) ?? this.readSourceGeneration(sourceGenerationKey(options.subscriptionId, source.id))
      ])
    );
    const enabledSourceIds = new Set(sources.map((source) => source.id));

    for (const source of sources) {
      const sourceGeneration = sourceGenerationById.get(source.id) ?? 0;
      this.assertPrewarmSourceActive(options, source.id, sourceGeneration);
      try {
        const categories = await this.getCategories(scope, adapter, source.id, {
          forceRefresh: options.forceRefresh,
          signal: options.signal,
          sourceGeneration,
          subscriptionId: options.subscriptionId
        });
        this.assertPrewarmSourceActive(options, source.id, sourceGeneration);
        categoryCount += 1;
        const isHomeSource = source.id === settings.homeSourceId && normalizeSubscriptionId(settings.homeSubscriptionId) === options.subscriptionId;
        const preferredCategoryId = isHomeSource && settings.homeCategoryId ? settings.homeCategoryId : categories[0]?.id;
        const input = {
          sourceId: source.id,
          categoryId: preferredCategoryId,
          page: 1
        };
        mediaInputs.set(mediaCacheKey(scope, input), { input, sourceGeneration, sourceName: source.name });
      } catch (error: unknown) {
        this.assertPrewarmActive(options);
        errors.push(`${source.name}: ${errorMessage(error)}`);
      }
    }

    for (const shelf of shelves) {
      this.assertPrewarmActive(options);
      if (!shelf.enabled || normalizeSubscriptionId(shelf.subscriptionId) !== options.subscriptionId || !enabledSourceIds.has(shelf.sourceId)) {
        continue;
      }

      const sourceGeneration = sourceGenerationById.get(shelf.sourceId) ?? 0;
      if (this.readSourceGeneration(sourceGenerationKey(options.subscriptionId, shelf.sourceId)) !== sourceGeneration) {
        continue;
      }
      const input = {
        sourceId: shelf.sourceId,
        categoryId: shelf.categoryId || undefined,
        page: 1
      };
      mediaInputs.set(mediaCacheKey(scope, input), { input, sourceGeneration, sourceName: shelf.name });
    }

    for (const target of mediaInputs.values()) {
      this.assertPrewarmSourceActive(options, target.input.sourceId, target.sourceGeneration);
      try {
        await this.getMedia(scope, adapter, target.input, {
          forceRefresh: options.forceRefresh,
          signal: options.signal,
          sourceGeneration: target.sourceGeneration,
          subscriptionId: options.subscriptionId
        });
        this.assertPrewarmSourceActive(options, target.input.sourceId, target.sourceGeneration);
        mediaCount += 1;
      } catch (error: unknown) {
        this.assertPrewarmActive(options);
        errors.push(`${target.sourceName}: ${errorMessage(error)}`);
      }
    }

    return {
      categoryCount,
      errors,
      mediaCount,
      skipped: false
    };
  }

  private assertPrewarmActive(options: Pick<SourceCatalogPrewarmOptions, "generation" | "signal" | "sourceStateGeneration">): void {
    throwIfAborted(options.signal);
    if (
      this.generation !== options.generation ||
      (options.sourceStateGeneration !== undefined && this.sourceStateGeneration !== options.sourceStateGeneration)
    ) {
      throw new Error("source catalog prewarm invalidated");
    }
  }

  private assertPrewarmSourceActive(options: SourceCatalogPrewarmOptions, sourceId: string, sourceGeneration: number): void {
    this.assertPrewarmActive(options);
    this.assertSourceGeneration(sourceGenerationKey(options.subscriptionId, sourceId), sourceGeneration);
  }

  private assertSourceGeneration(generationKey: string, expectedGeneration: number): void {
    if (this.readSourceGeneration(generationKey) !== expectedGeneration) {
      throw new Error("source catalog source invalidated");
    }
  }

  private readSourceGeneration(generationKey: string): number {
    return this.sourceGenerations.get(generationKey) ?? 0;
  }

  private deleteSourceEntries<T>(entries: Map<string, T>, subscriptionId: string, sourceId: string): void {
    for (const key of entries.keys()) {
      const cacheScopeAndSource = readCatalogCacheScopeAndSource(key);
      if (!cacheScopeAndSource) {
        continue;
      }
      const [scope, cachedSourceId] = cacheScopeAndSource;
      if (cachedSourceId === sourceId && this.subscriptionIdByCacheScope.get(scope) === subscriptionId) {
        entries.delete(key);
      }
    }
  }
}
