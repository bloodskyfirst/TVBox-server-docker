import { useState } from "react";

interface PlayerProgressProps {
  durationSeconds: number;
  isLive: boolean;
  liveTitle: string;
  positionSeconds: number;
  progressBaseSeconds?: number;
  onSeekTo?(seconds: number): void | Promise<void>;
}

export function formatSeconds(value: number): string {
  const safeValue = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  const hours = Math.floor(safeValue / 3600);
  const minutes = Math.floor((safeValue % 3600) / 60);
  const seconds = safeValue % 60;
  const paddedMinutes = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const paddedSeconds = String(seconds).padStart(2, "0");

  return hours > 0 ? `${hours}:${paddedMinutes}:${paddedSeconds}` : `${paddedMinutes}:${paddedSeconds}`;
}

function clampProgressSeconds(value: number, durationSeconds: number): number {
  const safeValue = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  if (durationSeconds <= 0) {
    return 0;
  }

  return Math.min(Math.floor(durationSeconds), safeValue);
}

export function PlayerProgress(props: PlayerProgressProps) {
  const [previewSeconds, setPreviewSeconds] = useState<number | null>(null);

  if (props.isLive) {
    return (
      <div className="player-progress player-live-progress" aria-label="直播状态">
        <span className="player-live-dot" />
        <span>直播中</span>
        <strong>{props.liveTitle}</strong>
      </div>
    );
  }

  const progressBaseSeconds = Math.max(
    0,
    Math.floor(Number.isFinite(props.progressBaseSeconds ?? 0) ? props.progressBaseSeconds ?? 0 : 0)
  );
  const displayPositionSeconds = Math.max(0, props.positionSeconds - progressBaseSeconds);
  const displayDurationSeconds = props.durationSeconds > progressBaseSeconds ? props.durationSeconds - progressBaseSeconds : 0;
  const progressDurationSeconds = Math.max(0, displayDurationSeconds);
  const previewPositionSeconds =
    previewSeconds === null ? displayPositionSeconds : clampProgressSeconds(previewSeconds, progressDurationSeconds);
  const progressPercent =
    progressDurationSeconds > 0 ? Math.max(0, Math.min(100, (previewPositionSeconds / progressDurationSeconds) * 100)) : 0;
  const progressMaxSeconds = Math.max(0, Math.floor(progressDurationSeconds));

  const showPreview = (seconds: number) => {
    setPreviewSeconds(clampProgressSeconds(seconds, progressDurationSeconds));
  };

  const hidePreview = () => {
    setPreviewSeconds(null);
  };

  const commitSeek = () => {
    if (previewSeconds === null || progressDurationSeconds <= 0) {
      return;
    }

    const nextDisplaySeconds = clampProgressSeconds(previewSeconds, progressDurationSeconds);
    void props.onSeekTo?.(progressBaseSeconds + nextDisplaySeconds);
    hidePreview();
  };

  return (
    <div className="player-progress" aria-label="播放进度">
      <div className="player-time-row">
        <span>{formatSeconds(previewPositionSeconds)}</span>
        <strong>{formatSeconds(progressDurationSeconds)}</strong>
      </div>
      <div className="player-progress-track">
        <span className="player-progress-fill" style={{ width: `${progressPercent}%` }} />
        <input
          aria-label="拖动播放进度"
          className="player-progress-range"
          disabled={progressMaxSeconds <= 0}
          max={progressMaxSeconds}
          min={0}
          step={1}
          type="range"
          value={clampProgressSeconds(previewPositionSeconds, progressDurationSeconds)}
          onBlur={hidePreview}
          onChange={(event) => showPreview(Number(event.currentTarget.value))}
          onFocus={() => showPreview(displayPositionSeconds)}
          onKeyUp={(event) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "].includes(event.key)) {
              commitSeek();
            }
          }}
          onMouseUp={commitSeek}
          onPointerDown={() => showPreview(previewPositionSeconds)}
          onTouchEnd={commitSeek}
        />
      </div>
      {previewSeconds !== null ? (
        <div aria-label="拖动预览" className="player-progress-preview" role="status" style={{ left: `${progressPercent}%` }}>
          <span className="player-progress-preview-frame" aria-label="拖动截图预览" />
          <strong>{formatSeconds(previewPositionSeconds)}</strong>
        </div>
      ) : null}
    </div>
  );
}
