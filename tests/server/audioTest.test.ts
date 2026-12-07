import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AUDIO_TEST_DESCRIPTION, buildAudioTestFfplayArgs, ffplayBinaryFor, playAudioTest, toAlsaDeviceName } from "../../src/server/audioTest";

describe("audio test playback", () => {
  it("plays the packaged piano excerpt through the selected ALSA device via ffplay", async () => {
    const run = vi.fn(async () => ({ stderr: "", stdout: "" }));

    await playAudioTest({
      audioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
      audioDriver: "alsa",
      audioFile: "/app/assets/audio/audio-device-test.mp3",
      ffmpegBinary: "ffmpeg-test",
      run
    });

    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(
      "ffplay-test",
      expect.arrayContaining(["-nodisp", "-autoexit", "-audio_device", "hdmi:CARD=PCH,DEV=0", "-i", "/app/assets/audio/audio-device-test.mp3"])
    );
  });

  it("ships the piano excerpt used by the runtime image", () => {
    expect(AUDIO_TEST_DESCRIPTION).toBe("约 16 秒钢琴测试音");
    expect(existsSync(resolve("assets/audio/audio-device-test.mp3"))).toBe(true);
  });

  it("keeps automatic device selection without forcing an ALSA device", () => {
    const args = buildAudioTestFfplayArgs({
      audioDevice: "auto",
      audioDriver: "auto",
      audioFile: "/tmp/test.mp3"
    });

    expect(args).not.toContain("-audio_device");
    expect(args).not.toContain("-audio_driver");
    expect(args).toContain("-nodisp");
  });

  it("maps legacy mpv device ids to ALSA names", () => {
    expect(toAlsaDeviceName("alsa/hdmi:CARD=PCH,DEV=0")).toBe("hdmi:CARD=PCH,DEV=0");
    expect(toAlsaDeviceName("auto")).toBe("default");
    expect(ffplayBinaryFor("ffmpeg")).toBe("ffplay");
    expect(ffplayBinaryFor("/usr/local/bin/ffmpeg")).toBe("/usr/local/bin/ffplay");
  });

  it("reports a missing ffplay binary as an actionable error", async () => {
    const error = Object.assign(new Error("spawn ffplay ENOENT"), { code: "ENOENT" });
    const run = vi.fn(async () => {
      throw error;
    });

    await expect(
      playAudioTest({
        audioDevice: "auto",
        audioDriver: "alsa",
        audioFile: "/tmp/test.mp3",
        ffmpegBinary: "ffmpeg-test",
        run
      })
    ).rejects.toThrow("ffplay 未安装，无法播放测试音");
  });
});
