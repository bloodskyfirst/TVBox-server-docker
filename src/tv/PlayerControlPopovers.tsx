import type { RefObject } from "react";
import type { EpisodeLine } from "./episodeLines";
import type { DetailSourceMatch } from "./sourceSwitching";

interface PlayerVolumePopoverProps {
  left: number | null;
  raiseButtonRef: RefObject<HTMLButtonElement | null>;
  volumePercent: number;
  onChangeVolume(delta: number): void;
}

interface PlayerSourcePopoverProps {
  isLoadingSourceMatches?: boolean;
  left: number | null;
  lineLabel: string;
  sourceLabel: string;
  sourceMatchError?: string | null;
  sourceMatches: DetailSourceMatch[];
  onSelect(match: DetailSourceMatch): void | Promise<void>;
}

interface PlayerLinePopoverProps {
  currentLineId?: string;
  left: number | null;
  lines: EpisodeLine[];
  onSelect(line: EpisodeLine): void | Promise<void>;
}

export function PlayerVolumePopover(props: PlayerVolumePopoverProps) {
  return (
    <div
      className="player-drawer player-volume-drawer player-volume-popover"
      role="dialog"
      aria-label="音量设置"
      style={{ left: props.left === null ? "50%" : `${props.left}px` }}
    >
      <button
        ref={props.raiseButtonRef}
        className="ghost-button player-volume-step"
        type="button"
        aria-label="音量提高"
        onClick={() => props.onChangeVolume(10)}
      >
        +
      </button>
      <div className="player-volume-meter" role="meter" aria-label="当前音量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={props.volumePercent}>
        <span style={{ height: `${props.volumePercent}%` }} />
      </div>
      <strong>{props.volumePercent}%</strong>
      <button className="ghost-button player-volume-step" type="button" aria-label="音量降低" onClick={() => props.onChangeVolume(-10)}>
        -
      </button>
    </div>
  );
}

export function PlayerSourcePopover(props: PlayerSourcePopoverProps) {
  return (
    <div
      className="player-drawer player-source-drawer player-source-popover"
      role="dialog"
      aria-label="源选择"
      style={{ left: props.left === null ? "50%" : `${props.left}px` }}
    >
      <button aria-label={`当前源 ${props.sourceLabel} ${props.lineLabel}`} className="source-match-button" data-active="true" disabled type="button">
        <span>{props.sourceLabel}</span>
        <strong>{props.lineLabel}</strong>
      </button>
      {props.sourceMatches.map((match) => (
        <button
          aria-label={`换源到 ${match.sourceName} ${match.item.title}`}
          className="source-match-button"
          key={`${match.sourceId}:${match.item.id}`}
          type="button"
          onClick={() => {
            void props.onSelect(match);
          }}
        >
          <span>{match.sourceName}</span>
          <strong>{match.item.subtitle || match.item.year || match.item.tags[0] || "可试播"}</strong>
        </button>
      ))}
      {props.isLoadingSourceMatches ? <span className="source-match-empty">换源搜索中</span> : null}
      {props.sourceMatchError ? <span className="source-match-empty">{props.sourceMatchError}</span> : null}
    </div>
  );
}

export function PlayerLinePopover(props: PlayerLinePopoverProps) {
  return (
    <div
      className="player-drawer player-source-drawer player-source-popover player-line-popover"
      role="dialog"
      aria-label="线路选择"
      style={{ left: props.left === null ? "50%" : `${props.left}px` }}
    >
      {props.lines.map((line) => {
        const isCurrent = line.id === props.currentLineId;
        return (
          <button
            aria-label={`${isCurrent ? "当前线路" : "切换线路到"} ${line.name} ${line.entries.length} 集`}
            className="source-match-button"
            data-active={isCurrent}
            disabled={isCurrent}
            key={line.id}
            type="button"
            onClick={() => {
              void props.onSelect(line);
            }}
          >
            <span>{line.name}</span>
            <strong>{line.entries.length} 集</strong>
          </button>
        );
      })}
    </div>
  );
}
