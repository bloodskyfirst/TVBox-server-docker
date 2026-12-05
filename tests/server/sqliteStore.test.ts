import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteAppStore } from "../../src/server/storage/sqliteStore";
import type { PlaybackPlaylistState, PlaybackQueue } from "../../src/shared/media";
import { DEFAULT_PLAYBACK_PREFERENCES } from "../../src/shared/settings";

const tempDirs: string[] = [];
const SETTING_WRITE_FAILURE_MESSAGE = "injected settings write failure";

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "baotvbox-sqlite-"));
  tempDirs.push(dir);
  return join(dir, "baotvbox.sqlite");
}

function injectSettingWriteFailure(dbPath: string, operation: "DELETE" | "UPDATE", settingKey: string): void {
  const rowAlias = operation === "DELETE" ? "OLD" : "NEW";
  const escapedSettingKey = settingKey.replaceAll("'", "''");
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TRIGGER fail_setting_write
      BEFORE ${operation} ON settings
      WHEN ${rowAlias}.key = '${escapedSettingKey}'
      BEGIN
        SELECT RAISE(ABORT, '${SETTING_WRITE_FAILURE_MESSAGE}');
      END;
    `);
  } finally {
    db.close();
  }
}

function createPlaybackQueue(mediaId: string, updatedAt: string): PlaybackQueue {
  return {
    currentIndex: 0,
    items: [
      {
        id: `default:source-a:${mediaId}:episode-1`,
        subscriptionId: "default",
        sourceId: "source-a",
        mediaId,
        title: mediaId,
        episodeId: "episode-1",
        episodeTitle: "第01集",
        playUrl: `https://page.example/${mediaId}`,
        addedAt: updatedAt
      }
    ],
    mode: "sequence",
    updatedAt
  };
}

function createPlaybackPlaylists(queue: PlaybackQueue): PlaybackPlaylistState {
  return {
    currentPlaylistId: "default",
    playlists: [
      {
        ...queue,
        createdAt: queue.updatedAt,
        id: "default",
        name: "默认播放列表"
      }
    ],
    updatedAt: queue.updatedAt
  };
}

describe("SqliteAppStore", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("persists settings, favorites and history across store instances", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.saveSubscriptionUrl("http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token");
    await firstStore.saveHomeSourceId("source-a", "1");
    await firstStore.saveFavorite({
      id: "media-1",
      sourceId: "source-a",
      title: "电影片",
      subtitle: "高清",
      tags: ["推荐"],
      year: "2026",
      rating: 8.8
    });
    await firstStore.saveHistory({
      id: "media-1",
      sourceId: "source-a",
      title: "电影片",
      tags: ["推荐"],
      episodeId: "episode-1",
      episodeTitle: "第01集",
      watchedAt: "2026-06-30T08:00:00.000Z"
    });
    await (firstStore as any).saveSearchKeyword({
      keyword: "庆余年",
      sourceId: "source-a",
      searchedAt: "2026-06-30T09:00:00.000Z"
    });
    await firstStore.savePlaybackProgress({
      mediaId: "media-1",
      episodeId: "episode-1",
      positionSeconds: 128,
      durationSeconds: 3600,
      updatedAt: "2026-06-30T09:30:00.000Z"
    });
    await firstStore.savePlaybackSkipRule({
      titleName: "电影片",
      introSeconds: 113,
      outroSeconds: 2520
    });
    await firstStore.savePlaybackQueue({
      currentIndex: 0,
      items: [
        {
          id: "source-a:media-1:episode-1",
          sourceId: "source-a",
          mediaId: "media-1",
          title: "电影片",
          episodeId: "episode-1",
          episodeTitle: "第01集",
          playUrl: "https://page.example/1",
          playFrom: "线路一",
          sourceName: "演示源",
          addedAt: "2026-07-04T12:30:00.000Z"
        }
      ],
      mode: "loop",
      updatedAt: "2026-07-04T12:31:00.000Z"
    });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);

    await expect(secondStore.readSettings()).resolves.toEqual({
      homeCategoryId: "1",
      homeSourceId: "source-a",
      homeSubscriptionId: undefined,
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [
        {
          enabled: true,
          healthStatus: "unknown",
          id: "default",
          kind: "single",
          lastSyncAt: "",
          name: "默认订阅",
          type: "tvbox2",
          url: "http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token"
        }
      ],
      subscriptionType: "tvbox2",
      subscriptionUrl: "http://omnibox.local/api/subscription/sub-id/tvbox2?token=test-token",
      tvUiPreferences: {
        coverFit: "cover",
        fontScalePercent: {
          console: 150,
          display: 150
        },
        maxColumns: "auto",
        playerControlSize: "follow",
        posterSize: "auto",
        uiScale: "standard"
      },
      updatePreferences: { checkForUpdates: false }
    });
    await expect(secondStore.listFavorites()).resolves.toEqual([
      {
        id: "media-1",
        sourceId: "source-a",
        subscriptionId: "default",
        title: "电影片",
        subtitle: "高清",
        tags: ["推荐"],
        year: "2026",
        rating: 8.8
      }
    ]);
    await expect(secondStore.listHistory()).resolves.toEqual([
      {
        id: "media-1",
        sourceId: "source-a",
        subscriptionId: "default",
        title: "电影片",
        tags: ["推荐"],
        episodeId: "episode-1",
        episodeTitle: "第01集",
        watchedAt: "2026-06-30T08:00:00.000Z"
      }
    ]);
    await secondStore.removeHistory("source-a", "media-1");
    await expect(secondStore.listHistory()).resolves.toEqual([]);
    await expect((secondStore as any).listSearchHistory()).resolves.toEqual([
      {
        keyword: "庆余年",
        sourceId: "source-a",
        subscriptionId: "default",
        searchedAt: "2026-06-30T09:00:00.000Z"
      }
    ]);
    await expect(secondStore.listPlaybackProgress()).resolves.toEqual([
      {
        subscriptionId: "default",
        sourceId: undefined,
        mediaId: "media-1",
        episodeId: "episode-1",
        positionSeconds: 128,
        durationSeconds: 3600,
        updatedAt: "2026-06-30T09:30:00.000Z"
      }
    ]);
    await expect(secondStore.getPlaybackSkipRule("电影片")).resolves.toMatchObject({
      titleKey: "电影片",
      titleName: "电影片",
      introSeconds: 113,
      outroSeconds: 2520
    });
    await expect(secondStore.listPlaybackSkipRules()).resolves.toHaveLength(1);
    await expect(secondStore.readPlaybackQueue()).resolves.toMatchObject({
      currentIndex: 0,
      items: [
        {
          id: "source-a:media-1:episode-1",
          subscriptionId: "default",
          title: "电影片",
          episodeTitle: "第01集",
          playUrl: "https://page.example/1"
        }
      ],
      mode: "loop"
    });
    await secondStore.deletePlaybackSkipRule("电影片");
    await expect(secondStore.getPlaybackSkipRule("电影片")).resolves.toBeNull();
    await secondStore.savePlaybackSkipRule({
      titleName: "电影片",
      introSeconds: 120,
      outroSeconds: 2400
    });
    await secondStore.clearPlaybackSkipRules();
    await expect(secondStore.listPlaybackSkipRules()).resolves.toHaveLength(0);
    secondStore.close();
  });

  it("persists named playback playlists and wraps the legacy queue as the default playlist", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.savePlaybackQueue({
      currentIndex: 0,
      items: [
        {
          id: "default:source-a:media-1:episode-1",
          subscriptionId: "default",
          sourceId: "source-a",
          mediaId: "media-1",
          title: "电影片",
          episodeId: "episode-1",
          episodeTitle: "第01集",
          playUrl: "https://page.example/1",
          playFrom: "线路一",
          sourceName: "演示源",
          addedAt: "2026-07-04T12:30:00.000Z"
        }
      ],
      mode: "sequence",
      updatedAt: "2026-07-04T12:31:00.000Z"
    });

    await expect(firstStore.readPlaybackPlaylists()).resolves.toMatchObject({
      currentPlaylistId: "default",
      playlists: [
        {
          id: "default",
          name: "默认播放列表",
          items: [expect.objectContaining({ subscriptionId: "default", mediaId: "media-1" })]
        }
      ]
    });

    const playlists: PlaybackPlaylistState = {
      currentPlaylistId: "playlist-kids",
      playlists: [
        {
          id: "default",
          name: "默认播放列表",
          currentIndex: 0,
          items: [],
          mode: "sequence",
          createdAt: "2026-07-04T12:00:00.000Z",
          updatedAt: "2026-07-04T12:00:00.000Z"
        },
        {
          id: "playlist-kids",
          name: "儿童歌单",
          currentIndex: 0,
          items: [
            {
              id: "sub-a:source-b:kids-song:kids-song:0:0",
              subscriptionId: "sub-a",
              sourceId: "source-b",
              mediaId: "kids-song",
              title: "儿歌",
              episodeId: "kids-song:0:0",
              episodeTitle: "第01集",
              playUrl: "https://page.example/kids-1",
              playFrom: "儿歌",
              sourceName: "备用源",
              addedAt: "2026-07-04T12:40:00.000Z"
            }
          ],
          mode: "loop",
          createdAt: "2026-07-04T12:39:00.000Z",
          updatedAt: "2026-07-04T12:40:00.000Z"
        }
      ],
      updatedAt: "2026-07-04T12:40:00.000Z"
    };

    await firstStore.savePlaybackPlaylists(playlists);
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.readPlaybackPlaylists()).resolves.toEqual(playlists);
    await expect(secondStore.readPlaybackQueue()).resolves.toMatchObject({
      items: [expect.objectContaining({ subscriptionId: "sub-a", mediaId: "kids-song" })],
      mode: "loop"
    });
    secondStore.close();
  });

  describe("multi-key setting transactions", () => {
    it("rolls back saveSubscriptionUrl when a later setting update fails", async () => {
      const dbPath = createTempDbPath();
      const store = new SqliteAppStore(dbPath);
      await store.saveSubscriptionUrl("https://cdn.example/old.json");
      const previousSettings = await store.readSettings();
      injectSettingWriteFailure(dbPath, "UPDATE", "subscriptions");

      await expect(store.saveSubscriptionUrl("https://cdn.example/new.json")).rejects.toThrow(SETTING_WRITE_FAILURE_MESSAGE);
      await expect(store.readSettings()).resolves.toEqual(previousSettings);
      store.close();
    });

    it("rolls back saveSubscriptions when deleting the legacy URL fails", async () => {
      const dbPath = createTempDbPath();
      const store = new SqliteAppStore(dbPath);
      await store.saveSubscriptions([
        {
          enabled: true,
          healthStatus: "healthy",
          id: "main",
          kind: "single",
          lastSyncAt: "2026-07-17T08:00:00.000Z",
          name: "主订阅",
          type: "tvbox2",
          url: "https://cdn.example/main.json"
        }
      ]);
      const previousSettings = await store.readSettings();
      injectSettingWriteFailure(dbPath, "DELETE", "subscriptionUrl");

      await expect(store.saveSubscriptions([])).rejects.toThrow(SETTING_WRITE_FAILURE_MESSAGE);
      await expect(store.readSettings()).resolves.toEqual(previousSettings);
      store.close();
    });

    it("rolls back saveHomeSourceId when a middle setting update fails", async () => {
      const dbPath = createTempDbPath();
      const store = new SqliteAppStore(dbPath);
      await store.saveHomeSourceId("source-old", "category-old", "subscription-old");
      const previousSettings = await store.readSettings();
      injectSettingWriteFailure(dbPath, "UPDATE", "homeCategoryId");

      await expect(store.saveHomeSourceId("source-new", "category-new", "subscription-new")).rejects.toThrow(SETTING_WRITE_FAILURE_MESSAGE);
      await expect(store.readSettings()).resolves.toEqual(previousSettings);
      store.close();
    });

    it("rolls back savePlaybackPlaylists when the legacy queue update fails", async () => {
      const dbPath = createTempDbPath();
      const store = new SqliteAppStore(dbPath);
      await store.savePlaybackPlaylists(createPlaybackPlaylists(createPlaybackQueue("media-old", "2026-07-17T08:00:00.000Z")));
      const previousPlaylists = await store.readPlaybackPlaylists();
      const previousQueue = await store.readPlaybackQueue();
      injectSettingWriteFailure(dbPath, "UPDATE", "playbackQueue");

      await expect(store.savePlaybackPlaylists(createPlaybackPlaylists(createPlaybackQueue("media-new", "2026-07-17T09:00:00.000Z")))).rejects.toThrow(
        SETTING_WRITE_FAILURE_MESSAGE
      );
      await expect(store.readPlaybackPlaylists()).resolves.toEqual(previousPlaylists);
      await expect(store.readPlaybackQueue()).resolves.toEqual(previousQueue);
      store.close();
    });

    it("rolls back savePlaybackQueue when the legacy queue update fails", async () => {
      const dbPath = createTempDbPath();
      const store = new SqliteAppStore(dbPath);
      await store.savePlaybackQueue(createPlaybackQueue("media-old", "2026-07-17T08:00:00.000Z"));
      const previousPlaylists = await store.readPlaybackPlaylists();
      const previousQueue = await store.readPlaybackQueue();
      injectSettingWriteFailure(dbPath, "UPDATE", "playbackQueue");

      await expect(store.savePlaybackQueue(createPlaybackQueue("media-new", "2026-07-17T09:00:00.000Z"))).rejects.toThrow(SETTING_WRITE_FAILURE_MESSAGE);
      await expect(store.readPlaybackPlaylists()).resolves.toEqual(previousPlaylists);
      await expect(store.readPlaybackQueue()).resolves.toEqual(previousQueue);
      store.close();
    });
  });

  it("creates a new database without any preconfigured subscriptions", async () => {
    const dbPath = createTempDbPath();
    const store = new SqliteAppStore(dbPath);

    await expect(store.readSettings()).resolves.toEqual({
      homeCategoryId: "",
      homeSourceId: "",
      homeSubscriptionId: undefined,
      playbackPreferences: DEFAULT_PLAYBACK_PREFERENCES,
      subscriptions: [],
      subscriptionType: "tvbox2",
      subscriptionUrl: "",
      tvUiPreferences: {
        coverFit: "cover",
        fontScalePercent: {
          console: 150,
          display: 150
        },
        maxColumns: "auto",
        playerControlSize: "follow",
        posterSize: "auto",
        uiScale: "standard"
      },
      updatePreferences: { checkForUpdates: false }
    });
    store.close();

    const db = new Database(dbPath);
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'subscriptions'").get() as { value: string };
    expect(JSON.parse(saved.value)).toHaveLength(0);
    db.close();
  });

  it("seeds the wizard-provided subscriptions in order only for a new database", async () => {
    const dbPath = createTempDbPath();
    const installUrl = "https://cdn.example/install.json";
    const liveUrl = "https://cdn.example/live.json";
    const firstStore = new SqliteAppStore(dbPath, { initialSubscriptionUrls: [`  ${installUrl}  `, liveUrl, "not-a-url"] });

    const firstSettings = await firstStore.readSettings();
    expect(firstSettings.subscriptionUrl).toBe(installUrl);
    expect(firstSettings.subscriptions).toHaveLength(2);
    expect(firstSettings.subscriptions[0]).toEqual({
      enabled: true,
      healthStatus: "unknown",
      id: "default",
      kind: "single",
      lastSyncAt: "",
      name: "默认订阅",
      type: "tvbox2",
      url: installUrl
    });
    expect(firstSettings.subscriptions[1]).toEqual({
      enabled: true,
      healthStatus: "unknown",
      id: "default-2",
      kind: "single",
      lastSyncAt: "",
      name: "默认订阅 2",
      type: "tvbox2",
      url: liveUrl
    });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath, { initialSubscriptionUrls: ["https://cdn.example/reinstall.json"] });
    const secondSettings = await secondStore.readSettings();
    expect(secondSettings.subscriptionUrl).toBe(installUrl);
    expect(secondSettings.subscriptions.some((subscription) => subscription.url === "https://cdn.example/reinstall.json")).toBe(false);
    secondStore.close();
  });

  it("filters legacy built-in subscriptions out of existing databases", async () => {
    const dbPath = createTempDbPath();
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO settings (key, value, updated_at)
      VALUES
        ('subscriptionType', 'tvbox2', '2026-07-07T00:00:00.000Z'),
        ('subscriptionUrl', 'https://cdn.example/user.json', '2026-07-07T00:00:00.000Z'),
        ('subscriptions', '[{"id":"builtin-box-fan-single","name":"旧内置源","type":"tvbox2","kind":"single","url":"https://cdn.example/builtin.json"},{"id":"custom","name":"用户源","type":"tvbox2","kind":"single","url":"https://cdn.example/user.json"}]', '2026-07-07T00:00:00.000Z');
    `);
    db.close();

    const store = new SqliteAppStore(dbPath);

    await expect(store.readSettings()).resolves.toMatchObject({
      subscriptions: [
        {
          id: "custom",
          name: "用户源",
          url: "https://cdn.example/user.json"
        }
      ]
    });
    store.close();
  });

  it("does not seed subscriptions into an existing database that the user left empty", async () => {
    const dbPath = createTempDbPath();
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    db.close();

    const store = new SqliteAppStore(dbPath);
    await expect(store.readSettings()).resolves.toMatchObject({ subscriptions: [], subscriptionUrl: "" });
    store.close();
  });

  it("migrates legacy single subscription settings into a default subscription", async () => {
    const dbPath = createTempDbPath();
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO settings (key, value, updated_at)
      VALUES
        ('subscriptionType', 'tvbox2', '2026-07-07T00:00:00.000Z'),
        ('subscriptionUrl', 'https://cdn.example/legacy.json?token=legacy-token', '2026-07-07T00:00:00.000Z');
    `);
    db.close();

    const store = new SqliteAppStore(dbPath);

    await expect(store.readSettings()).resolves.toMatchObject({
      subscriptions: [
        {
          enabled: true,
          id: "default",
          name: "默认订阅",
          type: "tvbox2",
          url: "https://cdn.example/legacy.json?token=legacy-token"
        }
      ],
      subscriptionType: "tvbox2",
      subscriptionUrl: "https://cdn.example/legacy.json?token=legacy-token"
    });
    store.close();
  });

  it("persists TV UI preferences through the settings table", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.saveTvUiPreferences({
      coverFit: "contain",
      fontScalePercent: {
        console: 140,
        display: 160
      },
      maxColumns: "7",
      playerControlSize: "large",
      posterSize: "large",
      uiScale: "comfortable"
    });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.readSettings()).resolves.toMatchObject({
      tvUiPreferences: {
        coverFit: "contain",
        fontScalePercent: {
          console: 140,
          display: 160
        },
        maxColumns: "7",
        playerControlSize: "large",
        posterSize: "large",
        uiScale: "comfortable"
      }
    });
    secondStore.close();
  });

  it("persists playback preferences through the settings table", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);
    const playbackPreferences = {
      ...DEFAULT_PLAYBACK_PREFERENCES,
      console: {
        ...DEFAULT_PLAYBACK_PREFERENCES.console,
        video: "auto" as const
      },
      transcodeOnBrowserFailure: false
    };

    await firstStore.savePlaybackPreferences(playbackPreferences);
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.readSettings()).resolves.toMatchObject({
      playbackPreferences
    });
    secondStore.close();
  });

  it("persists the opt-in release update preference", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await expect(firstStore.readSettings()).resolves.toMatchObject({
      updatePreferences: { checkForUpdates: false }
    });
    await firstStore.saveUpdatePreferences({ checkForUpdates: true });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.readSettings()).resolves.toMatchObject({
      updatePreferences: { checkForUpdates: true }
    });
    secondStore.close();
  });

  it("persists and reorders home shelves", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);
    const movieShelf = await (firstStore as any).saveHomeShelf({
      categoryId: "1",
      categoryName: "电影",
      enabled: true,
      name: "电影",
      sourceId: "source-a"
    });
    const seriesShelf = await (firstStore as any).saveHomeShelf({
      categoryId: "2",
      categoryName: "电视剧",
      enabled: true,
      name: "电视剧",
      sourceId: "source-a"
    });

    await expect((firstStore as any).listHomeShelves()).resolves.toMatchObject([
      { id: movieShelf.id, name: "电影", sortOrder: 0 },
      { id: seriesShelf.id, name: "电视剧", sortOrder: 1 }
    ]);

    await (firstStore as any).moveHomeShelf(seriesShelf.id, "up");
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect((secondStore as any).listHomeShelves()).resolves.toMatchObject([
      { id: seriesShelf.id, name: "电视剧", sortOrder: 0 },
      { id: movieShelf.id, name: "电影", sortOrder: 1 }
    ]);
    secondStore.close();
  });

  it("persists source preferences across store instances", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.saveSourcePreference({
      sourceId: "source-a",
      enabled: false,
      pinned: true,
      favorite: true,
      group: "儿童"
    });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.listSourcePreferences()).resolves.toMatchObject([
      {
        sourceId: "source-a",
        enabled: false,
        pinned: true,
        favorite: true,
        group: "儿童"
      }
    ]);

    await expect(
      secondStore.saveSourcePreference({
        sourceId: "source-a",
        favorite: false
      })
    ).resolves.toMatchObject({
      sourceId: "source-a",
      enabled: false,
      pinned: true,
      favorite: false,
      group: "儿童"
    });
    secondStore.close();
  });

  it("keeps preferences for the same source id isolated by subscription", async () => {
    const dbPath = createTempDbPath();
    const store = new SqliteAppStore(dbPath);

    await store.saveSourcePreference({
      subscriptionId: "subscription-a",
      sourceId: "shared",
      enabled: false,
      group: "备用"
    });
    await store.saveSourcePreference({
      subscriptionId: "subscription-b",
      sourceId: "shared",
      enabled: true,
      favorite: true
    });

    await expect(store.listSourcePreferences()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subscriptionId: "subscription-a",
          sourceId: "shared",
          enabled: false,
          group: "备用"
        }),
        expect.objectContaining({
          subscriptionId: "subscription-b",
          sourceId: "shared",
          enabled: true,
          favorite: true
        })
      ])
    );
    store.close();
  });

  it("persists source resolve success and failure metrics", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.recordSourceResolveResult({ sourceId: "source-a", succeeded: true });
    await firstStore.recordSourceResolveResult({ error: "解析超时", sourceId: "source-a", succeeded: false });
    await firstStore.recordSourceResolveResult({ sourceId: "source-a", succeeded: true });
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.listSourcePreferences()).resolves.toMatchObject([
      {
        sourceId: "source-a",
        resolveSuccessCount: 2,
        resolveFailureCount: 1,
        lastResolveError: "",
        lastResolveAt: expect.any(String)
      }
    ]);
    secondStore.close();
  });

  it("persists multiple subscriptions and keeps the first enabled subscription as the legacy default", async () => {
    const dbPath = createTempDbPath();
    const firstStore = new SqliteAppStore(dbPath);

    await firstStore.saveSubscriptions([
      {
        enabled: false,
        healthStatus: "unknown",
        id: "old",
        kind: "single",
        lastSyncAt: "",
        name: "旧订阅",
        type: "tvbox2",
        url: "https://cdn.example/old.json"
      },
      {
        enabled: true,
        healthStatus: "healthy",
        id: "main",
        kind: "single",
        lastSyncAt: "2026-07-07T10:00:00.000Z",
        name: "主订阅",
        type: "tvbox2",
        url: "https://cdn.example/main.json"
      }
    ]);
    firstStore.close();

    const secondStore = new SqliteAppStore(dbPath);
    await expect(secondStore.readSettings()).resolves.toMatchObject({
      subscriptions: [
        {
          enabled: false,
          id: "old",
          name: "旧订阅",
          url: "https://cdn.example/old.json"
        },
        {
          enabled: true,
          id: "main",
          name: "主订阅",
          url: "https://cdn.example/main.json"
        }
      ],
      subscriptionType: "tvbox2",
      subscriptionUrl: "https://cdn.example/main.json"
    });
    secondStore.close();
  });

  it("persists the user-entered internationalized subscription URL without replacing its hostname", async () => {
    const dbPath = createTempDbPath();
    const store = new SqliteAppStore(dbPath);
    const readableUrl = "http://www.饭太硬.net/tv";

    await store.saveSubscriptions([
      {
        enabled: true,
        healthStatus: "unknown",
        id: "readable-domain",
        kind: "single",
        lastSyncAt: "",
        name: "饭太硬",
        type: "tvbox2",
        url: readableUrl
      }
    ]);

    await expect(store.readSettings()).resolves.toMatchObject({
      subscriptionUrl: readableUrl,
      subscriptions: [{ id: "readable-domain", url: readableUrl }]
    });
    store.close();
  });

  it("isolates favorites and watch history by subscription, source and media identifiers", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.saveFavorite({
      id: "media-1",
      subscriptionId: "sub-a",
      sourceId: "source-a",
      title: "订阅 A 电影",
      tags: ["A"]
    });
    await store.saveFavorite({
      id: "media-1",
      subscriptionId: "sub-b",
      sourceId: "source-a",
      title: "订阅 B 电影",
      tags: ["B"]
    });
    await store.saveHistory({
      id: "media-1",
      subscriptionId: "sub-a",
      sourceId: "source-a",
      title: "订阅 A 电影",
      tags: ["A"],
      episodeId: "episode-1",
      episodeTitle: "第01集",
      watchedAt: "2026-07-07T08:00:00.000Z"
    });
    await store.saveHistory({
      id: "media-1",
      subscriptionId: "sub-b",
      sourceId: "source-a",
      title: "订阅 B 电影",
      tags: ["B"],
      episodeId: "episode-2",
      episodeTitle: "第02集",
      watchedAt: "2026-07-07T09:00:00.000Z"
    });

    await expect(store.listFavorites()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "media-1", subscriptionId: "sub-b", sourceId: "source-a", title: "订阅 B 电影" }),
        expect.objectContaining({ id: "media-1", subscriptionId: "sub-a", sourceId: "source-a", title: "订阅 A 电影" })
      ])
    );
    await expect(store.listHistory()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "media-1", subscriptionId: "sub-b", sourceId: "source-a", episodeId: "episode-2" }),
        expect.objectContaining({ id: "media-1", subscriptionId: "sub-a", sourceId: "source-a", episodeId: "episode-1" })
      ])
    );

    await store.removeFavorite("source-a", "media-1", "sub-a");
    await store.removeHistory("source-a", "media-1", "sub-a");

    await expect(store.listFavorites()).resolves.toMatchObject([{ subscriptionId: "sub-b", title: "订阅 B 电影" }]);
    await expect(store.listHistory()).resolves.toMatchObject([{ subscriptionId: "sub-b", episodeId: "episode-2" }]);
    store.close();
  });

  it("isolates playback progress by subscription, source, media and episode identifiers", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.savePlaybackProgress({
      subscriptionId: "sub-a",
      sourceId: "source-a",
      mediaId: "media-1",
      episodeId: "episode-1",
      positionSeconds: 120,
      durationSeconds: 3600,
      updatedAt: "2026-07-07T08:00:00.000Z"
    });
    await store.savePlaybackProgress({
      subscriptionId: "sub-b",
      sourceId: "source-a",
      mediaId: "media-1",
      episodeId: "episode-1",
      positionSeconds: 240,
      durationSeconds: 3600,
      updatedAt: "2026-07-07T09:00:00.000Z"
    });
    await store.savePlaybackProgress({
      subscriptionId: "sub-a",
      sourceId: "source-a",
      mediaId: "media-1",
      episodeId: "episode-1",
      positionSeconds: 300,
      durationSeconds: 3600,
      updatedAt: "2026-07-07T10:00:00.000Z"
    });

    await expect(store.listPlaybackProgress()).resolves.toMatchObject([
      { subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1", episodeId: "episode-1", positionSeconds: 300 },
      { subscriptionId: "sub-b", sourceId: "source-a", mediaId: "media-1", episodeId: "episode-1", positionSeconds: 240 }
    ]);
    store.close();
  });

  it("prefers source and media scoped playback skip rules over title-wide rules", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.savePlaybackSkipRule({
      titleName: "电影片",
      introSeconds: 90,
      outroSeconds: 2400
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      sourceId: "source-a",
      introSeconds: 100,
      outroSeconds: 2410
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      mediaId: "media-1",
      introSeconds: 110,
      outroSeconds: 2420
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      sourceId: "source-a",
      mediaId: "media-1",
      introSeconds: 120,
      outroSeconds: 2430
    });

    await expect(store.getPlaybackSkipRule("电影片")).resolves.toMatchObject({
      introSeconds: 90,
      titleName: "电影片"
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      introSeconds: 120,
      sourceId: "source-a",
      mediaId: "media-1"
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-b", mediaId: "media-1" })).resolves.toMatchObject({
      introSeconds: 110,
      mediaId: "media-1"
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-a", mediaId: "media-2" })).resolves.toMatchObject({
      introSeconds: 100,
      sourceId: "source-a"
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-b", mediaId: "media-2" })).resolves.toMatchObject({
      introSeconds: 90
    });
    await expect(store.listPlaybackSkipRules()).resolves.toHaveLength(4);
    await store.deletePlaybackSkipRule("电影片");
    await expect(store.getPlaybackSkipRule("电影片")).resolves.toBeNull();
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      introSeconds: 120,
      sourceId: "source-a",
      mediaId: "media-1"
    });
    await expect(store.listPlaybackSkipRules()).resolves.toHaveLength(3);

    store.close();
  });

  it("prefers subscription scoped playback skip rules before legacy source and title rules", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.savePlaybackSkipRule({
      titleName: "电影片",
      introSeconds: 90,
      outroSeconds: 2400
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      subscriptionId: "sub-a",
      introSeconds: 100,
      outroSeconds: 2410
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      subscriptionId: "sub-a",
      sourceId: "source-a",
      mediaId: "media-1",
      introSeconds: 120,
      outroSeconds: 2430
    });
    await store.savePlaybackSkipRule({
      titleName: "电影片",
      subscriptionId: "sub-b",
      sourceId: "source-a",
      mediaId: "media-1",
      introSeconds: 180,
      outroSeconds: 2490
    });

    await expect(store.getPlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      subscriptionId: "sub-a",
      introSeconds: 120
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-b", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      subscriptionId: "sub-b",
      introSeconds: 180
    });

    await store.deletePlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1" });

    await expect(store.getPlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      subscriptionId: "sub-a",
      introSeconds: 100
    });
    await store.deletePlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-a" });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      introSeconds: 90
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", subscriptionId: "sub-b", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      subscriptionId: "sub-b",
      introSeconds: 180
    });
    store.close();
  });

  it("keeps subscription identifiers in playback queue and projects legacy items to the default subscription", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.savePlaybackQueue({
      currentIndex: 0,
      items: [
        {
          id: "sub-a:source-a:media-1:episode-1",
          subscriptionId: "sub-a",
          sourceId: "source-a",
          mediaId: "media-1",
          title: "订阅 A 电影",
          episodeId: "episode-1",
          episodeTitle: "第01集",
          playUrl: "https://page.example/a",
          addedAt: "2026-07-07T08:00:00.000Z"
        }
      ],
      mode: "sequence",
      updatedAt: "2026-07-07T08:00:00.000Z"
    });
    await expect(store.readPlaybackQueue()).resolves.toMatchObject({
      items: [{ id: "sub-a:source-a:media-1:episode-1", subscriptionId: "sub-a", sourceId: "source-a", mediaId: "media-1" }]
    });

    await store.savePlaybackQueue({
      currentIndex: 0,
      items: [
        {
          id: "source-a:media-2:episode-1",
          sourceId: "source-a",
          mediaId: "media-2",
          title: "旧队列电影",
          episodeId: "episode-1",
          episodeTitle: "第01集",
          playUrl: "https://page.example/legacy",
          addedAt: "2026-07-07T09:00:00.000Z"
        }
      ],
      mode: "sequence",
      updatedAt: "2026-07-07T09:00:00.000Z"
    });
    await expect(store.readPlaybackQueue()).resolves.toMatchObject({
      items: [{ id: "source-a:media-2:episode-1", subscriptionId: "default", sourceId: "source-a", mediaId: "media-2" }]
    });
    store.close();
  });

  it("keeps search history independent for duplicate source ids in different subscriptions", async () => {
    const store = new SqliteAppStore(createTempDbPath());

    await store.saveSearchKeyword({
      keyword: "三体",
      searchedAt: "2026-07-07T09:00:00.000Z",
      sourceId: "shared",
      subscriptionId: "sub-a"
    });
    await store.saveSearchKeyword({
      keyword: "三体",
      searchedAt: "2026-07-07T09:01:00.000Z",
      sourceId: "shared",
      subscriptionId: "sub-b"
    });

    await expect(store.listSearchHistory()).resolves.toEqual([
      {
        keyword: "三体",
        searchedAt: "2026-07-07T09:01:00.000Z",
        sourceId: "shared",
        subscriptionId: "sub-b"
      },
      {
        keyword: "三体",
        searchedAt: "2026-07-07T09:00:00.000Z",
        sourceId: "shared",
        subscriptionId: "sub-a"
      }
    ]);
    store.close();
  });

  it("migrates legacy library and progress tables to default subscription scoped keys", async () => {
    const dbPath = createTempDbPath();
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE favorites (
        source_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        item_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (source_id, media_id)
      );
      CREATE TABLE history (
        source_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        episode_id TEXT NOT NULL,
        item_json TEXT NOT NULL,
        watched_at TEXT NOT NULL,
        PRIMARY KEY (source_id, media_id)
      );
      CREATE TABLE playback_progress (
        media_id TEXT NOT NULL,
        episode_id TEXT NOT NULL,
        position_seconds REAL NOT NULL,
        duration_seconds REAL NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (media_id, episode_id)
      );
      CREATE TABLE search_history (
        keyword TEXT NOT NULL,
        source_id TEXT NOT NULL,
        searched_at TEXT NOT NULL,
        PRIMARY KEY (keyword, source_id)
      );
      CREATE TABLE source_preferences (
        source_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0,
        favorite INTEGER NOT NULL DEFAULT 0,
        group_name TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE home_shelves (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source_id TEXT NOT NULL,
        category_id TEXT NOT NULL,
        category_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    db.prepare("INSERT INTO favorites (source_id, media_id, item_json, created_at) VALUES (?, ?, ?, ?)").run(
      "source-a",
      "media-1",
      JSON.stringify({ id: "media-1", sourceId: "source-a", title: "旧收藏", tags: ["旧"] }),
      "2026-07-07T08:00:00.000Z"
    );
    db.prepare("INSERT INTO history (source_id, media_id, episode_id, item_json, watched_at) VALUES (?, ?, ?, ?, ?)").run(
      "source-a",
      "media-1",
      "episode-1",
      JSON.stringify({
        id: "media-1",
        sourceId: "source-a",
        title: "旧历史",
        tags: ["旧"],
        episodeId: "episode-1",
        episodeTitle: "第01集",
        watchedAt: "2026-07-07T09:00:00.000Z"
      }),
      "2026-07-07T09:00:00.000Z"
    );
    db.prepare("INSERT INTO playback_progress (media_id, episode_id, position_seconds, duration_seconds, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      "media-1",
      "episode-1",
      120,
      3600,
      "2026-07-07T09:30:00.000Z"
    );
    db.prepare("INSERT INTO search_history (keyword, source_id, searched_at) VALUES (?, ?, ?)").run("庆余年", "source-a", "2026-07-07T09:45:00.000Z");
    db.prepare("INSERT INTO source_preferences (source_id, enabled, pinned, favorite, group_name, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      "source-a",
      0,
      1,
      1,
      "旧分组",
      "2026-07-07T09:50:00.000Z"
    );
    db.prepare(
      "INSERT INTO home_shelves (id, name, source_id, category_id, category_name, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run("legacy-shelf", "旧首页分类", "source-a", "category-a", "电影", 1, 0, "2026-07-07T09:55:00.000Z", "2026-07-07T09:55:00.000Z");
    db.close();

    const store = new SqliteAppStore(dbPath);

    await expect(store.listFavorites()).resolves.toMatchObject([{ id: "media-1", subscriptionId: "default", title: "旧收藏" }]);
    await expect(store.listHistory()).resolves.toMatchObject([{ id: "media-1", subscriptionId: "default", episodeId: "episode-1" }]);
    await expect(store.listPlaybackProgress()).resolves.toMatchObject([
      {
        subscriptionId: "default",
        sourceId: undefined,
        mediaId: "media-1",
        episodeId: "episode-1",
        positionSeconds: 120
      }
    ]);
    await expect(store.listSearchHistory()).resolves.toEqual([
      {
        keyword: "庆余年",
        searchedAt: "2026-07-07T09:45:00.000Z",
        sourceId: "source-a",
        subscriptionId: "default"
      }
    ]);
    await expect(store.listSourcePreferences()).resolves.toEqual([
      expect.objectContaining({
        enabled: false,
        favorite: true,
        group: "旧分组",
        pinned: true,
        sourceId: "source-a",
        subscriptionId: "default"
      })
    ]);
    await expect(store.listHomeShelves()).resolves.toEqual([
      expect.objectContaining({
        categoryId: "category-a",
        id: "legacy-shelf",
        sourceId: "source-a",
        subscriptionId: "default"
      })
    ]);

    await store.saveFavorite({
      id: "media-1",
      subscriptionId: "sub-a",
      sourceId: "source-a",
      title: "新订阅收藏",
      tags: ["新"]
    });

    await expect(store.listFavorites()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "media-1", subscriptionId: "sub-a", title: "新订阅收藏" }),
        expect.objectContaining({ id: "media-1", subscriptionId: "default", title: "旧收藏" })
      ])
    );
    store.close();
  });

  it("migrates legacy title-key playback skip rules into title-wide rule keys", async () => {
    const dbPath = createTempDbPath();
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE playback_skip_rules (
        title_key TEXT PRIMARY KEY,
        title_name TEXT NOT NULL,
        intro_seconds REAL,
        outro_seconds REAL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO playback_skip_rules (title_key, title_name, intro_seconds, outro_seconds, updated_at)
      VALUES ('电影片', '电影片', 113, 2520, '2026-06-30T11:00:00.000Z');
    `);
    db.close();

    const store = new SqliteAppStore(dbPath);

    await expect(store.getPlaybackSkipRule("电影片")).resolves.toMatchObject({
      introSeconds: 113,
      titleName: "电影片"
    });
    await expect(store.getPlaybackSkipRule({ titleName: "电影片", sourceId: "source-a", mediaId: "media-1" })).resolves.toMatchObject({
      introSeconds: 113,
      titleName: "电影片"
    });
    store.close();
  });
});
