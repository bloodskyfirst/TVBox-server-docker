import { describe, expect, it, vi } from "vitest";
import type { ResolvedPlay } from "../../src/shared/media";
import { PlayResolveCache, createPlayResolveCacheFromEnv, playResolveCacheKey } from "../../src/server/playResolveCache";

const resolved = (url: string): ResolvedPlay => ({ parse: 0, url });

const baseInput = { playUrl: "https://page.example/1", sourceId: "demo", playFrom: "线路一" };

describe("play resolve cache", () => {
  it("executes once and reuses the cached result for the same key", async () => {
    const cache = new PlayResolveCache({ ttlMs: 60_000 });
    const factory = vi.fn(async () => resolved("https://media.example/a.m3u8"));

    const first = await cache.resolve(baseInput, factory);
    const second = await cache.resolve(baseInput, factory);

    expect(first).toEqual({ cached: false, shared: false, value: resolved("https://media.example/a.m3u8") });
    expect(second).toEqual({ cached: true, shared: false, value: resolved("https://media.example/a.m3u8") });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("separates entries by subscription, source, line and play url", async () => {
    const cache = new PlayResolveCache({ ttlMs: 60_000 });
    const factory = vi.fn(async () => resolved("https://media.example/a.m3u8"));

    await cache.resolve(baseInput, factory);
    await cache.resolve({ ...baseInput, playUrl: "https://page.example/2" }, factory);
    await cache.resolve({ ...baseInput, playFrom: "线路二" }, factory);
    await cache.resolve({ ...baseInput, sourceId: "other" }, factory);
    await cache.resolve({ ...baseInput, subscriptionId: "sub-2" }, factory);

    expect(factory).toHaveBeenCalledTimes(5);
    expect(playResolveCacheKey(baseInput)).not.toBe(playResolveCacheKey({ ...baseInput, subscriptionId: "sub-2" }));
  });

  it("shares one execution between concurrent requests for the same key", async () => {
    const cache = new PlayResolveCache({ ttlMs: 60_000 });
    let release!: (value: ResolvedPlay) => void;
    const factory = vi.fn(
      () =>
        new Promise<ResolvedPlay>((resolve) => {
          release = resolve;
        })
    );

    const pending = Promise.all([cache.resolve(baseInput, factory), cache.resolve(baseInput, factory)]);
    release(resolved("https://media.example/shared.m3u8"));
    const [first, second] = await pending;

    expect(factory).toHaveBeenCalledTimes(1);
    expect(first.shared).toBe(false);
    expect(second.shared).toBe(true);
    expect(second.value).toEqual(resolved("https://media.example/shared.m3u8"));
  });

  it("does not cache failures", async () => {
    const cache = new PlayResolveCache({ ttlMs: 60_000 });
    const factory = vi.fn(async () => {
      throw new Error("源返回空播放地址");
    });

    await expect(cache.resolve(baseInput, factory)).rejects.toThrow("源返回空播放地址");
    await expect(cache.resolve(baseInput, factory)).rejects.toThrow("源返回空播放地址");

    expect(factory).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
  });

  it("expires entries after the ttl", async () => {
    let now = 1_000;
    const cache = new PlayResolveCache({ now: () => now, ttlMs: 5_000 });
    const factory = vi.fn(async () => resolved("https://media.example/a.m3u8"));

    await cache.resolve(baseInput, factory);
    now += 4_999;
    expect(cache.get(baseInput)).toBeDefined();
    now += 2;
    expect(cache.get(baseInput)).toBeUndefined();

    await cache.resolve(baseInput, factory);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("evicts the least recently used entry beyond maxEntries", async () => {
    const cache = new PlayResolveCache({ maxEntries: 2, ttlMs: 60_000 });
    const factory = vi.fn(async () => resolved("https://media.example/a.m3u8"));

    await cache.resolve({ ...baseInput, playUrl: "https://page.example/1" }, factory);
    await cache.resolve({ ...baseInput, playUrl: "https://page.example/2" }, factory);
    // 命中一次后，1 号不应该再是最久未使用的条目。
    expect(cache.get({ ...baseInput, playUrl: "https://page.example/1" })).toBeDefined();
    await cache.resolve({ ...baseInput, playUrl: "https://page.example/3" }, factory);

    expect(cache.size).toBe(2);
    expect(cache.get({ ...baseInput, playUrl: "https://page.example/2" })).toBeUndefined();
    expect(cache.get({ ...baseInput, playUrl: "https://page.example/1" })).toBeDefined();
  });

  it("can be disabled entirely", async () => {
    const cache = new PlayResolveCache({ ttlMs: 0 });
    const factory = vi.fn(async () => resolved("https://media.example/a.m3u8"));

    expect(cache.enabled).toBe(false);
    await cache.resolve(baseInput, factory);
    await cache.resolve(baseInput, factory);

    expect(factory).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
  });

  it("reads the ttl from the environment and treats invalid values as the default", () => {
    expect(createPlayResolveCacheFromEnv({}).enabled).toBe(true);
    expect(createPlayResolveCacheFromEnv({ BAOTVBOX_RESOLVE_CACHE_TTL_MS: "0" }).enabled).toBe(false);
    expect(createPlayResolveCacheFromEnv({ BAOTVBOX_RESOLVE_CACHE_TTL_MS: "not-a-number" }).enabled).toBe(true);
  });
});
