import { useCallback, useEffect, useMemo, useState } from "react";
import type { Episode, MediaItem, PlaybackProgress, WatchHistoryItem } from "../shared/media";
import { DEFAULT_SUBSCRIPTION_ID } from "../shared/settings";
import {
  fetchFavorites,
  fetchPlaybackProgress,
  fetchWatchHistory,
  removeFavoriteItem,
  removeWatchHistoryItem,
  saveFavoriteItem,
  savePlaybackProgress,
  saveWatchHistory
} from "./api";

const MAX_SHELF_ITEMS = 24;

function mediaKey(item: MediaItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}`;
}

function toMediaItem(item: MediaItem): MediaItem {
  return {
    id: item.id,
    subscriptionId: item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID,
    sourceId: item.sourceId,
    title: item.title,
    subtitle: item.subtitle,
    coverUrl: item.coverUrl,
    description: item.description,
    tags: item.tags,
    year: item.year,
    rating: item.rating
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseMediaItem(value: unknown): MediaItem | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.sourceId !== "string" || typeof value.title !== "string") {
    return null;
  }

  return {
    id: value.id,
    subscriptionId: typeof value.subscriptionId === "string" ? value.subscriptionId : DEFAULT_SUBSCRIPTION_ID,
    sourceId: value.sourceId,
    title: value.title,
    subtitle: typeof value.subtitle === "string" ? value.subtitle : undefined,
    coverUrl: typeof value.coverUrl === "string" ? value.coverUrl : undefined,
    description: typeof value.description === "string" ? value.description : undefined,
    tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : [],
    year: typeof value.year === "string" ? value.year : undefined,
    rating: typeof value.rating === "number" ? value.rating : undefined
  };
}

function parseHistoryItem(value: unknown): WatchHistoryItem | null {
  const mediaItem = parseMediaItem(value);
  if (!mediaItem || !isRecord(value) || typeof value.episodeId !== "string" || typeof value.episodeTitle !== "string") {
    return null;
  }

  return {
    ...mediaItem,
    episodeId: value.episodeId,
    episodeTitle: value.episodeTitle,
    watchedAt: typeof value.watchedAt === "string" ? value.watchedAt : new Date(0).toISOString()
  };
}

function progressKey(progress: PlaybackProgress): string {
  return `${progress.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${progress.sourceId ?? ""}:${progress.mediaId}:${progress.episodeId}`;
}

function historyProgressKey(item: WatchHistoryItem): string {
  return `${item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}:${item.sourceId}:${item.id}:${item.episodeId}`;
}

function sortHistoryByProgress(history: WatchHistoryItem[], progressItems: PlaybackProgress[]): WatchHistoryItem[] {
  const progressUpdatedAt = new Map(progressItems.map((item) => [progressKey(item), item.updatedAt]));
  return [...history].sort((left, right) => {
    const leftTime = Date.parse(progressUpdatedAt.get(historyProgressKey(left)) ?? left.watchedAt);
    const rightTime = Date.parse(progressUpdatedAt.get(historyProgressKey(right)) ?? right.watchedAt);
    return rightTime - leftTime;
  });
}

function upsertProgressItems(progressItems: PlaybackProgress[], progress: PlaybackProgress): PlaybackProgress[] {
  const key = progressKey(progress);
  return [progress, ...progressItems.filter((item) => progressKey(item) !== key)];
}

export function useMediaLibraryState() {
  const [favorites, setFavorites] = useState<MediaItem[]>([]);
  const [history, setHistory] = useState<WatchHistoryItem[]>([]);
  const [playbackProgress, setPlaybackProgress] = useState<PlaybackProgress[]>([]);

  const favoriteKeys = useMemo(() => new Set(favorites.map(mediaKey)), [favorites]);

  const isFavorite = useCallback((item: MediaItem | null | undefined) => Boolean(item && favoriteKeys.has(mediaKey(item))), [favoriteKeys]);

  useEffect(() => {
    let isMounted = true;
    Promise.all([fetchFavorites(), fetchWatchHistory(), fetchPlaybackProgress()])
      .then(([nextFavorites, nextHistory, nextProgress]) => {
        if (!isMounted) {
          return;
        }
        const parsedProgress = nextProgress;
        setFavorites(nextFavorites.map(parseMediaItem).filter((item): item is MediaItem => Boolean(item)).slice(0, MAX_SHELF_ITEMS));
        setPlaybackProgress(parsedProgress);
        setHistory(
          sortHistoryByProgress(
            nextHistory.map(parseHistoryItem).filter((item): item is WatchHistoryItem => Boolean(item)),
            parsedProgress
          ).slice(0, MAX_SHELF_ITEMS)
        );
      })
      .catch(() => undefined);

    return () => {
      isMounted = false;
    };
  }, []);

  const toggleFavorite = useCallback(async (item: MediaItem) => {
    const key = mediaKey(item);
    const isRemoving = favorites.some((favorite) => mediaKey(favorite) === key);
    const favoriteItem = toMediaItem(item);

    if (isRemoving) {
      await removeFavoriteItem(item.sourceId, item.id, item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID);
      setFavorites((current) => current.filter((favorite) => mediaKey(favorite) !== key));
      return;
    }

    await saveFavoriteItem(favoriteItem);
    setFavorites((current) => [favoriteItem, ...current.filter((favorite) => mediaKey(favorite) !== key)].slice(0, MAX_SHELF_ITEMS));
  }, [favorites]);

  const recordHistory = useCallback(async (item: MediaItem, episode: Episode) => {
    const historyItem: WatchHistoryItem = {
      ...toMediaItem(item),
      episodeId: episode.id,
      episodeTitle: episode.title,
      watchedAt: new Date().toISOString()
    };
    const key = mediaKey(item);

    await saveWatchHistory(toMediaItem(item), episode);
    setHistory((current) => [historyItem, ...current.filter((item) => mediaKey(item) !== key)].slice(0, MAX_SHELF_ITEMS));
  }, []);

  const recordPlaybackProgress = useCallback(async (progress: PlaybackProgress) => {
    setPlaybackProgress((current) => upsertProgressItems(current, progress).slice(0, MAX_SHELF_ITEMS));
    await savePlaybackProgress(progress);
  }, []);

  const removeHistoryItems = useCallback(async (items: WatchHistoryItem[]) => {
    const keys = new Set(items.map(mediaKey));
    await Promise.all(items.map((item) => removeWatchHistoryItem(item.sourceId, item.id, item.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID)));
    setHistory((current) => current.filter((item) => !keys.has(mediaKey(item))));
  }, []);

  return {
    favorites,
    history,
    isFavorite,
    playbackProgress,
    recordHistory,
    recordPlaybackProgress,
    removeHistoryItems,
    toggleFavorite
  };
}
