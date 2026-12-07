import { describe, expect, it, vi } from "vitest";
import {
  applyHardwareDefaultsToEnvironment,
  detectAndPersistHardwareDefaults,
  probeActiveAlsaEldEndpoints,
  probeActiveHdmiPcmEndpoints,
  selectAutomaticAudioDevice,
  type AlsaEldProbeAdapter,
  type HdmiPcmProbeAdapter
} from "../../src/server/hardwareDefaultDetection";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS } from "../../src/shared/system";

describe("hardware default detection", () => {
  it("matches the only active ALSA ELD endpoint to the canonical HDMI audio device", async () => {
    const files: Record<string, string> = {
      "/proc/asound/card1/id": "NVidia\n",
      "/proc/asound/card1/eld#0.0": "monitor_present 1\neld_valid 1\nmonitor_name Living Room TV\n",
      "/proc/asound/card1/eld#0.1": "monitor_present 0\neld_valid 0\nmonitor_name AVR\n"
    };
    const adapter: AlsaEldProbeAdapter = {
      readdir: vi.fn(async (path) => {
        if (path === "/proc/asound") {
          return ["card1", "cards", "devices"];
        }
        if (path === "/proc/asound/card1") {
          return ["id", "eld#0.0", "eld#0.1", "pcm3p"];
        }
        return [];
      }),
      readFile: vi.fn(async (path) => {
        if (!(path in files)) {
          throw new Error(`missing fixture ${path}`);
        }
        return files[path];
      })
    };

    const activeElds = await probeActiveAlsaEldEndpoints(adapter);
    expect(activeElds).toEqual([
      {
        cardId: "NVidia",
        eldIndex: "0.0",
        monitorName: "Living Room TV",
        path: "/proc/asound/card1/eld#0.0"
      }
    ]);

    expect(
      selectAutomaticAudioDevice({
        activeElds,
        activePcms: [
          {
            cardId: "NVidia",
            inputName: "HDA NVidia HDMI/DP,pcm=3",
            inputPath: "/dev/input/event12",
            pcmDevice: 3
          }
        ],
        devices: [
          { description: "自动选择", id: "auto", kind: "auto" },
          { description: "USB speakers", id: "alsa/hw:CARD=Audio,DEV=0", kind: "analog" },
          { description: "HDMI hardware endpoint", id: "alsa/plughw:CARD=NVidia,DEV=3", kind: "hdmi" },
          { description: "Living Room TV", id: "alsa/hdmi:CARD=NVidia,DEV=0", kind: "hdmi" }
        ]
      })
    ).toMatchObject({
      candidates: ["alsa/plughw:CARD=NVidia,DEV=3"],
      reason: "唯一活动 HDMI/DP 音频端点",
      selected: "alsa/plughw:CARD=NVidia,DEV=3"
    });
  });

  it("falls back to the read-only host ALSA proc mount when Docker masks /proc/asound", async () => {
    const files: Record<string, string> = {
      "/host/proc/asound/card0/id": "PCH\n",
      "/host/proc/asound/card0/eld#0.0": "monitor_present 1\neld_valid 1\nmonitor_name Mi TV\n"
    };
    const adapter: AlsaEldProbeAdapter = {
      readdir: vi.fn(async (path) => {
        if (path === "/proc/asound") {
          throw Object.assign(new Error("masked by container runtime"), { code: "ENOENT" });
        }
        if (path === "/host/proc/asound") {
          return ["card0", "cards", "devices"];
        }
        if (path === "/host/proc/asound/card0") {
          return ["id", "eld#0.0", "pcm3p"];
        }
        return [];
      }),
      readFile: vi.fn(async (path) => {
        if (!(path in files)) {
          throw new Error(`missing fixture ${path}`);
        }
        return files[path];
      })
    };

    await expect(probeActiveAlsaEldEndpoints(adapter)).resolves.toEqual([
      {
        cardId: "PCH",
        eldIndex: "0.0",
        monitorName: "Mi TV",
        path: "/host/proc/asound/card0/eld#0.0"
      }
    ]);
  });

  it("selects an active direct HDMI PCM even when the audio list only reports the TV model name", () => {
    const decision = selectAutomaticAudioDevice({
      activeElds: [{ cardId: "PCH", eldIndex: "0.0", monitorName: "Mi TV", path: "/host/proc/asound/card0/eld#0.0" }],
      activePcms: [{ cardId: "PCH", inputName: "HDA Intel PCH HDMI/DP,pcm=3", inputPath: "/dev/input/event8", pcmDevice: 3 }],
      devices: [
        { description: "自动选择", id: "auto", kind: "auto" },
        {
          description: "HDA Intel PCH, Mi TV/Hardware device with all software conversions",
          id: "alsa/plughw:CARD=PCH,DEV=3",
          kind: "other"
        }
      ]
    });

    expect(decision).toMatchObject({
      candidates: ["alsa/plughw:CARD=PCH,DEV=3"],
      reason: "唯一活动 HDMI/DP 音频端点",
      selected: "alsa/plughw:CARD=PCH,DEV=3"
    });
  });

  it("maps the active HDMI jack switch to its ALSA card and PCM device", async () => {
    const adapter: HdmiPcmProbeAdapter = {
      readFile: vi.fn(async (path) => {
        const files: Record<string, string> = {
          "/proc/asound/card2/id": "NVidia\n",
          "/sys/class/input/event12/device/name": "HDA NVidia HDMI/DP,pcm=3\n",
          "/sys/class/input/event13/device/name": "HDA NVidia HDMI/DP,pcm=7\n"
        };
        if (!(path in files)) {
          throw new Error(`missing fixture ${path}`);
        }
        return files[path];
      }),
      readdir: vi.fn(async (path) => (path === "/dev/input" ? ["event12", "event13", "mouse0"] : [])),
      realpath: vi.fn(async (path) =>
        path.includes("event12") ? "/sys/devices/pci0000:00/sound/card2/input17" : "/sys/devices/pci0000:00/sound/card2/input18"
      ),
      runEvtestQuery: vi.fn(async (path) => (path === "/dev/input/event12" ? 10 : 0))
    };

    await expect(probeActiveHdmiPcmEndpoints(adapter)).resolves.toEqual([
      {
        cardId: "NVidia",
        inputName: "HDA NVidia HDMI/DP,pcm=3",
        inputPath: "/dev/input/event12",
        pcmDevice: 3
      }
    ]);
    expect(adapter.runEvtestQuery).toHaveBeenCalledWith("/dev/input/event12");
    expect(adapter.runEvtestQuery).toHaveBeenCalledWith("/dev/input/event13");
  });

  it("uses the host ALSA proc mount to resolve the HDMI jack card ID", async () => {
    const adapter: HdmiPcmProbeAdapter = {
      readFile: vi.fn(async (path) => {
        const files: Record<string, string> = {
          "/host/proc/asound/card0/id": "PCH\n",
          "/sys/class/input/event8/device/name": "HDA Intel PCH HDMI/DP,pcm=3\n"
        };
        if (!(path in files)) {
          throw new Error(`missing fixture ${path}`);
        }
        return files[path];
      }),
      readdir: vi.fn(async (path) => {
        if (path === "/proc/asound") {
          throw Object.assign(new Error("masked by container runtime"), { code: "ENOENT" });
        }
        if (path === "/host/proc/asound") {
          return ["card0", "cards"];
        }
        return path === "/dev/input" ? ["event8"] : [];
      }),
      realpath: vi.fn(async () => "/sys/devices/pci0000:00/sound/card0/input8"),
      runEvtestQuery: vi.fn(async () => 10)
    };

    await expect(probeActiveHdmiPcmEndpoints(adapter)).resolves.toEqual([
      {
        cardId: "PCH",
        inputName: "HDA Intel PCH HDMI/DP,pcm=3",
        inputPath: "/dev/input/event8",
        pcmDevice: 3
      }
    ]);
  });

  it("keeps audio automatic when multiple active HDMI endpoints remain ambiguous", () => {
    const decision = selectAutomaticAudioDevice({
      activeElds: [
        { cardId: "NVidia", eldIndex: "0.0", monitorName: "TV", path: "/proc/asound/card1/eld#0.0" },
        { cardId: "NVidia", eldIndex: "0.1", monitorName: "AVR", path: "/proc/asound/card1/eld#0.1" }
      ],
      activePcms: [
        { cardId: "NVidia", inputName: "HDA NVidia HDMI/DP,pcm=3", inputPath: "/dev/input/event12", pcmDevice: 3 },
        { cardId: "NVidia", inputName: "HDA NVidia HDMI/DP,pcm=7", inputPath: "/dev/input/event13", pcmDevice: 7 }
      ],
      devices: [
        { description: "TV", id: "alsa/plughw:CARD=NVidia,DEV=3", kind: "hdmi" },
        { description: "AVR", id: "alsa/plughw:CARD=NVidia,DEV=7", kind: "hdmi" }
      ]
    });

    expect(decision.selected).toBe("");
    expect(decision.candidates).toEqual(["alsa/plughw:CARD=NVidia,DEV=3", "alsa/plughw:CARD=NVidia,DEV=7"]);
    expect(decision.reason).toContain("多个活动 HDMI/DP 音频端点");
  });

  it("persists the reliable automatic audio choice while preserving every unrelated setting", async () => {
    const current = {
      ...DEFAULT_RUNTIME_DISPLAY_SETTINGS,
      mpvAudioDevice: "auto"
    };
    const writeSettings = vi.fn(async (_dataDir, settings) => settings);

    const result = await detectAndPersistHardwareDefaults({
      activeEldProbe: vi.fn(async () => [{ cardId: "PCH", eldIndex: "0.0", monitorName: "TV", path: "/proc/asound/card0/eld#0.0" }]),
      activeHdmiPcmProbe: vi.fn(async () => [{ cardId: "PCH", inputName: "HDA Intel PCH HDMI/DP,pcm=3", inputPath: "/dev/input/event8", pcmDevice: 3 }]),
      audioDeviceProbe: vi.fn(async () => ({
        devices: [{ description: "TV", id: "alsa/plughw:CARD=PCH,DEV=3", kind: "hdmi" as const }],
        error: ""
      })),
      dataDir: "/data",
      fallbackSettings: current,
      readSettings: vi.fn(async () => current),
      writeSettings
    });

    expect(result.changed).toBe(true);
    expect(result.audioChanged).toBe(true);
    expect(result.settings).toEqual({
      ...current,
      mpvAudioDevice: "alsa/plughw:CARD=PCH,DEV=3"
    });
    expect(writeSettings).toHaveBeenCalledWith("/data", result.settings, current);
  });

  it("does not probe or overwrite an audio device selected by the user", async () => {
    const current = {
      ...DEFAULT_RUNTIME_DISPLAY_SETTINGS,
      mpvAudioDevice: "alsa/hw:CARD=USB,DEV=0"
    };
    const audioDeviceProbe = vi.fn();
    const writeSettings = vi.fn();

    const result = await detectAndPersistHardwareDefaults({
      activeEldProbe: vi.fn(),
      activeHdmiPcmProbe: vi.fn(),
      audioDeviceProbe,
      dataDir: "/data",
      fallbackSettings: current,
      readSettings: vi.fn(async () => current),
      writeSettings
    });

    expect(result).toMatchObject({ changed: false, settings: current });
    expect(audioDeviceProbe).not.toHaveBeenCalled();
    expect(writeSettings).not.toHaveBeenCalled();
  });

  it("migrates a saved PC-Speaker device back to automatic selection", async () => {
    const current = {
      ...DEFAULT_RUNTIME_DISPLAY_SETTINGS,
      mpvAudioDevice: "alsa/default:CARD=pcsp"
    };
    const writeSettings = vi.fn(async (_dataDir, settings) => settings);

    const result = await detectAndPersistHardwareDefaults({
      activeEldProbe: vi.fn(async () => []),
      activeHdmiPcmProbe: vi.fn(async () => []),
      audioDeviceProbe: vi.fn(async () => ({
        devices: [{ description: "自动选择", id: "auto", kind: "auto" as const }],
        error: ""
      })),
      dataDir: "/data",
      fallbackSettings: current,
      readSettings: vi.fn(async () => current),
      writeSettings
    });

    expect(result).toMatchObject({
      audioChanged: true,
      changed: true,
      settings: {
        mpvAudioDevice: "auto"
      }
    });
    expect(result.audio.reason).toContain("PC-Speaker");
    expect(writeSettings).toHaveBeenCalledWith(
      "/data",
      {
        ...current,
        mpvAudioDevice: "auto"
      },
      current
    );
  });

  it("applies first-start audio choices to the current server process as well as the next restart", () => {
    const env: NodeJS.ProcessEnv = {};

    applyHardwareDefaultsToEnvironment(env, { ...DEFAULT_RUNTIME_DISPLAY_SETTINGS, mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0" }, {
      audioChanged: true
    });

    expect(env.BAOTVBOX_MPV_AUDIO_DEVICE).toBe("alsa/hdmi:CARD=PCH,DEV=0");
  });

  it("leaves the environment untouched when nothing changed", () => {
    const env: NodeJS.ProcessEnv = {};

    applyHardwareDefaultsToEnvironment(env, { ...DEFAULT_RUNTIME_DISPLAY_SETTINGS, mpvAudioDevice: "auto" }, {
      audioChanged: false
    });

    expect(env.BAOTVBOX_MPV_AUDIO_DEVICE).toBeUndefined();
  });
});