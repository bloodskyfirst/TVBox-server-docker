import type {
  PlaybackPlaylist,
  PlaybackPlaylistState,
  PlaybackProgress,
  PlaybackQueue,
  PlaybackQueueItem,
  PlaybackQueueMode,
  PlaybackSkipRuleLookup
} from "../shared/media";
import type { LibraryStateRouteOptions } from "./routeContracts";
import { readEpisode, readFiniteNumber, readMediaItem, readString } from "./routeReaders";

function nowIso(): string {
  return new Date().toISOString();
}

function readPlaybackProgress(value: unknown): PlaybackProgress | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const progress = value as Partial<PlaybackProgress>;
  const positionSeconds = readFiniteNumber(progress.positionSeconds);
  const durationSeconds = readFiniteNumber(progress.durationSeconds);
  if (
    typeof progress.mediaId !== "string" ||
    typeof progress.episodeId !== "string" ||
    positionSeconds === undefined ||
    durationSeconds === undefined ||
    typeof progress.updatedAt !== "string"
  ) {
    return undefined;
  }

  return {
    subscriptionId: typeof progress.subscriptionId === "string" ? progress.subscriptionId : undefined,
    sourceId: typeof progress.sourceId === "string" ? progress.sourceId : undefined,
    mediaId: progress.mediaId,
    episodeId: progress.episodeId,
    positionSeconds,
    durationSeconds,
    updatedAt: progress.updatedAt
  };
}

function readPlaybackQueueMode(value: unknown): PlaybackQueueMode | undefined {
  return value === "loop" || value === "sequence" || value === "shuffle" ? value : undefined;
}

function readPlaybackQueueItem(value: unknown): PlaybackQueueItem | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const item = value as Partial<PlaybackQueueItem>;
  const playUrl = readString(item.playUrl);
  if (
    typeof item.id !== "string" ||
    typeof item.sourceId !== "string" ||
    typeof item.mediaId !== "string" ||
    typeof item.title !== "string" ||
    typeof item.episodeId !== "string" ||
    typeof item.episodeTitle !== "string" ||
    typeof item.addedAt !== "string" ||
    !playUrl
  ) {
    return undefined;
  }

  return {
    id: item.id,
    subscriptionId: typeof item.subscriptionId === "string" ? item.subscriptionId : undefined,
    sourceId: item.sourceId,
    mediaId: item.mediaId,
    title: item.title,
    coverUrl: typeof item.coverUrl === "string" ? item.coverUrl : undefined,
    episodeId: item.episodeId,
    episodeTitle: item.episodeTitle,
    playUrl,
    playFrom: typeof item.playFrom === "string" ? item.playFrom : undefined,
    sourceName: typeof item.sourceName === "string" ? item.sourceName : undefined,
    addedAt: item.addedAt
  };
}

function readPlaybackQueue(value: unknown): PlaybackQueue | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const queue = value as Partial<PlaybackQueue>;
  const mode = readPlaybackQueueMode(queue.mode);
  const currentIndex = Number.isInteger(queue.currentIndex) ? Number(queue.currentIndex) : undefined;
  if (mode === undefined || currentIndex === undefined || currentIndex < 0 || typeof queue.updatedAt !== "string") {
    return undefined;
  }

  const items = Array.isArray(queue.items) ? queue.items.map(readPlaybackQueueItem) : [];
  if (!Array.isArray(queue.items) || items.some((item) => !item)) {
    return undefined;
  }

  const safeItems = items.filter((item): item is PlaybackQueueItem => Boolean(item));
  if (safeItems.length === 0 && currentIndex !== 0) {
    return undefined;
  }
  if (safeItems.length > 0 && currentIndex >= safeItems.length) {
    return undefined;
  }

  return {
    currentIndex,
    items: safeItems,
    mode,
    updatedAt: queue.updatedAt
  };
}

function readPlaybackPlaylist(value: unknown): PlaybackPlaylist | undefined {
  const queue = readPlaybackQueue(value);
  if (!queue || !value || typeof value !== "object") {
    return undefined;
  }

  const playlist = value as Partial<PlaybackPlaylist>;
  if (typeof playlist.id !== "string" || typeof playlist.name !== "string" || typeof playlist.createdAt !== "string") {
    return undefined;
  }

  return {
    ...queue,
    createdAt: playlist.createdAt,
    id: playlist.id,
    name: playlist.name
  };
}

function readPlaybackPlaylistState(value: unknown): PlaybackPlaylistState | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const state = value as Partial<PlaybackPlaylistState>;
  if (typeof state.currentPlaylistId !== "string" || typeof state.updatedAt !== "string" || !Array.isArray(state.playlists)) {
    return undefined;
  }

  const playlists = state.playlists.map(readPlaybackPlaylist);
  if (playlists.some((playlist) => !playlist)) {
    return undefined;
  }

  const safePlaylists = playlists.filter((playlist): playlist is PlaybackPlaylist => Boolean(playlist));
  const ids = new Set(safePlaylists.map((playlist) => playlist.id));
  if (safePlaylists.length === 0 || ids.size !== safePlaylists.length || !ids.has(state.currentPlaylistId)) {
    return undefined;
  }

  return {
    currentPlaylistId: state.currentPlaylistId,
    playlists: safePlaylists,
    updatedAt: state.updatedAt
  };
}

function readOptionalSeconds(value: unknown): number | null | undefined {
  if (value === null) {
    return null;
  }
  if (value === undefined) {
    return undefined;
  }

  return readFiniteNumber(value);
}

function readPlaybackSkipRuleInput(value: unknown):
  | {
      introSeconds?: number | null;
      mediaId?: string;
      outroSeconds?: number | null;
      sourceId?: string;
      subscriptionId?: string;
      titleName: string;
    }
  | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const body = value as {
    introSeconds?: unknown;
    mediaId?: unknown;
    outroSeconds?: unknown;
    sourceId?: unknown;
    subscriptionId?: unknown;
    titleName?: unknown;
  };
  const titleName = readString(body.titleName);
  const introSeconds = readOptionalSeconds(body.introSeconds);
  const outroSeconds = readOptionalSeconds(body.outroSeconds);
  if (!titleName || (introSeconds === undefined && outroSeconds === undefined)) {
    return undefined;
  }

  return {
    titleName,
    mediaId: readString(body.mediaId) || undefined,
    sourceId: readString(body.sourceId) || undefined,
    subscriptionId: readString(body.subscriptionId) || undefined,
    introSeconds: introSeconds === undefined ? undefined : introSeconds,
    outroSeconds: outroSeconds === undefined ? undefined : outroSeconds
  };
}

function readPlaybackSkipRuleLookup(query: {
  mediaId?: unknown;
  sourceId?: unknown;
  subscriptionId?: unknown;
  title?: unknown;
}): string | PlaybackSkipRuleLookup | undefined {
  const titleName = readString(query.title);
  if (!titleName) {
    return undefined;
  }

  const mediaId = readString(query.mediaId);
  const sourceId = readString(query.sourceId);
  const subscriptionId = readString(query.subscriptionId);
  return mediaId || sourceId || subscriptionId
    ? {
        titleName,
        mediaId: mediaId || undefined,
        sourceId: sourceId || undefined,
        subscriptionId: subscriptionId || undefined
      }
    : titleName;
}

export function registerLibraryStateRoutes(options: LibraryStateRouteOptions): void {
  const { app, appStore, progressStore } = options;

  app.get("/api/library/favorites", async () => ({
    items: await appStore.listFavorites()
  }));

  app.post<{ Body: { item?: unknown } }>("/api/library/favorites", async (request, reply) => {
    const item = readMediaItem(request.body?.item);
    if (!item) {
      reply.code(400);
      return { error: "item must be a media item" };
    }

    await appStore.saveFavorite(item);
    return { ok: true };
  });

  app.delete<{ Params: { sourceId: string; mediaId: string }; Querystring: { subscriptionId?: string } }>(
    "/api/library/favorites/:sourceId/:mediaId",
    async (request) => {
      await appStore.removeFavorite(request.params.sourceId, request.params.mediaId, request.query.subscriptionId);
      return { ok: true };
    }
  );

  app.get("/api/library/history", async () => ({
    items: await appStore.listHistory()
  }));

  app.post<{ Body: { episode?: unknown; item?: unknown } }>("/api/library/history", async (request, reply) => {
    const item = readMediaItem(request.body?.item);
    const episode = readEpisode(request.body?.episode);
    if (!item || !episode) {
      reply.code(400);
      return { error: "item and episode must be valid" };
    }

    await appStore.saveHistory({
      ...item,
      episodeId: episode.id,
      episodeTitle: episode.title,
      watchedAt: nowIso()
    });
    return { ok: true };
  });

  app.delete<{ Params: { sourceId: string; mediaId: string }; Querystring: { subscriptionId?: string } }>(
    "/api/library/history/:sourceId/:mediaId",
    async (request) => {
      await appStore.removeHistory(request.params.sourceId, request.params.mediaId, request.query.subscriptionId);
      return { ok: true };
    }
  );

  app.get("/api/search/history", async () => ({
    items: await appStore.listSearchHistory()
  }));

  app.post<{ Body: { keyword?: unknown; sourceId?: unknown; subscriptionId?: unknown } }>("/api/search/history", async (request, reply) => {
    const keyword = readString(request.body?.keyword);
    const sourceId = readString(request.body?.sourceId);
    const subscriptionId = readString(request.body?.subscriptionId);
    if (!keyword || !sourceId) {
      reply.code(400);
      return { error: "keyword and sourceId must be non-empty strings" };
    }

    await appStore.saveSearchKeyword({
      keyword,
      sourceId,
      subscriptionId: subscriptionId || undefined,
      searchedAt: nowIso()
    });
    return { ok: true };
  });

  app.get("/api/progress", async () => ({
    items: await progressStore.list()
  }));

  app.post<{ Body: { progress?: unknown } }>("/api/progress", async (request, reply) => {
    const progress = readPlaybackProgress(request.body?.progress);
    if (!progress) {
      reply.code(400);
      return { error: "progress must be valid" };
    }

    await progressStore.save(progress);
    return { ok: true };
  });

  // 兼容旧版单队列客户端；当前电视端统一读写 /api/playback/playlists。
  app.get("/api/playback/queue", async () => ({
    queue: await appStore.readPlaybackQueue()
  }));

  app.put<{ Body: { queue?: unknown } }>("/api/playback/queue", async (request, reply) => {
    const queue = readPlaybackQueue(request.body?.queue);
    if (!queue) {
      reply.code(400);
      return { error: "queue must be valid" };
    }

    // 队列是用户当前播放上下文，保存整份快照，前端负责排序、删除和当前下标计算。
    return { queue: await appStore.savePlaybackQueue(queue) };
  });

  app.get("/api/playback/playlists", async () => ({
    playlists: await appStore.readPlaybackPlaylists()
  }));

  app.put<{ Body: { playlists?: unknown } }>("/api/playback/playlists", async (request, reply) => {
    const playlists = readPlaybackPlaylistState(request.body?.playlists);
    if (!playlists) {
      reply.code(400);
      return { error: "playlists must be valid" };
    }

    // 播放列表状态包含当前列表 ID 和所有列表快照，保存时必须整体校验，避免当前列表指向已删除列表。
    return { playlists: await appStore.savePlaybackPlaylists(playlists) };
  });

  app.get<{ Querystring: { mediaId?: unknown; sourceId?: unknown; subscriptionId?: unknown; title?: unknown } }>(
    "/api/playback/skip-rules",
    async (request) => {
      const lookup = readPlaybackSkipRuleLookup(request.query);
      if (lookup) {
        return { rule: await appStore.getPlaybackSkipRule(lookup) };
      }

      return { items: await appStore.listPlaybackSkipRules() };
    }
  );

  app.put<{ Body: unknown }>("/api/playback/skip-rules", async (request, reply) => {
    const input = readPlaybackSkipRuleInput(request.body);
    if (!input) {
      reply.code(400);
      return { error: "skip rule must be valid" };
    }

    return { rule: await appStore.savePlaybackSkipRule(input) };
  });

  app.delete<{ Querystring: { mediaId?: unknown; sourceId?: unknown; subscriptionId?: unknown; title?: unknown } }>(
    "/api/playback/skip-rules",
    async (request) => {
      const lookup = readPlaybackSkipRuleLookup(request.query);
      if (lookup) {
        await appStore.deletePlaybackSkipRule(lookup);
      } else {
        await appStore.clearPlaybackSkipRules();
      }

      return { ok: true };
    }
  );
}
