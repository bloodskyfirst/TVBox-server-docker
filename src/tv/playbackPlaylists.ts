import { DEFAULT_PLAYBACK_PLAYLIST_ID, DEFAULT_PLAYBACK_PLAYLIST_NAME } from "../shared/media";
import type { PlaybackPlaylist, PlaybackPlaylistState, PlaybackQueue, PlaybackQueueItem } from "../shared/media";

export function emptyPlaybackQueue(): PlaybackQueue {
  return {
    currentIndex: 0,
    items: [],
    mode: "sequence",
    updatedAt: new Date().toISOString()
  };
}

export function createDefaultPlaybackPlaylist(queue: PlaybackQueue = emptyPlaybackQueue()): PlaybackPlaylist {
  return {
    ...queue,
    createdAt: queue.updatedAt,
    id: DEFAULT_PLAYBACK_PLAYLIST_ID,
    name: DEFAULT_PLAYBACK_PLAYLIST_NAME
  };
}

export function emptyPlaybackPlaylistState(): PlaybackPlaylistState {
  const playlist = createDefaultPlaybackPlaylist();
  return {
    currentPlaylistId: playlist.id,
    playlists: [playlist],
    updatedAt: playlist.updatedAt
  };
}

export function playbackQueueFromPlaylist(playlist: PlaybackPlaylist): PlaybackQueue {
  return {
    currentIndex: playlist.currentIndex,
    items: playlist.items,
    mode: playlist.mode,
    updatedAt: playlist.updatedAt
  };
}

export function activePlaybackPlaylist(state: PlaybackPlaylistState): PlaybackPlaylist {
  return state.playlists.find((playlist) => playlist.id === state.currentPlaylistId) ?? state.playlists[0] ?? createDefaultPlaybackPlaylist();
}

export function updateActivePlaylistQueue(state: PlaybackPlaylistState, queue: PlaybackQueue): PlaybackPlaylistState {
  return {
    currentPlaylistId: state.currentPlaylistId,
    playlists: state.playlists.map((playlist) =>
      playlist.id === state.currentPlaylistId
        ? {
            ...playlist,
            currentIndex: queue.currentIndex,
            items: queue.items,
            mode: queue.mode,
            updatedAt: queue.updatedAt
          }
        : playlist
    ),
    updatedAt: queue.updatedAt
  };
}

export function appendItemsToPlaylist(state: PlaybackPlaylistState, playlistId: string, items: PlaybackQueueItem[], updatedAt: string): PlaybackPlaylistState {
  return {
    currentPlaylistId: playlistId,
    playlists: state.playlists.map((playlist) => {
      if (playlist.id !== playlistId) {
        return playlist;
      }

      const nextItems = [...playlist.items];
      for (const item of items) {
        const existingIndex = nextItems.findIndex((current) => current.id === item.id);
        if (existingIndex >= 0) {
          nextItems.splice(existingIndex, 1, item);
        } else {
          nextItems.push(item);
        }
      }

      return {
        ...playlist,
        currentIndex: playlist.items.length === 0 ? 0 : Math.min(playlist.currentIndex, Math.max(0, nextItems.length - 1)),
        items: nextItems,
        updatedAt
      };
    }),
    updatedAt
  };
}

export function createPlaybackPlaylistId(): string {
  const randomId =
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `playlist-${randomId}`;
}
