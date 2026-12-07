import type { MutableRefObject } from "react";
import type { BrowserPlaybackType, LiveChannel, LiveGroup, LiveProgram } from "../shared/media";
import { HlsVideo } from "./HlsVideo";
import type { LiveSourceStatus } from "./hooks/useLivePlayback";
import { getLiveChannelSources, type LiveChannelSource } from "./liveChannelLines";
import type { LiveFocusArea } from "./navigation";

interface LiveViewProps {
  channels: LiveChannel[];
  channelFocusIndex: number;
  channelRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  error: string | null;
  groupFocusIndex: number;
  groupRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  groups: LiveGroup[];
  isLoading: boolean;
  isConsoleSurface?: boolean;
  isPreparingPreview?: boolean;
  isLoadingPrograms?: boolean;
  programError?: string | null;
  programFocusIndex: number;
  programRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  programs: LiveProgram[];
  sourceFocusIndex: number;
  sourceMessage?: string | null;
  sourceRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  sources: LiveChannelSource[];
  sourceStatusById: Record<string, LiveSourceStatus>;
  liveFocusArea: LiveFocusArea;
  previewError?: string | null;
  previewChannel: LiveChannel | null;
  previewChannelIndex: number;
  previewStreamUrl?: string;
  previewStreamType?: BrowserPlaybackType;
  selectedGroupId: string;
  selectedSourceId: string;
  onPlayChannel(channel: LiveChannel, index: number): void;
  onPlayProgram(program: LiveProgram, index: number): void;
  onPreviewPlaybackError?(message: string): void;
  onSelectChannel(channel: LiveChannel, index: number): void;
  onSelectGroup(group: LiveGroup, index: number): void;
  onSelectSource(source: LiveChannelSource, index: number): void;
}

function liveSourceStatusLabel(status?: LiveSourceStatus): string {
  if (status?.state === "healthy") {
    return "正常";
  }
  if (status?.state === "failed") {
    return "失败";
  }
  return "未检测";
}

function liveChannelLineSummary(channel: LiveChannel): string {
  const sources = getLiveChannelSources(channel);
  const candidateCount = sources.reduce((total, source) => total + source.lines.length, 0);
  return `${sources.length} 个来源 · ${candidateCount} 条候选`;
}

function liveProgramTime(program: LiveProgram): string {
  const format = (value: string) => new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${format(program.startAt)}–${format(program.endAt)}`;
}

export function LiveView(props: LiveViewProps) {
  const hasGroups = props.groups.length > 0;
  const hasChannels = props.channels.length > 0;
  const previewChannelIndex = props.previewChannelIndex >= 0 ? props.previewChannelIndex : Math.max(0, props.channelFocusIndex);
  const catchupPrograms = props.programs.filter((program) => Boolean(program.catchupUrl));
  const now = Date.now();
  const currentProgram = props.programs.find((program) => new Date(program.startAt).getTime() <= now && new Date(program.endAt).getTime() > now);
  const nextProgram = props.programs.find((program) => new Date(program.startAt).getTime() > now);

  return (
    <section className="live-view" aria-label="电视直播">
      {props.error ? <p className="error-text">{props.error}</p> : null}

      <div className="live-layout">
        <nav className="live-group-panel" aria-label="直播分组">
          {props.groups.map((group, index) => (
            <button
              aria-label={group.name}
              className="live-group-button"
              data-focused={props.liveFocusArea === "groups" && props.groupFocusIndex === index}
              data-selected={group.id === props.selectedGroupId}
              data-locked={group.locked === true}
              key={group.id}
              ref={(element) => {
                props.groupRefs.current[index] = element;
              }}
              tabIndex={props.liveFocusArea === "groups" && props.groupFocusIndex === index ? 0 : -1}
              type="button"
              onClick={() => props.onSelectGroup(group, index)}
            >
              <span>{group.locked ? `🔒 ${group.name}` : group.name}</span>
            </button>
          ))}
          {!props.isLoading && !hasGroups && !props.error ? <p className="empty-text">暂无直播分组</p> : null}
        </nav>

        <section className="live-channel-panel" aria-label="直播频道">
          {props.isLoading ? <p className="live-state-text">直播列表加载中</p> : null}
          {!props.isLoading && !props.error && hasGroups && !hasChannels ? <p className="empty-text">暂无直播频道</p> : null}
          <div className="live-channel-grid">
            {props.channels.map((channel, index) => (
              <button
                aria-label={channel.name}
                className="live-channel-button"
                data-focused={props.liveFocusArea === "channels" && props.channelFocusIndex === index}
                data-selected={props.previewChannel?.id === channel.id}
                key={channel.id}
                ref={(element) => {
                  props.channelRefs.current[index] = element;
                }}
                tabIndex={props.liveFocusArea === "channels" && props.channelFocusIndex === index ? 0 : -1}
                type="button"
                onClick={() => props.onSelectChannel(channel, index)}
              >
                <span>{channel.name}</span>
                <strong>{liveChannelLineSummary(channel)}</strong>
              </button>
            ))}
          </div>
        </section>

        <section className="live-preview-panel" aria-label="直播预览">
          {props.previewChannel ? (
            <>
              {props.previewStreamUrl ? (
                <HlsVideo
                  className="live-preview-video"
                  controls={false}
                  label={`实时预览 ${props.previewChannel.name}`}
                  muted
                  onPlaybackError={props.onPreviewPlaybackError}
                  playbackType={props.previewStreamType}
                  src={props.previewStreamUrl}
                />
              ) : (
                <div className="live-preview-video live-preview-placeholder" aria-label={`实时预览 ${props.previewChannel.name}`}>
                  <span>{props.isPreparingPreview ? "直播准备中" : props.isConsoleSurface ? "选择播放时启动直播" : "播放时启动直播"}</span>
                </div>
              )}
              {props.previewError ? <p className="error-text live-preview-error">{props.previewError}</p> : null}
              <div className="live-preview-copy">
                <h2>{props.previewChannel.name}</h2>
                <dl className="live-preview-meta">
                  <div>
                    <dt>分组</dt>
                    <dd>{props.previewChannel.group}</dd>
                  </div>
                  <div>
                    <dt>来源</dt>
                    <dd>{props.sources.find((source) => source.id === props.selectedSourceId)?.name ?? props.previewChannel.sourceName ?? "直播源"}</dd>
                  </div>
                </dl>
              </div>
              {props.previewChannel.epgUrl ? (
                <section className="live-program-rail" aria-label="直播节目单">
                  <div className="live-line-heading">
                    <h3>节目单</h3>
                    <span>{props.isLoadingPrograms ? "加载中" : `${props.programs.length} 个节目`}</span>
                  </div>
                  {props.programError ? <p className="live-line-message">{props.programError}</p> : null}
                  {currentProgram || nextProgram ? (
                    <div className="live-program-current">
                      {currentProgram ? <span>正在播：{currentProgram.title}</span> : null}
                      {nextProgram ? <small>接下来：{nextProgram.title}</small> : null}
                    </div>
                  ) : null}
                  <div className="live-program-list">
                    {catchupPrograms.slice(-12).map((program, index) => (
                      <button
                        aria-label={`回看 ${program.title} ${liveProgramTime(program)}`}
                        className="live-program-button"
                        data-focused={props.liveFocusArea === "programs" && props.programFocusIndex === index}
                        key={program.id}
                        ref={(element) => {
                          props.programRefs.current[index] = element;
                        }}
                        tabIndex={props.liveFocusArea === "programs" && props.programFocusIndex === index ? 0 : -1}
                        type="button"
                        onClick={() => props.onPlayProgram(program, index)}
                      >
                        <span>{program.title}</span>
                        <small>{liveProgramTime(program)} · 回看</small>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
              <section className="live-line-rail" aria-label="直播来源">
                <div className="live-line-heading">
                  <h3>直播来源</h3>
                  <span>{props.sources.length} 个</span>
                </div>
                <div className="live-line-list">
                  {props.sources.map((source, index) => {
                    const status = props.sourceStatusById[source.id];
                    const statusLabel = liveSourceStatusLabel(status);
                    return (
                      <button
                        aria-label={`来源 ${index + 1} ${source.name} ${source.lines.length} 条候选 ${statusLabel}`}
                        className="live-line-button"
                        data-focused={props.liveFocusArea === "sources" && props.sourceFocusIndex === index}
                        data-health={status?.state ?? "unknown"}
                        data-selected={source.id === props.selectedSourceId}
                        key={source.id}
                        ref={(element) => {
                          props.sourceRefs.current[index] = element;
                        }}
                        tabIndex={props.liveFocusArea === "sources" && props.sourceFocusIndex === index ? 0 : -1}
                        title={status?.error}
                        type="button"
                        onClick={() => props.onSelectSource(source, index)}
                      >
                        <span className="live-line-indicator" aria-hidden="true" />
                        <span className="live-line-copy">
                          <strong>{source.name}</strong>
                          <small>{source.lines.length} 条候选</small>
                        </span>
                        <span className="live-line-status">{statusLabel}</span>
                      </button>
                    );
                  })}
                </div>
                {props.sourceMessage ? (
                  <p className="live-line-message" role="status">
                    {props.sourceMessage}
                  </p>
                ) : null}
              </section>
              <div className="live-preview-actions">
                <button
                  className="ghost-button live-preview-play"
                  type="button"
                  onClick={() => {
                    if (props.previewChannel) {
                      props.onPlayChannel(props.previewChannel, previewChannelIndex);
                    }
                  }}
                >
                  {props.isConsoleSurface ? "浏览器播放" : "播放"}
                </button>
              </div>
            </>
          ) : (
            <p className="empty-text">暂无频道</p>
          )}
        </section>
      </div>
    </section>
  );
}
