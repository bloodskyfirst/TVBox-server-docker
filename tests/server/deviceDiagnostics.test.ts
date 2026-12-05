import { describe, expect, it, vi } from "vitest";
import { checkDevicePassthrough } from "../../src/server/deviceDiagnostics";

describe("device diagnostics", () => {
  it("reports accessible passthrough device paths", async () => {
    const access = vi.fn(async () => undefined);

    await expect(
      checkDevicePassthrough({
        access,
        stat: vi.fn(async () => ({ isDirectory: () => true }))
      })
    ).resolves.toEqual({
      ok: true,
      profile: "web-only",
      items: [
        expect.objectContaining({ available: true, id: "snd", path: "/dev/snd", readable: true }),
        expect.objectContaining({ available: true, id: "input", path: "/dev/input", readable: true }),
        expect.objectContaining({ available: true, id: "udev", path: "/run/udev", readable: true })
      ]
    });
    expect(access).toHaveBeenCalledTimes(3);
  });

  it("returns clear reasons and suggestions when a mapped path is missing or denied", async () => {
    const access = vi.fn(async (path: string) => {
      if (path === "/dev/snd") {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      }
    });
    const stat = vi.fn(async (path: string) => {
      if (path === "/dev/input") {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }
      return { isDirectory: () => true };
    });

    const result = await checkDevicePassthrough({ access, stat });

    expect(result.ok).toBe(true);
    expect(result.profile).toBe("web-only");
    expect(result.items.find((item) => item.id === "input")).toEqual(
      expect.objectContaining({
        available: false,
        reason: "未找到 /dev/input",
        suggestion: "在 FPK/Docker 配置中映射 /dev/input，用于 HDMI PCM 插孔检测（evtest）。"
      })
    );
    expect(result.items.find((item) => item.id === "snd")).toEqual(
      expect.objectContaining({
        available: true,
        readable: false,
        reason: "当前进程无法访问 /dev/snd",
        suggestion: "确认容器已映射 /dev/snd，并给运行用户授予音频设备访问权限。"
      })
    );
  });
});