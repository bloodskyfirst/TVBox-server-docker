import type { ResolvedPlay } from "../shared/media";

/**
 * 播放地址解析缓存。
 *
 * 背景：Android Spider 源的解析链路需要经过控制桥 + JAR 内的源网络请求，
 * 实测热态仍要 11~15 秒，而 LG-TVbox 等客户端的 HTTP 超时只有 15 秒，
 * 表现为“解析播放地址失败”。同一集重复点击时直接复用上次成功结果，
 * 可以把第二次播放压到毫秒级，不再受客户端超时限制。
 *
 * 只缓存成功结果；失败、登录挑战一律不写缓存，避免把瞬时故障固化。
 */

export interface PlayResolveCacheKeyInput {
  playFrom?: string;
  playUrl: string;
  sourceId: string;
  subscriptionId?: string;
}

export interface PlayResolveCacheOptions {
  /** 最多保留多少条解析结果；超出后按最近最少使用淘汰。 */
  maxEntries?: number;
  now?: () => number;
  /** 存活时间；<= 0 表示完全关闭缓存。 */
  ttlMs?: number;
}

export interface PlayResolveCacheResult {
  /** 命中已缓存结果，未重新执行解析。 */
  cached: boolean;
  /** 复用了同 key 正在进行中的解析请求。 */
  shared: boolean;
  value: ResolvedPlay;
}

interface PlayResolveCacheEntry {
  expiresAtMs: number;
  value: ResolvedPlay;
}

export const DEFAULT_PLAY_RESOLVE_CACHE_TTL_MS = 5 * 60_000;
export const DEFAULT_PLAY_RESOLVE_CACHE_MAX_ENTRIES = 256;

export function playResolveCacheKey(input: PlayResolveCacheKeyInput): string {
  return JSON.stringify([input.subscriptionId ?? "", input.sourceId, input.playFrom ?? "", input.playUrl]);
}

export class PlayResolveCache {
  private readonly entries = new Map<string, PlayResolveCacheEntry>();
  private readonly inflight = new Map<string, Promise<ResolvedPlay>>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: PlayResolveCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_PLAY_RESOLVE_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_PLAY_RESOLVE_CACHE_MAX_ENTRIES));
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.ttlMs > 0;
  }

  get size(): number {
    return this.entries.size;
  }

  get(input: PlayResolveCacheKeyInput): ResolvedPlay | undefined {
    if (!this.enabled) return undefined;
    const key = playResolveCacheKey(input);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // 重新插入以刷新淘汰顺序，命中过的条目应该最后被淘汰。
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(input: PlayResolveCacheKeyInput, value: ResolvedPlay): void {
    if (!this.enabled) return;
    const key = playResolveCacheKey(input);
    this.entries.delete(key);
    this.entries.set(key, { expiresAtMs: this.now() + this.ttlMs, value });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  /**
   * 命中缓存直接返回；否则执行 factory，并让同 key 的并发请求共用同一次执行，
   * 避免多个客户端同时点同一集时把控制桥串行队列打满。
   */
  async resolve(input: PlayResolveCacheKeyInput, factory: () => Promise<ResolvedPlay>): Promise<PlayResolveCacheResult> {
    const cached = this.get(input);
    if (cached) {
      return { cached: true, shared: false, value: cached };
    }
    const key = playResolveCacheKey(input);
    const pending = this.inflight.get(key);
    if (pending) {
      return { cached: false, shared: true, value: await pending };
    }
    const task = factory();
    this.inflight.set(key, task);
    try {
      const value = await task;
      this.set(input, value);
      return { cached: false, shared: false, value };
    } finally {
      this.inflight.delete(key);
    }
  }
}

export function createPlayResolveCacheFromEnv(env: NodeJS.ProcessEnv = process.env): PlayResolveCache {
  const raw = Number(env.BAOTVBOX_RESOLVE_CACHE_TTL_MS);
  const ttlMs = env.BAOTVBOX_RESOLVE_CACHE_TTL_MS !== undefined && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_PLAY_RESOLVE_CACHE_TTL_MS;
  return new PlayResolveCache({ ttlMs });
}
