import { describe, expect, it } from "vitest";
import { buildDiagnosticsReport } from "../../src/tv/diagnosticsReport";

describe("buildDiagnosticsReport", () => {
  it("formats system, device and audio details for clipboard diagnostics", () => {
    const text = buildDiagnosticsReport({
      appVersion: "0.2.53",
      appHealth: {
        ok: true
      },
      devicePassthrough: {
        ok: true,
        profile: "web-only",
        items: [
          {
            id: "snd",
            label: "音频直通",
            path: "/dev/snd",
            available: false,
            readable: false,
            reason: "未找到 /dev/snd",
            suggestion: "映射 /dev/snd"
          }
        ]
      },
      generatedAt: "2026-07-06T10:00:00.000Z",
      locationHref: "http://127.0.0.1:5178/",
      systemDisplay: {
        audioDeviceProbeError: "",
        audioDevices: [
          { description: "自动选择", id: "auto", kind: "auto" },
          { description: "HDA Intel PCH, TCL TV HDMI", id: "alsa/hdmi:CARD=PCH,DEV=0", kind: "hdmi" }
        ],
        audioDriverOptions: ["auto", "alsa"],
        runtimeFile: "/data/runtime-settings.env",
        settings: {
          mpvAudioDevice: "alsa/hdmi:CARD=PCH,DEV=0",
          mpvAudioDriver: "alsa"
        }
      },
      systemInfo: {
        architecture: "linux/amd64",
        cpuCores: 2,
        cpuModel: "Intel Celeron",
        dataDir: "/data",
        hostname: "fnos",
        nodeArch: "x64",
        nodePlatform: "linux",
        nodeVersion: "v22.0.0",
        runtimeLabel: "飞牛 FPK",
        runtimeMode: "fnos-fpk",
        totalMemoryBytes: 8589934592,
        uptimeSeconds: 123
      },
      userAgent: "Chromium"
    });

    expect(text).toContain("BaoTvBox 诊断信息");
    expect(text).toContain("应用版本: 0.2.53");
    expect(text).toContain("服务状态: 正常");
    expect(text).toContain("设备架构: linux/amd64");
    expect(text).toContain("数据目录: /data");
    expect(text).toContain("运行环境: 飞牛 FPK (fnos-fpk)");
    expect(text).toContain("CPU: Intel Celeron / 2 核");
    expect(text).toContain("总内存: 8.0 GB");
    expect(text).toContain("音频直通 /dev/snd available=false readable=false");
    expect(text).toContain("硬件模式: web-only");
    expect(text).toContain("runtimeFile: /data/runtime-settings.env");
    expect(text).toContain("mpvAudioDevice: alsa/hdmi:CARD=PCH,DEV=0");
    expect(text).toContain("mpvAudioDriver: alsa");
    expect(text).toContain("audioDevice: alsa/hdmi:CARD=PCH,DEV=0 kind=hdmi description=HDA Intel PCH, TCL TV HDMI");
  });
});