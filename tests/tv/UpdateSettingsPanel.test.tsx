import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UpdateSettingsPanel } from "../../src/tv/UpdateSettingsPanel";

describe("UpdateSettingsPanel", () => {
  it("keeps automatic checks off while allowing a manual check", () => {
    const onCheck = vi.fn();
    const onToggle = vi.fn();
    render(
      <UpdateSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        error={null}
        focusArea="about"
        isChecking={false}
        preferences={{ checkForUpdates: false }}
        result={null}
        onCheck={onCheck}
        onOpenRelease={vi.fn()}
        onToggle={onToggle}
      />
    );

    const toggle = screen.getByRole("switch", { name: "自动检查更新提示" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "立即检查更新" }));
    expect(onCheck).toHaveBeenCalledOnce();
  });

  it("shows the latest release and its explicit download action", () => {
    const onOpenRelease = vi.fn();
    render(
      <UpdateSettingsPanel
        actionFocusIndex={2}
        actionRefs={{ current: [] }}
        error={null}
        focusArea="about"
        isChecking={false}
        preferences={{ checkForUpdates: true }}
        result={{
          checkedAt: "2026-07-22T00:00:00.000Z",
          currentVersion: "0.2.83",
          downloadUrl: "https://gitee.com/ostaer/bao-tv-box/releases/download/v0.2.84/bao-tv-box_0.2.84.fpk",
          latestVersion: "0.2.84",
          notes: "修复显示输出",
          releaseName: "BaoTvBox 0.2.84",
          releaseUrl: "https://gitee.com/ostaer/bao-tv-box/releases/tag/v0.2.84",
          updateAvailable: true
        }}
        onCheck={vi.fn()}
        onOpenRelease={onOpenRelease}
        onToggle={vi.fn()}
      />
    );

    expect(screen.getByText("发现新版本 0.2.84")).toBeInTheDocument();
    expect(screen.getByText("修复显示输出")).toBeInTheDocument();
    const download = screen.getByRole("button", { name: "下载 FPK" });
    expect(download).toHaveAttribute("data-focused", "true");
    fireEvent.click(download);
    expect(onOpenRelease).toHaveBeenCalledOnce();
  });
});
