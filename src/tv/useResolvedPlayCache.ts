import { useCallback, useEffect, useRef } from "react";
import type { Episode, MediaDetail, ResolvedPlay } from "../shared/media";
import { resolvePlayUrl } from "./api";

const RESOLVED_PLAY_CACHE_TTL_MS = 5 * 60 * 1000;
const RESOLVED_PLAY_CACHE_MAX_ENTRIES = 32;
const EPISODE_PRE_RESOLVE_DELAY_MS = 280;

interface ResolvedPlayCacheEntry {
  cachedAt: number;
  resolved: ResolvedPlay;
}

function buildPlaybackResolveKey(sourceId: string, episode: Episode, subscriptionId?: string): string {
  return `${subscriptionId ?? "default"}\n${sourceId}\n${episode.playFrom ?? ""}\n${episode.playUrl}`;
}

function pruneResolvedPlayCache(cache: Map<string, ResolvedPlayCacheEntry>, now = Date.now()) {
  for (const [key, entry] of cache) {
    if (now - entry.cachedAt >= RESOLVED_PLAY_CACHE_TTL_MS) {
      cache.delete(key);
    }
  }

  while (cache.size > RESOLVED_PLAY_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) {
      return;
    }
    cache.delete(oldestKey);
  }
}

export function useResolvedPlayCache() {
  const resolvedPlayCacheRef = useRef<Map<string, ResolvedPlayCacheEntry>>(new Map());
  const resolvedPlayRequestsRef = useRef<Map<string, Promise<ResolvedPlay>>>(new Map());
  const preResolveTimerRef = useRef<number | null>(null);

  const clearPreResolveTimer = useCallback(() => {
    if (preResolveTimerRef.current !== null) {
      window.clearTimeout(preResolveTimerRef.current);
      preResolveTimerRef.current = null;
    }
  }, []);

  const resolveEpisodePlayUrl = useCallback((sourceId: string, episode: Episode, subscriptionId?: string): Promise<ResolvedPlay> => {
    const cacheKey = buildPlaybackResolveKey(sourceId, episode, subscriptionId);
    const now = Date.now();
    const cached = resolvedPlayCacheRef.current.get(cacheKey);
    if (cached && now - cached.cachedAt < RESOLVED_PLAY_CACHE_TTL_MS) {
      return Promise.resolve(cached.resolved);
    }

    if (cached) {
      resolvedPlayCacheRef.current.delete(cacheKey);
    }

    const pendingRequest = resolvedPlayRequestsRef.current.get(cacheKey);
    if (pendingRequest) {
      return pendingRequest;
    }

    const request = (subscriptionId
      ? resolvePlayUrl(sourceId, episode.playUrl, episode.playFrom, subscriptionId)
      : resolvePlayUrl(sourceId, episode.playUrl, episode.playFrom))
      .then((resolved) => {
        resolvedPlayCacheRef.current.set(cacheKey, { cachedAt: Date.now(), resolved });
        pruneResolvedPlayCache(resolvedPlayCacheRef.current);
        return resolved;
      })
      .finally(() => {
        resolvedPlayRequestsRef.current.delete(cacheKey);
      });
    resolvedPlayRequestsRef.current.set(cacheKey, request);
    return request;
  }, []);

  const preResolveEpisode = useCallback(
    (sourceId: string, episode: Episode, options: { immediate?: boolean; subscriptionId?: string } = {}) => {
      clearPreResolveTimer();
      const run = () => {
        void resolveEpisodePlayUrl(sourceId, episode, options.subscriptionId).catch(() => undefined);
      };

      if (options.immediate) {
        run();
        return;
      }

      preResolveTimerRef.current = window.setTimeout(run, EPISODE_PRE_RESOLVE_DELAY_MS);
    },
    [clearPreResolveTimer, resolveEpisodePlayUrl]
  );

  const preResolveFirstEpisode = useCallback(
    (targetDetail: MediaDetail) => {
      const firstEpisode = targetDetail.episodes[0];
      if (firstEpisode) {
        preResolveEpisode(targetDetail.sourceId, firstEpisode, {
          immediate: true,
          subscriptionId: targetDetail.subscriptionId
        });
      }
    },
    [preResolveEpisode]
  );

  useEffect(() => clearPreResolveTimer, [clearPreResolveTimer]);

  return {
    preResolveEpisode,
    preResolveFirstEpisode,
    resolveEpisodePlayUrl
  };
}
