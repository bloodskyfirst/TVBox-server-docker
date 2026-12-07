import { describe, expect, it } from "vitest";
import type { PlaybackQueue } from "../../src/shared/media";
import { resolvePlaybackQueueEndAction } from "../../src/tv/playbackQueueEnd";

function queue(input: Partial<PlaybackQueue>): PlaybackQueue {
  return {
    currentIndex: 0,
    items: [],
    mode: "sequence",
    updatedAt: "2026-07-07T00:00:00.000Z",
    ...input
  };
}

const firstItem = {
  addedAt: "2026-07-07T00:00:00.000Z",
  episodeId: "series:0:0",
  episodeTitle: "第01集",
  id: "first",
  mediaId: "series",
  playUrl: "https://example.com/1",
  sourceId: "source-a",
  sourceName: "影视大全",
  title: "剧集"
};

const secondItem = {
  ...firstItem,
  episodeId: "series:0:1",
  episodeTitle: "第02集",
  id: "second",
  playUrl: "https://example.com/2"
};

describe("resolvePlaybackQueueEndAction", () => {
  it("lets non-queue playback fall back to detail episode continuation", () => {
    expect(resolvePlaybackQueueEndAction(queue({ items: [firstItem, secondItem] }), null)).toEqual({ type: "not-queue" });
  });

  it("continues with the next queue item when the active queue item ends", () => {
    expect(resolvePlaybackQueueEndAction(queue({ items: [firstItem, secondItem] }), "first")).toEqual({
      index: 1,
      type: "play"
    });
  });

  it("uses the queue current index when the active item was removed during playback", () => {
    expect(resolvePlaybackQueueEndAction(queue({ currentIndex: 0, items: [secondItem] }), "first")).toEqual({
      index: 0,
      type: "play"
    });
  });

  it("stops queue playback when the queue is empty or sequence reaches the end", () => {
    expect(resolvePlaybackQueueEndAction(queue({ items: [] }), "first")).toEqual({ type: "stop" });
    expect(resolvePlaybackQueueEndAction(queue({ currentIndex: 1, items: [firstItem, secondItem] }), "second")).toEqual({
      type: "stop"
    });
  });
});
