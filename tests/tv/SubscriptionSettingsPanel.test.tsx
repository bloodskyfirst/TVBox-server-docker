import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Source } from "../../src/shared/media";
import type { Subscription } from "../../src/shared/settings";
import { SubscriptionSettingsPanel } from "../../src/tv/SubscriptionSettingsPanel";
import { SubscriptionProbeRequestError, type SubscriptionConnectionResult } from "../../src/tv/api";

const { fetchAndroidSpiderStatusMock } = vi.hoisted(() => ({
  fetchAndroidSpiderStatusMock: vi.fn()
}));

vi.mock("../../src/tv/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/tv/api")>();
  return {
    ...actual,
    fetchAndroidSpiderStatus: fetchAndroidSpiderStatusMock
  };
});

const subscriptions: Subscription[] = [
  {
    enabled: true,
    healthStatus: "healthy",
    id: "main",
    kind: "single",
    lastSyncAt: "2026-07-07T10:00:00.000Z",
    name: "主订阅",
    type: "tvbox2",
    url: "https://cdn.example/main.json?token=secret"
  },
  {
    enabled: false,
    healthStatus: "unknown",
    id: "backup",
    kind: "live",
    lastSyncAt: "",
    name: "备用订阅",
    type: "tvbox2",
    url: "https://cdn.example/backup.json"
  },
  {
    enabled: true,
    healthStatus: "healthy",
    id: "warehouse",
    kind: "warehouse",
    lastSyncAt: "2026-07-18T00:00:00.000Z",
    name: "主多仓",
    type: "tvbox2",
    url: "https://cdn.example/warehouse.json"
  },
  {
    enabled: true,
    healthStatus: "unknown",
    id: "warehouse-child",
    kind: "single",
    lastSyncAt: "",
    name: "多仓线路一",
    parentId: "warehouse",
    type: "tvbox2",
    url: "https://cdn.example/warehouse-child.json"
  }
];

const sources: Source[] = [
  {
    enabled: true,
    id: "source-a",
    name: "主订阅源",
    subscriptionId: "main",
    type: "tvbox2"
  }
];

describe("SubscriptionSettingsPanel", () => {
  beforeEach(() => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fetchAndroidSpiderStatusMock.mockReset();
  });

  it("manages subscription list actions and draft saving", async () => {
    const onAddSubscription = vi.fn();
    const onDeleteSubscription = vi.fn();
    const onSaveSubscription = vi.fn();
    const onSubscriptionEnabledChange = vi.fn();
    const onSubscriptionDraftChange = vi.fn();
    const onSubscriptionSync = vi.fn();
    const onSubscriptionKindChange = vi.fn();
    const onSubscriptionTest = vi.fn().mockReturnValue(new Promise(() => undefined));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="single"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={onAddSubscription}
        onDeleteSubscription={onDeleteSubscription}
        onSaveSubscription={onSaveSubscription}
        onSubscriptionSync={onSubscriptionSync}
        onSubscriptionDraftChange={onSubscriptionDraftChange}
        onSubscriptionEnabledChange={onSubscriptionEnabledChange}
        onSubscriptionKindChange={onSubscriptionKindChange}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    const mainSubscription = screen.getByRole("article", { name: "订阅 主订阅" });
    expect(mainSubscription).toBeInTheDocument();
    expect(screen.getByText("1 个源")).toBeInTheDocument();
    expect(screen.getByTitle("https://cdn.example/main.json?token=sec…")).toBeInTheDocument();
    const healthStatus = within(mainSubscription).getByText("健康");
    expect(healthStatus).toHaveClass("subscription-health-status");
    expect(healthStatus).toHaveAttribute("data-status", "healthy");
    expect(healthStatus.parentElement).toHaveClass("subscription-item-heading");
    expect(within(mainSubscription).getByText("单仓")).toHaveAttribute("data-kind", "single");
    expect(within(screen.getByRole("article", { name: "订阅 备用订阅" })).getByText("直播")).toHaveAttribute("data-kind", "live");
    expect(within(screen.getByRole("article", { name: "订阅 主多仓" })).getByText("多仓")).toHaveAttribute("data-kind", "warehouse");
    expect(within(screen.getByRole("article", { name: "订阅 主多仓" })).getByText("1 个子仓")).toBeInTheDocument();
    expect(within(screen.getByRole("article", { name: "订阅 多仓线路一" })).getByText("来自 主多仓")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "多仓" }));
    expect(onSubscriptionKindChange).toHaveBeenCalledWith("warehouse");

    fireEvent.change(screen.getByLabelText("订阅地址"), { target: { value: "https://cdn.example/next.json" } });
    expect(onSubscriptionDraftChange).toHaveBeenCalledWith("https://cdn.example/next.json");

    fireEvent.click(screen.getByRole("button", { name: "保存默认配置" }));
    expect(onSaveSubscription).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole("button", { name: "添加单仓" })).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: "添加单仓" }));
    expect(onAddSubscription).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole("button", { name: "保存默认配置" })).toBeEnabled());

    const disableButton = screen.getByRole("button", { name: "停用 主订阅" });
    expect(disableButton).toHaveTextContent(/^停用$/);
    fireEvent.click(disableButton);
    expect(onSubscriptionEnabledChange).toHaveBeenCalledWith("main", false);

    const testButton = screen.getByRole("button", { name: "测试连接 主订阅" });
    expect(testButton).toHaveTextContent(/^测试连接$/);
    fireEvent.click(testButton);
    expect(onSubscriptionTest).toHaveBeenCalledWith("main");

    const syncButton = screen.getByRole("button", { name: "立即同步 主订阅" });
    expect(syncButton).toHaveTextContent(/^立即同步$/);
    fireEvent.click(syncButton);
    expect(onSubscriptionSync).toHaveBeenCalledWith("main");

    const deleteButton = screen.getByRole("button", { name: "删除 备用订阅" });
    expect(deleteButton).toHaveTextContent(/^删除$/);
    fireEvent.click(deleteButton);
    expect(onDeleteSubscription).toHaveBeenCalledWith("backup");
  });

  it("shows an enabled error subscription as paused without deleting its configuration", () => {
    const errorSubscriptions = subscriptions.map((subscription) =>
      subscription.id === "backup" ? { ...subscription, enabled: true, healthStatus: "error" as const } : subscription
    );

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={errorSubscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="single"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={vi.fn()}
      />
    );

    const errorSubscription = screen.getByRole("article", { name: "订阅 备用订阅" });
    expect(within(errorSubscription).getByText("异常")).toHaveAttribute("data-status", "error");
    expect(within(errorSubscription).getByText("异常暂停")).toBeInTheDocument();
    expect(within(errorSubscription).getByRole("button", { name: "停用 备用订阅" })).toBeEnabled();
  });

  it("shows loading, success, and failure results below the tested subscription action row", async () => {
    let resolveMainTest: ((value: SubscriptionConnectionResult) => void) | undefined;
    const mainTest = new Promise<SubscriptionConnectionResult>((resolve) => {
      resolveMainTest = resolve;
    });
    const onSubscriptionTest = vi.fn((id: string) => {
      if (id === "main") {
        return mainTest;
      }
      return Promise.reject(new Error("请求超时"));
    });

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="live"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    const mainSubscription = screen.getByRole("article", { name: "订阅 主订阅" });
    fireEvent.click(screen.getByRole("button", { name: "测试连接 主订阅" }));

    const testingButton = screen.getByRole("button", { name: "正在测试 主订阅" });
    expect(testingButton).toHaveAttribute("aria-disabled", "true");
    expect(testingButton).toBeEnabled();
    expect(within(mainSubscription).getByRole("status")).toHaveTextContent("测试中");
    const feedback = within(mainSubscription).getByRole("status").parentElement;
    expect(feedback).toHaveClass("subscription-test-feedback");
    expect(mainSubscription.querySelector(".subscription-item-actions")?.nextElementSibling).toBe(feedback);

    resolveMainTest?.({ ok: true, sourceCount: 7 });
    expect(await within(mainSubscription).findByText("测试成功 · 7 个源")).toHaveAttribute("data-status", "success");

    const backupSubscription = screen.getByRole("article", { name: "订阅 备用订阅" });
    fireEvent.click(screen.getByRole("button", { name: "测试连接 备用订阅" }));
    expect(await within(backupSubscription).findByRole("alert")).toHaveTextContent("测试失败 · 请求超时");
    expect(within(backupSubscription).getByRole("alert")).toHaveAttribute("data-status", "error");
  });

  it("keeps the tested control focused and anchored while variable-height results render", async () => {
    let resolveTest: ((value: SubscriptionConnectionResult) => void) | undefined;
    const onSubscriptionTest = vi.fn(
      () =>
        new Promise<SubscriptionConnectionResult>((resolve) => {
          resolveTest = resolve;
        })
    );
    const scrollTo = vi.mocked(window.scrollTo);
    Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={3}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="single"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    const testButton = screen.getByRole("button", { name: "测试连接 主订阅" });
    const buttonRect = {
      bottom: 364,
      height: 44,
      left: 80,
      right: 200,
      toJSON: () => ({}),
      top: 320,
      width: 120,
      x: 80,
      y: 320
    } satisfies DOMRect;
    vi.spyOn(testButton, "getBoundingClientRect")
      .mockReturnValueOnce(buttonRect)
      .mockReturnValueOnce(buttonRect)
      // 最终详情提交前按钮仍位于原处；详情插入后模拟浏览器把按钮上推 180px。
      .mockReturnValueOnce(buttonRect)
      .mockReturnValueOnce({ ...buttonRect, bottom: 184, top: 140, y: 140 });
    testButton.focus();
    fireEvent.click(testButton);

    expect(testButton).toHaveAttribute("aria-disabled", "true");
    expect(testButton).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();

    resolveTest?.({
      ok: true,
      scanComplete: true,
      sourceCount: 7,
      sourceTypes: { androidSpider: 0, cms: 4, drpy: 2, httpSpider: 1, live: 0, unsupported: 0 }
    });

    expect(await screen.findByText("测试成功 · 7 个源")).toBeInTheDocument();
    expect(testButton).not.toHaveAttribute("aria-disabled");
    expect(testButton).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("highlights a detected warehouse that needs third-party Android code and shows a verified QR target", async () => {
    const onSubscriptionTest = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: {
        configured: false,
        ready: false,
        scanComplete: false,
        sourceCount: 6
      },
      configProfile: {
        danmakuUrl: "https://danmaku.example/search?name={name}",
        ignoredFields: ["hosts", "proxy"],
        logoUrl: "https://img.example/logo.png",
        notice: "配置公告"
      },
      notice: {
        actionUrl: "https://mp.weixin.qq.com/s/demo-article",
        kind: "wechat",
        message: "上游提示关注公众号“太太太硬了”获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo-article"
      },
      ok: true,
      sourceCount: 14
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连接 主多仓" }));

    const warehouse = screen.getByRole("article", { name: "订阅 主多仓" });
    expect(await within(warehouse).findByText("需要开启 Android Spider")).toBeInTheDocument();
    expect(within(warehouse).getByText(/检测到 6 个 csp_\* \+ JAR 影视源/)).toHaveTextContent("实际数量可能更多");
    expect(within(warehouse).getByText(/x86_64 需下载约 0.9 GB、解压后约占 2.2 GB/)).toBeInTheDocument();
    expect(within(warehouse).getByText(/arm64 需下载约 0.6 GB、解压后约占 1.5 GB/)).toBeInTheDocument();
    expect(within(warehouse).getByText(/x86_64 运行时还包含第三方 Houdini 兼容二进制/)).toBeInTheDocument();
    const profile = within(warehouse).getByRole("region", { name: "TVBox 根配置附加信息" });
    expect(within(profile).getByText("公告：配置公告")).toBeInTheDocument();
    expect(within(profile).getByText("Logo")).toBeInTheDocument();
    expect(within(profile).getByText("弹幕 API")).toBeInTheDocument();
    expect(within(profile).getByText(/未应用：hosts、proxy/)).toBeInTheDocument();
    const compatibility = within(warehouse).getByRole("region", { name: "Android Spider 兼容" });
    expect(compatibility).toHaveAttribute("data-status", "required");
    expect(within(compatibility).getByText(/BaoTvBox → 应用设置/)).toBeInTheDocument();
    expect(within(compatibility).getByText(/停止 → 构建/)).toHaveTextContent("不需要再点“启动”");
    expect(within(compatibility).getByText(/第三方提供并可持续更新的 Android JAR/)).toBeInTheDocument();
    expect(within(compatibility).getByText(/Android 直连回环、局域网和保留地址会被阻止/)).toBeInTheDocument();
    expect(within(compatibility).getByText(/主服务访问 OmniBox 不受影响/)).toBeInTheDocument();
    expect(within(compatibility).getByText(/影响飞牛主机及其数据的潜在风险/)).toBeInTheDocument();
    expect(within(warehouse).getByText("第三方公众号提示（未经验证）")).toBeInTheDocument();
    expect(within(warehouse).getByText("二维码目标：mp.weixin.qq.com")).toBeInTheDocument();
    expect(await within(warehouse).findByRole("img", { name: "公众号二维码" })).toHaveAttribute("src", expect.stringMatching(/^data:image\/svg\+xml/));
  });

  it("shows an indeterminate startup state when the optional Android container is enabled but not ready", async () => {
    const onSubscriptionTest = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: {
        configured: true,
        ready: false,
        scanComplete: true,
        state: "starting",
        sourceCount: 3
      },
      ok: true,
      sourceCount: 10
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连接 主多仓" }));

    const warehouse = screen.getByRole("article", { name: "订阅 主多仓" });
    expect(await within(warehouse).findByText("Android Spider 正在启动")).toBeInTheDocument();
    expect(within(warehouse).getByRole("progressbar", { name: "Android Spider 启动进度" })).toHaveAttribute("aria-valuetext", "等待 Android Spider 启动");
    expect(within(warehouse).getByText(/Docker 项目管理中对 bao-tv-box 执行“停止 → 构建”/)).toHaveTextContent("构建完成后会自动启动");
  });

  it("checks a reported download state twice before showing download progress and stops as soon as Spider becomes ready", async () => {
    vi.useFakeTimers();
    fetchAndroidSpiderStatusMock.mockResolvedValueOnce({ configured: true, ready: true, state: "ready" });
    const onSubscriptionTest = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: {
        configured: true,
        ready: false,
        scanComplete: false,
        state: "downloading",
        sourceCount: 182
      },
      ok: true,
      sourceCount: 14
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/warehouse.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连接 主多仓" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const warehouse = screen.getByRole("article", { name: "订阅 主多仓" });
    expect(within(warehouse).getByText("正在确认 Android Spider 状态")).toBeInTheDocument();
    expect(within(warehouse).queryByText("Android Spider 正在下载")).not.toBeInTheDocument();
    expect(within(warehouse).queryByRole("progressbar")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(fetchAndroidSpiderStatusMock).toHaveBeenCalledOnce();
    expect(within(warehouse).getByText("Android Spider 已就绪")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(fetchAndroidSpiderStatusMock).toHaveBeenCalledOnce();
  });

  it("keeps confirming for two checks before showing progress, then continues polling until ready", async () => {
    vi.useFakeTimers();
    fetchAndroidSpiderStatusMock
      .mockResolvedValueOnce({ configured: true, ready: false, state: "downloading" })
      .mockResolvedValueOnce({ configured: true, ready: false, state: "downloading" })
      .mockResolvedValueOnce({ configured: true, ready: true, state: "ready" });
    const onSubscriptionTest = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: {
        configured: true,
        ready: false,
        scanComplete: true,
        state: "downloading",
        sourceCount: 3
      },
      ok: true,
      sourceCount: 10
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/warehouse.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连接 主多仓" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const warehouse = screen.getByRole("article", { name: "订阅 主多仓" });
    expect(within(warehouse).getByText("正在确认 Android Spider 状态")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(within(warehouse).getByText("正在确认 Android Spider 状态")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(within(warehouse).getByText("Android Spider 正在下载")).toBeInTheDocument();
    expect(within(warehouse).getByRole("progressbar", { name: "Android Spider 启动进度" })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(fetchAndroidSpiderStatusMock).toHaveBeenCalledTimes(3);
    expect(within(warehouse).getByText("Android Spider 已就绪")).toBeInTheDocument();
  });

  it("shows a failed state instead of a startup progress bar after the Spider process crashes", async () => {
    const onSubscriptionTest = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: {
        configured: true,
        ready: false,
        scanComplete: true,
        state: "unhealthy",
        sourceCount: 1
      },
      ok: true,
      sourceCount: 1
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={vi.fn()}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={onSubscriptionTest}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连接 主多仓" }));

    const compatibility = await screen.findByRole("region", { name: "Android Spider 兼容" });
    expect(within(compatibility).getByText("Android Spider 解析进程异常")).toBeInTheDocument();
    expect(within(compatibility).getByText(/导致异常的源会被临时停用/)).toBeInTheDocument();
    expect(compatibility).toHaveAttribute("data-status", "error");
    expect(within(compatibility).queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows Android Spider compatibility only after detection finds a matching source", async () => {
    const onSaveSubscription = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      androidSpider: { configured: false, ready: false, scanComplete: true, sourceCount: 2 },
      detectedKind: "single",
      ok: true,
      scanComplete: false,
      sourceCount: 10,
      sourceTypes: { androidSpider: 2, cms: 3, drpy: 1, httpSpider: 1, live: 0, unsupported: 3 }
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="warehouse"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={onSaveSubscription}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={vi.fn()}
      />
    );

    expect(screen.queryByRole("region", { name: "Android Spider 兼容" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存默认配置" }));
    expect(await screen.findByText("自动识别为单仓 · 10 个源")).toBeInTheDocument();
    expect(screen.getByText("CMS 3")).toBeInTheDocument();
    expect(screen.getByText("DRPY 1")).toBeInTheDocument();
    expect(screen.getByText("Android Spider 2")).toBeInTheDocument();
    expect(screen.getByText("当前仅完成部分配置统计，实际数量可能更多。")).toBeInTheDocument();
    const compatibility = screen.getByRole("region", { name: "Android Spider 兼容" });
    expect(compatibility).toHaveAttribute("data-status", "required");
    expect(within(compatibility).getByText("需要开启 Android Spider")).toBeInTheDocument();
    expect(within(compatibility).getByText(/BaoTvBox → 应用设置/)).toBeInTheDocument();
    expect(within(compatibility).getByText(/第三方提供并可持续更新的 Android JAR/)).toBeInTheDocument();
  });

  it("does not show Android Spider compatibility after a CMS and DRPY-only detection", async () => {
    const onSaveSubscription = vi.fn(async (): Promise<SubscriptionConnectionResult> => ({
      detectedKind: "single",
      ok: true,
      scanComplete: true,
      sourceCount: 4,
      sourceTypes: { androidSpider: 0, cms: 3, drpy: 1, httpSpider: 0, live: 0, unsupported: 0 }
    }));

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="https://cdn.example/new.json"
        subscriptionKind="single"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={onSaveSubscription}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={vi.fn()}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "保存默认配置" }));
    expect(await screen.findByText("自动识别为单仓 · 4 个源")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Android Spider 兼容" })).not.toBeInTheDocument();
  });

  it("offers the verified Fantaiying backup address after an unreachable-source error", async () => {
    const onSubscriptionDraftChange = vi.fn();
    const onSaveSubscription = vi.fn(async () => {
      throw new SubscriptionProbeRequestError("源地址当前不可达：DNS 解析或网络连接失败；可尝试饭太硬备用地址", "http://www.饭太硬.net/tv");
    });

    render(
      <SubscriptionSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="subscription"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        subscriptionDraft="http://www.饭太硬.com/tv"
        subscriptionKind="single"
        subscriptionTypeFocusIndex={0}
        subscriptionTypeRefs={{ current: [] }}
        onAddSubscription={vi.fn()}
        onDeleteSubscription={vi.fn()}
        onSaveSubscription={onSaveSubscription}
        onSubscriptionSync={vi.fn()}
        onSubscriptionDraftChange={onSubscriptionDraftChange}
        onSubscriptionEnabledChange={vi.fn()}
        onSubscriptionKindChange={vi.fn()}
        onSubscriptionTest={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "保存默认配置" }));
    const useBackup = await screen.findByRole("button", { name: "使用饭太硬备用地址" });
    expect(screen.getByText("http://www.饭太硬.net/tv")).toBeInTheDocument();
    fireEvent.click(useBackup);
    expect(onSubscriptionDraftChange).toHaveBeenCalledWith("http://www.饭太硬.net/tv");
  });
});
