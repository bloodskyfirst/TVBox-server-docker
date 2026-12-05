import type { MediaItem } from "../shared/media";
import { fetchMediaItems } from "./api";

const MEDIA_ITEMS_CACHE_TTL_MS = 60 * 1000;

function normalizeSubscriptionId(subscriptionId?: string): string {
  return subscriptionId?.trim() || "default";
}

function mediaItemsCacheKey(sourceId: string, categoryId: string | undefined, page: number, subscriptionId?: string, filters?: Record<string, string>): string {
  return JSON.stringify([
    normalizeSubscriptionId(subscriptionId),
    sourceId,
    categoryId ?? "",
    page,
    Object.entries(filters ?? {}).sort(([a], [b]) => a.localeCompare(b))
  ]);
}

function sourceCacheKey(sourceId: string, subscriptionId?: string): string {
  return JSON.stringify([normalizeSubscriptionId(subscriptionId), sourceId]);
}

function cacheKeyMatchesSource(key: string, sourceId: string, subscriptionId?: string): boolean {
  try {
    const parts = JSON.parse(key) as unknown;
    return Array.isArray(parts) && parts[0] === normalizeSubscriptionId(subscriptionId) && parts[1] === sourceId;
  } catch {
    return false;
  }
}

export function createMediaItemsRequestCache() {
  const cachedItems = new Map<string, { expiresAtMs: number; items: MediaItem[] }>();
  const pendingItems = new Map<string, Promise<MediaItem[]>>();
  const sourceGenerations = new Map<string, number>();

  const fetch = (sourceId: string, categoryId: string | undefined, page: number, subscriptionId?: string, filters?: Record<string, string>) => {
    const key = mediaItemsCacheKey(sourceId, categoryId, page, subscriptionId, filters);
    const generationKey = sourceCacheKey(sourceId, subscriptionId);
    const sourceGeneration = sourceGenerations.get(generationKey) ?? 0;
    const cached = cachedItems.get(key);
    if (cached && cached.expiresAtMs > Date.now()) {
      return Promise.resolve(cached.items);
    }

    const pending = pendingItems.get(key);
    if (pending) {
      return pending;
    }

    const request = fetchMediaItems(sourceId, categoryId, page, subscriptionId, filters)
      .then((items) => {
        if ((sourceGenerations.get(generationKey) ?? 0) === sourceGeneration) {
          cachedItems.set(key, {
            expiresAtMs: Date.now() + MEDIA_ITEMS_CACHE_TTL_MS,
            items
          });
        }
        return items;
      })
      .finally(() => {
        if ((sourceGenerations.get(generationKey) ?? 0) === sourceGeneration && pendingItems.get(key) === request) {
          pendingItems.delete(key);
        }
      });
    pendingItems.set(key, request);
    return request;
  };

  const invalidateSource = (sourceId: string, subscriptionId?: string) => {
    const generationKey = sourceCacheKey(sourceId, subscriptionId);
    sourceGenerations.set(generationKey, (sourceGenerations.get(generationKey) ?? 0) + 1);
    for (const key of cachedItems.keys()) {
      if (cacheKeyMatchesSource(key, sourceId, subscriptionId)) {
        cachedItems.delete(key);
      }
    }
    for (const key of pendingItems.keys()) {
      if (cacheKeyMatchesSource(key, sourceId, subscriptionId)) {
        pendingItems.delete(key);
      }
    }
  };

  return { fetch, invalidateSource };
}
