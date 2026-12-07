import type { MutableRefObject } from "react";
import type { PlaybackContentType, PlaybackEnginePreference, PlaybackPreferences } from "../shared/settings";
import type { SettingsFocusArea } from "./navigation";
import {
  getPlaybackPolicyModeActionIndex,
  PLAYBACK_POLICY_CONTENT_OPTIONS,
  PLAYBACK_POLICY_MODE_OPTIONS,
  PLAYBACK_POLICY_SAVE_ACTION_INDEX,
  PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX
} from "./playbackSettingsActions";

interface PlaybackPolicySettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  focusArea: SettingsFocusArea;
  preferences: PlaybackPreferences;
  onChange(preferences: PlaybackPreferences): void;
  onSave(): void;
}

function booleanLabel(value: boolean): string {
  return value ? "开" : "关";
}

export function PlaybackPolicySettingsPanel(props: PlaybackPolicySettingsPanelProps) {
  const updatePreference = (contentType: PlaybackContentType, mode: PlaybackEnginePreference) => {
    props.onChange({
      ...props.preferences,
      console: {
        ...props.preferences.console,
        [contentType]: mode
      }
    });
  };

  return (
    <section className="playback-policy-panel" aria-label="播放方式">
      <div className="detail-section-heading">
        <span>播放方式</span>
        <strong>浏览器播放</strong>
      </div>
      <div className="playback-policy-surface-list">
        <div className="playback-policy-surface-group" data-active key="console" role="group" aria-label="控制台播放方式">
          <div className="playback-policy-surface-heading">
            <span>飞牛控制台</span>
            <strong>纯 API 网关，视频解码在客户端完成</strong>
          </div>
          <div className="playback-policy-matrix">
            <span className="playback-policy-matrix-corner">内容</span>
            {PLAYBACK_POLICY_MODE_OPTIONS.map((mode) => (
              <span className="playback-policy-mode-heading" key={mode.id}>
                {mode.label}
              </span>
            ))}
            {PLAYBACK_POLICY_CONTENT_OPTIONS.map((contentType, contentIndex) => {
              return (
                <div
                  className="playback-policy-matrix-row"
                  key={contentType.id}
                  role="radiogroup"
                  aria-label={`${contentType.label}播放方式`}
                >
                  <strong className="playback-policy-content-label">{contentType.label}</strong>
                  {PLAYBACK_POLICY_MODE_OPTIONS.map((mode, modeIndex) => {
                    const actionIndex = getPlaybackPolicyModeActionIndex(contentIndex, modeIndex);
                    const selected = props.preferences.console[contentType.id] === mode.id;
                    return (
                      <button
                        aria-checked={selected}
                        aria-label={`${contentType.label} ${mode.label}`}
                        className="playback-policy-radio"
                        data-focused={props.focusArea === "playback" && props.actionFocusIndex === actionIndex}
                        key={mode.id}
                        ref={(element) => {
                          props.actionRefs.current[actionIndex] = element;
                        }}
                        role="radio"
                        tabIndex={props.focusArea === "playback" && props.actionFocusIndex === actionIndex ? 0 : -1}
                        type="button"
                        onClick={() => updatePreference(contentType.id, mode.id)}
                      >
                        <span aria-hidden="true" className="playback-policy-radio-mark" />
                        <span>{mode.label}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="playback-policy-actions">
        <button
          aria-label={`页面失败自动转码 ${booleanLabel(props.preferences.transcodeOnBrowserFailure)}`}
          aria-pressed={props.preferences.transcodeOnBrowserFailure}
          className="ghost-button"
          data-focused={props.focusArea === "playback" && props.actionFocusIndex === PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX}
          ref={(element) => {
            props.actionRefs.current[PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX] = element;
          }}
          tabIndex={props.focusArea === "playback" && props.actionFocusIndex === PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX ? 0 : -1}
          type="button"
          onClick={() => props.onChange({ ...props.preferences, transcodeOnBrowserFailure: !props.preferences.transcodeOnBrowserFailure })}
        >
          页面失败自动转码 {booleanLabel(props.preferences.transcodeOnBrowserFailure)}
        </button>
        <button
          className="ghost-button"
          data-focused={props.focusArea === "playback" && props.actionFocusIndex === PLAYBACK_POLICY_SAVE_ACTION_INDEX}
          ref={(element) => {
            props.actionRefs.current[PLAYBACK_POLICY_SAVE_ACTION_INDEX] = element;
          }}
          tabIndex={props.focusArea === "playback" && props.actionFocusIndex === PLAYBACK_POLICY_SAVE_ACTION_INDEX ? 0 : -1}
          type="button"
          onClick={props.onSave}
        >
          保存播放方式
        </button>
      </div>
    </section>
  );
}