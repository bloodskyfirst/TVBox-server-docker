import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { PlaybackPlaylistState, PlaybackQueue } from "../../shared/media";
import { fetchPlaybackPlaylists as fetchPlaybackPlaylistsApi, savePlaybackPlaylists as savePlaybackPlaylistsApi } from "../api";
import { activePlaybackPlaylist, emptyPlaybackPlaylistState, playbackQueueFromPlaylist, updateActivePlaylistQueue } from "../playbackPlaylists";
import { readErrorMessage } from "../playbackState";

export interface UsePlaybackPlaylistsControllerOptions {
  fetchPlaybackPlaylists?: typeof fetchPlaybackPlaylistsApi;
  initialState?: PlaybackPlaylistState;
  loadOnMount?: boolean;
  savePlaybackPlaylists?: typeof savePlaybackPlaylistsApi;
}

export interface UsePlaybackPlaylistsControllerResult {
  persistPlaybackPlaylists(playlists: PlaybackPlaylistState): Promise<PlaybackPlaylistState>;
  persistPlaybackQueue(queue: PlaybackQueue): Promise<PlaybackQueue>;
  playbackPlaylists: PlaybackPlaylistState;
  playbackQueue: PlaybackQueue;
  playbackQueueRef: MutableRefObject<PlaybackQueue>;
  queueMessage: string | null;
  setQueueMessage: Dispatch<SetStateAction<string | null>>;
}

export function usePlaybackPlaylistsController(options: UsePlaybackPlaylistsControllerOptions = {}): UsePlaybackPlaylistsControllerResult {
  const fetchPlaybackPlaylists = options.fetchPlaybackPlaylists ?? fetchPlaybackPlaylistsApi;
  const savePlaybackPlaylists = options.savePlaybackPlaylists ?? savePlaybackPlaylistsApi;
  const loadOnMount = options.loadOnMount ?? true;
  const [playbackPlaylists, setPlaybackPlaylists] = useState<PlaybackPlaylistState>(() => options.initialState ?? emptyPlaybackPlaylistState());
  const [playbackQueue, setPlaybackQueue] = useState<PlaybackQueue>(() =>
    playbackQueueFromPlaylist(activePlaybackPlaylist(options.initialState ?? emptyPlaybackPlaylistState()))
  );
  const [queueMessage, setQueueMessage] = useState<string | null>(null);
  const playbackPlaylistsRef = useRef(playbackPlaylists);
  const playbackQueueRef = useRef(playbackQueue);
  const mutationVersionRef = useRef(0);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const isMountedRef = useRef(true);

  const applyPlaybackPlaylists = useCallback((nextPlaylists: PlaybackPlaylistState) => {
    const nextQueue = playbackQueueFromPlaylist(activePlaybackPlaylist(nextPlaylists));
    playbackPlaylistsRef.current = nextPlaylists;
    playbackQueueRef.current = nextQueue;
    setPlaybackPlaylists(nextPlaylists);
    setPlaybackQueue(nextQueue);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    if (loadOnMount) {
      const loadVersion = mutationVersionRef.current;
      void fetchPlaybackPlaylists()
        .then((playlists) => {
          if (isMountedRef.current && mutationVersionRef.current === loadVersion) {
            applyPlaybackPlaylists(playlists);
          }
        })
        .catch((error: unknown) => {
          if (isMountedRef.current && mutationVersionRef.current === loadVersion) {
            setQueueMessage(readErrorMessage(error, "播放列表加载失败"));
          }
        });
    }

    return () => {
      isMountedRef.current = false;
      mutationVersionRef.current += 1;
    };
  }, [applyPlaybackPlaylists, fetchPlaybackPlaylists, loadOnMount]);

  const persistPlaybackPlaylists = useCallback(
    (nextPlaylists: PlaybackPlaylistState): Promise<PlaybackPlaylistState> => {
      const mutationVersion = mutationVersionRef.current + 1;
      mutationVersionRef.current = mutationVersion;
      applyPlaybackPlaylists(nextPlaylists);

      // 保存请求严格串行，确保服务端最终写入顺序与用户操作顺序一致。
      const saveTask = saveChainRef.current.then(() => savePlaybackPlaylists(nextPlaylists));
      saveChainRef.current = saveTask.then(
        () => undefined,
        () => undefined
      );

      return saveTask.then(
        (savedPlaylists) => {
          // 即使旧保存响应较晚返回，也不能覆盖更新的乐观状态。
          if (isMountedRef.current && mutationVersionRef.current === mutationVersion) {
            applyPlaybackPlaylists(savedPlaylists);
            setQueueMessage(null);
            return savedPlaylists;
          }
          return nextPlaylists;
        },
        (error: unknown) => {
          if (isMountedRef.current && mutationVersionRef.current === mutationVersion) {
            setQueueMessage(readErrorMessage(error, "播放列表保存失败"));
          }
          return nextPlaylists;
        }
      );
    },
    [applyPlaybackPlaylists, savePlaybackPlaylists]
  );

  const persistPlaybackQueue = useCallback(
    async (queue: PlaybackQueue): Promise<PlaybackQueue> => {
      playbackQueueRef.current = queue;
      setPlaybackQueue(queue);
      const savedPlaylists = await persistPlaybackPlaylists(updateActivePlaylistQueue(playbackPlaylistsRef.current, queue));
      return playbackQueueFromPlaylist(activePlaybackPlaylist(savedPlaylists));
    },
    [persistPlaybackPlaylists]
  );

  return {
    persistPlaybackPlaylists,
    persistPlaybackQueue,
    playbackPlaylists,
    playbackQueue,
    playbackQueueRef,
    queueMessage,
    setQueueMessage
  };
}
