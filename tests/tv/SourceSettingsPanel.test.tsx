import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Source } from "../../src/shared/media";
import type { Subscription } from "../../src/shared/settings";
import { SourceSettingsPanel } from "../../src/tv/SourceSettingsPanel";

const subscriptions: Subscription[] = [
  {
    enabled: true,
    healthStatus: "healthy",
    id: "default",
    kind: "single",
    lastSyncAt: "2026-07-07T10:00:00.000Z",
    name: "默认订阅",
    type: "tvbox2",
    url: "https://example.com/default.json"
  },
  {
    enabled: true,
    healthStatus: "unknown",
    id: "kids",
    kind: "single",
    lastSyncAt: "",
    name: "儿童订阅",
    type: "tvbox2",
    url: "https://example.com/kids.json"
  }
];

const sources: Source[] = [
  {
    enabled: true,
    favorite: false,
    id: "source-a",
    name: "影视大全",
    qualityScore: 91,
    subscriptionId: "default",
    type: "tvbox2"
  },
  {
    enabled: true,
    favorite: true,
    id: "kids-source",
    name: "儿童动画源",
    qualityScore: 82,
    subscriptionId: "kids",
    type: "tvbox2"
  }
];

const batchSources: Source[] = [
  ...sources,
  {
    enabled: true,
    favorite: false,
    id: "slow-source",
    name: "慢速源",
    qualityScore: 36,
    subscriptionId: "kids",
    type: "tvbox2"
  }
];

describe("SourceSettingsPanel", () => {
  it("filters visible sources by subscription and exposes protocol filters", () => {
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByRole("group", { name: "默认订阅 TVBox2 1 个源" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "儿童订阅 TVBox2 1 个源" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    const subscriptionFilter = screen.getByRole("combobox", { name: "订阅筛选" });
    fireEvent.change(subscriptionFilter, { target: { value: "kids" } });

    expect(screen.queryByText("影视大全")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "源 儿童动画源" })).toBeInTheDocument();
    expect(screen.getByText("质量 82")).toBeInTheDocument();
    expect(subscriptionFilter).toHaveValue("kids");

    expect(screen.getByRole("combobox", { name: "协议筛选" })).toHaveValue("all");
  });

  it("keeps compact filters on the left and the search field as the last toolbar control", () => {
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={sources}
        subscriptions={subscriptions}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    const toolbar = screen.getByLabelText("内容源筛选工具");
    expect(within(toolbar).getByRole("searchbox", { name: "搜索源" })).toBeInTheDocument();
    expect(within(toolbar).getByText("状态")).toBeInTheDocument();
    expect(within(toolbar).getByText("订阅")).toBeInTheDocument();
    expect(within(toolbar).getByText("协议")).toBeInTheDocument();
    expect(within(toolbar).getByText("用途")).toBeInTheDocument();
    expect(within(screen.getByLabelText("状态筛选")).getByRole("button", { name: "启用" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("combobox", { name: "订阅筛选" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("combobox", { name: "协议筛选" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("combobox", { name: "用途筛选" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "重置内容源筛选" })).toBeInTheDocument();
    expect(toolbar.lastElementChild).toContainElement(within(toolbar).getByRole("searchbox", { name: "搜索源" }));
  });

  it("filters media and TVBox tool sources by purpose", () => {
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={[
          { ...sources[0], contentKind: "vod" },
          { ...sources[0], contentKind: "utility", id: "MDrive", name: "我的云盘┃我配置" }
        ]}
        subscriptions={subscriptions}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    fireEvent.change(screen.getByRole("combobox", { name: "用途筛选" }), { target: { value: "utility" } });
    fireEvent.click(screen.getByRole("button", { name: "展开订阅 默认订阅" }));
    expect(screen.getByRole("article", { name: "源 我的云盘┃我配置" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "源 影视大全" })).not.toBeInTheDocument();
  });

  it("links status and subscription filters and resets a selection that no longer has matches", async () => {
    const disabledSubscription: Subscription = {
      enabled: true,
      healthStatus: "healthy",
      id: "disabled-only",
      kind: "single",
      lastSyncAt: "",
      name: "仅停用源订阅",
      type: "tvbox2",
      url: "https://example.com/disabled.json"
    };
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={[
          ...sources,
          {
            enabled: false,
            id: "disabled-source",
            name: "停用源",
            subscriptionId: disabledSubscription.id,
            type: "tvbox2"
          }
        ]}
        subscriptions={[...subscriptions, disabledSubscription]}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    const subscriptionFilter = screen.getByRole("combobox", { name: "订阅筛选" });
    expect(within(subscriptionFilter).getByRole("option", { name: "仅停用源订阅（1）" })).toBeInTheDocument();
    fireEvent.change(subscriptionFilter, { target: { value: disabledSubscription.id } });
    expect(subscriptionFilter).toHaveValue(disabledSubscription.id);

    fireEvent.click(within(screen.getByLabelText("状态筛选")).getByRole("button", { name: "启用" }));

    await waitFor(() => expect(subscriptionFilter).toHaveValue("all"));
    expect(within(subscriptionFilter).queryByRole("option", { name: "仅停用源订阅（1）" })).not.toBeInTheDocument();
    expect(within(subscriptionFilter).getByRole("option", { name: "默认订阅（1）" })).toBeInTheDocument();
    expect(within(subscriptionFilter).getByRole("option", { name: "儿童订阅（1）" })).toBeInTheDocument();
  });

  it("shows Android runtime and special content-kind tags", () => {
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={[
          {
            ...sources[0],
            contentKind: "magnet",
            runtime: "android-spider"
          }
        ]}
        subscriptions={subscriptions}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开订阅 默认订阅" }));
    const row = screen.getByRole("article", { name: "源 影视大全" });
    expect(within(row).getByText("Android Spider")).toBeInTheDocument();
    expect(within(row).getByText("磁力")).toBeInTheDocument();
  });

  it("renders no more than fifty rows for one expanded subscription and pages the rest", () => {
    const manySources: Source[] = Array.from({ length: 55 }, (_, index) => ({
      enabled: true,
      id: `source-${index + 1}`,
      name: `内容源 ${index + 1}`,
      subscriptionId: "default",
      type: "tvbox2"
    }));
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={manySources}
        subscriptions={[subscriptions[0]]}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开订阅 默认订阅" }));
    expect(screen.getAllByRole("article")).toHaveLength(50);
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一页 默认订阅" }));
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("keeps full accessible action names while removing repeated source names from visible button text", () => {
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={[sources[0]]}
        subscriptions={[subscriptions[0]]}
        onActionCountChange={vi.fn()}
        onChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开订阅 默认订阅" }));
    const row = screen.getByRole("article", { name: "源 影视大全" });
    expect(within(row).getByRole("button", { name: "停用 影视大全" })).toHaveTextContent(/^停用$/);
    expect(within(row).getByRole("button", { name: "置顶 影视大全" })).toHaveTextContent(/^置顶$/);
    expect(within(row).getByRole("button", { name: "设为常用 影视大全" })).toHaveTextContent(/^常用$/);
    expect(within(row).queryByText("默认订阅")).not.toBeInTheDocument();
    expect(within(row).queryByText("TVBox2")).not.toBeInTheDocument();
  });

  it("omits broad batch actions and keeps subscription group toggles", () => {
    const onChange = vi.fn();
    render(
      <SourceSettingsPanel
        actionFocusIndex={0}
        actionRefs={{ current: [] }}
        focusArea="sources"
        message={null}
        sources={batchSources}
        subscriptions={subscriptions}
        onActionCountChange={vi.fn()}
        onChange={onChange}
      />
    );

    expect(screen.queryByRole("button", { name: "停用慢源" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "只启用常用源" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "停用订阅 儿童订阅" }));
    expect(onChange).toHaveBeenCalledWith({ sourceId: "kids-source", subscriptionId: "kids", enabled: false });
    expect(onChange).toHaveBeenCalledWith({ sourceId: "slow-source", subscriptionId: "kids", enabled: false });
  });
});
