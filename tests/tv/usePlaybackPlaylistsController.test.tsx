import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlaybackPlaylistState } from "../../src/shared/media";
import { usePlaybackPlaylistsController, type UsePlaybackPlaylistsControllerResult } from "../../src/tv/hooks/usePlaybackPlaylistsController";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function playlistState(name: string, updatedAt: string): PlaybackPlaylistState {
  return {
    currentPlaylistId: "default",
    playlists: [
      {
        createdAt: "2026-07-17T00:00:00.000Z",
        currentIndex: 0,
        id: "default",
        items: [],
        mode: "sequence",
        name,
        updatedAt
      }
    ],
    updatedAt
  };
}

describe("usePlaybackPlaylistsController", () => {
  it("serializes saves and never lets an older response replace newer optimistic state", async () => {
    const firstSave = deferred<PlaybackPlaylistState>();
    const secondSave = deferred<PlaybackPlaylistState>();
    const savePlaybackPlaylists = vi
      .fn()
      .mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(() => secondSave.promise);
    let latest: UsePlaybackPlaylistsControllerResult | undefined;

    function Harness() {
      latest = usePlaybackPlaylistsController({
        initialState: playlistState("初始", "2026-07-17T00:00:00.000Z"),
        loadOnMount: false,
        savePlaybackPlaylists
      });
      return null;
    }

    render(<Harness />);
    const controller = () => {
      if (!latest) {
        throw new Error("playback playlists controller did not render");
      }
      return latest;
    };
    const firstState = playlistState("第一次", "2026-07-17T00:00:01.000Z");
    const secondState = playlistState("第二次", "2026-07-17T00:00:02.000Z");

    let firstRun!: Promise<PlaybackPlaylistState>;
    let secondRun!: Promise<PlaybackPlaylistState>;
    await act(async () => {
      firstRun = controller().persistPlaybackPlaylists(firstState);
      secondRun = controller().persistPlaybackPlaylists(secondState);
      await Promise.resolve();
    });

    expect(controller().playbackPlaylists.playlists[0]?.name).toBe("第二次");
    await waitFor(() => expect(savePlaybackPlaylists).toHaveBeenCalledTimes(1));

    await act(async () => {
      firstSave.resolve(playlistState("旧响应", "2026-07-17T00:00:01.500Z"));
      await firstRun;
    });

    expect(controller().playbackPlaylists.playlists[0]?.name).toBe("第二次");
    await waitFor(() => expect(savePlaybackPlaylists).toHaveBeenCalledTimes(2));

    await act(async () => {
      secondSave.resolve(playlistState("第二次已保存", "2026-07-17T00:00:02.500Z"));
      await secondRun;
    });

    expect(controller().playbackPlaylists.playlists[0]?.name).toBe("第二次已保存");
  });
});
