import { describe, expect, it } from "vitest";
import type { MediaDetail, MediaItem } from "../../src/shared/media";
import { scoreMediaVersionCandidate, selectBestMediaVersionCandidate } from "../../src/tv/sourceSwitching";

const currentDetail: MediaDetail = {
  episodes: [
    {
      id: "ep-1",
      mediaId: "movie-2026",
      playUrl: "https://example.com/1.m3u8",
      title: "第 1 集"
    },
    {
      id: "ep-2",
      mediaId: "movie-2026",
      playUrl: "https://example.com/2.m3u8",
      title: "第 2 集"
    }
  ],
  id: "movie-2026",
  sourceId: "source-a",
  subtitle: "2026 · 正片",
  tags: ["电视剧", "科幻"],
  title: "三体",
  year: "2026"
};

describe("sourceSwitching", () => {
  it("prefers same-title versions with matching year metadata", () => {
    const wrongYear: MediaItem = {
      id: "movie-2025",
      sourceId: "source-b",
      subtitle: "2025",
      tags: ["电视剧"],
      title: "三体",
      year: "2025"
    };
    const matchingYear: MediaItem = {
      id: "movie-2026-b",
      sourceId: "source-b",
      subtitle: "2026",
      tags: ["电视剧"],
      title: "三体",
      year: "2026"
    };

    const selected = selectBestMediaVersionCandidate(currentDetail, [wrongYear, matchingYear]);

    expect(selected?.item.id).toBe("movie-2026-b");
    expect(selected?.metrics.matchReasons).toContain("年份匹配");
  });

  it("scores playable versions with episode overlap from the fetched detail", () => {
    const candidate: MediaItem = {
      id: "movie-2026-b",
      sourceId: "source-b",
      tags: ["电视剧", "科幻"],
      title: "三体",
      year: "2026"
    };
    const candidateDetail: MediaDetail = {
      ...candidate,
      episodes: [
        {
          id: "ep-b-1",
          mediaId: "movie-2026-b",
          playUrl: "https://example.com/b1.m3u8",
          title: "第 1 集"
        },
        {
          id: "ep-b-2",
          mediaId: "movie-2026-b",
          playUrl: "https://example.com/b2.m3u8",
          title: "第 2 集"
        },
        {
          id: "ep-b-extra",
          mediaId: "movie-2026-b",
          playUrl: "https://example.com/b-extra.m3u8",
          title: "花絮"
        }
      ]
    };

    const metrics = scoreMediaVersionCandidate(currentDetail, candidate, candidateDetail);

    expect(metrics.episodeCount).toBe(3);
    expect(metrics.episodeMatchCount).toBe(2);
    expect(metrics.episodeMatchTotal).toBe(2);
    expect(metrics.matchReasons).toContain("集数匹配");
  });
});
