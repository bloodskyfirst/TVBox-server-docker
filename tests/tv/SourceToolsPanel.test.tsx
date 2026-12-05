import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildSourceScopeKey, type Source, type SourceActionResult } from "../../src/shared/media";
import { SourceToolsPanel } from "../../src/tv/SourceToolsPanel";

const toolSource: Source = {
  contentKind: "utility",
  enabled: true,
  id: "MDrive",
  name: "🗂我的云盘┃我配置",
  runtime: "android-spider",
  subscriptionId: "warehouse-child",
  type: "tvbox2"
};

describe("SourceToolsPanel", () => {
  it("loads TVBox actions and requires a second confirmation before execution", async () => {
    const api = {
      executeSourceAction: vi.fn(async () => ({ message: "夸父 Cookie 已清除" })),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [
        {
          action: "clear-quark-cookie",
          id: "2222",
          sourceId: "MDrive",
          title: "清除夸父 Cookie",
          tags: []
        }
      ])
    };
    const onActionCountChange = vi.fn();
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={onActionCountChange}
      />
    );

    const actionButton = await screen.findByRole("button", { name: "执行 清除夸父 Cookie" });
    expect(actionButton).toHaveAttribute("data-focused", "true");
    fireEvent.click(actionButton);
    expect(api.executeSourceAction).not.toHaveBeenCalled();
    expect(screen.getByText(/可能清除已有配置或登录状态/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认执行 清除夸父 Cookie" }));
    await waitFor(() => expect(api.executeSourceAction).toHaveBeenCalledWith("MDrive", "clear-quark-cookie", "warehouse-child"));
    expect(await screen.findByText("夸父 Cookie 已清除")).toBeInTheDocument();
    expect(onActionCountChange).toHaveBeenCalledWith(4, expect.any(Array));
  });

  it("shows an Android login screen instead of a false success and can refresh it", async () => {
    const api = {
      executeSourceAction: vi.fn(async () => ({
        interaction: {
          imageDataUrl: "data:image/png;base64,cG5n",
          sessionId: "login-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "请扫码登录"
      })),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [{ action: "login-cloud", id: "0000", sourceId: "MDrive", title: "登入自己网盘", tags: [] }]),
      interactSourceAction: vi.fn(async () => ({
        interaction: {
          imageDataUrl: "data:image/png;base64,bmV3",
          sessionId: "login-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "登录画面已刷新"
      }))
    };
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: "执行 登入自己网盘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行 登入自己网盘" }));
    expect(await screen.findByRole("dialog", { name: "登入自己网盘" })).toHaveAttribute("aria-modal", "true");
    expect(await screen.findByRole("img", { name: "Android 登录界面" })).toHaveAttribute("src", "data:image/png;base64,cG5n");
    expect(screen.queryByText("操作已执行")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "刷新登录画面" }));
    await waitFor(() => expect(api.interactSourceAction).toHaveBeenCalledWith("MDrive", "login-session", { type: "refresh" }, "warehouse-child"));
    expect(await screen.findByRole("img", { name: "Android 登录界面" })).toHaveAttribute("src", "data:image/png;base64,bmV3");
  });

  it("closes the login dialog without changing the settings action layout and restores action focus", async () => {
    const api = {
      executeSourceAction: vi.fn(async () => ({
        interaction: {
          imageDataUrl: "data:image/png;base64,cG5n",
          sessionId: "login-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "请扫码登录"
      })),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [{ action: "login-cloud", id: "0000", sourceId: "MDrive", title: "登入自己网盘", tags: [] }])
    };
    const onActionCountChange = vi.fn();
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={onActionCountChange}
      />
    );

    const action = await screen.findByRole("button", { name: "执行 登入自己网盘" });
    action.focus();
    fireEvent.click(action);
    fireEvent.click(screen.getByRole("button", { name: "确认执行 登入自己网盘" }));
    expect(await screen.findByRole("dialog", { name: "登入自己网盘" })).toBeInTheDocument();
    expect(onActionCountChange).toHaveBeenLastCalledWith(4, expect.any(Array));

    fireEvent.click(screen.getByRole("button", { name: "关闭登录窗口" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "登入自己网盘" })).not.toBeInTheDocument());
    expect(action).toHaveFocus();
  });

  it("automatically polls a BaoTvBox cloud QR session and closes it after login", async () => {
    let resolveRefresh!: (result: SourceActionResult) => void;
    const refreshResult = new Promise<SourceActionResult>((resolve) => {
      resolveRefresh = resolve;
    });
    const api = {
      executeSourceAction: vi.fn(async () => ({
        interaction: {
          imageDataUrl: "data:image/png;base64,cXI=",
          sessionId: "cloud_session",
          viewportHeight: 400,
          viewportWidth: 400
        },
        message: "请扫码"
      })),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [{ action: "baotvbox-cloud-login:quark", id: "quark-login", sourceId: "MDrive", title: "夸克扫码登录", tags: [] }]),
      interactSourceAction: vi.fn(() => refreshResult)
    };
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={vi.fn()}
      />
    );

    const action = await screen.findByRole("button", { name: "执行 夸克扫码登录" });
    fireEvent.click(action);
    fireEvent.click(screen.getByRole("button", { name: "确认执行 夸克扫码登录" }));
    expect(await screen.findByRole("img", { name: "网盘登录二维码" })).toBeInTheDocument();

    await waitFor(() => expect(api.interactSourceAction).toHaveBeenCalledWith("MDrive", "cloud_session", { type: "refresh" }, "warehouse-child"), {
      timeout: 3_000
    });
    expect(screen.getByRole("img", { name: "网盘登录二维码" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新登录状态" })).toBeEnabled();
    expect(screen.getByText("请扫码")).toBeInTheDocument();
    expect(screen.queryByText("正在同步 Android 登录画面…")).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh({ message: "夸克登录成功" });
      await refreshResult;
    });
    expect(screen.queryByRole("img", { name: "网盘登录二维码" })).not.toBeInTheDocument();
    expect(screen.getByText("夸克登录成功")).toBeInTheDocument();
  });

  it("shows a masked credential form for non-QR cloud providers", async () => {
    const api = {
      executeSourceAction: vi.fn(async () => ({
        interaction: {
          inputLabel: "百度网盘 Cookie",
          inputPlaceholder: "粘贴包含 BDUSS 的完整 Cookie",
          inputSecret: true,
          kind: "credential" as const,
          sessionId: "cloud_credential_baidu",
          viewportHeight: 0,
          viewportWidth: 0
        },
        message: "请输入百度网盘 Cookie"
      })),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [
        { action: "baotvbox-cloud-login:baidu", id: "baidu-login", sourceId: "MDrive", title: "配置百度网盘凭证", tags: [] }
      ]),
      interactSourceAction: vi.fn(async () => ({ message: "百度网盘凭证已安全保存。" }))
    };
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: "执行 配置百度网盘凭证" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行 配置百度网盘凭证" }));
    const input = await screen.findByLabelText("百度网盘 Cookie");
    expect(input).toHaveAttribute("type", "password");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "BDUSS=secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存凭证" }));
    await waitFor(() =>
      expect(api.interactSourceAction).toHaveBeenCalledWith("MDrive", "cloud_credential_baidu", { text: "BDUSS=secret", type: "text" }, "warehouse-child")
    );
    expect(screen.getByText("百度网盘凭证已安全保存。")).toBeInTheDocument();
  });

  it("does not let an old action response overwrite a newly selected source", async () => {
    const anotherSource: Source = {
      ...toolSource,
      id: "AnotherDrive",
      name: "另一个工具源",
      subscriptionId: "another-child"
    };
    let resolveAction!: (result: SourceActionResult) => void;
    const actionResult = new Promise<SourceActionResult>((resolve) => {
      resolveAction = resolve;
    });
    const api = {
      executeSourceAction: vi.fn(() => actionResult),
      fetchCategories: vi.fn(async (sourceId: string) => [{ id: "peizhi", name: "云盘配置", sourceId }]),
      fetchSourceActions: vi.fn(async (sourceId: string) => [
        {
          action: `login-${sourceId}`,
          id: sourceId,
          sourceId,
          title: sourceId === "MDrive" ? "登入旧网盘" : "登入新网盘",
          tags: []
        }
      ])
    };
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource, anotherSource]}
        onActionCountChange={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: "执行 登入旧网盘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行 登入旧网盘" }));
    fireEvent.change(screen.getByRole("combobox", { name: "工具源" }), {
      target: { value: buildSourceScopeKey(anotherSource.id, anotherSource.subscriptionId) }
    });
    expect(await screen.findByRole("button", { name: "执行 登入新网盘" })).toBeInTheDocument();

    await act(async () => {
      resolveAction({
        interaction: {
          imageDataUrl: "data:image/png;base64,b2xk",
          sessionId: "old-session",
          viewportHeight: 180,
          viewportWidth: 320
        },
        message: "旧源登录画面"
      });
      await actionResult;
    });
    expect(screen.queryByText("旧源登录画面")).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Android 登录界面" })).not.toBeInTheDocument();
  });

  it("requires a new confirmation after an action fails", async () => {
    const api = {
      executeSourceAction: vi.fn(async () => {
        throw new Error("Android DNS 解析失败");
      }),
      fetchCategories: vi.fn(async () => [{ id: "peizhi", name: "云盘配置", sourceId: "MDrive" }]),
      fetchSourceActions: vi.fn(async () => [{ action: "login-cloud", id: "0000", sourceId: "MDrive", title: "登入自己网盘", tags: [] }])
    };
    render(
      <SourceToolsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        api={api}
        focusArea="sourceTools"
        sources={[toolSource]}
        onActionCountChange={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: "执行 登入自己网盘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行 登入自己网盘" }));
    expect(await screen.findByText("Android DNS 解析失败")).toBeInTheDocument();
    expect(api.executeSourceAction).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "执行 登入自己网盘" }));
    expect(screen.getByText(/会调用第三方 TVBox 规则/)).toBeInTheDocument();
    expect(api.executeSourceAction).toHaveBeenCalledTimes(1);
  });

  it("does not expose ordinary media sources as executable tools", () => {
    render(
      <SourceToolsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sourceTools"
        sources={[{ ...toolSource, contentKind: "vod" }]}
        onActionCountChange={vi.fn()}
      />
    );

    expect(screen.getByText(/没有已启用的工具源/)).toBeInTheDocument();
  });
});
