import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemRuntimeInfo } from "../../src/shared/systemInfo";
import { DiagnosticsSettingsPanel } from "../../src/tv/DiagnosticsSettingsPanel";

const systemInfo: SystemRuntimeInfo = {
  architecture: "linux/amd64",
  cpuCores: 2,
  cpuModel: "Intel Celeron",
  dataDir: "/data",
  hostname: "fnos-test",
  nodeArch: "x64",
  nodePlatform: "linux",
  nodeVersion: "v22.0.0",
  runtimeLabel: "飞牛 FPK",
  runtimeMode: "fnos-fpk",
  totalMemoryBytes: 8589934592,
  uptimeSeconds: 123
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DiagnosticsSettingsPanel", () => {
  it("shows an unloaded state before device diagnostics arrive", () => {
    render(
      <DiagnosticsSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        appVersion="0.2.53"
        appHealth={null}
        devicePassthrough={null}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[]}
        systemDisplay={null}
        systemInfo={null}
        onClearSourceCatalogCache={async () => undefined}
        onRefreshSystemLogs={async () => undefined}
      />
    );

    expect(screen.getAllByText("未加载").length).toBeGreaterThan(0);
    expect(screen.queryByText("需要处理")).not.toBeInTheDocument();
    expect(screen.getByText("暂无日志")).toBeInTheDocument();
  });

  it("generates the clipboard report at copy time", async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    const clearSourceCatalogCache = vi.fn(async () => undefined);
    const refreshSystemLogs = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    });

    render(
      <DiagnosticsSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        appVersion="0.2.53"
        appHealth={{ ok: true }}
        devicePassthrough={{ ok: true, profile: "web-only", items: [] }}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[
          {
            id: 1,
            createdAt: "2026-07-07T12:00:00.000Z",
            durationMs: 18,
            level: "warn",
            message: "GET /api/sources?token=[redacted] 500",
            method: "GET",
            path: "/api/sources?token=[redacted]",
            statusCode: 500
          }
        ]}
        systemDisplay={null}
        systemInfo={systemInfo}
        onClearSourceCatalogCache={clearSourceCatalogCache}
        onRefreshSystemLogs={refreshSystemLogs}
      />
    );

    expect(screen.getByText("GET /api/sources?token=[redacted] 500")).toBeInTheDocument();
    expect(screen.queryByText("secret-token")).not.toBeInTheDocument();

    vi.spyOn(Date.prototype, "toISOString").mockReturnValue("2026-07-06T10:05:30.000Z");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制诊断信息" }));
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("生成时间: 2026-07-06T10:05:30.000Z"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("服务状态: 正常"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "清理缓存" }));
      await Promise.resolve();
    });

    expect(clearSourceCatalogCache).toHaveBeenCalledOnce();
    expect(screen.getByText("缓存已清理")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "刷新日志" }));
      await Promise.resolve();
    });

    expect(refreshSystemLogs).toHaveBeenCalledOnce();
    expect(screen.getByText("日志已刷新")).toBeInTheDocument();
  });

  it("requires confirmation before uploading and shows the share link with a separate ZIP password", async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText }
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-1234567890" }))
      .mockResolvedValueOnce(
        Response.json({
          fileName: "baotvbox-diagnostics-test.zip",
          password: "archive-password",
          provider: "GoFile",
          shareUrl: "https://gofile.io/d/test"
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const actionRefs: { current: Array<HTMLButtonElement | null> } = { current: [] };

    const { rerender } = render(
      <DiagnosticsSettingsPanel
        actionFocusIndex={1}
        actionRefs={actionRefs}
        appVersion="0.2.86"
        appHealth={{ ok: true }}
        devicePassthrough={{ ok: true, profile: "web-only", items: [] }}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[]}
        systemDisplay={null}
        systemInfo={systemInfo}
        onClearSourceCatalogCache={async () => undefined}
        onRefreshSystemLogs={async () => undefined}
      />
    );

    expect(screen.getByText(/上传到第三方临时服务/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成分享链接" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/再次点击确认/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认上传诊断包" }));
      await Promise.resolve();
    });

    expect(screen.getByRole("link", { name: "https://gofile.io/d/test" })).toHaveAttribute("href", "https://gofile.io/d/test");
    expect(screen.getByText("archive-password")).toBeInTheDocument();
    expect(screen.getByText("GoFile")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    rerender(
      <DiagnosticsSettingsPanel
        actionFocusIndex={2}
        actionRefs={actionRefs}
        appVersion="0.2.86"
        appHealth={{ ok: true }}
        devicePassthrough={{ ok: true, profile: "web-only", items: [] }}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[]}
        systemDisplay={null}
        systemInfo={systemInfo}
        onClearSourceCatalogCache={async () => undefined}
        onRefreshSystemLogs={async () => undefined}
      />
    );
    expect(actionRefs.current[2]).toBe(screen.getByRole("button", { name: "复制分享信息" }));
    expect(actionRefs.current[2]).toHaveAttribute("data-focused", "true");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制分享信息" }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith("下载地址：https://gofile.io/d/test\n解压密码：archive-password");
    expect(screen.queryByRole("button", { name: "复制地址" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制密码" })).not.toBeInTheDocument();
  });

  it("expires an upload confirmation instead of leaving a sensitive action armed", () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <DiagnosticsSettingsPanel
        actionFocusIndex={1}
        actionRefs={{ current: [] }}
        appVersion="0.2.86"
        appHealth={{ ok: true }}
        devicePassthrough={{ ok: true, profile: "web-only", items: [] }}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[]}
        systemDisplay={null}
        systemInfo={systemInfo}
        onClearSourceCatalogCache={async () => undefined}
        onRefreshSystemLogs={async () => undefined}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "生成分享链接" }));
    expect(screen.getByRole("button", { name: "确认上传诊断包" })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(15_000));

    expect(screen.getByRole("button", { name: "生成分享链接" })).toBeInTheDocument();
    expect(screen.getByText("上传确认已取消，请重新操作")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads the encrypted ZIP automatically when both temporary providers fail", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-1234567890" }))
      .mockResolvedValueOnce(Response.json({ error: "临时分享服务不可用" }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ authorization: "diagnostic-authorization-token-abcdefghij" }))
      .mockResolvedValueOnce(
        new Response(new Blob(["PK-test"], { type: "application/zip" }), {
          headers: {
            "content-disposition": 'attachment; filename="baotvbox-diagnostics-test.zip"',
            "content-type": "application/zip",
            "x-baotvbox-archive-password": "fallback-password"
          }
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.fn(() => "blob:diagnostic-archive");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(
      <DiagnosticsSettingsPanel
        actionFocusIndex={1}
        actionRefs={{ current: [] }}
        appVersion="0.2.86"
        appHealth={{ ok: true }}
        devicePassthrough={{ ok: true, profile: "web-only", items: [] }}
        focusArea="diagnostics"
        playerRuntime={null}
        sources={[]}
        subscriptions={[]}
        systemLogs={[]}
        systemDisplay={null}
        systemInfo={systemInfo}
        onClearSourceCatalogCache={async () => undefined}
        onRefreshSystemLogs={async () => undefined}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "生成分享链接" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认上传诊断包" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("临时服务不可用，诊断包已下载到本机")).toBeInTheDocument();
    expect(screen.getByText("fallback-password")).toBeInTheDocument();
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:diagnostic-archive");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
