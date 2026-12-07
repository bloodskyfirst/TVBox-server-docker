import type { ErrorData } from "hls.js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserPlaybackType, PlaybackSubtitle } from "../shared/media";

let hlsModulePromise: Promise<typeof import("hls.js")> | null = null;
let mpegtsModulePromise: Promise<typeof import("mpegts.js")> | null = null;

function loadHlsModule() {
  hlsModulePromise ??= import("hls.js");
  return hlsModulePromise;
}

function loadMpegtsModule() {
  mpegtsModulePromise ??= import("mpegts.js");
  return mpegtsModulePromise;
}

interface HlsVideoProps {
  autoPlay?: boolean;
  className?: string;
  controls?: boolean;
  label: string;
  muted?: boolean;
  playbackType?: BrowserPlaybackType;
  src: string;
  startPositionSeconds?: number;
  subtitles?: PlaybackSubtitle[];
  volume?: number;
  onPlaybackEnded?(): void;
  onPlaybackError?(message: string): void;
  onProgressChange?(progress: { durationSeconds: number; positionSeconds: number }): void;
}

function readPlaybackErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message.trim()) {
    return error.message;
  }
  return "浏览器拦截了自动播放";
}

function isInterruptedByMediaLoad(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  const message = readPlaybackErrorMessage(error).toLowerCase();
  return name === "AbortError" || message.includes("interrupted by a new load request");
}

function readVideoElementErrorMessage(video: HTMLVideoElement): string {
  const error = video.error;
  if (error?.message.trim()) {
    return error.message;
  }
  if (error) {
    return `视频播放失败，错误码 ${error.code}`;
  }
  return "视频播放失败";
}

export function HlsVideo({
  autoPlay = true,
  className,
  controls = false,
  label,
  muted = false,
  playbackType = "hls",
  src,
  startPositionSeconds = 0,
  subtitles = [],
  volume,
  onPlaybackEnded,
  onPlaybackError,
  onProgressChange
}: HlsVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackErrorRef = useRef(onPlaybackError);
  const progressChangeRef = useRef(onProgressChange);
  const appliedStartPositionKeyRef = useRef("");
  const [directSrc, setDirectSrc] = useState("");

  useEffect(() => {
    playbackErrorRef.current = onPlaybackError;
  }, [onPlaybackError]);

  useEffect(() => {
    progressChangeRef.current = onProgressChange;
  }, [onProgressChange]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || volume === undefined) {
      return;
    }

    video.volume = Math.max(0, Math.min(1, volume));
  }, [volume]);

  const reportProgress = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    progressChangeRef.current?.({
      durationSeconds: Number.isFinite(video.duration) ? video.duration : 0,
      positionSeconds: Number.isFinite(video.currentTime) ? video.currentTime : 0
    });
  };

  const applyStartPosition = useCallback(() => {
    const video = videoRef.current;
    const safeStartPosition = Math.max(0, Number.isFinite(startPositionSeconds) ? startPositionSeconds : 0);
    const startKey = `${src}:${safeStartPosition}`;
    if (!video || safeStartPosition <= 0 || appliedStartPositionKeyRef.current === startKey) {
      return;
    }

    const durationLimit = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Number.MAX_SAFE_INTEGER;
    video.currentTime = Math.min(safeStartPosition, durationLimit);
    appliedStartPositionKeyRef.current = startKey;
  }, [src, startPositionSeconds]);

  useEffect(() => {
    appliedStartPositionKeyRef.current = "";
    const video = videoRef.current;
    if (video && video.readyState >= 1) {
      applyStartPosition();
    }
  }, [applyStartPosition, src, startPositionSeconds]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) {
      return undefined;
    }
    let disposed = false;
    let destroyPlaybackEngine: (() => void) | undefined;
    setDirectSrc("");

    const play = () => {
      if (disposed || !autoPlay) {
        return;
      }
      if (navigator.userAgent.toLowerCase().includes("jsdom")) {
        return;
      }

      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === "function") {
          void playResult.catch((error: unknown) => {
            if (!disposed && !isInterruptedByMediaLoad(error)) {
              playbackErrorRef.current?.(readPlaybackErrorMessage(error));
            }
          });
        }
      } catch (error: unknown) {
        if (!disposed && !isInterruptedByMediaLoad(error)) {
          playbackErrorRef.current?.(readPlaybackErrorMessage(error));
        }
      }
    };

    if (playbackType === "mp4") {
      setDirectSrc(src);
      play();
      return () => {
        disposed = true;
      };
    }

    if (playbackType === "flv") {
      void loadMpegtsModule()
        .then(({ default: Mpegts }) => {
          if (disposed) {
            return;
          }
          if (!Mpegts.isSupported()) {
            setDirectSrc(src);
            play();
            return;
          }

          const player = Mpegts.createPlayer(
            { isLive: true, type: "flv", url: src },
            {
              enableWorker: true,
              enableStashBuffer: false,
              liveBufferLatencyChasing: true,
              liveBufferLatencyMaxLatency: 2,
              liveBufferLatencyMinRemain: 0.6
            }
          );
          player.on(Mpegts.Events.ERROR, (type: string, detail: string) => {
            if (!disposed) {
              playbackErrorRef.current?.(detail || type || "FLV 播放失败");
            }
          });
          player.attachMediaElement(video);
          player.load();
          destroyPlaybackEngine = () => {
            player.unload();
            player.destroy();
          };
          play();
        })
        .catch((error: unknown) => {
          if (!disposed) {
            playbackErrorRef.current?.(error instanceof Error ? error.message : "FLV 播放器加载失败");
          }
        });

      return () => {
        disposed = true;
        destroyPlaybackEngine?.();
      };
    }

    void loadHlsModule()
      .then(({ default: Hls }) => {
        if (disposed) {
          return;
        }
        if (!Hls.isSupported()) {
          setDirectSrc(src);
          play();
          return;
        }

        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true
        });
        hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
          if (!disposed && data.fatal) {
            playbackErrorRef.current?.(data.details || data.type || "HLS 播放失败");
          }
        });
        hls.on(Hls.Events.MANIFEST_PARSED, play);
        hls.loadSource(src);
        hls.attachMedia(video);
        destroyPlaybackEngine = () => hls.destroy();
      })
      .catch((error: unknown) => {
        if (!disposed) {
          playbackErrorRef.current?.(error instanceof Error ? error.message : "HLS 播放器加载失败");
        }
      });

    return () => {
      disposed = true;
      destroyPlaybackEngine?.();
    };
  }, [autoPlay, playbackType, src]);

  return (
    <video
      ref={videoRef}
      aria-label={label}
      autoPlay={autoPlay}
      className={className}
      controls={controls}
      data-stream-src={src}
      data-playback-type={playbackType}
      muted={muted}
      onDurationChange={reportProgress}
      onEnded={onPlaybackEnded}
      onError={(event) => {
        playbackErrorRef.current?.(readVideoElementErrorMessage(event.currentTarget));
      }}
      onLoadedMetadata={() => {
        applyStartPosition();
        reportProgress();
      }}
      onTimeUpdate={reportProgress}
      playsInline
      src={directSrc || undefined}
    >
      {subtitles.map((subtitle, index) => (
        <track
          default={subtitle.default}
          key={`${subtitle.url}:${index}`}
          kind="subtitles"
          label={subtitle.name}
          src={subtitle.url}
          srcLang={subtitle.language || "zh"}
        />
      ))}
    </video>
  );
}
