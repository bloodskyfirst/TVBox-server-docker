import type { PlaybackContentType, PlaybackEnginePreference } from "../shared/settings";
import type { FocusLayoutItem } from "./focus";

export const PLAYBACK_POLICY_CONTENT_OPTIONS: Array<{ id: PlaybackContentType; label: string }> = [
  { id: "live", label: "直播" },
  { id: "video", label: "影视" },
  { id: "music", label: "音乐" },
  { id: "audiobook", label: "听书" }
];
export const PLAYBACK_POLICY_MODE_OPTIONS: Array<{ id: PlaybackEnginePreference; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "browser", label: "页面播放" }
];
// 纯 API 网关：播放方式只剩控制台一个表面，焦点网格不再需要双端分隔列。
export const PLAYBACK_SETTINGS_FOCUS_COLUMNS = PLAYBACK_POLICY_MODE_OPTIONS.length;
export const PLAYBACK_POLICY_CONTENT_ACTION_COUNT = PLAYBACK_POLICY_CONTENT_OPTIONS.length * PLAYBACK_POLICY_MODE_OPTIONS.length;
export const PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX = PLAYBACK_POLICY_CONTENT_ACTION_COUNT;
export const PLAYBACK_POLICY_SAVE_ACTION_INDEX = PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX + 1;
export const PLAYBACK_POLICY_ACTION_COUNT = PLAYBACK_POLICY_SAVE_ACTION_INDEX + 1;
// 音频设置固定两个动作：播放测试音、保存音频设置。
export const AUDIO_SETTINGS_ACTION_COUNT = 2;

export function getPlaybackPolicyModeActionIndex(contentIndex: number, modeIndex: number): number {
  return contentIndex * PLAYBACK_POLICY_MODE_OPTIONS.length + modeIndex;
}

export function getPlaybackSettingsActionCount(): number {
  return PLAYBACK_POLICY_ACTION_COUNT + AUDIO_SETTINGS_ACTION_COUNT;
}

export function getPlaybackSettingsFocusLayout(): FocusLayoutItem[] {
  const policyContentLayout = PLAYBACK_POLICY_CONTENT_OPTIONS.flatMap((_, contentIndex) =>
    PLAYBACK_POLICY_MODE_OPTIONS.map((___, modeIndex) => ({
      column: modeIndex,
      index: getPlaybackPolicyModeActionIndex(contentIndex, modeIndex),
      row: contentIndex
    }))
  );
  const policyActionRow = PLAYBACK_POLICY_CONTENT_OPTIONS.length;
  const audioActionRow = policyActionRow + 1;
  const audioStartIndex = PLAYBACK_POLICY_ACTION_COUNT;

  return [
    ...policyContentLayout,
    { column: 0, index: PLAYBACK_POLICY_TRANSCODE_ACTION_INDEX, row: policyActionRow, columnSpan: 1 },
    { column: 1, index: PLAYBACK_POLICY_SAVE_ACTION_INDEX, row: policyActionRow, columnSpan: 1 },
    { column: 0, index: audioStartIndex, row: audioActionRow, columnSpan: 1 },
    { column: 1, index: audioStartIndex + 1, row: audioActionRow, columnSpan: 1 }
  ];
}