import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { MediaDetail, MediaItem } from "../../shared/media";
import { fetchMediaDetail as fetchMediaDetailApi } from "../api";
import { readErrorMessage } from "../playbackState";

export interface MediaDetailOpenResult {
  detail?: MediaDetail;
  error?: string;
  generation: number;
  status: "error" | "opened" | "stale";
}

export interface UseMediaDetailControllerOptions {
  fetchMediaDetail?: typeof fetchMediaDetailApi;
}

export interface UseMediaDetailControllerResult {
  closeDetail(): void;
  detail: MediaDetail | null;
  detailOpenError: string | null;
  isOpeningDetail: boolean;
  openDetail(item: MediaItem): Promise<MediaDetailOpenResult>;
  setDetail: Dispatch<SetStateAction<MediaDetail | null>>;
}

export function useMediaDetailController(options: UseMediaDetailControllerOptions = {}): UseMediaDetailControllerResult {
  const fetchMediaDetail = options.fetchMediaDetail ?? fetchMediaDetailApi;
  const [detail, setDetailState] = useState<MediaDetail | null>(null);
  const [detailOpenError, setDetailOpenError] = useState<string | null>(null);
  const [isOpeningDetail, setIsOpeningDetail] = useState(false);
  const generationRef = useRef(0);

  useEffect(
    () => () => {
      generationRef.current += 1;
    },
    []
  );

  const setDetail = useCallback<Dispatch<SetStateAction<MediaDetail | null>>>((nextDetail) => {
    // 外部替换详情也要废弃尚未完成的 open 请求，避免旧请求重新覆盖播放或换源状态。
    generationRef.current += 1;
    setDetailState(nextDetail);
    setDetailOpenError(null);
    setIsOpeningDetail(false);
  }, []);

  const closeDetail = useCallback(() => {
    generationRef.current += 1;
    setDetailState(null);
    setDetailOpenError(null);
    setIsOpeningDetail(false);
  }, []);

  const openDetail = useCallback(
    async (item: MediaItem): Promise<MediaDetailOpenResult> => {
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      setIsOpeningDetail(true);
      setDetailOpenError(null);

      try {
        const nextDetail = await fetchMediaDetail(item.sourceId, item.id, item.subscriptionId);
        if (generationRef.current !== generation) {
          return { generation, status: "stale" };
        }

        setDetailState(nextDetail);
        return { detail: nextDetail, generation, status: "opened" };
      } catch (error: unknown) {
        if (generationRef.current !== generation) {
          return { generation, status: "stale" };
        }

        const message = readErrorMessage(error, "详情加载失败");
        setDetailOpenError(message);
        return { error: message, generation, status: "error" };
      } finally {
        if (generationRef.current === generation) {
          setIsOpeningDetail(false);
        }
      }
    },
    [fetchMediaDetail]
  );

  return {
    closeDetail,
    detail,
    detailOpenError,
    isOpeningDetail,
    openDetail,
    setDetail
  };
}
