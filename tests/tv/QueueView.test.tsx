import { fireEvent, render, screen, within } from "@testing-library/react";
import type { MutableRefObject, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PlaybackPlaylistState, PlaybackQueue, Source } from "../../src/shared/media";
import { QueueView } from "../../src/tv/QueueView";

vi.mock("../../src/tv/PinyinSearchInputProvider", () => ({
  PinyinSearchInputProvider: ({ children }: { children: ReactNode }) => (
    <div className="pinyin-search-input-provider" data-pinyin-state="disabled">
      {children}
    </div>
  )
}));

function queue(): PlaybackQueue {
  return {
    currentIndex: 0,
    items: [
      {
        addedAt: "2026-07-04T12:00:00.000Z",
        episodeId: "movie-a:0:0",
        episodeTitle: "第01集",
        id: "default:source-a:movie-a:movie-a:0:0",
        mediaId: "movie-a",
        playFrom: "高清",
        playUrl: "https://page.example/movie-a",
        sourceId: "source-a",
        sourceName: "稳定源",
        title: "电影 A"
      },
      {
        addedAt: "2026-07-04T12:10:00.000Z",
        episodeId: "movie-b:0:0",
        episodeTitle: "第01集",
        id: "default:source-b:movie-b:movie-b:0:0",
        mediaId: "movie-b",
        playFrom: "普通",
        playUrl: "https://page.example/movie-b",
        sourceId: "source-b",
        sourceName: "失效源",
        title: "电影 B"
      }
    ],
    mode: "sequence",
    updatedAt: "2026-07-04T12:00:00.000Z"
  };
}

function sources(): Source[] {
  return [
    {
      enabled: true,
      id: "source-a",
      name: "稳定源",
      qualityScore: 92,
      resolveFailureCount: 0,
      resolveSuccessCount: 8,
      type: "tvbox2"
    },
    {
      enabled: true,
      id: "source-b",
      lastResolveError: "解析地址失效",
      name: "失效源",
      qualityScore: 18,
      resolveFailureCount: 3,
      resolveSuccessCount: 0,
      type: "tvbox2"
    }
  ];
}

function playlists(): PlaybackPlaylistState {
  return {
    currentPlaylistId: "default",
    playlists: [
      {
        ...queue(),
        id: "default",
        name: "默认播放列表",
        createdAt: "2026-07-04T12:00:00.000Z"
      },
      {
        ...queue(),
        id: "kids",
        name: "儿童歌单",
        createdAt: "2026-07-04T12:10:00.000Z"
      }
    ],
    updatedAt: "2026-07-04T12:10:00.000Z"
  };
}

describe("QueueView", () => {
  it("supports named playback playlist create rename switch and delete controls", () => {
    const onCreatePlaylist = vi.fn();
    const onRenamePlaylist = vi.fn();
    const onDeletePlaylist = vi.fn();
    const onSwitchPlaylist = vi.fn();

    render(
      <QueueView
        focusIndex={0}
        itemRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        playlistNameInput="新歌单"
        playlists={playlists()}
        queue={queue()}
        sources={sources()}
        onBack={vi.fn()}
        onClear={vi.fn()}
        onCreatePlaylist={onCreatePlaylist}
        onDeletePlaylist={onDeletePlaylist}
        onModeChange={vi.fn()}
        onMoveItem={vi.fn()}
        onPlayItem={vi.fn()}
        onPlaylistNameInputChange={vi.fn()}
        onRemoveItem={vi.fn()}
        onRenamePlaylist={onRenamePlaylist}
        onSwitchPlaylist={onSwitchPlaylist}
      />
    );

    const switcher = screen.getByRole("tablist", { name: "播放列表" });
    fireEvent.click(within(switcher).getByRole("tab", { name: "儿童歌单" }));
    fireEvent.click(screen.getByRole("button", { name: "新建播放列表" }));
    fireEvent.click(screen.getByRole("button", { name: "重命名播放列表" }));
    fireEvent.click(screen.getByRole("button", { name: "删除播放列表" }));

    expect(onSwitchPlaylist).toHaveBeenCalledWith("kids");
    expect(onCreatePlaylist).toHaveBeenCalledWith("新歌单");
    expect(onRenamePlaylist).toHaveBeenCalledWith("新歌单");
    expect(onDeletePlaylist).toHaveBeenCalled();
  });

  it("keeps the playlist title read-only until confirm or mouse click opens the screen keyboard", () => {
    const onStartPlaylistNameEditing = vi.fn();
    const onPlaylistKeyboardKey = vi.fn();

    const { rerender } = render(
      <QueueView
        focusIndex={0}
        isPlaylistKeyboardOpen={false}
        isPlaylistNameEditing={false}
        itemRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        keyboardRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        playlistNameInput="新歌单"
        playlists={playlists()}
        queue={queue()}
        queueFocusArea="title"
        sources={sources()}
        titleInputRef={{ current: null } as MutableRefObject<HTMLInputElement | null>}
        titleTriggerRef={{ current: null } as MutableRefObject<HTMLButtonElement | null>}
        onBack={vi.fn()}
        onClear={vi.fn()}
        onClosePlaylistKeyboard={vi.fn()}
        onCreatePlaylist={vi.fn()}
        onDeletePlaylist={vi.fn()}
        onModeChange={vi.fn()}
        onMoveItem={vi.fn()}
        onPlaylistKeyboardKey={onPlaylistKeyboardKey}
        onPlaylistNameInputChange={vi.fn()}
        onPlayItem={vi.fn()}
        onRemoveItem={vi.fn()}
        onRenamePlaylist={vi.fn()}
        onStartPlaylistNameEditing={onStartPlaylistNameEditing}
        onSwitchPlaylist={vi.fn()}
      />
    );

    const titleTrigger = screen.getByRole("button", { name: "播放列表名称 新歌单" });
    titleTrigger.focus();
    expect(screen.queryByRole("textbox", { name: "播放列表名称" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放列表键盘" })).not.toBeInTheDocument();

    fireEvent.click(titleTrigger);
    expect(onStartPlaylistNameEditing).toHaveBeenCalled();

    rerender(
      <QueueView
        focusIndex={0}
        isPlaylistKeyboardOpen={true}
        isPlaylistNameEditing={true}
        itemRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        keyboardRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        playlistNameInput="新歌单"
        playlists={playlists()}
        queue={queue()}
        queueFocusArea="keyboard"
        sources={sources()}
        titleInputRef={{ current: null } as MutableRefObject<HTMLInputElement | null>}
        titleTriggerRef={{ current: null } as MutableRefObject<HTMLButtonElement | null>}
        onBack={vi.fn()}
        onClear={vi.fn()}
        onClosePlaylistKeyboard={vi.fn()}
        onCreatePlaylist={vi.fn()}
        onDeletePlaylist={vi.fn()}
        onModeChange={vi.fn()}
        onMoveItem={vi.fn()}
        onPlaylistKeyboardKey={onPlaylistKeyboardKey}
        onPlaylistNameInputChange={vi.fn()}
        onPlayItem={vi.fn()}
        onRemoveItem={vi.fn()}
        onRenamePlaylist={vi.fn()}
        onStartPlaylistNameEditing={onStartPlaylistNameEditing}
        onSwitchPlaylist={vi.fn()}
      />
    );

    expect(screen.getByRole("textbox", { name: "播放列表名称" })).toHaveValue("新歌单");
    const keyboard = screen.getByRole("region", { name: "播放列表键盘" });
    expect(within(keyboard).getByText("拼音候选在这里上屏；回车输入拼音原文，数字和英文可直接输入")).toBeInTheDocument();
    expect(within(keyboard).getByRole("button", { name: "Q" })).toBeInTheDocument();
    expect(within(keyboard).getByRole("button", { name: "1" })).toBeInTheDocument();
    expect(within(keyboard).getByRole("button", { name: "回车" })).toBeInTheDocument();
    fireEvent.click(within(keyboard).getByRole("button", { name: "完成" }));
    expect(onPlaylistKeyboardKey).toHaveBeenCalledWith("完成", 40, { focusKeyboard: false });
  });

  it("shows playlist item order controls and source health hints", () => {
    const onMoveItem = vi.fn();
    const onRemoveItem = vi.fn();

    render(
      <QueueView
        focusIndex={0}
        itemRefs={{ current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>}
        playlistNameInput="新歌单"
        playlists={playlists()}
        queue={queue()}
        sources={sources()}
        onBack={vi.fn()}
        onClear={vi.fn()}
        onCreatePlaylist={vi.fn()}
        onDeletePlaylist={vi.fn()}
        onModeChange={vi.fn()}
        onMoveItem={onMoveItem}
        onPlayItem={vi.fn()}
        onPlaylistNameInputChange={vi.fn()}
        onRemoveItem={onRemoveItem}
        onRenamePlaylist={vi.fn()}
        onSwitchPlaylist={vi.fn()}
      />
    );

    const firstItem = screen.getByRole("article", { name: "播放列表项 电影 A 第01集" });
    expect(firstItem).toHaveTextContent("健康 92");
    expect(within(firstItem).getByRole("button", { name: "上移 电影 A 第01集" })).toBeDisabled();
    fireEvent.click(within(firstItem).getByRole("button", { name: "下移 电影 A 第01集" }));

    const secondItem = screen.getByRole("article", { name: "播放列表项 电影 B 第01集" });
    expect(secondItem).toHaveTextContent("异常 18");
    expect(within(secondItem).getByText("可尝试换源")).toBeInTheDocument();
    expect(within(secondItem).getByRole("button", { name: "下移 电影 B 第01集" })).toBeDisabled();
    fireEvent.click(within(secondItem).getByRole("button", { name: "移除 电影 B 第01集" }));

    expect(onMoveItem).toHaveBeenCalledWith(queue().items[0], "down");
    expect(onRemoveItem).toHaveBeenCalledWith(queue().items[1]);
  });
});
