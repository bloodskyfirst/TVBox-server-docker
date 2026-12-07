import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_PLAYBACK_PLAYLIST_ID, DEFAULT_PLAYBACK_PLAYLIST_NAME } from "../../shared/media";
import type {
  HomeShelf,
  HomeShelfInput,
  MediaItem,
  PlaybackPlaylist,
  PlaybackPlaylistState,
  PlaybackQueue,
  PlaybackQueueItem,
  PlaybackQueueMode,
  PlaybackProgress,
  PlaybackSkipRule,
  PlaybackSkipRuleLookup,
  SearchHistoryItem,
  SourcePreference,
  SourcePreferenceInput,
  SourceResolveResultInput,
  WatchHistoryItem
} from "../../shared/media";
import {
  createBuiltInSubscriptions,
  createDefaultSubscription,
  DEFAULT_SUBSCRIPTION_ID,
  DEFAULT_SUBSCRIPTION_NAME,
  normalizePlaybackPreferences,
  normalizeSubscriptions,
  normalizeSubscriptionType,
  normalizeTvUiPreferences,
  normalizeUpdatePreferences,
  validateSubscriptionUrl,
  type AppSettings,
  type PlaybackPreferences,
  type Subscription,
  type SubscriptionType,
  type TvUiPreferences,
  type UpdatePreferences
} from "../../shared/settings";

const MAX_LIBRARY_ITEMS = 24;
const MAX_PROGRESS_ITEMS = 120;
const MAX_SEARCH_HISTORY_ITEMS = 20;
const MAX_SKIP_RULE_ITEMS = 120;

export interface SqliteAppStoreOptions {
  /** 安装向导传入的初始订阅地址列表；只在首次创建数据库时写入，不覆盖用户已有配置。 */
  initialSubscriptionUrls?: string[];
}

type SettingKey =
  | "homeCategoryId"
  | "homeSubscriptionId"
  | "homeSourceId"
  | "playbackPreferences"
  | "playbackPlaylists"
  | "playbackQueue"
  | "subscriptions"
  | "subscriptionType"
  | "subscriptionUrl"
  | "tvUiPreferences"
  | "updatePreferences";

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonItem<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function normalizeTitleKey(titleName: string): string {
  return titleName.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function normalizeOptionalScopeId(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed || undefined;
}

function normalizeSubscriptionScopeId(value: string | undefined): string {
  return normalizeOptionalScopeId(value) ?? DEFAULT_SUBSCRIPTION_ID;
}

function readPlaybackSkipRuleLookup(input: string | PlaybackSkipRuleLookup): {
  mediaId?: string;
  sourceId?: string;
  subscriptionId?: string;
  titleKey: string;
  titleName: string;
} | null {
  const titleName = (typeof input === "string" ? input : input.titleName).trim();
  const titleKey = normalizeTitleKey(titleName);
  if (!titleKey) {
    return null;
  }

  return {
    titleKey,
    titleName,
    mediaId: typeof input === "string" ? undefined : normalizeOptionalScopeId(input.mediaId),
    sourceId: typeof input === "string" ? undefined : normalizeOptionalScopeId(input.sourceId),
    subscriptionId: typeof input === "string" ? undefined : normalizeOptionalScopeId(input.subscriptionId)
  };
}

function buildPlaybackSkipRuleKey(input: { mediaId?: string; sourceId?: string; subscriptionId?: string; titleKey: string }): string {
  const parts: string[] = [];
  if (input.subscriptionId) {
    parts.push(`subscription:${input.subscriptionId}`);
  }
  if (input.sourceId) {
    parts.push(`source:${input.sourceId}`);
  }
  if (input.mediaId) {
    parts.push(`media:${input.mediaId}`);
  }
  parts.push(`title:${input.titleKey}`);
  return parts.join("\u001f");
}

function buildPlaybackSkipRuleLookupKeys(input: { mediaId?: string; sourceId?: string; subscriptionId?: string; titleKey: string }): string[] {
  const keys: string[] = [];
  if (input.subscriptionId && input.sourceId && input.mediaId) {
    keys.push(buildPlaybackSkipRuleKey(input));
  }
  if (input.subscriptionId && input.mediaId) {
    keys.push(buildPlaybackSkipRuleKey({ subscriptionId: input.subscriptionId, mediaId: input.mediaId, titleKey: input.titleKey }));
  }
  if (input.subscriptionId && input.sourceId) {
    keys.push(buildPlaybackSkipRuleKey({ subscriptionId: input.subscriptionId, sourceId: input.sourceId, titleKey: input.titleKey }));
  }
  if (input.subscriptionId) {
    keys.push(buildPlaybackSkipRuleKey({ subscriptionId: input.subscriptionId, titleKey: input.titleKey }));
  }
  if (input.sourceId && input.mediaId) {
    keys.push(buildPlaybackSkipRuleKey({ sourceId: input.sourceId, mediaId: input.mediaId, titleKey: input.titleKey }));
  }
  if (input.mediaId) {
    keys.push(buildPlaybackSkipRuleKey({ mediaId: input.mediaId, titleKey: input.titleKey }));
  }
  if (input.sourceId) {
    keys.push(buildPlaybackSkipRuleKey({ sourceId: input.sourceId, titleKey: input.titleKey }));
  }
  keys.push(buildPlaybackSkipRuleKey({ titleKey: input.titleKey }));
  return [...new Set(keys)];
}

function emptyPlaybackQueue(): PlaybackQueue {
  return {
    currentIndex: 0,
    items: [],
    mode: "sequence",
    updatedAt: nowIso()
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
  const playUrl = typeof item.playUrl === "string" ? item.playUrl.trim() : "";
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
    subscriptionId: normalizeSubscriptionScopeId(item.subscriptionId),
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

function readPlaybackQueueSetting(value: unknown): PlaybackQueue | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const queue = value as Partial<PlaybackQueue>;
  const mode = readPlaybackQueueMode(queue.mode);
  const items = Array.isArray(queue.items) ? queue.items.map(readPlaybackQueueItem) : [];
  const currentIndex = Number.isInteger(queue.currentIndex) ? Number(queue.currentIndex) : -1;
  if (!mode || !Array.isArray(queue.items) || items.some((item) => !item) || currentIndex < 0 || typeof queue.updatedAt !== "string") {
    return null;
  }

  const safeItems = items.filter((item): item is PlaybackQueueItem => Boolean(item));
  if (safeItems.length === 0 && currentIndex !== 0) {
    return null;
  }
  if (safeItems.length > 0 && currentIndex >= safeItems.length) {
    return null;
  }

  return {
    currentIndex,
    items: safeItems,
    mode,
    updatedAt: queue.updatedAt
  };
}

function createDefaultPlaybackPlaylist(queue: PlaybackQueue = emptyPlaybackQueue()): PlaybackPlaylist {
  return {
    ...queue,
    createdAt: queue.updatedAt,
    id: DEFAULT_PLAYBACK_PLAYLIST_ID,
    name: DEFAULT_PLAYBACK_PLAYLIST_NAME
  };
}

function createDefaultPlaybackPlaylistState(queue: PlaybackQueue = emptyPlaybackQueue()): PlaybackPlaylistState {
  return {
    currentPlaylistId: DEFAULT_PLAYBACK_PLAYLIST_ID,
    playlists: [createDefaultPlaybackPlaylist(queue)],
    updatedAt: queue.updatedAt
  };
}

function readPlaybackPlaylistSetting(value: unknown): PlaybackPlaylist | null {
  const queue = readPlaybackQueueSetting(value);
  if (!queue || !value || typeof value !== "object") {
    return null;
  }

  const playlist = value as Partial<PlaybackPlaylist>;
  if (typeof playlist.id !== "string" || typeof playlist.name !== "string" || typeof playlist.createdAt !== "string") {
    return null;
  }

  return {
    ...queue,
    createdAt: playlist.createdAt,
    id: playlist.id,
    name: playlist.name
  };
}

function readPlaybackPlaylistStateSetting(value: unknown): PlaybackPlaylistState | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const state = value as Partial<PlaybackPlaylistState>;
  if (typeof state.currentPlaylistId !== "string" || typeof state.updatedAt !== "string" || !Array.isArray(state.playlists)) {
    return null;
  }

  const playlists = state.playlists.map(readPlaybackPlaylistSetting);
  if (playlists.some((playlist) => !playlist)) {
    return null;
  }

  const safePlaylists = playlists.filter((playlist): playlist is PlaybackPlaylist => Boolean(playlist));
  const ids = new Set(safePlaylists.map((playlist) => playlist.id));
  if (safePlaylists.length === 0 || ids.size !== safePlaylists.length || !ids.has(state.currentPlaylistId)) {
    return null;
  }

  return {
    currentPlaylistId: state.currentPlaylistId,
    playlists: safePlaylists,
    updatedAt: state.updatedAt
  };
}

function readCurrentPlaybackPlaylist(state: PlaybackPlaylistState): PlaybackPlaylist {
  return state.playlists.find((playlist) => playlist.id === state.currentPlaylistId) ?? state.playlists[0] ?? createDefaultPlaybackPlaylist();
}

function replaceCurrentPlaybackPlaylistQueue(state: PlaybackPlaylistState, queue: PlaybackQueue): PlaybackPlaylistState {
  const updatedPlaylists = state.playlists.map((playlist) =>
    playlist.id === state.currentPlaylistId
      ? {
          ...playlist,
          currentIndex: queue.currentIndex,
          items: queue.items,
          mode: queue.mode,
          updatedAt: queue.updatedAt
        }
      : playlist
  );

  return {
    currentPlaylistId: state.currentPlaylistId,
    playlists: updatedPlaylists,
    updatedAt: queue.updatedAt
  };
}

function mapSkipRuleRow(row: {
  intro_seconds: number | null;
  media_id: string | null;
  outro_seconds: number | null;
  source_id: string | null;
  subscription_id?: string | null;
  title_key: string;
  title_name: string;
  updated_at: string;
}): PlaybackSkipRule {
  return {
    mediaId: row.media_id ?? undefined,
    sourceId: row.source_id ?? undefined,
    subscriptionId: row.subscription_id ?? undefined,
    titleKey: row.title_key,
    titleName: row.title_name,
    introSeconds: typeof row.intro_seconds === "number" ? row.intro_seconds : undefined,
    outroSeconds: typeof row.outro_seconds === "number" ? row.outro_seconds : undefined,
    updatedAt: row.updated_at
  };
}

function mapHomeShelfRow(row: {
  category_id: string;
  category_name: string;
  created_at: string;
  enabled: number;
  id: string;
  name: string;
  sort_order: number;
  source_id: string;
  subscription_id: string;
  updated_at: string;
}): HomeShelf {
  return {
    id: row.id,
    name: row.name,
    sourceId: row.source_id,
    subscriptionId: row.subscription_id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizeStoredMediaItem(item: MediaItem): MediaItem {
  return {
    ...item,
    subscriptionId: normalizeSubscriptionScopeId(item.subscriptionId)
  };
}

function mapMediaItemRow(row: { item_json: string; subscription_id?: string | null }): MediaItem | null {
  const item = parseJsonItem<MediaItem>(row.item_json);
  if (!item) {
    return null;
  }
  return {
    ...item,
    subscriptionId: normalizeSubscriptionScopeId(row.subscription_id ?? item.subscriptionId ?? undefined)
  };
}

function mapHistoryItemRow(row: { item_json: string; subscription_id?: string | null }): WatchHistoryItem | null {
  const item = parseJsonItem<WatchHistoryItem>(row.item_json);
  if (!item) {
    return null;
  }
  return {
    ...item,
    subscriptionId: normalizeSubscriptionScopeId(row.subscription_id ?? item.subscriptionId ?? undefined)
  };
}

function normalizeHomeShelfInput(input: HomeShelfInput): HomeShelfInput | null {
  const name = input.name.trim();
  const sourceId = input.sourceId.trim();
  const categoryId = input.categoryId.trim();
  const categoryName = input.categoryName.trim();
  if (!name || !sourceId || !categoryId || !categoryName) {
    return null;
  }

  return {
    name,
    subscriptionId: normalizeSubscriptionScopeId(input.subscriptionId),
    sourceId,
    categoryId,
    categoryName,
    enabled: input.enabled
  };
}

function normalizeSourceGroup(value: string | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").slice(0, 24);
}

function mapSourcePreferenceRow(row: {
  enabled: number;
  favorite: number;
  group_name: string;
  last_resolve_at?: string | null;
  last_resolve_error?: string | null;
  pinned: number;
  resolve_failure_count?: number | null;
  resolve_success_count?: number | null;
  source_id: string;
  subscription_id: string;
  updated_at: string;
}): SourcePreference {
  return {
    subscriptionId: row.subscription_id,
    sourceId: row.source_id,
    enabled: row.enabled === 1,
    favorite: row.favorite === 1,
    group: row.group_name,
    lastResolveAt: row.last_resolve_at ?? undefined,
    lastResolveError: row.last_resolve_error ?? "",
    pinned: row.pinned === 1,
    resolveFailureCount: row.resolve_failure_count ?? 0,
    resolveSuccessCount: row.resolve_success_count ?? 0,
    updatedAt: row.updated_at
  };
}

function readPrimarySubscription(subscriptions: Subscription[]): Subscription | undefined {
  return subscriptions.find((subscription) => subscription.enabled && subscription.url) ?? subscriptions.find((subscription) => subscription.url);
}

export class SqliteAppStore {
  private readonly db: Database.Database;

  constructor(
    private readonly filePath: string,
    options: SqliteAppStoreOptions = {}
  ) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.db = new Database(filePath);
    this.db.pragma("journal_mode = WAL");
    const isFreshDatabase = !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
    this.migrate();
    if (isFreshDatabase) {
      this.seedInitialSubscriptions(options.initialSubscriptionUrls ?? []);
    }
  }

  close(): void {
    this.db.close();
  }

  async readSettings(): Promise<AppSettings> {
    const subscriptionType = normalizeSubscriptionType(this.getSetting("subscriptionType"), { fallback: true });
    const subscriptionUrl = this.getSetting("subscriptionUrl");
    return {
      homeCategoryId: this.getSetting("homeCategoryId"),
      homeSubscriptionId: this.getSetting("homeSubscriptionId") || undefined,
      homeSourceId: this.getSetting("homeSourceId"),
      playbackPreferences: normalizePlaybackPreferences(this.getJsonSetting("playbackPreferences")),
      subscriptions: normalizeSubscriptions(this.getJsonSetting("subscriptions"), {
        legacyType: subscriptionType,
        legacyUrl: subscriptionUrl
      }),
      subscriptionType,
      subscriptionUrl,
      tvUiPreferences: normalizeTvUiPreferences(this.getJsonSetting("tvUiPreferences")),
      updatePreferences: normalizeUpdatePreferences(this.getJsonSetting("updatePreferences"))
    };
  }

  async saveSubscriptionUrl(url: string, type: SubscriptionType = "tvbox2"): Promise<AppSettings> {
    this.writeSettingsTransaction(() => {
      this.writeSetting("subscriptionType", type);
      this.writeSetting("subscriptionUrl", url);
      this.writeSetting(
        "subscriptions",
        JSON.stringify(
          normalizeSubscriptions(undefined, {
            legacyType: type,
            legacyUrl: url
          })
        )
      );
    });
    return this.readSettings();
  }

  async saveSubscriptions(input: Subscription[]): Promise<AppSettings> {
    const subscriptions = normalizeSubscriptions(input);
    const primarySubscription = readPrimarySubscription(subscriptions);
    this.writeSettingsTransaction(() => {
      this.writeSetting("subscriptions", JSON.stringify(subscriptions));
      this.writeSetting("subscriptionType", primarySubscription?.type ?? "tvbox2");
      this.writeSetting("subscriptionUrl", primarySubscription?.url ?? "");
    });
    return this.readSettings();
  }

  async saveHomeSourceId(sourceId: string, categoryId = "", subscriptionId = ""): Promise<AppSettings> {
    this.writeSettingsTransaction(() => {
      this.writeSetting("homeSourceId", sourceId);
      this.writeSetting("homeCategoryId", categoryId);
      this.writeSetting("homeSubscriptionId", subscriptionId);
    });
    return this.readSettings();
  }

  async saveTvUiPreferences(input: TvUiPreferences): Promise<AppSettings> {
    const preferences = normalizeTvUiPreferences(input);
    this.writeSetting("tvUiPreferences", JSON.stringify(preferences));
    return this.readSettings();
  }

  async savePlaybackPreferences(input: PlaybackPreferences): Promise<AppSettings> {
    const preferences = normalizePlaybackPreferences(input);
    this.writeSetting("playbackPreferences", JSON.stringify(preferences));
    return this.readSettings();
  }

  async saveUpdatePreferences(input: UpdatePreferences): Promise<AppSettings> {
    const preferences = normalizeUpdatePreferences(input);
    this.writeSetting("updatePreferences", JSON.stringify(preferences));
    return this.readSettings();
  }

  async listHomeShelves(): Promise<HomeShelf[]> {
    const rows = this.db
      .prepare(
        `SELECT id, name, subscription_id, source_id, category_id, category_name, enabled, sort_order, created_at, updated_at
         FROM home_shelves
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all() as Array<{
      category_id: string;
      category_name: string;
      created_at: string;
      enabled: number;
      id: string;
      name: string;
      sort_order: number;
      source_id: string;
      subscription_id: string;
      updated_at: string;
    }>;

    return rows.map(mapHomeShelfRow);
  }

  async saveHomeShelf(input: HomeShelfInput): Promise<HomeShelf> {
    const normalized = normalizeHomeShelfInput(input);
    if (!normalized) {
      throw new Error("home shelf must include name, sourceId and category");
    }

    const now = nowIso();
    const row = this.db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM home_shelves").get() as {
      next_order: number;
    };
    const shelf: HomeShelf = {
      id: randomUUID(),
      ...normalized,
      sortOrder: row.next_order,
      createdAt: now,
      updatedAt: now
    };

    this.db
      .prepare(
        `INSERT INTO home_shelves (id, name, subscription_id, source_id, category_id, category_name, enabled, sort_order, created_at, updated_at)
         VALUES (@id, @name, @subscriptionId, @sourceId, @categoryId, @categoryName, @enabled, @sortOrder, @createdAt, @updatedAt)`
      )
      .run({
        ...shelf,
        enabled: shelf.enabled ? 1 : 0
      });

    return shelf;
  }

  async updateHomeShelf(id: string, input: HomeShelfInput): Promise<HomeShelf | null> {
    const shelfId = id.trim();
    const normalized = normalizeHomeShelfInput(input);
    if (!shelfId || !normalized) {
      return null;
    }

    const existing = this.getHomeShelfRow(shelfId);
    if (!existing) {
      return null;
    }

    const updatedAt = nowIso();
    this.db
      .prepare(
        `UPDATE home_shelves
         SET name = @name,
             subscription_id = @subscriptionId,
             source_id = @sourceId,
             category_id = @categoryId,
             category_name = @categoryName,
             enabled = @enabled,
             updated_at = @updatedAt
         WHERE id = @id`
      )
      .run({
        id: shelfId,
        ...normalized,
        enabled: normalized.enabled ? 1 : 0,
        updatedAt
      });

    return {
      id: existing.id,
      ...normalized,
      sortOrder: existing.sort_order,
      createdAt: existing.created_at,
      updatedAt
    };
  }

  async deleteHomeShelf(id: string): Promise<void> {
    const shelfId = id.trim();
    if (!shelfId) {
      return;
    }

    this.db.prepare("DELETE FROM home_shelves WHERE id = ?").run(shelfId);
    this.resequenceHomeShelves();
  }

  async moveHomeShelf(id: string, direction: "down" | "up"): Promise<HomeShelf[]> {
    const shelfId = id.trim();
    if (!shelfId) {
      return this.listHomeShelves();
    }

    const shelves = this.listHomeShelvesSync();
    const currentIndex = shelves.findIndex((shelf) => shelf.id === shelfId);
    const targetIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= shelves.length) {
      return shelves;
    }

    const nextShelves = [...shelves];
    const [currentShelf] = nextShelves.splice(currentIndex, 1);
    nextShelves.splice(targetIndex, 0, currentShelf);
    this.writeHomeShelfOrder(nextShelves);
    return this.listHomeShelves();
  }

  async listSourcePreferences(): Promise<SourcePreference[]> {
    const rows = this.db
      .prepare(
        `SELECT subscription_id,
                source_id,
                enabled,
                pinned,
                favorite,
                group_name,
                resolve_success_count,
                resolve_failure_count,
                last_resolve_at,
                last_resolve_error,
                updated_at
         FROM source_preferences
         ORDER BY pinned DESC, favorite DESC, group_name ASC, subscription_id ASC, source_id ASC`
      )
      .all() as Array<{
      enabled: number;
      favorite: number;
      group_name: string;
      last_resolve_at: string | null;
      last_resolve_error: string | null;
      pinned: number;
      resolve_failure_count: number;
      resolve_success_count: number;
      source_id: string;
      subscription_id: string;
      updated_at: string;
    }>;

    return rows.map(mapSourcePreferenceRow);
  }

  async saveSourcePreference(input: SourcePreferenceInput): Promise<SourcePreference> {
    const subscriptionId = normalizeSubscriptionScopeId(input.subscriptionId);
    const sourceId = input.sourceId.trim();
    if (!sourceId) {
      throw new Error("source preference must include sourceId");
    }

    const existing = this.db
      .prepare(
        `SELECT subscription_id,
                source_id,
                enabled,
                pinned,
                favorite,
                group_name,
                resolve_success_count,
                resolve_failure_count,
                last_resolve_at,
                last_resolve_error,
                updated_at
         FROM source_preferences
         WHERE subscription_id = ? AND source_id = ?`
      )
      .get(subscriptionId, sourceId) as
      | {
          enabled: number;
          favorite: number;
          group_name: string;
          last_resolve_at: string | null;
          last_resolve_error: string | null;
          pinned: number;
          resolve_failure_count: number;
          resolve_success_count: number;
          source_id: string;
          subscription_id: string;
          updated_at: string;
        }
      | undefined;

    const preference: SourcePreference = {
      subscriptionId,
      sourceId,
      enabled: typeof input.enabled === "boolean" ? input.enabled : existing?.enabled !== 0,
      favorite: typeof input.favorite === "boolean" ? input.favorite : existing?.favorite === 1,
      group: typeof input.group === "string" ? normalizeSourceGroup(input.group) : (existing?.group_name ?? ""),
      lastResolveAt: existing?.last_resolve_at ?? undefined,
      lastResolveError: existing?.last_resolve_error ?? "",
      pinned: typeof input.pinned === "boolean" ? input.pinned : existing?.pinned === 1,
      resolveFailureCount: existing?.resolve_failure_count ?? 0,
      resolveSuccessCount: existing?.resolve_success_count ?? 0,
      updatedAt: nowIso()
    };

    // 支持局部更新，避免设置页单个按钮操作时清空其它源偏好。
    this.db
      .prepare(
        `INSERT INTO source_preferences (subscription_id, source_id, enabled, pinned, favorite, group_name, updated_at)
         VALUES (@subscriptionId, @sourceId, @enabled, @pinned, @favorite, @group, @updatedAt)
         ON CONFLICT(subscription_id, source_id)
         DO UPDATE SET
           enabled = excluded.enabled,
           pinned = excluded.pinned,
           favorite = excluded.favorite,
           group_name = excluded.group_name,
           updated_at = excluded.updated_at`
      )
      .run({
        subscriptionId,
        sourceId: preference.sourceId,
        enabled: preference.enabled ? 1 : 0,
        favorite: preference.favorite ? 1 : 0,
        group: preference.group,
        pinned: preference.pinned ? 1 : 0,
        updatedAt: preference.updatedAt
      });

    return preference;
  }

  async recordSourceResolveResult(input: SourceResolveResultInput): Promise<SourcePreference> {
    const subscriptionId = normalizeSubscriptionScopeId(input.subscriptionId);
    const sourceId = input.sourceId.trim();
    if (!sourceId) {
      throw new Error("source resolve result must include sourceId");
    }

    const existing = this.db
      .prepare(
        `SELECT subscription_id,
                source_id,
                enabled,
                pinned,
                favorite,
                group_name,
                resolve_success_count,
                resolve_failure_count,
                last_resolve_at,
                last_resolve_error,
                updated_at
         FROM source_preferences
         WHERE subscription_id = ? AND source_id = ?`
      )
      .get(subscriptionId, sourceId) as
      | {
          enabled: number;
          favorite: number;
          group_name: string;
          last_resolve_at: string | null;
          last_resolve_error: string | null;
          pinned: number;
          resolve_failure_count: number;
          resolve_success_count: number;
          source_id: string;
          subscription_id: string;
          updated_at: string;
        }
      | undefined;

    const now = nowIso();
    const preference: SourcePreference = {
      subscriptionId,
      sourceId,
      enabled: existing?.enabled !== 0,
      favorite: existing?.favorite === 1,
      group: existing?.group_name ?? "",
      lastResolveAt: now,
      lastResolveError: input.succeeded ? "" : (input.error ?? "解析失败").slice(0, 160),
      pinned: existing?.pinned === 1,
      resolveFailureCount: (existing?.resolve_failure_count ?? 0) + (input.succeeded ? 0 : 1),
      resolveSuccessCount: (existing?.resolve_success_count ?? 0) + (input.succeeded ? 1 : 0),
      updatedAt: now
    };

    // 解析统计只更新播放解析字段，源启停、置顶、常用和分组继续按用户设置保留。
    this.db
      .prepare(
        `INSERT INTO source_preferences (
           subscription_id,
           source_id,
           enabled,
           pinned,
           favorite,
           group_name,
           resolve_success_count,
           resolve_failure_count,
           last_resolve_at,
           last_resolve_error,
           updated_at
         )
         VALUES (
           @subscriptionId,
           @sourceId,
           @enabled,
           @pinned,
           @favorite,
           @group,
           @resolveSuccessCount,
           @resolveFailureCount,
           @lastResolveAt,
           @lastResolveError,
           @updatedAt
         )
         ON CONFLICT(subscription_id, source_id)
         DO UPDATE SET
           resolve_success_count = excluded.resolve_success_count,
           resolve_failure_count = excluded.resolve_failure_count,
           last_resolve_at = excluded.last_resolve_at,
           last_resolve_error = excluded.last_resolve_error,
           updated_at = excluded.updated_at`
      )
      .run({
        subscriptionId,
        sourceId: preference.sourceId,
        enabled: preference.enabled ? 1 : 0,
        favorite: preference.favorite ? 1 : 0,
        group: preference.group,
        lastResolveAt: preference.lastResolveAt ?? null,
        lastResolveError: preference.lastResolveError ?? "",
        pinned: preference.pinned ? 1 : 0,
        resolveFailureCount: preference.resolveFailureCount,
        resolveSuccessCount: preference.resolveSuccessCount,
        updatedAt: preference.updatedAt
      });

    return preference;
  }

  async listFavorites(): Promise<MediaItem[]> {
    const rows = this.db.prepare("SELECT subscription_id, item_json FROM favorites ORDER BY created_at DESC LIMIT ?").all(MAX_LIBRARY_ITEMS) as Array<{
      item_json: string;
      subscription_id: string;
    }>;
    return rows.map(mapMediaItemRow).filter((item): item is MediaItem => Boolean(item));
  }

  async saveFavorite(item: MediaItem): Promise<void> {
    const storedItem = normalizeStoredMediaItem(item);
    this.db
      .prepare(
        `INSERT INTO favorites (subscription_id, source_id, media_id, item_json, created_at)
         VALUES (@subscriptionId, @sourceId, @mediaId, @itemJson, @createdAt)
         ON CONFLICT(subscription_id, source_id, media_id)
         DO UPDATE SET item_json = excluded.item_json, created_at = excluded.created_at`
      )
      .run({
        subscriptionId: storedItem.subscriptionId,
        sourceId: storedItem.sourceId,
        mediaId: storedItem.id,
        itemJson: JSON.stringify(storedItem),
        createdAt: nowIso()
      });
    this.trimTable("favorites", "created_at");
  }

  async removeFavorite(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void> {
    this.db
      .prepare("DELETE FROM favorites WHERE subscription_id = ? AND source_id = ? AND media_id = ?")
      .run(normalizeSubscriptionScopeId(subscriptionId), sourceId, mediaId);
  }

  async listHistory(): Promise<WatchHistoryItem[]> {
    const rows = this.db.prepare("SELECT subscription_id, item_json FROM history ORDER BY watched_at DESC LIMIT ?").all(MAX_LIBRARY_ITEMS) as Array<{
      item_json: string;
      subscription_id: string;
    }>;
    return rows.map(mapHistoryItemRow).filter((item): item is WatchHistoryItem => Boolean(item));
  }

  async saveHistory(item: WatchHistoryItem): Promise<void> {
    const storedItem = normalizeStoredMediaItem(item) as WatchHistoryItem;
    this.db
      .prepare(
        `INSERT INTO history (subscription_id, source_id, media_id, episode_id, item_json, watched_at)
         VALUES (@subscriptionId, @sourceId, @mediaId, @episodeId, @itemJson, @watchedAt)
         ON CONFLICT(subscription_id, source_id, media_id)
         DO UPDATE SET episode_id = excluded.episode_id, item_json = excluded.item_json, watched_at = excluded.watched_at`
      )
      .run({
        subscriptionId: storedItem.subscriptionId,
        sourceId: storedItem.sourceId,
        mediaId: storedItem.id,
        episodeId: storedItem.episodeId,
        itemJson: JSON.stringify(storedItem),
        watchedAt: storedItem.watchedAt
      });
    this.trimTable("history", "watched_at");
  }

  async removeHistory(sourceId: string, mediaId: string, subscriptionId?: string): Promise<void> {
    this.db
      .prepare("DELETE FROM history WHERE subscription_id = ? AND source_id = ? AND media_id = ?")
      .run(normalizeSubscriptionScopeId(subscriptionId), sourceId, mediaId);
  }

  async listSearchHistory(): Promise<SearchHistoryItem[]> {
    const rows = this.db
      .prepare(
        `SELECT keyword, subscription_id, source_id, searched_at
         FROM search_history
         ORDER BY searched_at DESC
         LIMIT ?`
      )
      .all(MAX_SEARCH_HISTORY_ITEMS) as Array<{
      keyword: string;
      searched_at: string;
      source_id: string;
      subscription_id: string;
    }>;

    return rows.map((row) => ({
      keyword: row.keyword,
      sourceId: row.source_id,
      subscriptionId: row.subscription_id,
      searchedAt: row.searched_at
    }));
  }

  async saveSearchKeyword(item: SearchHistoryItem): Promise<void> {
    const keyword = item.keyword.trim();
    const sourceId = item.sourceId.trim();
    const subscriptionId = normalizeSubscriptionScopeId(item.subscriptionId);
    if (!keyword || !sourceId) {
      return;
    }

    this.db
      .prepare(
        `INSERT INTO search_history (keyword, subscription_id, source_id, searched_at)
         VALUES (@keyword, @subscriptionId, @sourceId, @searchedAt)
         ON CONFLICT(keyword, subscription_id, source_id)
         DO UPDATE SET searched_at = excluded.searched_at`
      )
      .run({
        keyword,
        subscriptionId,
        sourceId,
        searchedAt: item.searchedAt
      });
    this.trimTable("search_history", "searched_at", MAX_SEARCH_HISTORY_ITEMS);
  }

  async listPlaybackProgress(): Promise<PlaybackProgress[]> {
    const rows = this.db
      .prepare(
        `SELECT subscription_id, source_id, media_id, episode_id, position_seconds, duration_seconds, updated_at
         FROM playback_progress
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(MAX_PROGRESS_ITEMS) as Array<{
      duration_seconds: number;
      episode_id: string;
      media_id: string;
      position_seconds: number;
      source_id: string;
      subscription_id: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      subscriptionId: normalizeSubscriptionScopeId(row.subscription_id),
      sourceId: row.source_id || undefined,
      mediaId: row.media_id,
      episodeId: row.episode_id,
      positionSeconds: row.position_seconds,
      durationSeconds: row.duration_seconds,
      updatedAt: row.updated_at
    }));
  }

  async savePlaybackProgress(progress: PlaybackProgress): Promise<void> {
    const subscriptionId = normalizeSubscriptionScopeId(progress.subscriptionId);
    const sourceId = normalizeOptionalScopeId(progress.sourceId) ?? "";
    this.db
      .prepare(
        `INSERT INTO playback_progress (subscription_id, source_id, media_id, episode_id, position_seconds, duration_seconds, updated_at)
         VALUES (@subscriptionId, @sourceId, @mediaId, @episodeId, @positionSeconds, @durationSeconds, @updatedAt)
         ON CONFLICT(subscription_id, source_id, media_id, episode_id)
         DO UPDATE SET
           position_seconds = excluded.position_seconds,
           duration_seconds = excluded.duration_seconds,
           updated_at = excluded.updated_at`
      )
      .run({
        ...progress,
        sourceId,
        subscriptionId
      });
    this.trimTable("playback_progress", "updated_at", MAX_PROGRESS_ITEMS);
  }

  async readPlaybackQueue(): Promise<PlaybackQueue> {
    const playlist = readCurrentPlaybackPlaylist(await this.readPlaybackPlaylists());
    return {
      currentIndex: playlist.currentIndex,
      items: playlist.items,
      mode: playlist.mode,
      updatedAt: playlist.updatedAt
    };
  }

  async savePlaybackQueue(queue: PlaybackQueue): Promise<PlaybackQueue> {
    const playlists = replaceCurrentPlaybackPlaylistQueue(await this.readPlaybackPlaylists(), queue);
    await this.savePlaybackPlaylists(playlists);
    return queue;
  }

  async readPlaybackPlaylists(): Promise<PlaybackPlaylistState> {
    const savedPlaylists = readPlaybackPlaylistStateSetting(this.getJsonSetting("playbackPlaylists"));
    if (savedPlaylists) {
      return savedPlaylists;
    }

    return createDefaultPlaybackPlaylistState(readPlaybackQueueSetting(this.getJsonSetting("playbackQueue")) ?? emptyPlaybackQueue());
  }

  async savePlaybackPlaylists(playlists: PlaybackPlaylistState): Promise<PlaybackPlaylistState> {
    this.writeSettingsTransaction(() => {
      this.writeSetting("playbackPlaylists", JSON.stringify(playlists));
      const currentPlaylist = readCurrentPlaybackPlaylist(playlists);
      this.writeSetting(
        "playbackQueue",
        JSON.stringify({
          currentIndex: currentPlaylist.currentIndex,
          items: currentPlaylist.items,
          mode: currentPlaylist.mode,
          updatedAt: currentPlaylist.updatedAt
        })
      );
    });
    return playlists;
  }

  async listPlaybackSkipRules(): Promise<PlaybackSkipRule[]> {
    const rows = this.db
      .prepare(
        `SELECT title_key, title_name, subscription_id, source_id, media_id, intro_seconds, outro_seconds, updated_at
         FROM playback_skip_rules
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(MAX_SKIP_RULE_ITEMS) as Array<{
      intro_seconds: number | null;
      media_id: string | null;
      outro_seconds: number | null;
      source_id: string | null;
      subscription_id: string | null;
      title_key: string;
      title_name: string;
      updated_at: string;
    }>;

    return rows.map(mapSkipRuleRow);
  }

  async getPlaybackSkipRule(input: string | PlaybackSkipRuleLookup): Promise<PlaybackSkipRule | null> {
    const lookup = readPlaybackSkipRuleLookup(input);
    if (!lookup) {
      return null;
    }

    const findRule = this.db.prepare(
      `SELECT title_key, title_name, subscription_id, source_id, media_id, intro_seconds, outro_seconds, updated_at
       FROM playback_skip_rules
       WHERE rule_key = ?`
    );
    for (const ruleKey of buildPlaybackSkipRuleLookupKeys(lookup)) {
      const row = findRule.get(ruleKey) as
        | {
            intro_seconds: number | null;
            media_id: string | null;
            outro_seconds: number | null;
            source_id: string | null;
            subscription_id: string | null;
            title_key: string;
            title_name: string;
            updated_at: string;
          }
        | undefined;
      if (row) {
        return mapSkipRuleRow(row);
      }
    }

    return null;
  }

  async deletePlaybackSkipRule(input: string | PlaybackSkipRuleLookup): Promise<void> {
    const lookup = readPlaybackSkipRuleLookup(input);
    if (!lookup) {
      return;
    }

    this.db.prepare("DELETE FROM playback_skip_rules WHERE rule_key = ?").run(buildPlaybackSkipRuleKey(lookup));
  }

  async clearPlaybackSkipRules(): Promise<void> {
    this.db.prepare("DELETE FROM playback_skip_rules").run();
  }

  async savePlaybackSkipRule(input: {
    introSeconds?: number | null;
    mediaId?: string;
    outroSeconds?: number | null;
    sourceId?: string;
    subscriptionId?: string;
    titleName: string;
  }): Promise<PlaybackSkipRule> {
    const lookup = readPlaybackSkipRuleLookup(input);
    if (!lookup) {
      throw new Error("titleName must not be empty");
    }
    const ruleKey = buildPlaybackSkipRuleKey(lookup);
    const updatedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO playback_skip_rules (rule_key, title_key, title_name, subscription_id, source_id, media_id, intro_seconds, outro_seconds, updated_at)
         VALUES (@ruleKey, @titleKey, @titleName, @subscriptionId, @sourceId, @mediaId, @introSeconds, @outroSeconds, @updatedAt)
         ON CONFLICT(rule_key)
         DO UPDATE SET
           title_name = excluded.title_name,
           subscription_id = excluded.subscription_id,
           source_id = excluded.source_id,
           media_id = excluded.media_id,
           intro_seconds = excluded.intro_seconds,
           outro_seconds = excluded.outro_seconds,
           updated_at = excluded.updated_at`
      )
      .run({
        ruleKey,
        titleKey: lookup.titleKey,
        titleName: lookup.titleName,
        subscriptionId: lookup.subscriptionId ?? null,
        sourceId: lookup.sourceId ?? null,
        mediaId: lookup.mediaId ?? null,
        introSeconds: input.introSeconds ?? null,
        outroSeconds: input.outroSeconds ?? null,
        updatedAt
      });
    this.trimTable("playback_skip_rules", "updated_at", MAX_SKIP_RULE_ITEMS);

    return {
      titleKey: lookup.titleKey,
      titleName: lookup.titleName,
      subscriptionId: lookup.subscriptionId,
      sourceId: lookup.sourceId,
      mediaId: lookup.mediaId,
      introSeconds: input.introSeconds ?? undefined,
      outroSeconds: input.outroSeconds ?? undefined,
      updatedAt
    };
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS favorites (
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        item_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (subscription_id, source_id, media_id)
      );

      CREATE TABLE IF NOT EXISTS history (
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        episode_id TEXT NOT NULL,
        item_json TEXT NOT NULL,
        watched_at TEXT NOT NULL,
        PRIMARY KEY (subscription_id, source_id, media_id)
      );

      CREATE TABLE IF NOT EXISTS search_history (
        keyword TEXT NOT NULL,
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL,
        searched_at TEXT NOT NULL,
        PRIMARY KEY (keyword, subscription_id, source_id)
      );

      CREATE TABLE IF NOT EXISTS home_shelves (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL,
        category_id TEXT NOT NULL,
        category_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_preferences (
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0,
        favorite INTEGER NOT NULL DEFAULT 0,
        group_name TEXT NOT NULL DEFAULT '',
        resolve_success_count INTEGER NOT NULL DEFAULT 0,
        resolve_failure_count INTEGER NOT NULL DEFAULT 0,
        last_resolve_at TEXT,
        last_resolve_error TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subscription_id, source_id)
      );

      CREATE TABLE IF NOT EXISTS playback_progress (
        subscription_id TEXT NOT NULL DEFAULT 'default',
        source_id TEXT NOT NULL DEFAULT '',
        media_id TEXT NOT NULL,
        episode_id TEXT NOT NULL,
        position_seconds REAL NOT NULL,
        duration_seconds REAL NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subscription_id, source_id, media_id, episode_id)
      );

      CREATE TABLE IF NOT EXISTS playback_skip_rules (
        rule_key TEXT PRIMARY KEY,
        title_key TEXT NOT NULL,
        title_name TEXT NOT NULL,
        subscription_id TEXT,
        source_id TEXT,
        media_id TEXT,
        intro_seconds REAL,
        outro_seconds REAL,
        updated_at TEXT NOT NULL
      );
    `);
    this.migrateSourcePreferenceMetricsSchema();
    this.migrateScopedPersistenceSchemas();
    this.migrateHomeShelfSubscriptionSchema();
    this.migratePlaybackSkipRulesSchema();
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_playback_skip_rules_title_key ON playback_skip_rules(title_key);");
  }

  private seedInitialSubscriptions(initialSubscriptionUrls: string[]): void {
    const subscriptions: Subscription[] = [];
    for (const inputUrl of initialSubscriptionUrls) {
      let url = "";
      try {
        url = validateSubscriptionUrl(inputUrl);
      } catch {
        continue;
      }
      if (!url) {
        continue;
      }
      const index = subscriptions.length;
      const base = createDefaultSubscription({ url });
      subscriptions.push(
        index === 0
          ? base
          : { ...base, id: `${DEFAULT_SUBSCRIPTION_ID}-${index + 1}`, name: `${DEFAULT_SUBSCRIPTION_NAME} ${index + 1}` }
      );
    }
    subscriptions.push(...createBuiltInSubscriptions());
    const primarySubscription = readPrimarySubscription(subscriptions);
    // 只在 settings 表首次创建后执行：安装时填写的地址按顺序写入；已有数据库或用户主动清空后都不能再次注入。
    this.writeSettingsTransaction(() => {
      this.writeSetting("subscriptions", JSON.stringify(subscriptions));
      this.writeSetting("subscriptionType", primarySubscription?.type ?? "tvbox2");
      this.writeSetting("subscriptionUrl", primarySubscription?.url ?? "");
    });
  }

  private createPlaybackSkipRulesTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS playback_skip_rules (
        rule_key TEXT PRIMARY KEY,
        title_key TEXT NOT NULL,
        title_name TEXT NOT NULL,
        subscription_id TEXT,
        source_id TEXT,
        media_id TEXT,
        intro_seconds REAL,
        outro_seconds REAL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private getTableColumns(tableName: string): Array<{ name: string; pk: number }> {
    return this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string; pk: number }>;
  }

  private hasPrimaryKey(columns: Array<{ name: string; pk: number }>, expected: string[]): boolean {
    const actual = columns
      .filter((column) => column.pk > 0)
      .sort((left, right) => left.pk - right.pk)
      .map((column) => column.name);
    return actual.length === expected.length && actual.every((name, index) => name === expected[index]);
  }

  private migrateFavoritesSchema(): void {
    const columns = this.getTableColumns("favorites");
    if (this.hasPrimaryKey(columns, ["subscription_id", "source_id", "media_id"])) {
      return;
    }

    const migrate = this.db.transaction(() => {
      this.db.prepare("DROP TABLE IF EXISTS favorites_legacy").run();
      this.db.prepare("ALTER TABLE favorites RENAME TO favorites_legacy").run();
      this.db.exec(`
        CREATE TABLE favorites (
          subscription_id TEXT NOT NULL DEFAULT 'default',
          source_id TEXT NOT NULL,
          media_id TEXT NOT NULL,
          item_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (subscription_id, source_id, media_id)
        );
      `);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO favorites (subscription_id, source_id, media_id, item_json, created_at)
           SELECT ?, source_id, media_id, item_json, created_at
           FROM favorites_legacy`
        )
        .run(DEFAULT_SUBSCRIPTION_ID);
      this.db.prepare("DROP TABLE favorites_legacy").run();
    });
    migrate();
  }

  private migrateHistorySchema(): void {
    const columns = this.getTableColumns("history");
    if (this.hasPrimaryKey(columns, ["subscription_id", "source_id", "media_id"])) {
      return;
    }

    const migrate = this.db.transaction(() => {
      this.db.prepare("DROP TABLE IF EXISTS history_legacy").run();
      this.db.prepare("ALTER TABLE history RENAME TO history_legacy").run();
      this.db.exec(`
        CREATE TABLE history (
          subscription_id TEXT NOT NULL DEFAULT 'default',
          source_id TEXT NOT NULL,
          media_id TEXT NOT NULL,
          episode_id TEXT NOT NULL,
          item_json TEXT NOT NULL,
          watched_at TEXT NOT NULL,
          PRIMARY KEY (subscription_id, source_id, media_id)
        );
      `);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO history (subscription_id, source_id, media_id, episode_id, item_json, watched_at)
           SELECT ?, source_id, media_id, episode_id, item_json, watched_at
           FROM history_legacy`
        )
        .run(DEFAULT_SUBSCRIPTION_ID);
      this.db.prepare("DROP TABLE history_legacy").run();
    });
    migrate();
  }

  private migratePlaybackProgressSchema(): void {
    const columns = this.getTableColumns("playback_progress");
    if (this.hasPrimaryKey(columns, ["subscription_id", "source_id", "media_id", "episode_id"])) {
      return;
    }

    const migrate = this.db.transaction(() => {
      this.db.prepare("DROP TABLE IF EXISTS playback_progress_legacy").run();
      this.db.prepare("ALTER TABLE playback_progress RENAME TO playback_progress_legacy").run();
      this.db.exec(`
        CREATE TABLE playback_progress (
          subscription_id TEXT NOT NULL DEFAULT 'default',
          source_id TEXT NOT NULL DEFAULT '',
          media_id TEXT NOT NULL,
          episode_id TEXT NOT NULL,
          position_seconds REAL NOT NULL,
          duration_seconds REAL NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (subscription_id, source_id, media_id, episode_id)
        );
      `);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO playback_progress (
             subscription_id,
             source_id,
             media_id,
             episode_id,
             position_seconds,
             duration_seconds,
             updated_at
           )
           SELECT ?, '', media_id, episode_id, position_seconds, duration_seconds, updated_at
           FROM playback_progress_legacy`
        )
        .run(DEFAULT_SUBSCRIPTION_ID);
      this.db.prepare("DROP TABLE playback_progress_legacy").run();
    });
    migrate();
  }

  private migrateScopedPersistenceSchemas(): void {
    this.migrateFavoritesSchema();
    this.migrateHistorySchema();
    this.migratePlaybackProgressSchema();
    this.migrateSearchHistorySchema();
    this.migrateSourcePreferencesSchema();
  }

  private migrateSearchHistorySchema(): void {
    const columns = this.getTableColumns("search_history");
    if (this.hasPrimaryKey(columns, ["keyword", "subscription_id", "source_id"])) {
      return;
    }

    const migrate = this.db.transaction(() => {
      this.db.prepare("DROP TABLE IF EXISTS search_history_legacy").run();
      this.db.prepare("ALTER TABLE search_history RENAME TO search_history_legacy").run();
      this.db.exec(`
        CREATE TABLE search_history (
          keyword TEXT NOT NULL,
          subscription_id TEXT NOT NULL DEFAULT 'default',
          source_id TEXT NOT NULL,
          searched_at TEXT NOT NULL,
          PRIMARY KEY (keyword, subscription_id, source_id)
        );
      `);
      this.db
        .prepare(
          `INSERT INTO search_history (keyword, subscription_id, source_id, searched_at)
           SELECT keyword, ?, source_id, searched_at
           FROM search_history_legacy`
        )
        .run(DEFAULT_SUBSCRIPTION_ID);
      this.db.prepare("DROP TABLE search_history_legacy").run();
    });
    migrate();
  }

  private migrateSourcePreferencesSchema(): void {
    const columns = this.getTableColumns("source_preferences");
    if (this.hasPrimaryKey(columns, ["subscription_id", "source_id"])) {
      return;
    }

    const migrate = this.db.transaction(() => {
      this.db.prepare("DROP TABLE IF EXISTS source_preferences_legacy").run();
      this.db.prepare("ALTER TABLE source_preferences RENAME TO source_preferences_legacy").run();
      this.db.exec(`
        CREATE TABLE source_preferences (
          subscription_id TEXT NOT NULL DEFAULT 'default',
          source_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          pinned INTEGER NOT NULL DEFAULT 0,
          favorite INTEGER NOT NULL DEFAULT 0,
          group_name TEXT NOT NULL DEFAULT '',
          resolve_success_count INTEGER NOT NULL DEFAULT 0,
          resolve_failure_count INTEGER NOT NULL DEFAULT 0,
          last_resolve_at TEXT,
          last_resolve_error TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (subscription_id, source_id)
        );
      `);
      // 旧版本的源偏好没有订阅作用域，统一迁移到默认订阅，保持原有行为。
      this.db
        .prepare(
          `INSERT INTO source_preferences (
             subscription_id,
             source_id,
             enabled,
             pinned,
             favorite,
             group_name,
             resolve_success_count,
             resolve_failure_count,
             last_resolve_at,
             last_resolve_error,
             updated_at
           )
           SELECT ?,
                  source_id,
                  enabled,
                  pinned,
                  favorite,
                  group_name,
                  resolve_success_count,
                  resolve_failure_count,
                  last_resolve_at,
                  last_resolve_error,
                  updated_at
           FROM source_preferences_legacy`
        )
        .run(DEFAULT_SUBSCRIPTION_ID);
      this.db.prepare("DROP TABLE source_preferences_legacy").run();
    });
    migrate();
  }

  private migrateSourcePreferenceMetricsSchema(): void {
    const columns = this.getTableColumns("source_preferences");
    const columnNames = new Set(columns.map((column) => column.name));
    if (!columnNames.has("resolve_success_count")) {
      this.db.prepare("ALTER TABLE source_preferences ADD COLUMN resolve_success_count INTEGER NOT NULL DEFAULT 0").run();
    }
    if (!columnNames.has("resolve_failure_count")) {
      this.db.prepare("ALTER TABLE source_preferences ADD COLUMN resolve_failure_count INTEGER NOT NULL DEFAULT 0").run();
    }
    if (!columnNames.has("last_resolve_at")) {
      this.db.prepare("ALTER TABLE source_preferences ADD COLUMN last_resolve_at TEXT").run();
    }
    if (!columnNames.has("last_resolve_error")) {
      this.db.prepare("ALTER TABLE source_preferences ADD COLUMN last_resolve_error TEXT NOT NULL DEFAULT ''").run();
    }
  }

  private migrateHomeShelfSubscriptionSchema(): void {
    const columns = this.getTableColumns("home_shelves");
    if (!columns.some((column) => column.name === "subscription_id")) {
      this.db.prepare("ALTER TABLE home_shelves ADD COLUMN subscription_id TEXT NOT NULL DEFAULT 'default'").run();
    }
  }

  private migratePlaybackSkipRulesSchema(): void {
    const columns = this.db.prepare("PRAGMA table_info(playback_skip_rules)").all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "rule_key")) {
      if (!columns.some((column) => column.name === "subscription_id")) {
        this.db.prepare("ALTER TABLE playback_skip_rules ADD COLUMN subscription_id TEXT").run();
      }
      return;
    }

    const migrateLegacyTable = this.db.transaction(() => {
      this.db.prepare("ALTER TABLE playback_skip_rules RENAME TO playback_skip_rules_legacy").run();
      this.createPlaybackSkipRulesTable();
      this.db
        .prepare(
          `INSERT INTO playback_skip_rules (
             rule_key,
             title_key,
             title_name,
             subscription_id,
             source_id,
             media_id,
             intro_seconds,
             outro_seconds,
             updated_at
           )
           SELECT
             'title:' || title_key,
             title_key,
             title_name,
             NULL,
             NULL,
             NULL,
             intro_seconds,
             outro_seconds,
             updated_at
           FROM playback_skip_rules_legacy`
        )
        .run();
      this.db.prepare("DROP TABLE playback_skip_rules_legacy").run();
    });
    migrateLegacyTable();
  }

  private getSetting(key: SettingKey): string {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value.trim() ?? "";
  }

  private getJsonSetting(key: SettingKey): unknown {
    const rawValue = this.getSetting(key);
    if (!rawValue) {
      return undefined;
    }

    try {
      return JSON.parse(rawValue) as unknown;
    } catch {
      return undefined;
    }
  }

  private writeSettingsTransaction(write: () => void): void {
    // 事务只包围同步多键写入；任一 writeSetting 失败时整组回滚，返回值读取在提交后执行。
    const transaction = this.db.transaction(write);
    transaction();
  }

  private writeSetting(key: SettingKey, value: string): void {
    const trimmed = value.trim();
    if (!trimmed) {
      this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
      return;
    }

    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, trimmed, nowIso());
  }

  private getHomeShelfRow(id: string):
    | {
        category_id: string;
        category_name: string;
        created_at: string;
        enabled: number;
        id: string;
        name: string;
        sort_order: number;
        source_id: string;
        subscription_id: string;
        updated_at: string;
      }
    | undefined {
    return this.db
      .prepare(
        `SELECT id, name, subscription_id, source_id, category_id, category_name, enabled, sort_order, created_at, updated_at
         FROM home_shelves
         WHERE id = ?`
      )
      .get(id) as
      | {
          category_id: string;
          category_name: string;
          created_at: string;
          enabled: number;
          id: string;
          name: string;
          sort_order: number;
          source_id: string;
          subscription_id: string;
          updated_at: string;
        }
      | undefined;
  }

  private listHomeShelvesSync(): HomeShelf[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, subscription_id, source_id, category_id, category_name, enabled, sort_order, created_at, updated_at
         FROM home_shelves
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all() as Array<{
      category_id: string;
      category_name: string;
      created_at: string;
      enabled: number;
      id: string;
      name: string;
      sort_order: number;
      source_id: string;
      subscription_id: string;
      updated_at: string;
    }>;

    return rows.map(mapHomeShelfRow);
  }

  private resequenceHomeShelves(): void {
    this.writeHomeShelfOrder(this.listHomeShelvesSync());
  }

  private writeHomeShelfOrder(shelves: HomeShelf[]): void {
    const updateOrder = this.db.prepare("UPDATE home_shelves SET sort_order = ?, updated_at = ? WHERE id = ?");
    const updatedAt = nowIso();
    const write = this.db.transaction((items: HomeShelf[]) => {
      items.forEach((item, index) => {
        updateOrder.run(index, updatedAt, item.id);
      });
    });
    write(shelves);
  }

  private trimTable(
    tableName: "favorites" | "history" | "playback_progress" | "playback_skip_rules" | "search_history",
    orderColumn: "created_at" | "updated_at" | "watched_at" | "searched_at",
    maxItems = MAX_LIBRARY_ITEMS
  ): void {
    this.db
      .prepare(
        `DELETE FROM ${tableName}
         WHERE rowid NOT IN (
           SELECT rowid FROM ${tableName}
           ORDER BY ${orderColumn} DESC
           LIMIT ?
         )`
      )
      .run(maxItems);
  }
}
