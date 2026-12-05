import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS, readRuntimeDisplaySettings, writeRuntimeDisplaySettings } from "../../src/server/runtimeDisplaySettings";

describe("runtime display settings", () => {
  it("writes safe runtime settings that the container entrypoint can read on next restart", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "baotvbox-runtime-"));
    try {
      const settings = {
        mpvAudioDevice: "alsa/hw:CARD=0,DEV=3",
        mpvAudioDriver: "alsa"
      };

      await expect(writeRuntimeDisplaySettings(dataDir, settings)).resolves.toEqual(settings);
      await expect(readRuntimeDisplaySettings(dataDir, DEFAULT_RUNTIME_DISPLAY_SETTINGS)).resolves.toEqual(settings);

      const fileText = await readFile(join(dataDir, "runtime-settings.env"), "utf8");
      expect(fileText).toContain("BAOTVBOX_MPV_AUDIO_DEVICE=alsa/hw:CARD=0,DEV=3");
      expect(fileText).toContain("BAOTVBOX_MPV_AUDIO_DRIVER=alsa");
    } finally {
      await rm(dataDir, { force: true, recursive: true });
    }
  });

  it("falls back to defaults when a setting is unsafe", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "baotvbox-runtime-"));
    try {
      await expect(
        writeRuntimeDisplaySettings(dataDir, {
          mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0 --script=/tmp/x.lua",
          mpvAudioDriver: "bad"
        })
      ).resolves.toMatchObject({
        mpvAudioDevice: DEFAULT_RUNTIME_DISPLAY_SETTINGS.mpvAudioDevice,
        mpvAudioDriver: DEFAULT_RUNTIME_DISPLAY_SETTINGS.mpvAudioDriver
      });
    } finally {
      await rm(dataDir, { force: true, recursive: true });
    }
  });
});