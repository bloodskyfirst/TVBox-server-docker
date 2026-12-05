import type { AggregatedSearchResult, MediaItem, SearchMatchKind, SearchResultItem, SearchSourceBucket, SourceQualityLevel, Source } from "./media";
import { buildSourceScopeKey } from "./media";

export interface BuildSearchBucketInput {
  error?: string;
  items?: MediaItem[];
  keyword: string;
  responseTimeMs?: number;
  source: Source;
}

export interface SearchSourcePenalty {
  penalizedUntil: number;
}

export type SearchSourcePenaltyMap = Record<string, SearchSourcePenalty>;

const SEARCH_SOURCE_PENALTY_TTL_MS = 5 * 60 * 1000;
const SEARCH_SOURCE_SLOW_RESPONSE_MS = 2500;
const weakMatchPenaltyPattern = /(reaction|解说|讲解|剪辑|预告|花絮|采访|混剪|reaction)/i;

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s·・\-_:：|｜《》【】\u005b\u005d()（）"'“”‘’.,，。/\\]+/g, "")
    .trim();
}

function scoreByText(value: string | undefined, keyword: string): { kind: SearchMatchKind; score: number } {
  const normalizedValue = normalizeSearchText(value ?? "");
  const normalizedKeyword = normalizeSearchText(keyword);
  if (!normalizedValue || !normalizedKeyword) {
    return { kind: "weak", score: 0 };
  }

  if (normalizedValue === normalizedKeyword) {
    return { kind: "exact", score: 1000 };
  }

  if (normalizedValue.startsWith(normalizedKeyword)) {
    const lengthPenalty = Math.min(180, Math.max(0, normalizedValue.length - normalizedKeyword.length) * 12);
    return { kind: "prefix", score: 860 - lengthPenalty };
  }

  if (normalizedValue.includes(normalizedKeyword)) {
    const indexPenalty = Math.min(120, normalizedValue.indexOf(normalizedKeyword) * 8);
    return { kind: "contains", score: 680 - indexPenalty };
  }

  return { kind: "weak", score: 0 };
}

function normalizeResponseTimeMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.round(value));
}

function sourceQualityFromResponse(
  error: string | undefined,
  responseTimeMs: number | undefined
): {
  qualityLevel: SourceQualityLevel;
  qualityScore: number;
  responseTimeMs?: number;
} {
  const normalizedResponseTimeMs = normalizeResponseTimeMs(responseTimeMs);
  if (error) {
    return {
      qualityLevel: "failed",
      qualityScore: 0,
      responseTimeMs: normalizedResponseTimeMs
    };
  }

  if (normalizedResponseTimeMs === undefined || normalizedResponseTimeMs <= 500) {
    return {
      qualityLevel: "fast",
      qualityScore: 100,
      responseTimeMs: normalizedResponseTimeMs
    };
  }

  if (normalizedResponseTimeMs <= 2000) {
    return {
      qualityLevel: "normal",
      qualityScore: 75,
      responseTimeMs: normalizedResponseTimeMs
    };
  }

  return {
    qualityLevel: "slow",
    qualityScore: 45,
    responseTimeMs: normalizedResponseTimeMs
  };
}

export function applySearchSourcePenalty(
  current: SearchSourcePenaltyMap,
  input: BuildSearchBucketInput,
  now = Date.now(),
  ttlMs = SEARCH_SOURCE_PENALTY_TTL_MS,
  slowResponseMs = SEARCH_SOURCE_SLOW_RESPONSE_MS
): SearchSourcePenaltyMap {
  const next = { ...current };
  const sourceKey = buildSourceScopeKey(input.source.id, input.source.subscriptionId);
  const responseTimeMs = normalizeResponseTimeMs(input.responseTimeMs) ?? 0;
  if (input.error || responseTimeMs >= slowResponseMs) {
    next[sourceKey] = {
      penalizedUntil: now + ttlMs
    };
    return next;
  }

  delete next[sourceKey];
  return next;
}

export function prioritizeSearchSources(sources: Source[], currentSourceId: string, penalties: SearchSourcePenaltyMap = {}, now = Date.now()): Source[] {
  const enabledSources = sources.filter((source) => source.enabled);
  const currentSource = currentSourceId
    ? enabledSources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === currentSourceId || source.id === currentSourceId)
    : undefined;
  const orderedSources = enabledSources
    .map((source, index) => ({ index, source }))
    .sort((left, right) => {
      const leftPenalized = (penalties[buildSourceScopeKey(left.source.id, left.source.subscriptionId)]?.penalizedUntil ?? 0) > now;
      const rightPenalized = (penalties[buildSourceScopeKey(right.source.id, right.source.subscriptionId)]?.penalizedUntil ?? 0) > now;
      if (leftPenalized !== rightPenalized) {
        return leftPenalized ? 1 : -1;
      }
      if (Boolean(left.source.pinned) !== Boolean(right.source.pinned)) {
        return left.source.pinned ? -1 : 1;
      }
      if (Boolean(left.source.favorite) !== Boolean(right.source.favorite)) {
        return left.source.favorite ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map((item) => item.source);

  const currentSourceKey = currentSource ? buildSourceScopeKey(currentSource.id, currentSource.subscriptionId) : "";
  return currentSource
    ? [currentSource, ...orderedSources.filter((source) => buildSourceScopeKey(source.id, source.subscriptionId) !== currentSourceKey)]
    : orderedSources;
}

export function scoreSearchItem(item: MediaItem, keyword: string, sourceName: string): SearchResultItem {
  const titleScore = scoreByText(item.title, keyword);
  const subtitleScore = scoreByText(item.subtitle, keyword);
  const tagScore = item.tags
    .map((tag) => scoreByText(tag, keyword))
    .reduce((best, current) => (current.score > best.score ? current : best), { kind: "weak" as SearchMatchKind, score: 0 });
  const best = [titleScore, subtitleScore, tagScore].reduce((currentBest, current) => (current.score > currentBest.score ? current : currentBest));
  const penalty = weakMatchPenaltyPattern.test(`${item.title} ${item.subtitle ?? ""} ${item.tags.join(" ")}`) ? 120 : 0;
  const ratingBoost = typeof item.rating === "number" ? Math.min(30, Math.max(0, item.rating * 3)) : 0;

  return {
    ...item,
    matchKind: best.kind,
    matchScore: Math.max(0, best.score - penalty + ratingBoost),
    sourceName
  };
}

export function buildSearchBucket(input: BuildSearchBucketInput): {
  bucket: SearchSourceBucket;
  items: SearchResultItem[];
} {
  if (input.error) {
    const quality = sourceQualityFromResponse(input.error, input.responseTimeMs);
    return {
      bucket: {
        count: 0,
        error: input.error,
        exactCount: 0,
        failed: true,
        qualityLevel: quality.qualityLevel,
        qualityScore: quality.qualityScore,
        responseTimeMs: quality.responseTimeMs,
        score: 0,
        source: input.source
      },
      items: []
    };
  }

  const returnedItems = input.items ?? [];
  const scoredItems = returnedItems.map((item) => scoreSearchItem(item, input.keyword, input.source.name));
  // 部分 TVBox Spider 的 search() 会忽略关键词并返回首页推荐。此类条目在标题、
  // 副标题和标签中都没有任何文字命中，不能伪装成搜索结果；评分较高也不能绕过该边界。
  const items = scoredItems.filter((item) => item.matchKind !== "weak");
  if (returnedItems.length > 0 && items.length === 0) {
    const relevanceError = "源返回内容与关键词不匹配";
    const quality = sourceQualityFromResponse(relevanceError, input.responseTimeMs);
    return {
      bucket: {
        count: 0,
        error: relevanceError,
        exactCount: 0,
        failed: true,
        qualityLevel: quality.qualityLevel,
        qualityScore: quality.qualityScore,
        responseTimeMs: quality.responseTimeMs,
        score: 0,
        source: input.source
      },
      items: []
    };
  }

  const quality = sourceQualityFromResponse(undefined, input.responseTimeMs);
  const exactCount = items.filter((item) => item.matchKind === "exact").length;
  const topScore = items.reduce((current, item) => Math.max(current, item.matchScore), 0);
  const score = exactCount * 220 + topScore + Math.min(80, items.length * 8) + quality.qualityScore;

  return {
    bucket: {
      count: items.length,
      exactCount,
      qualityLevel: quality.qualityLevel,
      qualityScore: quality.qualityScore,
      responseTimeMs: quality.responseTimeMs,
      score,
      source: input.source
    },
    items: items.map((item) => ({
      ...item,
      sourceQualityScore: quality.qualityScore
    }))
  };
}

export function buildAggregatedSearchResult(keyword: string, inputs: BuildSearchBucketInput[]): AggregatedSearchResult {
  const built = inputs.map((input) => buildSearchBucket(input));
  const sources = built
    .map((item) => item.bucket)
    .sort(
      (left, right) =>
        right.score - left.score ||
        (right.qualityScore ?? 0) - (left.qualityScore ?? 0) ||
        right.count - left.count ||
        left.source.name.localeCompare(right.source.name, "zh-Hans-CN")
    );
  const items = built
    .flatMap((item) => item.items)
    .sort(
      (left, right) =>
        right.matchScore - left.matchScore ||
        (right.sourceQualityScore ?? 0) - (left.sourceQualityScore ?? 0) ||
        left.title.length - right.title.length ||
        left.title.localeCompare(right.title, "zh-Hans-CN")
    );

  return {
    failedSourceCount: sources.filter((source) => source.failed).length,
    items,
    keyword,
    searchedSourceCount: inputs.length,
    sources
  };
}
