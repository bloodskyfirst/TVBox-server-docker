import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Source } from "../../src/shared/media";
import { HomeView } from "../../src/tv/HomeView";
import type { HomeShelfContent } from "../../src/tv/useMediaCatalog";

const shelf: HomeShelfContent = {
  categoryId: "movie",
  categoryName: "电影",
  error: null,
  id: "system:movies",
  isConfigured: false,
  isDefault: true,
  isLoading: false,
  items: [],
  name: "影视",
  sourceId: "guard-source",
  subscriptionId: "default"
};

function renderHomeView(sources: Source[]) {
  render(
    <HomeView
      categories={[]}
      favorites={[]}
      focusIndex={0}
      homeFocusArea="shelfSources"
      homeCategoryTabRefs={{ current: [] }}
      homeShelves={[shelf]}
      homeSourceTabRefs={{ current: [] }}
      homeShelfTabRefs={{ current: [] }}
      itemRefs={{ current: [] }}
      isLoadingRecommendations={false}
      selectedHomeShelfIndex={0}
      selectedSourceId="guard-source"
      selectedSubscriptionId="default"
      sources={sources}
      tileRefs={{ current: [] }}
      tiles={[]}
      onFocusTile={vi.fn()}
      onOpenHomeItem={vi.fn()}
      onSelectHomeCategory={vi.fn()}
      onSelectHomeShelf={vi.fn()}
      onSelectHomeSource={vi.fn()}
    />
  );
}

describe("HomeView", () => {
  it("marks a source whose latest playback resolve failed", () => {
    renderHomeView([
      {
        enabled: true,
        id: "guard-source",
        lastResolveError: "当前源疑似与 x86 Android Spider 兼容层不兼容",
        name: "热播",
        subscriptionId: "default",
        type: "tvbox2"
      }
    ]);

    const sourceTab = screen.getByRole("tab", { name: "热播 · 异常" });
    expect(sourceTab).toHaveAttribute("data-health", "failed");
    expect(within(sourceTab).getByText("异常")).toHaveAttribute("title", "当前源疑似与 x86 Android Spider 兼容层不兼容");
  });

  it("does not mark a healthy source", () => {
    renderHomeView([
      {
        enabled: true,
        id: "guard-source",
        name: "急救",
        subscriptionId: "default",
        type: "tvbox2"
      }
    ]);

    const sourceTab = screen.getByRole("tab", { name: "急救" });
    expect(sourceTab).not.toHaveAttribute("data-health");
    expect(within(sourceTab).queryByText("异常")).not.toBeInTheDocument();
  });
});
