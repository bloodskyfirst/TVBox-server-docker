import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Episode, LiveChannel, PlaybackSession, PlaybackSkipRule, PlayerStatus } from "../../src/shared/media";
import { PlayerView } from "../../src/tv/PlayerView";
import type { DetailSourceMatch } from "../../src/tv/sourceSwitching";

const episodes: Episode[] = [
  { id: "movie-1:0:0", mediaId: "movie-1", title: "第01集", playUrl: "https://page.example/1", playFrom: "线路一" },
  { id: "movie-1:0:1", mediaId: "movie-1", title: "第02集", playUrl: "https://page.example/2", playFrom: "线路一" },
  { id: "movie-1:0:2", mediaId: "movie-1", title: "第03集", playUrl: "https://page.example/3", playFrom: "线路一" }
];

const session: PlaybackSession = {
  episode: episodes[1],
  item: {
    id: "movie-1",
    sourceId: "source-a",
    title: "电影片",
    tags: ["推荐"]
  },
  lineName: "线路一",
  sourceName: "影视大全",
  startedAt: "2026-06-30T12:00:00.000Z"
};

const status: PlayerStatus = {
  durationSeconds: 3600,
  paused: false,
  positionSeconds: 60,
  running: true,
  url: "https://stream.example/movie.m3u8"
};

const skipRule: PlaybackSkipRule = {
  titleKey: "电影片",
  titleName: "电影片",
  introSeconds: 113,
  outroSeconds: 2520,
  updatedAt: "2026-06-30T11:00:00.000Z"
};

const liveChannel: LiveChannel = {
  group: "央视",
  id: "text:央视:CCTV1综合:0",
  name: "CCTV1综合",
  sourceName: "咪咕",
  url: "https://live.example/cctv1.m3u8"
};

function renderPlayerView(onPlayEpisode = vi.fn()) {
  return {
    onPlayEpisode,
    ...render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    )
  };
}

const sourceMatches: DetailSourceMatch[] = [
  {
    item: {
      id: "backup-1",
      sourceId: "source-b",
      title: "电影片",
      subtitle: "1080P",
      tags: ["备用"]
    },
    sourceId: "source-b",
    sourceName: "备用源"
  }
];

describe("PlayerView", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("auto hides player chrome while playing and wakes it from remote or mouse activity", () => {
    vi.useFakeTimers();
    renderPlayerView();

    const playerRegion = screen.getByRole("region", { name: "播放控制" });
    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    const playerTitle = playerRegion.querySelector(".player-title");
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "false");
    expect(controls).toHaveAttribute("data-visible", "true");
    expect(playerTitle).toHaveAttribute("data-visible", "true");
    expect(screen.queryByLabelText("播放状态")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(controls).toHaveAttribute("data-visible", "false");
    expect(playerTitle).toHaveAttribute("data-visible", "false");
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "true");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "false");
    expect(controls).toHaveAttribute("data-visible", "true");
    expect(playerTitle).toHaveAttribute("data-visible", "true");

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(controls).toHaveAttribute("data-visible", "false");

    fireEvent.keyDown(window, { key: "ContextMenu" });
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "false");
    expect(controls).toHaveAttribute("data-visible", "true");
    expect(playerTitle).toHaveAttribute("data-visible", "true");

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(controls).toHaveAttribute("data-visible", "false");

    fireEvent.keyDown(window, { key: "2" });
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "false");
    expect(controls).toHaveAttribute("data-visible", "true");
    expect(playerTitle).toHaveAttribute("data-visible", "true");

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(controls).toHaveAttribute("data-visible", "false");

    fireEvent.mouseMove(playerRegion);
    expect(playerRegion).toHaveAttribute("data-cursor-hidden", "false");
    expect(controls).toHaveAttribute("data-visible", "true");
    expect(playerTitle).toHaveAttribute("data-visible", "true");
  });

  it("keeps the bottom controls visible when playback is paused", () => {
    vi.useFakeTimers();
    render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        status={{ ...status, paused: true }}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    act(() => {
      vi.advanceTimersByTime(6000);
    });

    expect(controls).toHaveAttribute("data-visible", "true");
    expect(screen.getByLabelText("播放状态")).toHaveTextContent("已暂停");
  });

  it("renders progress above a bottom-pinned horizontally scrollable control strip", () => {
    renderPlayerView();

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    const row = controls.querySelector(".player-control-row");
    const progressLayer = controls.querySelector(".player-progress-layer");
    const actionScroller = controls.querySelector(".player-control-scroll");

    expect(row).toBeInTheDocument();
    expect(progressLayer?.querySelector(".player-progress")).toBeInTheDocument();
    expect(row?.querySelector(".player-progress")).not.toBeInTheDocument();
    expect(actionScroller?.querySelector(".player-controls")).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "返回" })).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "上一集" })).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "下一集" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放选集" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "片头片尾" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放换源" })).not.toBeInTheDocument();
  });

  it("keeps previous and next episode buttons visible but disabled at episode boundaries", () => {
    const onPlayEpisode = vi.fn();
    const firstSession = { ...session, episode: episodes[0] };
    const lastSession = { ...session, episode: episodes[2] };
    const { rerender } = render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={firstSession}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const firstControls = screen.getByRole("group", { name: "播放器控制浮层" });
    const firstPreviousButton = within(firstControls).getByRole("button", { name: "上一集" });
    const firstNextButton = within(firstControls).getByRole("button", { name: "下一集" });
    expect(firstPreviousButton).toBeDisabled();
    expect(firstNextButton).toBeEnabled();
    fireEvent.click(firstPreviousButton);
    expect(onPlayEpisode).not.toHaveBeenCalled();
    fireEvent.click(firstNextButton);
    expect(onPlayEpisode).toHaveBeenCalledWith(episodes[1], 1);

    onPlayEpisode.mockClear();
    rerender(
      <PlayerView
        episodes={episodes}
        message={null}
        session={lastSession}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const lastControls = screen.getByRole("group", { name: "播放器控制浮层" });
    const lastPreviousButton = within(lastControls).getByRole("button", { name: "上一集" });
    const lastNextButton = within(lastControls).getByRole("button", { name: "下一集" });
    expect(lastPreviousButton).toBeEnabled();
    expect(lastNextButton).toBeDisabled();
    fireEvent.click(lastNextButton);
    expect(onPlayEpisode).not.toHaveBeenCalled();
    fireEvent.click(lastPreviousButton);
    expect(onPlayEpisode).toHaveBeenCalledWith(episodes[1], 1);
  });

  it("anchors the volume popover above the volume button with its own elevated layer", () => {
    renderPlayerView();

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    const actionScroller = controls.querySelector(".player-control-scroll");
    fireEvent.click(within(controls).getByRole("button", { name: "音量 100%" }));

    const volumePopover = screen.getByRole("dialog", { name: "音量设置" });
    expect(volumePopover).toHaveClass("player-volume-popover");
    expect(volumePopover).not.toHaveClass("player-floating-drawer");
    expect(volumePopover.parentElement).toHaveClass("player-control-row");
    expect(actionScroller).not.toContainElement(volumePopover);
  });

  it("renders live playback without an in-page video or normal playback status panel", () => {
    render(
      <PlayerView
        liveChannel={liveChannel}
        message={null}
        session={null}
        status={{ durationSeconds: 0, paused: false, positionSeconds: 0, running: true, url: liveChannel.url }}
        onBack={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(screen.queryByLabelText("直播播放 CCTV1综合")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "CCTV1综合" })).toBeInTheDocument();
    expect(screen.queryByLabelText("播放状态")).not.toBeInTheDocument();
    expect(screen.getByLabelText("直播状态")).toHaveTextContent("直播中");
  });

  it("renders live display playback without VOD progress or seek controls", () => {
    render(
      <PlayerView
        liveChannel={liveChannel}
        message={null}
        session={null}
        status={{ durationSeconds: 3, paused: false, positionSeconds: 2, running: true, url: "00000042.ts" }}
        onBack={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    const liveStatus = within(controls).getByLabelText("直播状态");

    expect(liveStatus).toHaveTextContent("直播中");
    expect(liveStatus).toHaveTextContent("CCTV1综合");
    expect(within(controls).queryByLabelText("播放进度")).not.toBeInTheDocument();
    expect(within(controls).queryByRole("slider", { name: "拖动播放进度" })).not.toBeInTheDocument();
    expect(within(controls).queryByText("0:02")).not.toBeInTheDocument();
    expect(within(controls).queryByText("0:03")).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "-10s" })).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "+30s" })).not.toBeInTheDocument();
    expect(screen.queryByText("00000042.ts")).not.toBeInTheDocument();
  });

  it("renders a browser-playable live video surface for console playback", () => {
    render(
      <PlayerView
        liveChannel={liveChannel}
        liveStreamType="hls"
        liveStreamUrl="/api/live/streams/live-1/index.m3u8"
        message={null}
        session={null}
        status={{ durationSeconds: 0, paused: false, positionSeconds: 0, running: true, url: "/api/live/streams/live-1/index.m3u8" }}
        onBack={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(screen.getByLabelText("直播播放 CCTV1综合")).toHaveAttribute("data-stream-src", "/api/live/streams/live-1/index.m3u8");
    expect(screen.getByLabelText("直播播放 CCTV1综合")).toHaveAttribute("data-playback-type", "hls");
  });

  it("renders a browser-playable movie video surface for console playback", () => {
    render(
      <PlayerView
        browserStreamUrl="/api/live/streams/movie-stream/index.m3u8"
        browserStreamType="hls"
        episodes={episodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-stream-src", "/api/live/streams/movie-stream/index.m3u8");
    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-playback-type", "hls");
    expect(screen.getByRole("heading", { name: "电影片" })).toBeInTheDocument();
  });

  it("passes direct MP4 playback type to the browser video surface", () => {
    render(
      <PlayerView
        browserStreamType="mp4"
        browserStreamUrl="/api/player/proxy/movie.mp4"
        episodes={episodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(screen.getByLabelText("影视播放 电影片")).toHaveAttribute("data-playback-type", "mp4");
  });

  it("shows a Bilibili-like recoverable error panel with retry, source switch and back actions", () => {
    const onBack = vi.fn();
    const onRetry = vi.fn();
    const onSelectSourceMatch = vi.fn();
    render(
      <PlayerView
        episodes={episodes}
        failure={{
          title: "解析失败",
          message: "未取得可播放地址，请查看具体原因",
          detail: "源返回空播放地址"
        }}
        message={null}
        session={session}
        sourceMatches={sourceMatches}
        status={{ ...status, running: false, durationSeconds: 0, positionSeconds: 0, url: "" }}
        onBack={onBack}
        onPlayEpisode={vi.fn()}
        onRetry={onRetry}
        onSeek={vi.fn()}
        onSelectSourceMatch={onSelectSourceMatch}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const alert = screen.getByRole("alert", { name: "解析失败" });
    expect(within(alert).getByText("未取得可播放地址，请查看具体原因")).toBeInTheDocument();
    expect(within(alert).getByText("源返回空播放地址")).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    fireEvent.click(within(alert).getByRole("button", { name: "换源" }));
    fireEvent.click(within(alert).getByRole("button", { name: "返回" }));

    expect(onRetry).toHaveBeenCalledOnce();
    expect(onSelectSourceMatch).toHaveBeenCalledWith(sourceMatches[0]);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("starts the requested cloud login from the player and shows its QR code", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/actions/execute")) {
        return Response.json({
          result: {
            interaction: {
              imageDataUrl: "data:image/png;base64,cXI=",
              kind: "qr",
              sessionId: "cloud_session_quark",
              viewportHeight: 400,
              viewportWidth: 400
            },
            message: "请使用夸克 App 扫码登录。"
          }
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PlayerView
        failure={{
          detail: "需要先登录夸克网盘。",
          loginChallenge: {
            action: "baotvbox-cloud-login:quark",
            mode: "qr",
            provider: "quark",
            providerName: "夸克"
          },
          message: "请完成夸克登录后继续播放",
          title: "需要登录夸克"
        }}
        message={null}
        session={session}
        status={{ ...status, running: false }}
        onBack={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(await screen.findByRole("img", { name: "夸克登录二维码" })).toHaveAttribute("src", "data:image/png;base64,cXI=");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sources/source-a/actions/execute",
      expect.objectContaining({ body: JSON.stringify({ action: "baotvbox-cloud-login:quark" }), method: "POST" })
    );
    expect(screen.getByText("请使用夸克 App 扫码登录。")).toBeInTheDocument();
  });

  it("does not request a second QR code when the parent recreates the retry callback", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/actions/execute")) {
        return Response.json({
          result: {
            interaction: {
              imageDataUrl: "data:image/png;base64,cXI=",
              kind: "qr",
              sessionId: "cloud_session_quark",
              viewportHeight: 400,
              viewportWidth: 400
            },
            message: "请使用夸克 App 扫码登录。"
          }
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const failure = {
      loginChallenge: {
        action: "baotvbox-cloud-login:quark",
        mode: "qr" as const,
        provider: "quark" as const,
        providerName: "夸克"
      },
      message: "请完成夸克登录后继续播放",
      title: "需要登录夸克"
    };
    const commonProps = {
      failure,
      message: null,
      session,
      status: { ...status, running: false },
      onBack: vi.fn(),
      onSeek: vi.fn(),
      onStop: vi.fn(),
      onTogglePause: vi.fn()
    };
    const { rerender } = render(<PlayerView {...commonProps} onRetry={vi.fn()} />);

    expect(await screen.findByRole("img", { name: "夸克登录二维码" })).toBeInTheDocument();
    rerender(<PlayerView {...commonProps} onRetry={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/actions/execute"))).toHaveLength(1);
  });

  it("polls only the QR session status and retries the current playback after login succeeds", async () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/actions/execute")) {
        return Response.json({
          result: {
            interaction: {
              imageDataUrl: "data:image/png;base64,cXI=",
              kind: "qr",
              sessionId: "cloud_session_quark",
              viewportHeight: 400,
              viewportWidth: 400
            },
            message: "请使用夸克 App 扫码登录。"
          }
        });
      }
      if (url.includes("/actions/interact")) {
        return Response.json({ result: { message: "夸克登录成功，已安全保存播放凭证。" } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PlayerView
        failure={{
          loginChallenge: {
            action: "baotvbox-cloud-login:quark",
            mode: "qr",
            provider: "quark",
            providerName: "夸克"
          },
          message: "请完成夸克登录后继续播放",
          title: "需要登录夸克"
        }}
        message={null}
        session={session}
        status={{ ...status, running: false }}
        onBack={vi.fn()}
        onRetry={onRetry}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("img", { name: "夸克登录二维码" })).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sources/source-a/actions/interact",
      expect.objectContaining({
        body: JSON.stringify({ command: { type: "refresh" }, sessionId: "cloud_session_quark" }),
        method: "POST"
      })
    );
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("plays previous and next episodes from the compact controls", () => {
    const { onPlayEpisode } = renderPlayerView();

    fireEvent.click(screen.getByRole("button", { name: "上一集" }));
    fireEvent.click(screen.getByRole("button", { name: "下一集" }));

    expect(onPlayEpisode).toHaveBeenNthCalledWith(1, episodes[0], 0);
    expect(onPlayEpisode).toHaveBeenNthCalledWith(2, episodes[2], 2);
  });

  it("opens an episode selector overlay and marks the current episode", () => {
    const { onPlayEpisode } = renderPlayerView();
    const controls = screen.getByRole("group", { name: "播放器控制浮层" });

    fireEvent.click(within(controls).getByRole("button", { name: "选集" }));

    const dialog = screen.getByRole("dialog", { name: "选集" });
    expect(dialog).toHaveClass("player-episode-dialog");
    expect(within(dialog).getByRole("button", { name: "播放 第02集 当前播放" })).toHaveAttribute("data-current", "true");
    expect(within(dialog).getByText("播放中")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "播放 第03集" }));

    expect(onPlayEpisode).toHaveBeenCalledWith(episodes[2], 2);
    expect(screen.queryByRole("dialog", { name: "选集" })).not.toBeInTheDocument();
  });

  it("switches lines separately and keeps the current episode number", () => {
    const multiLineEpisodes: Episode[] = [
      ...episodes.slice(0, 2),
      { id: "movie-1:1:0", mediaId: "movie-1", title: "第01集", playUrl: "https://two.example/1", playFrom: "线路二" },
      { id: "movie-1:1:1", mediaId: "movie-1", title: "第02集", playUrl: "https://two.example/2", playFrom: "线路二" }
    ];
    const onPlayEpisode = vi.fn();
    render(
      <PlayerView
        episodes={multiLineEpisodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controls).getByRole("button", { name: "线路 线路一" }));

    const lineDialog = screen.getByRole("dialog", { name: "线路选择" });
    expect(within(lineDialog).getByRole("button", { name: "当前线路 线路一 2 集" })).toHaveAttribute("data-active", "true");
    fireEvent.click(within(lineDialog).getByRole("button", { name: "切换线路到 线路二 2 集" }));

    expect(onPlayEpisode).toHaveBeenCalledWith(multiLineEpisodes[3], 3);
    expect(screen.queryByRole("dialog", { name: "线路选择" })).not.toBeInTheDocument();
  });

  it("limits episode selection and previous or next controls to the current line", () => {
    const multiLineEpisodes: Episode[] = [
      ...episodes.slice(0, 2),
      { id: "movie-1:1:0", mediaId: "movie-1", title: "第01集", playUrl: "https://two.example/1", playFrom: "线路二" },
      { id: "movie-1:1:1", mediaId: "movie-1", title: "第02集", playUrl: "https://two.example/2", playFrom: "线路二" }
    ];
    const onPlayEpisode = vi.fn();
    render(
      <PlayerView
        episodes={multiLineEpisodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controls).getByRole("button", { name: "选集" }));

    const episodeDialog = screen.getByRole("dialog", { name: "选集" });
    expect(within(episodeDialog).getAllByRole("button", { name: /播放 第/ })).toHaveLength(2);
    fireEvent.click(within(episodeDialog).getByRole("button", { name: "播放 第01集" }));
    fireEvent.click(within(controls).getByRole("button", { name: "上一集" }));

    expect(onPlayEpisode).toHaveBeenNthCalledWith(1, multiLineEpisodes[0], 0);
    expect(onPlayEpisode).toHaveBeenNthCalledWith(2, multiLineEpisodes[0], 0);
  });

  it("collapses source matches into a source drawer and selects another source", () => {
    const onSelectSourceMatch = vi.fn();
    render(
      <PlayerView
        episodes={episodes}
        isLoadingSourceMatches={false}
        message={null}
        session={session}
        sourceMatchError={null}
        sourceMatches={sourceMatches}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onSelectSourceMatch={onSelectSourceMatch}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    expect(within(controls).getByRole("button", { name: "源 影视大全" })).toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "换源到 备用源 电影片" })).not.toBeInTheDocument();

    fireEvent.click(within(controls).getByRole("button", { name: "源 影视大全" }));
    const drawer = screen.getByRole("dialog", { name: "源选择" });
    expect(drawer).toHaveClass("player-source-popover");
    expect(drawer.parentElement).toHaveClass("player-control-row");
    expect(within(drawer).getByRole("button", { name: "当前源 影视大全 线路一" })).toHaveAttribute("data-active", "true");
    fireEvent.click(within(drawer).getByRole("button", { name: "换源到 备用源 电影片" }));

    expect(onSelectSourceMatch).toHaveBeenCalledWith(sourceMatches[0]);
    expect(screen.queryByRole("dialog", { name: "源选择" })).not.toBeInTheDocument();
  });

  it("renders resumed playback progress relative to the session start and seeks with absolute seconds", () => {
    const onSeekTo = vi.fn();
    render(
      <PlayerView
        episodes={episodes}
        message={null}
        progressBaseSeconds={420}
        session={session}
        status={{ ...status, durationSeconds: 3600, positionSeconds: 421 }}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onSeekTo={onSeekTo}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const progress = screen.getByLabelText("播放进度");
    expect(progress).toHaveTextContent("0:01");
    expect(progress).toHaveTextContent("53:00");
    expect(within(progress).queryByText("7:01")).not.toBeInTheDocument();

    const slider = within(progress).getByRole("slider", { name: "拖动播放进度" });
    fireEvent.change(slider, { target: { value: "120" } });

    const preview = screen.getByRole("status", { name: "拖动预览" });
    expect(preview).toHaveTextContent("2:00");
    expect(within(preview).getByLabelText("拖动截图预览")).toBeInTheDocument();

    fireEvent.mouseUp(slider);
    expect(onSeekTo).toHaveBeenCalledWith(540);
  });

  it("opens a volume drawer and changes volume by 10 percent steps", () => {
    const onVolumeChange = vi.fn();
    render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        status={status}
        volumePercent={80}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
        onVolumeChange={onVolumeChange}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controls).getByRole("button", { name: "音量 80%" }));

    const drawer = screen.getByRole("dialog", { name: "音量设置" });
    const lowerVolumeButton = within(drawer).getByRole("button", { name: "音量降低" });
    const raiseVolumeButton = within(drawer).getByRole("button", { name: "音量提高" });
    expect(lowerVolumeButton).toHaveTextContent("-");
    expect(raiseVolumeButton).toHaveTextContent("+");
    expect(raiseVolumeButton).toHaveFocus();

    fireEvent.click(lowerVolumeButton);
    fireEvent.click(raiseVolumeButton);

    expect(onVolumeChange).toHaveBeenNthCalledWith(1, 70);
    expect(onVolumeChange).toHaveBeenNthCalledWith(2, 90);
  });

  it("shows skip rule record buttons and records current playback time", () => {
    const onRecordIntro = vi.fn();
    const onRecordOutro = vi.fn();
    const onToggleSkipEnabled = vi.fn();

    render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        skipRule={skipRule}
        status={status}
        isSkipEnabled={false}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRecordIntro={onRecordIntro}
        onRecordOutro={onRecordOutro}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onToggleSkipEnabled={onToggleSkipEnabled}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    expect(within(controls).getByRole("button", { name: "片头 1:53" })).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "片尾 42:00" })).toBeInTheDocument();
    expect(within(controls).getByRole("switch", { name: "跳过 关" })).toHaveAttribute("aria-checked", "false");
    expect(within(controls).queryByRole("button", { name: "记录片头" })).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "记录片尾" })).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "清除片头" })).not.toBeInTheDocument();

    fireEvent.click(within(controls).getByRole("button", { name: "片头 1:53" }));
    fireEvent.click(within(controls).getByRole("button", { name: "片尾 42:00" }));
    fireEvent.click(within(controls).getByRole("switch", { name: "跳过 关" }));

    expect(onRecordIntro).toHaveBeenCalledWith(60);
    expect(onRecordOutro).toHaveBeenCalledWith(60);
    expect(onToggleSkipEnabled).toHaveBeenCalledOnce();
  });

  it("shows 00:00 record buttons before a title has skip rules", () => {
    render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        status={status}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    expect(within(controls).getByRole("button", { name: "片头 00:00" })).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "片尾 00:00" })).toBeInTheDocument();
  });

  it("auto skips intro and outro only when skip is enabled", () => {
    const onSkipIntro = vi.fn();
    const onSkipOutro = vi.fn();

    const { rerender } = render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        skipRule={skipRule}
        status={{ ...status, positionSeconds: 2 }}
        isSkipEnabled={false}
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onSkipIntro={onSkipIntro}
        onSkipOutro={onSkipOutro}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(onSkipIntro).not.toHaveBeenCalled();

    rerender(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        skipRule={skipRule}
        status={{ ...status, positionSeconds: 2 }}
        isSkipEnabled
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onSkipIntro={onSkipIntro}
        onSkipOutro={onSkipOutro}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(onSkipIntro).toHaveBeenCalledWith(113);

    rerender(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        skipRule={skipRule}
        status={{ ...status, positionSeconds: 2520 }}
        isSkipEnabled
        onBack={vi.fn()}
        onPlayEpisode={vi.fn()}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onSkipIntro={onSkipIntro}
        onSkipOutro={onSkipOutro}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    expect(onSkipOutro).toHaveBeenCalledWith(3600);
  });

  it("shows next episode action near the saved outro time", () => {
    const onPlayEpisode = vi.fn();

    render(
      <PlayerView
        episodes={episodes}
        message={null}
        session={session}
        skipRule={skipRule}
        status={{ ...status, positionSeconds: 2500 }}
        onBack={vi.fn()}
        onPlayEpisode={onPlayEpisode}
        onRetry={vi.fn()}
        onSeek={vi.fn()}
        onStop={vi.fn()}
        onTogglePause={vi.fn()}
      />
    );

    const controls = screen.getByRole("group", { name: "播放器控制浮层" });
    fireEvent.click(within(controls).getByRole("button", { name: "下一集" }));

    expect(within(controls).queryByRole("button", { name: "跳过片尾" })).not.toBeInTheDocument();
    expect(onPlayEpisode).toHaveBeenCalledWith(episodes[2], 2);
  });
});
