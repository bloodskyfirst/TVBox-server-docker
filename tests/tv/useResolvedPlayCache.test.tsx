import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Episode, MediaDetail } from "../../src/shared/media";
import { resolvePlayUrl } from "../../src/tv/api";
import { useResolvedPlayCache } from "../../src/tv/useResolvedPlayCache";

vi.mock("../../src/tv/api", () => ({
  resolvePlayUrl: vi.fn()
}));

const episodes: Episode[] = [
  { id: "movie-1:0:0", mediaId: "movie-1", title: "第01集", playUrl: "https://page.example/1" },
  { id: "movie-1:0:1", mediaId: "movie-1", title: "第02集", playUrl: "https://page.example/2" },
  { id: "movie-1:0:2", mediaId: "movie-1", title: "第03集", playUrl: "https://page.example/3" }
];

const detail: MediaDetail = {
  episodes,
  id: "movie-1",
  sourceId: "source-a",
  title: "电影片",
  tags: []
};

function createResolvedPlayCacheHarness() {
  let hookApi: ReturnType<typeof useResolvedPlayCache> | null = null;

  function Harness() {
    hookApi = useResolvedPlayCache();
    return null;
  }

  render(<Harness />);
  if (!hookApi) {
    throw new Error("useResolvedPlayCache did not render");
  }

  return hookApi as ReturnType<typeof useResolvedPlayCache>;
}

describe("useResolvedPlayCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(resolvePlayUrl).mockImplementation(async (_sourceId, playUrl) => ({ url: playUrl.replace("page", "stream") }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("reuses pending and cached resolved play urls", async () => {
    const hookApi = createResolvedPlayCacheHarness();

    const firstRequest = hookApi.resolveEpisodePlayUrl("source-a", episodes[0]);
    const secondRequest = hookApi.resolveEpisodePlayUrl("source-a", episodes[0]);

    expect(resolvePlayUrl).toHaveBeenCalledTimes(1);
    await expect(Promise.all([firstRequest, secondRequest])).resolves.toEqual([
      { url: "https://stream.example/1" },
      { url: "https://stream.example/1" }
    ]);

    await expect(hookApi.resolveEpisodePlayUrl("source-a", episodes[0])).resolves.toEqual({ url: "https://stream.example/1" });
    expect(resolvePlayUrl).toHaveBeenCalledTimes(1);
  });

  it("resolves the first detail episode immediately but debounces preview focus changes", () => {
    const hookApi = createResolvedPlayCacheHarness();

    act(() => {
      hookApi.preResolveFirstEpisode(detail);
    });

    expect(resolvePlayUrl).toHaveBeenCalledTimes(1);
    expect(resolvePlayUrl).toHaveBeenLastCalledWith("source-a", "https://page.example/1", undefined);

    act(() => {
      hookApi.preResolveEpisode("source-a", episodes[1]);
      hookApi.preResolveEpisode("source-a", episodes[2]);
      vi.advanceTimersByTime(279);
    });

    expect(resolvePlayUrl).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(resolvePlayUrl).toHaveBeenCalledTimes(2);
    expect(resolvePlayUrl).toHaveBeenLastCalledWith("source-a", "https://page.example/3", undefined);
  });
});
