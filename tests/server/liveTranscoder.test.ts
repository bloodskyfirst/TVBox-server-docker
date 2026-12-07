import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FfmpegBrowserStreamTranscoder, FfmpegLiveTranscoder } from "../../src/server/liveTranscoder";
import type { LiveChannel } from "../../src/shared/media";

class FakeProcess extends EventEmitter {
  stderr = new EventEmitter();
  killed = false;
  killSignals: Array<NodeJS.Signals | undefined> = [];

  constructor(private readonly exitsOnKill = true) {
    super();
  }

  kill(signal?: NodeJS.Signals): void {
    this.killSignals.push(signal);
    this.killed = true;
    if (this.exitsOnKill) {
      this.emit("exit", 0);
    }
  }
}

const channel: LiveChannel = {
  group: "央视",
  id: "m3u:央视:CCTV1综合:0",
  name: "CCTV1综合",
  sourceName: "咪咕",
  url: "http://live.example/cctv1.m3u8"
};

describe("FfmpegLiveTranscoder", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exposes a neutral browser stream transcoder wrapper for non-live callers", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-browser-stream-"));
    tempDirs.push(outputRoot);
    const spawn = vi.fn((_command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      setTimeout(() => writeFileSync(args[args.length - 1], "#EXTM3U\n"), 5);
      return fakeProcess;
    });
    const transcoder = new FfmpegBrowserStreamTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    const stream = await transcoder.start({
      ...channel,
      group: "影视",
      id: "movie:demo:episode-1",
      name: "测试影片"
    });

    expect(stream.channel.group).toBe("影视");
    expect(stream.playbackType).toBe("transcoded");
    expect(stream.playlistUrl).toMatch(/^\/api\/live\/streams\/[^/]+\/index\.m3u8$/);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it("starts ffmpeg with browser-compatible HLS output and waits for the playlist", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const processes: FakeProcess[] = [];
    const spawn = vi.fn((command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      processes.push(fakeProcess);
      setTimeout(() => {
        const segmentIndex = args.indexOf("-hls_segment_filename");
        const playlistPath = args[args.length - 1];
        expect(segmentIndex).toBeGreaterThan(0);
        writeFileSync(playlistPath, "#EXTM3U\n#EXT-X-VERSION:3\n");
      }, 10);
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    const stream = await transcoder.start(channel);

    expect(stream.channel).toEqual(channel);
    expect(stream.playlistUrl).toMatch(/^\/api\/live\/streams\/[^/]+\/index\.m3u8$/);
    expect(spawn).toHaveBeenCalledOnce();
    const [command, args] = spawn.mock.calls[0];
    expect(command).toBe("ffmpeg-test");
    expect(args).toEqual(
      expect.arrayContaining([
        "-i",
        "http://live.example/cctv1.m3u8",
        "-vn",
        "-c:a",
        "aac",
        "-f",
        "hls"
      ])
    );
    // 纯 API 网关：视频解码由客户端完成，服务端不再重编码视频。
    expect(args).not.toContain("libx264");
    expect(args).not.toContain("-c:v");
    expect(args.join(" ")).toContain("segment%03d.ts");
    expect(existsSync(join(outputRoot, stream.id, "index.m3u8"))).toBe(true);
  });

  it("starts ffmpeg with audio-only low CPU settings", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const spawn = vi.fn((_command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      setTimeout(() => writeFileSync(args[args.length - 1], "#EXTM3U\n"), 5);
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    await transcoder.start(channel);

    const args = spawn.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining(["-vn", "-threads", "1", "-c:a", "aac"]));
    // 视频编码链路已整体移除，不残留任何 x264 预设。
    expect(args).not.toContain("-preset");
    expect(args).not.toContain("libx264");
  });

  it("stops an idle stream when no playlist or segment is requested", async () => {
    vi.useFakeTimers();
    try {
      const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
      tempDirs.push(outputRoot);
      const process = new FakeProcess(false);
      const spawn = vi.fn((_command: string, args: string[]) => {
        writeFileSync(args[args.length - 1], "#EXTM3U\n");
        return process;
      });
      const transcoder = new FfmpegLiveTranscoder({
        ffmpegBinary: "ffmpeg-test",
        idleTimeoutMs: 1000,
        outputRoot,
        playlistPollIntervalMs: 5,
        playlistTimeoutMs: 500,
        spawn
      });

      const stream = await transcoder.start(channel);
      await vi.advanceTimersByTimeAsync(750);
      expect(process.killSignals).toEqual([]);

      transcoder.resolveFile(stream.id, "index.m3u8");
      await vi.advanceTimersByTimeAsync(750);
      expect(process.killSignals).toEqual([]);

      await vi.advanceTimersByTimeAsync(300);
      expect(process.killSignals).toEqual(["SIGTERM"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses RTSP input options without HTTP-only reconnect flags", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const spawn = vi.fn((_command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      setTimeout(() => writeFileSync(args[args.length - 1], "#EXTM3U\n"), 5);
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    await transcoder.start({ ...channel, url: "rtsp://camera.example/live/ch1" });

    const args = spawn.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining(["-rtsp_transport", "tcp", "-i", "rtsp://camera.example/live/ch1"]));
    expect(args).not.toContain("-reconnect");
    expect(args).not.toContain("-reconnect_streamed");
  });

  it("rejects unsupported input protocols before spawning ffmpeg", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const spawn = vi.fn(() => new FakeProcess());
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    await expect(transcoder.start({ ...channel, url: "javascript:alert(1)" })).rejects.toThrow(
      "unsupported live input protocol"
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it("redacts URL query secrets from ffmpeg startup errors", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const spawn = vi.fn(() => {
      const fakeProcess = new FakeProcess();
      setTimeout(() => {
        fakeProcess.stderr.emit(
          "data",
          "open failed https://cdn.example/live.m3u8?token=secret-token&sign=secret-sign&expires=999\n"
        );
        fakeProcess.emit("exit", 1);
      }, 5);
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    let caught: unknown;
    try {
      await transcoder.start({
        ...channel,
        url: "https://cdn.example/live.m3u8?token=secret-token&sign=secret-sign&expires=999"
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("https://cdn.example/live.m3u8?[redacted]");
    expect(message).not.toContain("secret-token");
    expect(message).not.toContain("secret-sign");
    expect(message).not.toContain("expires=999");
  });

  it("stops the previous stream before starting another channel", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const processes: FakeProcess[] = [];
    const spawn = vi.fn((_command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      processes.push(fakeProcess);
      setTimeout(() => writeFileSync(args[args.length - 1], "#EXTM3U\n"), 5);
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn
    });

    await transcoder.start(channel);
    await transcoder.start({ ...channel, id: "m3u:央视:CCTV3综艺:2", name: "CCTV3综艺" });

    expect(processes[0].killed).toBe(true);
    expect(processes[1].killed).toBe(false);
  });

  it("invalidates an earlier concurrent start before returning the latest stream", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const processes: FakeProcess[] = [];
    const spawn = vi.fn((_command: string, args: string[]) => {
      const fakeProcess = new FakeProcess();
      processes.push(fakeProcess);
      if (processes.length === 2) {
        setTimeout(() => writeFileSync(args[args.length - 1], "#EXTM3U\n"), 5);
      }
      return fakeProcess;
    });
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      idFactory: (input) => input.id,
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 500,
      spawn,
      stopKillTimeoutMs: 20
    });

    const firstStart = transcoder.start(channel);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    const latestChannel = { ...channel, id: "latest-channel", name: "最新频道" };
    const latestStart = transcoder.start(latestChannel);

    await expect(firstStart).rejects.toThrow("ffmpeg start superseded");
    await expect(latestStart).resolves.toMatchObject({ channel: latestChannel });
    expect(processes).toHaveLength(2);
    expect(processes[0].killSignals).toContain("SIGTERM");
    expect(processes[1].killSignals).toEqual([]);
    await transcoder.stop();
  });

  it("cleans the stream directory when ffmpeg spawn throws synchronously", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      idFactory: () => "spawn-error",
      outputRoot,
      spawn: () => {
        throw new Error("spawn failed");
      }
    });

    await expect(transcoder.start(channel)).rejects.toThrow("spawn failed");
    expect(existsSync(join(outputRoot, "spawn-error"))).toBe(false);
  });

  it("kills a failed startup and waits for its stream directory cleanup", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
    tempDirs.push(outputRoot);
    const process = new FakeProcess(false);
    const transcoder = new FfmpegLiveTranscoder({
      ffmpegBinary: "ffmpeg-test",
      idFactory: () => "startup-timeout",
      outputRoot,
      playlistPollIntervalMs: 5,
      playlistTimeoutMs: 20,
      spawn: () => process,
      stopKillTimeoutMs: 10
    });

    await expect(transcoder.start(channel)).rejects.toThrow("ffmpeg did not create live playlist in time");
    expect(process.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(existsSync(join(outputRoot, "startup-timeout"))).toBe(false);
  });

  it("escalates stopped ffmpeg to SIGKILL when SIGTERM does not exit", async () => {
    vi.useFakeTimers();
    try {
      const outputRoot = mkdtempSync(join(tmpdir(), "baotvbox-live-"));
      tempDirs.push(outputRoot);
      const stubbornProcess = new FakeProcess(false);
      const spawn = vi.fn((_command: string, args: string[]) => {
        writeFileSync(args[args.length - 1], "#EXTM3U\n");
        return stubbornProcess;
      });
      const transcoder = new FfmpegLiveTranscoder({
        ffmpegBinary: "ffmpeg-test",
        outputRoot,
        playlistPollIntervalMs: 5,
        playlistTimeoutMs: 500,
        spawn
      });

      await transcoder.start(channel);
      const stopPromise = transcoder.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(stubbornProcess.killSignals).toEqual(["SIGTERM"]);

      await vi.advanceTimersByTimeAsync(5000);
      await stopPromise;

      expect(stubbornProcess.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
