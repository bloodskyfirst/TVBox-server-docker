import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { MediaDetail, Source } from "../../src/shared/media";
import type { Subscription } from "../../src/shared/settings";
import { DetailView } from "../../src/tv/DetailView";
import { groupEpisodesByLine } from "../../src/tv/episodeLines";
import type { DetailSourceMatch } from "../../src/tv/sourceSwitching";

const detail: MediaDetail = {
  actor: "演员甲 / 演员乙",
  area: "中国大陆",
  director: "导演甲",
  id: "movie-a",
  sourceId: "source-a",
  subscriptionId: "default",
  title: "电影片",
  subtitle: "2026",
  description: "测试影片",
  tags: ["电影"],
  episodes: [
    {
      id: "ep-1",
      mediaId: "movie-a",
      playFrom: "嘟嘟原2",
      playUrl: "https://example.com/movie.m3u8",
      title: "第 1 集"
    }
  ]
};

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
  }
];

const sources: Source[] = [
  {
    enabled: true,
    id: "source-a",
    name: "正片源",
    subscriptionId: "default",
    type: "tvbox2"
  }
];

const sourceMatches: Array<
  DetailSourceMatch & {
    episodeCount: number;
    episodeMatchCount: number;
    episodeMatchTotal: number;
    lastAvailableAt: string;
    resolveSuccessRate: number;
    sourceQualityScore: number;
    sourceSubscriptionId: string;
    sourceType: "tvbox2";
  }
> = [
  {
    item: {
      id: "movie-b",
      sourceId: "source-b",
      subscriptionId: "default",
      title: "电影片",
      subtitle: "1080P",
      tags: ["电影"]
    },
    episodeCount: 1,
    episodeMatchCount: 1,
    episodeMatchTotal: 1,
    lastAvailableAt: "2026-07-07T10:30:00.000Z",
    resolveSuccessRate: 0.75,
    sourceId: "source-b",
    sourceName: "备用源",
    sourceQualityScore: 82,
    sourceSubscriptionId: "default",
    sourceType: "tvbox2"
  }
];

function refs() {
  return { current: [] };
}

function renderDetailView() {
  return render(
    <DetailView
      actionFocusIndex={0}
      actionRefs={refs()}
      backLabel="返回"
      detail={detail}
      detailFocusArea="sources"
      focusIndex={0}
      isEpisodeSelectionMode={false}
      isFavorite={false}
      isLoadingSourceMatches={false}
      itemRefs={refs()}
      playbackProgress={[]}
      playbackStatus="待播放"
      selectedEpisodeIds={[]}
      sourceMatchError={null}
      sourceMatchRefs={refs()}
      sourceMatches={sourceMatches}
      sources={sources}
      subscriptions={subscriptions}
      onAddSelectedToQueue={vi.fn()}
      onBack={vi.fn()}
      onClearEpisodeSelection={vi.fn()}
      onEnterEpisodeSelectionMode={vi.fn()}
      onFocusAction={vi.fn()}
      onOpenQueue={vi.fn()}
      onPlayEpisode={vi.fn()}
      onSelectSourceMatch={vi.fn()}
      onToggleEpisodeSelection={vi.fn()}
      onToggleFavorite={vi.fn()}
    />
  );
}

describe("DetailView", () => {
  it("shows subscription protocol and quality labels on source matches", () => {
    renderDetailView();

    const matchButton = screen.getByRole("button", { name: "换源到 备用源 电影片" });
    expect(within(matchButton).getByText("默认订阅")).toBeInTheDocument();
    expect(within(matchButton).getByText("TVBox2")).toBeInTheDocument();
    expect(within(matchButton).getByText("质量 82")).toBeInTheDocument();
  });

  it("shows TVBox actor, director, and area metadata", () => {
    renderDetailView();

    const credits = screen.getByLabelText("影片资料");
    expect(within(credits).getByText("演员甲 / 演员乙")).toBeInTheDocument();
    expect(within(credits).getByText("导演甲")).toBeInTheDocument();
    expect(within(credits).getByText("中国大陆")).toBeInTheDocument();
  });

  it("shows current playable version tags", () => {
    renderDetailView();

    const versionRegion = screen.getByRole("region", { name: "当前版本" });
    expect(within(versionRegion).getByText("默认订阅")).toBeInTheDocument();
    expect(within(versionRegion).getByText("正片源")).toBeInTheDocument();
    expect(within(versionRegion).getByText("TVBox2")).toBeInTheDocument();
    expect(within(versionRegion).getByText("1 集")).toBeInTheDocument();
  });

  it("shows the play route separately from the episode title", () => {
    renderDetailView();

    const linesRegion = screen.getByRole("region", { name: "播放线路" });
    expect(within(linesRegion).getByRole("button", { name: "线路 嘟嘟原2 1 集 当前选择" })).toBeInTheDocument();
    const episodeButton = screen.getByRole("button", { name: "第 1 集" });
    expect(within(episodeButton).queryByText("线路：嘟嘟原2")).not.toBeInTheDocument();
    expect(within(episodeButton).getByText("第 1 集")).toBeInTheDocument();
  });

  it("lists playable versions for the current detail and matching sources", () => {
    renderDetailView();

    const versionsRegion = screen.getByRole("region", { name: "可播放版本" });
    expect(within(versionsRegion).getByText("当前可播")).toBeInTheDocument();
    expect(within(versionsRegion).getByText("正片源")).toBeInTheDocument();
    expect(within(versionsRegion).getByRole("button", { name: "换源到 备用源 电影片" })).toBeInTheDocument();
    expect(within(versionsRegion).getByText("质量 82")).toBeInTheDocument();
    expect(within(versionsRegion).getByText("匹配 1/1 集")).toBeInTheDocument();
    expect(within(versionsRegion).getByText("1080P")).toBeInTheDocument();
    expect(within(versionsRegion).getByText("成功率 75%")).toBeInTheDocument();
    expect(within(versionsRegion).getByText("最近可用 2026-07-07")).toBeInTheDocument();
  });

  it("shows source, line, and episodes as separate levels", () => {
    const multiLineDetail: MediaDetail = {
      ...detail,
      episodes: [
        {
          id: "ep-one-1",
          mediaId: "movie-a",
          playFrom: "线路一",
          playUrl: "https://one.example/1.m3u8",
          title: "第 1 集"
        },
        {
          id: "ep-one-2",
          mediaId: "movie-a",
          playFrom: "线路一",
          playUrl: "https://one.example/2.m3u8",
          title: "第 2 集"
        },
        {
          id: "ep-two-1",
          mediaId: "movie-a",
          playFrom: "线路二",
          playUrl: "https://two.example/1.m3u8",
          title: "第 1 集"
        },
        {
          id: "ep-two-2",
          mediaId: "movie-a",
          playFrom: "线路二",
          playUrl: "https://two.example/2.m3u8",
          title: "第 2 集"
        }
      ]
    };

    function LineDetailHarness() {
      const lines = groupEpisodesByLine(multiLineDetail.episodes);
      const [selectedLineId, setSelectedLineId] = useState(lines[0]!.id);
      const selectedLine = lines.find((line) => line.id === selectedLineId) ?? lines[0]!;
      return (
        <DetailView
          actionFocusIndex={0}
          actionRefs={refs()}
          backLabel="返回"
          detail={multiLineDetail}
          detailFocusArea="lines"
          episodeEntries={selectedLine.entries}
          episodeLines={lines}
          focusIndex={0}
          isEpisodeSelectionMode={false}
          isFavorite={false}
          isLoadingSourceMatches={false}
          itemRefs={refs()}
          lineRefs={refs()}
          playbackProgress={[]}
          playbackStatus="待播放"
          selectedEpisodeIds={[]}
          selectedLineId={selectedLineId}
          sourceMatchError={null}
          sourceMatchRefs={refs()}
          sourceMatches={[]}
          sources={sources}
          subscriptions={subscriptions}
          onAddSelectedToQueue={vi.fn()}
          onBack={vi.fn()}
          onClearEpisodeSelection={vi.fn()}
          onEnterEpisodeSelectionMode={vi.fn()}
          onFocusAction={vi.fn()}
          onOpenQueue={vi.fn()}
          onPlayEpisode={vi.fn()}
          onSelectLine={(line) => setSelectedLineId(line.id)}
          onSelectSourceMatch={vi.fn()}
          onToggleEpisodeSelection={vi.fn()}
          onToggleFavorite={vi.fn()}
        />
      );
    }

    render(<LineDetailHarness />);

    expect(screen.getByRole("region", { name: "可播放版本" })).toBeInTheDocument();
    const linesRegion = screen.getByRole("region", { name: "播放线路" });
    expect(within(linesRegion).getByRole("button", { name: "线路 线路一 2 集 当前选择" })).toBeInTheDocument();
    expect(within(linesRegion).getByRole("button", { name: "线路 线路二 2 集" })).toBeInTheDocument();

    const episodesRegion = screen.getByRole("region", { name: "播放剧集" });
    expect(within(episodesRegion).getAllByRole("button")).toHaveLength(2);
    expect(within(episodesRegion).queryByText("线路：线路一")).not.toBeInTheDocument();

    fireEvent.click(within(linesRegion).getByRole("button", { name: "线路 线路二 2 集" }));

    expect(within(linesRegion).getByRole("button", { name: "线路 线路二 2 集 当前选择" })).toBeInTheDocument();
    expect(within(episodesRegion).getAllByRole("button")).toHaveLength(2);
    expect(within(episodesRegion).getByRole("button", { name: "第 1 集" })).toHaveAttribute("data-episode-id", "ep-two-1");
  });
});
