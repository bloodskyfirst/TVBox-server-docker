import { EventEmitter } from "node:events";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { buildMpvArgs, MpvPlayer, requestMpvIpc, type MpvIpcRequest, type MpvSpawn } from "../../src/server/player/mpv";

class MockChildProcess extends EventEmitter {
  exitCode: number | null = null;
  killed = false;
  stderr = new EventEmitter();
  stdout = new EventEmitter();

  constructor(private readonly autoExitOnKill = true) {
    super();
  }

  kill = vi.fn((signal?: NodeJS.Signals) => {
    this.killed = true;
    if (this.autoExitOnKill) {
      queueMicrotask(() => {
        if (this.exitCode === null) {
          this.exitCode = 0;
          this.emit("exit", 0, signal ?? null);
        }
      });
    }
    return true;
  });
}

function createSpawnMock(options: { autoExitOnKill?: boolean; autoSpawn?: boolean } = {}) {
  const children: MockChildProcess[] = [];
  const spawn = vi.fn((_command: string, _args: string[], _spawnOptions: { stdio: "pipe" }) => {
    const child = new MockChildProcess(options.autoExitOnKill ?? true);
    children.push(child);
    if (options.autoSpawn !== false) {
      queueMicrotask(() => child.emit("spawn"));
    }
    return child as unknown as ReturnType<MpvSpawn>;
  });

  return {
    children,
    spawn: spawn as unknown as MpvSpawn
  };
}

function testSocketPath(name: string): string {
  return join(tmpdir(), `baotvbox-${process.pid}-${Date.now()}-${name}.sock`);
}

function createIpcTestServer(onConnection: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    onConnection(socket);
  });

  return {
    close: async (socketPath: string) => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await closeServer(server, socketPath);
    },
    server
  };
}

async function closeServer(server: ReturnType<typeof createServer>, socketPath: string): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await rm(socketPath, { force: true });
}

describe("mpv adapter", () => {
  it("builds safe fullscreen ipc args", () => {
    expect(
      buildMpvArgs({
        ipcSocket: "/tmp/baotvbox.sock",
        extraArgs: ["--hwdec=auto"],
        url: "https://media.example/video.m3u8"
      })
    ).toEqual([
      "--fs",
      "--idle=no",
      "--force-window=yes",
      "--quiet",
      "--osc=no",
      "--osd-level=0",
      "--term-osd=no",
      "--term-status-msg=",
      "--background=#000000",
      "--force-media-title=BaoTvBox",
      "--input-ipc-server=/tmp/baotvbox.sock",
      "--hwdec=auto",
      "https://media.example/video.m3u8"
    ]);
  });

  it("passes an explicit live flag to the BaoTvBox Lua overlay", () => {
    expect(
      buildMpvArgs({
        ipcSocket: "/tmp/baotvbox.sock",
        extraArgs: [],
        isLive: true,
        url: "https://media.example/live.m3u8"
      })
    ).toContain("--script-opts=baotvbox-live=yes");
  });

  it("treats a clean mpv quit as stopped playback without surfacing stdout as an error", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    children[0].stdout.emit("data", Buffer.from("AO: [alsa] 48000Hz stereo 2ch float\nExiting... (Quit)\n"));
    children[0].exitCode = 0;
    children[0].emit("exit", 0, null);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "user-stop",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("reports natural end of file separately from a user quit", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    children[0].exitCode = 21;
    children[0].emit("exit", 21, null);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "eof",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("recognizes the dedicated remote-control quit exit code without terminal output", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    children[0].exitCode = 20;
    children[0].emit("exit", 20, null);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "user-stop",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("passes HTTP headers to mpv for protected streams", () => {
    expect(
      buildMpvArgs({
        ipcSocket: "/tmp/baotvbox.sock",
        extraArgs: [],
        url: "https://media.example/video.m3u8",
        headers: {
          Referer: "https://site.example/",
          "User-Agent": "BaoTvBox Test"
        }
      })
    ).toEqual([
      "--fs",
      "--idle=no",
      "--force-window=yes",
      "--quiet",
      "--osc=no",
      "--osd-level=0",
      "--term-osd=no",
      "--term-status-msg=",
      "--background=#000000",
      "--force-media-title=BaoTvBox",
      "--input-ipc-server=/tmp/baotvbox.sock",
      "--referrer=https://site.example/",
      "--user-agent=BaoTvBox Test",
      "https://media.example/video.m3u8"
    ]);
  });

  it("passes initial volume to mpv startup args", () => {
    expect(
      buildMpvArgs({
        ipcSocket: "/tmp/baotvbox.sock",
        extraArgs: [],
        url: "https://media.example/video.m3u8",
        volumePercent: 88
      })
    ).toEqual([
      "--fs",
      "--idle=no",
      "--force-window=yes",
      "--quiet",
      "--osc=no",
      "--osd-level=0",
      "--term-osd=no",
      "--term-status-msg=",
      "--background=#000000",
      "--force-media-title=BaoTvBox",
      "--input-ipc-server=/tmp/baotvbox.sock",
      "--volume=88",
      "https://media.example/video.m3u8"
    ]);
  });

  it("preserves browser user agents that contain commas", () => {
    const args = buildMpvArgs({
      ipcSocket: "/tmp/baotvbox.sock",
      extraArgs: [],
      url: "https://media.example/video.m3u8",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      }
    });

    expect(args).toContain("--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
  });

  it("filters unsupported or unsafe HTTP headers before passing them to mpv", () => {
    expect(
      buildMpvArgs({
        ipcSocket: "/tmp/baotvbox.sock",
        extraArgs: [],
        url: "https://media.example/video.m3u8",
        headers: {
          Referer: "https://site.example/",
          "X-Internal": "should-not-pass",
          "User-Agent": "bad\nvalue",
          Cookie: "a=b,c=d"
        }
      })
    ).toContain("--referrer=https://site.example/");
  });

  it("reports stopped after child process exits naturally", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    children[0].exitCode = 0;
    children[0].emit("exit", 0, null);

    expect(player.isRunning()).toBe(false);
  });

  it("kills current process and reports stopped", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    await player.stop();

    expect(children[0].kill).toHaveBeenCalledWith("SIGTERM");
    expect(player.isRunning()).toBe(false);
  });

  it("escalates to SIGKILL when mpv does not exit after SIGTERM", async () => {
    const { children, spawn } = createSpawnMock({ autoExitOnKill: false });
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, requestMpvIpc, {
      killTimeoutMs: 5,
      startupGraceMs: 0,
      stopTimeoutMs: 5
    });

    await player.play("https://media.example/video.m3u8");
    await player.stop();

    expect(children[0].kill).toHaveBeenNthCalledWith(1, "SIGTERM");
    expect(children[0].kill).toHaveBeenNthCalledWith(2, "SIGKILL");
    expect(player.isRunning()).toBe(false);
    await expect(player.getStatus()).resolves.toMatchObject({ endReason: "user-stop", running: false });
  });

  it("stops previous process before playing again", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/first.m3u8");
    await player.play("https://media.example/second.m3u8");

    expect(children[0].kill).toHaveBeenCalledWith("SIGTERM");
    expect(children).toHaveLength(2);
    expect(player.isRunning()).toBe(true);
  });

  it("keeps new process when old process exits later", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/first.m3u8");
    const oldProcess = children[0];
    await player.play("https://media.example/second.m3u8");

    oldProcess.exitCode = 0;
    oldProcess.emit("exit", 0, null);

    expect(player.isRunning()).toBe(true);
  });

  it("rejects playback when the child process emits an asynchronous spawn error", async () => {
    const { children, spawn } = createSpawnMock({ autoSpawn: false });
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    const playRequest = player.play("https://media.example/video.m3u8");
    children[0].emit("error", new Error("spawn failed"));

    await expect(playRequest).rejects.toThrow("spawn failed");
    expect(player.isRunning()).toBe(false);
  });

  it("reports the last mpv stderr when playback exits before status is read", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/forbidden.m3u8");
    children[0].stderr.emit("data", Buffer.from("[ffmpeg] https: HTTP error 403 Forbidden\n"));
    children[0].exitCode = 2;
    children[0].emit("exit", 2, null);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "error",
      error: "mpv exited with code 2: [ffmpeg] https: HTTP error 403 Forbidden",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("reports the last mpv stdout when fatal startup errors are not written to stderr", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/video.m3u8");
    children[0].stdout.emit("data", Buffer.from("Error parsing option background\n"));
    children[0].exitCode = 1;
    children[0].emit("exit", 1, null);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "error",
      error: "mpv exited with code 1: Error parsing option background",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("redacts URL query secrets from mpv stderr before exposing status errors", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/protected.m3u8");
    children[0].stderr.emit("data", Buffer.from("[ffmpeg] https: failed https://cdn.example/video.m3u8?token=secret-token&sign=secret-sign&expires=999\n"));
    children[0].exitCode = 2;
    children[0].emit("exit", 2, null);

    const status = await player.getStatus();
    expect(status.error).toContain("https://cdn.example/video.m3u8?[redacted]");
    expect(status.error).not.toContain("secret-token");
    expect(status.error).not.toContain("secret-sign");
  });

  it("does not expose mpv terminal progress lines as playback errors", async () => {
    const { children, spawn } = createSpawnMock();
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn);

    await player.play("https://media.example/live.m3u8");
    children[0].stderr.emit("data", Buffer.from("AV: 00:00:03 / 00:00:03 (91%) A-V: 0.000 Cache: 0.0s\r"));
    children[0].emit("exit", 0);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      endReason: "unknown",
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
  });

  it("returns a stopped status without touching ipc when mpv is not running", async () => {
    const { spawn } = createSpawnMock();
    const ipcRequest = vi.fn() as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    });
    expect(ipcRequest).not.toHaveBeenCalled();
  });

  it("reads playback status from mpv ipc properties", async () => {
    const { spawn } = createSpawnMock();
    const ipcRequest = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(83.4)
      .mockResolvedValueOnce(600.1)
      .mockResolvedValueOnce("https://media.example/video.m3u8") as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await player.play("https://media.example/video.m3u8");

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 600.1,
      paused: false,
      positionSeconds: 83.4,
      running: true,
      url: "https://media.example/video.m3u8"
    });
    expect(ipcRequest).toHaveBeenNthCalledWith(1, "/tmp/baotvbox.sock", ["get_property", "pause"]);
    expect(ipcRequest).toHaveBeenNthCalledWith(2, "/tmp/baotvbox.sock", ["get_property", "time-pos"]);
    expect(ipcRequest).toHaveBeenNthCalledWith(3, "/tmp/baotvbox.sock", ["get_property", "duration"]);
    expect(ipcRequest).toHaveBeenNthCalledWith(4, "/tmp/baotvbox.sock", ["get_property", "path"]);
  });

  it("keeps status available when mpv has not exposed playback properties yet", async () => {
    const { spawn } = createSpawnMock();
    const playerUrl = "https://media.example/loading.m3u8";
    const ipcRequest = vi.fn(async (_socketPath: string, command: Array<string | number | boolean>) => {
      if (command[1] === "pause") {
        return false;
      }
      throw new Error("property unavailable");
    }) as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await player.play(playerUrl);

    await expect(player.getStatus()).resolves.toEqual({
      durationSeconds: 0,
      paused: false,
      positionSeconds: 0,
      running: true,
      url: playerUrl
    });
  });

  it("reports redacted ipc read failures when every mpv status property is unavailable", async () => {
    const { spawn } = createSpawnMock();
    const ipcRequest = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED https://media.example/video.m3u8?token=secret-token&sign=secret-sign");
    }) as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await player.play("https://media.example/video.m3u8");

    const status = await player.getStatus();
    expect(status).toMatchObject({
      durationSeconds: 0,
      error: "mpv ipc status unavailable: connect ECONNREFUSED https://media.example/video.m3u8?[redacted]",
      paused: false,
      positionSeconds: 0,
      running: true,
      url: "https://media.example/video.m3u8"
    });
    expect(status.error).not.toContain("secret-token");
    expect(status.error).not.toContain("secret-sign");
  });

  it("sends pause resume and seek commands through mpv ipc", async () => {
    const { spawn } = createSpawnMock();
    const ipcRequest = vi.fn(async () => undefined) as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await player.play("https://media.example/video.m3u8");
    await player.pause();
    await player.resume();
    await player.seek(30, "relative");
    await player.seek(90, "absolute");
    await player.setVolume(80);

    expect(ipcRequest).toHaveBeenNthCalledWith(1, "/tmp/baotvbox.sock", ["set_property", "pause", true]);
    expect(ipcRequest).toHaveBeenNthCalledWith(2, "/tmp/baotvbox.sock", ["set_property", "pause", false]);
    expect(ipcRequest).toHaveBeenNthCalledWith(3, "/tmp/baotvbox.sock", ["seek", 30, "relative"]);
    expect(ipcRequest).toHaveBeenNthCalledWith(4, "/tmp/baotvbox.sock", ["seek", 90, "absolute"]);
    expect(ipcRequest).toHaveBeenNthCalledWith(5, "/tmp/baotvbox.sock", ["set_property", "volume", 80]);
  });

  it("rejects ipc controls when mpv is not running", async () => {
    const { spawn } = createSpawnMock();
    const ipcRequest = vi.fn(async () => undefined) as unknown as MpvIpcRequest;
    const player = new MpvPlayer("mpv-test", "/tmp/baotvbox.sock", [], spawn, ipcRequest);

    await expect(player.pause()).rejects.toThrow("mpv is not running");
    await expect(player.seek(10, "relative")).rejects.toThrow("mpv is not running");
    expect(ipcRequest).not.toHaveBeenCalled();
  });

  it("rejects ipc requests when the socket does not exist", async () => {
    await expect(requestMpvIpc(testSocketPath("missing"), ["get_property", "pause"])).rejects.toThrow();
  });

  it("rejects ipc requests when mpv returns invalid json", async () => {
    const socketPath = testSocketPath("invalid");
    const ipcServer = createIpcTestServer((socket) => {
      socket.end("not-json\n");
    });
    await new Promise<void>((resolve) => ipcServer.server.listen(socketPath, resolve));

    await expect(requestMpvIpc(socketPath, ["get_property", "pause"])).rejects.toThrow("mpv ipc response is invalid");
    await ipcServer.close(socketPath);
  });

  it("rejects ipc requests when mpv does not respond before timeout", async () => {
    const socketPath = testSocketPath("timeout");
    const ipcServer = createIpcTestServer((socket) => {
      socket.resume();
    });
    await new Promise<void>((resolve) => ipcServer.server.listen(socketPath, resolve));

    vi.useFakeTimers();
    try {
      const connected = new Promise<void>((resolve) => {
        ipcServer.server.once("connection", () => resolve());
      });
      const request = requestMpvIpc(socketPath, ["get_property", "pause"]);
      const expectation = expect(request).rejects.toThrow("mpv ipc request timed out");
      await connected;
      await vi.advanceTimersByTimeAsync(1500);

      await expectation;
    } finally {
      vi.useRealTimers();
      await ipcServer.close(socketPath);
    }
  });
});
