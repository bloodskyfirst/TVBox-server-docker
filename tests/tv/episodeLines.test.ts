import { describe, expect, it } from "vitest";
import type { Episode } from "../../src/shared/media";
import { findEpisodeInLine, findLineForEpisode, groupEpisodesByLine } from "../../src/tv/episodeLines";

const episodes: Episode[] = [
  { id: "movie:0:0", mediaId: "movie", playFrom: "线路一", playUrl: "https://one.example/1", title: "第01集" },
  { id: "movie:0:1", mediaId: "movie", playFrom: "线路一", playUrl: "https://one.example/2", title: "第02集" },
  { id: "movie:1:0", mediaId: "movie", playFrom: "线路二", playUrl: "https://two.example/1", title: "第1集" },
  { id: "movie:1:1", mediaId: "movie", playFrom: "线路二", playUrl: "https://two.example/2", title: "第2集" }
];

describe("episodeLines", () => {
  it("groups episodes by their play line and preserves original indexes", () => {
    expect(groupEpisodesByLine(episodes)).toEqual([
      {
        entries: [
          { episode: episodes[0], episodeIndex: 0 },
          { episode: episodes[1], episodeIndex: 1 }
        ],
        id: "线路一",
        name: "线路一"
      },
      {
        entries: [
          { episode: episodes[2], episodeIndex: 2 },
          { episode: episodes[3], episodeIndex: 3 }
        ],
        id: "线路二",
        name: "线路二"
      }
    ]);
  });

  it("merges missing and explicit default line names", () => {
    const defaultEpisodes: Episode[] = [
      { id: "movie:0", mediaId: "movie", playUrl: "https://default.example/1", title: "正片" },
      { id: "movie:1", mediaId: "movie", playFrom: "  ", playUrl: "https://default.example/2", title: "备用" },
      { id: "movie:2", mediaId: "movie", playFrom: "默认线路", playUrl: "https://default.example/3", title: "花絮" }
    ];

    const lines = groupEpisodesByLine(defaultEpisodes);

    expect(lines).toHaveLength(1);
    expect(lines[0]?.name).toBe("默认线路");
    expect(lines[0]?.entries.map((entry) => entry.episodeIndex)).toEqual([0, 1, 2]);
  });

  it("finds the current line from the episode id before falling back to its line name", () => {
    const lines = groupEpisodesByLine(episodes);

    expect(findLineForEpisode(lines, episodes[3])?.name).toBe("线路二");
    expect(
      findLineForEpisode(lines, {
        ...episodes[0],
        id: "history-id",
        playFrom: "线路一"
      })?.name
    ).toBe("线路一");
  });

  it("keeps the same numbered episode when switching lines", () => {
    const targetLine = groupEpisodesByLine(episodes)[1];

    expect(findEpisodeInLine(targetLine!, episodes[1], 0)).toEqual({
      episode: episodes[3],
      episodeIndex: 3
    });
  });

  it("falls back to the same position and then the first episode", () => {
    const targetLine = groupEpisodesByLine(episodes)[1]!;
    const unmatchedEpisode: Episode = {
      id: "movie:other",
      mediaId: "movie",
      playFrom: "线路一",
      playUrl: "https://one.example/special",
      title: "特别篇"
    };

    expect(findEpisodeInLine(targetLine, unmatchedEpisode, 1)).toEqual({
      episode: episodes[3],
      episodeIndex: 3
    });
    expect(findEpisodeInLine(targetLine, unmatchedEpisode, 99)).toEqual({
      episode: episodes[2],
      episodeIndex: 2
    });
  });
});
