import { useEffect, useState } from "react";
import type { MediaDetail, MediaItem, Source } from "../shared/media";
import { fetchMediaDetail, searchMediaItems } from "./api";

const SOURCE_MATCH_LIMIT = 12;
const SOURCE_MATCH_TIMEOUT_MS = 2500;
const MIN_VERSION_MATCH_SCORE = 40;

export interface MediaVersionMatchMetrics {
  episodeCount?: number;
  episodeMatchCount?: number;
  episodeMatchTotal?: number;
  matchReasons: string[];
  matchScore: number;
}

export interface DetailSourceMatch {
  episodeCount?: number;
  episodeMatchCount?: number;
  episodeMatchTotal?: number;
  item: MediaItem;
  lastAvailableAt?: string;
  matchReasons?: string[];
  matchScore?: number;
  resolveSuccessRate?: number;
  sourceQualityScore?: number;
  sourceId: string;
  sourceName: string;
  sourceSubscriptionId?: string;
  sourceType?: Source["type"];
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        window.clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

function normalizeText(value: string | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, "").toLowerCase();
}

function readYear(item: MediaItem): string | undefined {
  if (item.year?.trim()) {
    return item.year.trim();
  }

  const candidates = [item.subtitle, item.description, ...item.tags];
  for (const candidate of candidates) {
    const match = /\b(19\d{2}|20\d{2})\b/.exec(candidate ?? "");
    if (match) {
      return match[1];
    }
  }

  return undefined;
}

function countSharedTags(left: MediaItem, right: MediaItem): number {
  const rightTags = new Set(right.tags.map(normalizeText).filter(Boolean));
  return left.tags.map(normalizeText).filter((tag) => tag && rightTags.has(tag)).length;
}

function countEpisodeMatches(currentDetail: MediaDetail, candidateDetail: MediaDetail): number {
  if (currentDetail.episodes.length === 0 || candidateDetail.episodes.length === 0) {
    return 0;
  }

  const currentTitles = new Set(currentDetail.episodes.map((episode) => normalizeText(episode.title)).filter(Boolean));
  const exactMatches = candidateDetail.episodes.filter((episode) => currentTitles.has(normalizeText(episode.title))).length;
  if (exactMatches > 0) {
    return exactMatches;
  }

  return currentDetail.episodes.length === candidateDetail.episodes.length ? currentDetail.episodes.length : 0;
}

export function scoreMediaVersionCandidate(currentDetail: MediaDetail, item: MediaItem, candidateDetail?: MediaDetail): MediaVersionMatchMetrics {
  let matchScore = 0;
  const matchReasons: string[] = [];
  const currentTitle = normalizeText(currentDetail.title);
  const candidateTitle = normalizeText(item.title);

  if (currentTitle && candidateTitle && currentTitle === candidateTitle) {
    matchScore += 60;
    matchReasons.push("标题匹配");
  } else if (currentTitle && candidateTitle && (currentTitle.includes(candidateTitle) || candidateTitle.includes(currentTitle))) {
    matchScore += 35;
    matchReasons.push("标题相近");
  }

  const currentYear = readYear(currentDetail);
  const candidateYear = readYear(item);
  if (currentYear && candidateYear && currentYear === candidateYear) {
    matchScore += 20;
    matchReasons.push("年份匹配");
  } else if (currentYear && candidateYear && currentYear !== candidateYear) {
    matchScore -= 30;
    matchReasons.push("年份不同");
  }

  const sharedTags = countSharedTags(currentDetail, item);
  if (sharedTags > 0) {
    matchScore += Math.min(10, sharedTags * 5);
    matchReasons.push("标签匹配");
  }

  if (normalizeText(currentDetail.subtitle) && normalizeText(currentDetail.subtitle) === normalizeText(item.subtitle)) {
    matchScore += 8;
    matchReasons.push("备注匹配");
  }

  if (!candidateDetail) {
    return {
      matchReasons,
      matchScore: Math.max(0, matchScore)
    };
  }

  const episodeMatchTotal = currentDetail.episodes.length;
  const episodeMatchCount = countEpisodeMatches(currentDetail, candidateDetail);
  const episodeCount = candidateDetail.episodes.length;
  if (episodeMatchTotal > 0 && episodeMatchCount > 0) {
    matchScore += Math.round((episodeMatchCount / episodeMatchTotal) * 20);
    matchReasons.push("集数匹配");
  }

  return {
    episodeCount,
    episodeMatchCount,
    episodeMatchTotal,
    matchReasons,
    matchScore: Math.max(0, matchScore)
  };
}

export function selectBestMediaVersionCandidate(currentDetail: MediaDetail, items: MediaItem[]) {
  return (
    items
      .map((item) => ({
        item,
        metrics: scoreMediaVersionCandidate(currentDetail, item)
      }))
      .filter((candidate) => candidate.metrics.matchScore >= MIN_VERSION_MATCH_SCORE)
      .sort((left, right) => right.metrics.matchScore - left.metrics.matchScore)[0] ?? null
  );
}

function calculateResolveSuccessRate(source: Source): number | undefined {
  const succeeded = source.resolveSuccessCount ?? 0;
  const failed = source.resolveFailureCount ?? 0;
  const total = succeeded + failed;
  return total > 0 ? succeeded / total : undefined;
}

export function useDetailSourceMatches(detail: MediaDetail | null, sources: Source[], isActive: boolean) {
  const [matches, setMatches] = useState<DetailSourceMatch[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isActive || !detail) {
      setMatches([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    const candidateSources = sources
      .filter((source) => source.enabled && (source.id !== detail.sourceId || source.subscriptionId !== detail.subscriptionId))
      .slice(0, SOURCE_MATCH_LIMIT);
    if (candidateSources.length === 0) {
      setMatches([]);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    Promise.allSettled(
      candidateSources.map((source) =>
        withTimeout(
          searchMediaItems(source.id, detail.title, { subscriptionId: source.subscriptionId }).then(async (page): Promise<DetailSourceMatch | null> => {
            const selected = selectBestMediaVersionCandidate(detail, page.items);
            if (!selected) {
              return null;
            }

            let nextDetail: MediaDetail | undefined;
            try {
              nextDetail = await fetchMediaDetail(source.id, selected.item.id, source.subscriptionId);
            } catch {
              nextDetail = undefined;
            }
            const metrics = scoreMediaVersionCandidate(detail, selected.item, nextDetail);

            return metrics.matchScore >= MIN_VERSION_MATCH_SCORE
              ? {
                  ...metrics,
                  item: selected.item,
                  lastAvailableAt: source.lastResolveAt,
                  resolveSuccessRate: calculateResolveSuccessRate(source),
                  sourceId: source.id,
                  sourceName: source.name,
                  sourceQualityScore: source.qualityScore,
                  sourceSubscriptionId: source.subscriptionId,
                  sourceType: source.type
                }
              : null;
          }),
          SOURCE_MATCH_TIMEOUT_MS
        )
      )
    )
      .then((results) => {
        if (!isMounted) {
          return;
        }
        setMatches(
          results
            .map((result) => (result.status === "fulfilled" ? result.value : null))
            .filter((match): match is DetailSourceMatch => Boolean(match))
            .slice(0, 8)
        );
      })
      .catch((unknownError: unknown) => {
        if (isMounted) {
          setError(unknownError instanceof Error ? unknownError.message : "换源搜索失败");
          setMatches([]);
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [detail, isActive, sources]);

  return {
    error,
    isLoading,
    matches
  };
}
