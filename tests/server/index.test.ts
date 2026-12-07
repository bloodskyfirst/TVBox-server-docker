import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BaoTvBoxConfig } from "../../src/server/config";
import { createApp, initializeHardwareDefaults, installGracefulShutdown } from "../../src/server/index";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS } from "../../src/shared/system";

const config: BaoTvBoxConfig = {
  androidSpider: {
    serviceUrl: "",
    timeoutMs: 30_000,
    token: ""
  },
  drpy: {
    serviceUrl: "",
    socketPath: "",
    timeoutMs: 15_000,
    token: ""
  },
  port: 0,
  dataDir: "/tmp/baotvbox-index-test",
  omnibox: {
    baseUrl: "http://omnibox.local",
    subscriptionId: "dummy-subscription",
    subscriptionUrl: "",
    subscriptionUrls: [],
    token: "dummy-token"
  },
  player: {
    ffmpegBinary: "ffmpeg-test",
    ipcSocket: "/tmp/baotvbox-index-test.sock",
    audioDevice: "auto",
    audioDriver: "alsa"
  }
};

let publicDir = "";

afterEach(async () => {
  if (publicDir) {
    await rm(publicDir, { recursive: true, force: true });
    publicDir = "";
  }
});

async function createPublicDir(): Promise<string> {
  publicDir = await mkdtemp(join(tmpdir(), "baotvbox-public-"));
  await writeFile(join(publicDir, "index.html"), "<html><body>BaoTvBox</body></html>");
  return publicDir;
}

describe("server app", () => {
  it("applies and logs detected hardware defaults before loading the effective server config", async () => {
    const env: NodeJS.ProcessEnv = {
      BAOTVBOX_DATA_DIR: "/data",
      BAOTVBOX_MPV_AUDIO_DEVICE: "auto"
    };
    const settings = {
      mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
      mpvAudioDriver: "alsa"
    };
    const detectHardwareDefaults = vi.fn(async () => ({
      audio: {
        candidates: ["alsa/hdmi:CARD=PCH,DEV=0"],
        reason: "唯一活动 HDMI/DP 音频端点",
        selected: "alsa/hdmi:CARD=PCH,DEV=0"
      },
      audioChanged: true,
      changed: true,
      settings
    }));
    const logger = {
      error: vi.fn(),
      info: vi.fn()
    };

    await expect(initializeHardwareDefaults(env, { detectHardwareDefaults, logger })).resolves.toMatchObject({ changed: true, settings });
    expect(detectHardwareDefaults).toHaveBeenCalledWith(
      expect.objectContaining({
        dataDir: "/data",
        fallbackSettings: DEFAULT_RUNTIME_DISPLAY_SETTINGS
      })
    );
    expect(env.BAOTVBOX_MPV_AUDIO_DEVICE).toBe("alsa/hdmi:CARD=PCH,DEV=0");
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("audioCandidates=alsa/hdmi:CARD=PCH,DEV=0"));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("keeps server startup available when first-start hardware detection fails", async () => {
    const env: NodeJS.ProcessEnv = {
      BAOTVBOX_DATA_DIR: "/read-only-data",
      BAOTVBOX_MPV_AUDIO_DEVICE: "auto"
    };
    const logger = {
      error: vi.fn(),
      info: vi.fn()
    };

    await expect(
      initializeHardwareDefaults(env, {
        detectHardwareDefaults: vi.fn(async () => {
          throw new Error("EACCES runtime-settings.env");
        }),
        logger
      })
    ).resolves.toBeUndefined();
    expect(env.BAOTVBOX_MPV_AUDIO_DEVICE).toBe("auto");
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("EACCES runtime-settings.env"));
  });

  it("keeps unknown API routes as JSON 404 when static fallback is enabled", async () => {
    const app = await createApp(config, { logger: false, publicDir: await createPublicDir() });

    const response = await app.inject({ method: "GET", url: "/api/unknown" });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(response.body)).toEqual({ error: "api route not found" });
    await app.close();
  });

  it.each(["/public/../api/unknown", "/public/%2E%2E/api/unknown", "//api/unknown"])("does not let non-canonical path %s bypass API routing", async (url) => {
    const app = await createApp(config, { logger: false, publicDir: await createPublicDir() });

    const response = await app.inject({ method: "GET", url });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(response.body)).toEqual({ error: "api route not found" });
    await app.close();
  });

  it("closes Fastify exactly once when the process receives termination signals", async () => {
    const signalSource = new EventEmitter() as EventEmitter & { exitCode?: number };
    const app = {
      close: vi.fn(async () => undefined),
      log: {
        error: vi.fn(),
        info: vi.fn()
      }
    };
    const removeHandlers = installGracefulShutdown(app, signalSource);

    signalSource.emit("SIGTERM");
    signalSource.emit("SIGINT");

    await vi.waitFor(() => expect(app.close).toHaveBeenCalledOnce());
    expect(signalSource.exitCode).toBe(0);
    removeHandlers();
  });

  it("sets a failing exit code when graceful Fastify shutdown rejects", async () => {
    const signalSource = new EventEmitter() as EventEmitter & { exitCode?: number };
    const app = {
      close: vi.fn(async () => {
        throw new Error("close failed");
      }),
      log: {
        error: vi.fn(),
        info: vi.fn()
      }
    };
    const removeHandlers = installGracefulShutdown(app, signalSource);

    signalSource.emit("SIGTERM");

    await vi.waitFor(() => expect(signalSource.exitCode).toBe(1));
    expect(app.log.error).toHaveBeenCalled();
    removeHandlers();
  });
});
