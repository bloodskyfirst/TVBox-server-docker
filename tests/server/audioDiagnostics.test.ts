import { describe, expect, it, vi } from "vitest";
import { parseAlsaPcmDevices, probeAudioDevices } from "../../src/server/audioDiagnostics";

describe("audio device diagnostics", () => {
  it("parses, classifies and deduplicates ALSA PCM devices", () => {
    const devices = parseAlsaPcmDevices(`
00-03: HDMI 0 : HDMI 0 : playback 1
00-07: HDMI 1 : HDMI 1 : playback 1
00-03: HDMI 0 : HDMI 0 : playback 1
01-00: pcsp : pcsp : playback 1
`);

    expect(devices).toEqual([
      {
        description: "自动选择",
        id: "auto",
        kind: "auto"
      },
      {
        description: "HDMI 0",
        id: "alsa/hw:CARD=0,DEV=3",
        kind: "hdmi"
      },
      {
        description: "HDMI 1",
        id: "alsa/hw:CARD=0,DEV=7",
        kind: "hdmi"
      }
    ]);
  });

  it("returns auto with a visible error when the kernel sound card table is unreadable", async () => {
    const run = vi.fn(async () => {
      throw new Error("spawn cat ENOENT");
    });

    await expect(probeAudioDevices({ run })).resolves.toEqual({
      devices: [
        {
          description: "自动选择",
          id: "auto",
          kind: "auto"
        }
      ],
      error: "未检测到 ALSA 声卡播放设备"
    });
    expect(run).toHaveBeenCalledWith("cat", ["/proc/asound/pcm"]);
  });

  it("reads devices from the kernel sound card table via the runner", async () => {
    const run = vi.fn(async () => ({
      stdout: "00-03: HDMI 0 : HDMI 0 : playback 1\n",
      stderr: ""
    }));

    await expect(probeAudioDevices({ run })).resolves.toEqual({
      devices: [
        { description: "自动选择", id: "auto", kind: "auto" },
        { description: "HDMI 0", id: "alsa/hw:CARD=0,DEV=3", kind: "hdmi" }
      ],
      error: ""
    });
  });
});