import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HlsVideo } from "../../src/tv/HlsVideo";

const hlsMock = vi.hoisted(() => ({
  instances: [] as Array<{
    attachMedia: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    loadSource: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  }>,
  isSupported: vi.fn(() => true)
}));

const engineModuleMock = vi.hoisted(() => ({
  hlsLoads: vi.fn(),
  mpegtsLoads: vi.fn()
}));

const mpegtsMock = vi.hoisted(() => ({
  createPlayer: vi.fn(() => {
    const player = {
      attachMediaElement: vi.fn(),
      destroy: vi.fn(),
      load: vi.fn(),
      on: vi.fn(),
      unload: vi.fn()
    };
    mpegtsMock.players.push(player);
    return player;
  }),
  isSupported: vi.fn(() => true),
  players: [] as Array<{
    attachMediaElement: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    unload: ReturnType<typeof vi.fn>;
  }>
}));

vi.mock("hls.js", () => {
  engineModuleMock.hlsLoads();

  class MockHls {
    static Events = {
      ERROR: "hlsError",
      MANIFEST_PARSED: "manifestParsed"
    };

    static isSupported = hlsMock.isSupported;

    attachMedia = vi.fn();
    destroy = vi.fn();
    loadSource = vi.fn();
    on = vi.fn();

    constructor() {
      hlsMock.instances.push(this);
    }
  }

  return { default: MockHls };
});

vi.mock("mpegts.js", () => {
  engineModuleMock.mpegtsLoads();
  return {
    default: {
      Events: {
        ERROR: "error"
      },
      createPlayer: mpegtsMock.createPlayer,
      isSupported: mpegtsMock.isSupported
    }
  };
});

describe("HlsVideo", () => {
  beforeEach(() => {
    hlsMock.instances.length = 0;
    hlsMock.isSupported.mockReturnValue(true);
    mpegtsMock.createPlayer.mockClear();
    mpegtsMock.isSupported.mockReturnValue(true);
    mpegtsMock.players.length = 0;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("uses the native video src for direct MP4 playback without loading playback engines", async () => {
    render(<HlsVideo label="控制台播放" playbackType="mp4" src="/api/player/proxy/movie.mp4" />);

    await Promise.resolve();

    const video = document.querySelector("video");
    expect(video).toHaveAttribute("src", "/api/player/proxy/movie.mp4");
    expect(video).toHaveAttribute("data-playback-type", "mp4");
    expect(engineModuleMock.hlsLoads).not.toHaveBeenCalled();
    expect(engineModuleMock.mpegtsLoads).not.toHaveBeenCalled();
    expect(hlsMock.instances).toHaveLength(0);
    expect(mpegtsMock.createPlayer).not.toHaveBeenCalled();
  });

  it("keeps the HLS instance alive when only the error callback changes", async () => {
    const firstErrorHandler = vi.fn();
    const secondErrorHandler = vi.fn();
    const { rerender } = render(<HlsVideo label="控制台播放" src="/api/live/streams/movie/index.m3u8" onPlaybackError={firstErrorHandler} />);

    await vi.waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const instance = hlsMock.instances[0];
    expect(instance.loadSource).toHaveBeenCalledWith("/api/live/streams/movie/index.m3u8");

    rerender(<HlsVideo label="控制台播放" src="/api/live/streams/movie/index.m3u8" onPlaybackError={secondErrorHandler} />);

    expect(hlsMock.instances).toHaveLength(1);
    expect(instance.destroy).not.toHaveBeenCalled();
    expect(instance.loadSource).toHaveBeenCalledTimes(1);

    const errorHandler = instance.on.mock.calls.find(([event]) => event === "hlsError")?.[1] as
      ((event: string, data: { details: string; fatal: boolean; type: string }) => void) | undefined;
    errorHandler?.("hlsError", { details: "buffer stalled", fatal: true, type: "mediaError" });

    expect(firstErrorHandler).not.toHaveBeenCalled();
    expect(secondErrorHandler).toHaveBeenCalledWith("buffer stalled");
  });

  it("prefers hls.js for HLS streams even when the browser reports native m3u8 support", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((type) => (String(type).includes("mpegurl") ? "probably" : ""));

    render(<HlsVideo label="直播预览 CCTV1综合" playbackType="transcoded" src="/api/live/streams/cctv1/index.m3u8" />);

    await vi.waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const video = document.querySelector("video");
    expect(video).not.toHaveAttribute("src");
    expect(hlsMock.instances[0].loadSource).toHaveBeenCalledWith("/api/live/streams/cctv1/index.m3u8");
    expect(mpegtsMock.createPlayer).not.toHaveBeenCalled();
  });

  it("destroys the previous HLS instance before loading a replacement source", async () => {
    const { rerender } = render(<HlsVideo label="控制台播放" src="/api/live/streams/first/index.m3u8" />);
    await vi.waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const firstInstance = hlsMock.instances[0];

    rerender(<HlsVideo label="控制台播放" src="/api/live/streams/second/index.m3u8" />);

    await vi.waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    expect(firstInstance.destroy).toHaveBeenCalledTimes(1);
    expect(hlsMock.instances[1].loadSource).toHaveBeenCalledWith("/api/live/streams/second/index.m3u8");
  });

  it("ignores play promises interrupted by a newer media load", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Chrome/149.0");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new DOMException("The play() request was interrupted by a new load request.", "AbortError"));
    const onPlaybackError = vi.fn();

    render(<HlsVideo label="直播播放 CCTV1综合" onPlaybackError={onPlaybackError} playbackType="mp4" src="/api/live/streams/cctv1/index.m3u8" />);

    await Promise.resolve();

    expect(onPlaybackError).not.toHaveBeenCalled();
  });

  it("reports native video element playback errors", () => {
    const onPlaybackError = vi.fn();
    render(<HlsVideo label="控制台播放" playbackType="mp4" src="/api/player/proxy/movie.mp4" onPlaybackError={onPlaybackError} />);

    const video = document.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 4, message: "PipelineStatus::DEMUXER_ERROR_COULD_NOT_PARSE" }
    });
    fireEvent.error(video);

    expect(onPlaybackError).toHaveBeenCalledWith("PipelineStatus::DEMUXER_ERROR_COULD_NOT_PARSE");
  });

  it("uses mpegts.js for proxied FLV playback", async () => {
    render(<HlsVideo label="控制台播放" playbackType="flv" src="/api/player/proxy/live.flv" />);

    await vi.waitFor(() => {
      expect(mpegtsMock.createPlayer).toHaveBeenCalledWith(
        { isLive: true, type: "flv", url: "/api/player/proxy/live.flv" },
        expect.objectContaining({ enableWorker: true, liveBufferLatencyChasing: true })
      );
    });
    expect(document.querySelector("video")).not.toHaveAttribute("src");
    expect(hlsMock.instances).toHaveLength(0);
  });

  it("cleans up the FLV player when switching to direct MP4 playback", async () => {
    const { rerender } = render(<HlsVideo label="控制台播放" playbackType="flv" src="/api/player/proxy/live.flv" />);
    await vi.waitFor(() => expect(mpegtsMock.players).toHaveLength(1));
    const player = mpegtsMock.players[0];

    rerender(<HlsVideo label="控制台播放" playbackType="mp4" src="/api/player/proxy/movie.mp4" />);

    expect(player.unload).toHaveBeenCalledTimes(1);
    expect(player.destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector("video")).toHaveAttribute("src", "/api/player/proxy/movie.mp4");
  });

  it("reports browser video progress from media events", () => {
    const onProgressChange = vi.fn();
    render(<HlsVideo label="控制台播放" playbackType="mp4" src="/api/player/proxy/movie.mp4" onProgressChange={onProgressChange} />);

    const video = document.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    video.currentTime = 113;
    video.dispatchEvent(new Event("timeupdate", { bubbles: true }));

    expect(onProgressChange).toHaveBeenCalledWith({ durationSeconds: 3600, positionSeconds: 113 });
  });

  it("seeks to the requested start position after metadata loads", () => {
    render(<HlsVideo label="控制台播放" playbackType="mp4" src="/api/player/proxy/movie.mp4" startPositionSeconds={120} />);

    const video = document.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 3600 });
    fireEvent.loadedMetadata(video);

    expect(video.currentTime).toBe(120);
  });
});
