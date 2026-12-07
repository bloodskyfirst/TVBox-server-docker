import type { TvUiPreferences } from "../shared/settings";
import type { FocusLayoutItem } from "./focus";

export interface TvUiSettingOption {
  label: string;
  value: string;
}

export interface TvUiSettingGroup {
  compact?: boolean;
  options: TvUiSettingOption[];
  preferenceKey: keyof TvUiPreferences;
  subtitle: string;
  title: string;
}

export const TV_UI_SETTINGS_FOCUS_COLUMNS = 4;
export const TV_UI_FONT_SCALE_ACTION_COUNT = 3;
export const TV_UI_FONT_SCALE_DECREASE_ACTION_INDEX = 0;
export const TV_UI_FONT_SCALE_INCREASE_ACTION_INDEX = 1;
export const TV_UI_FONT_SCALE_RESET_ACTION_INDEX = 2;

export const TV_UI_SETTING_GROUPS: TvUiSettingGroup[] = [
  {
    options: [
      { label: "紧凑", value: "compact" },
      { label: "标准", value: "standard" },
      { label: "宽松", value: "comfortable" },
      { label: "大控件", value: "large" }
    ],
    preferenceKey: "uiScale",
    subtitle: "导航、按钮、留白（不改变字体）",
    title: "按钮与间距"
  },
  {
    options: [
      { label: "自动海报", value: "auto" },
      { label: "小海报", value: "small" },
      { label: "标准海报", value: "standard" },
      { label: "大海报", value: "large" }
    ],
    preferenceKey: "posterSize",
    subtitle: "首页、历史、搜索结果",
    title: "海报大小"
  },
  {
    options: [
      { label: "自动列数", value: "auto" },
      { label: "最多 6 列", value: "6" },
      { label: "最多 7 列", value: "7" },
      { label: "最多 8 列", value: "8" }
    ],
    preferenceKey: "maxColumns",
    subtitle: "自动或固定上限",
    title: "最大列数"
  },
  {
    compact: true,
    options: [
      { label: "铺满裁切", value: "cover" },
      { label: "完整显示", value: "contain" }
    ],
    preferenceKey: "coverFit",
    subtitle: "裁切或完整显示",
    title: "封面填充"
  },
  {
    options: [
      { label: "跟随整体", value: "follow" },
      { label: "控制层标准", value: "standard" },
      { label: "控制层大", value: "large" }
    ],
    preferenceKey: "playerControlSize",
    subtitle: "BaoTvBox 底部控制层",
    title: "播放控制层"
  }
];

export const TV_UI_SETTINGS_SAVE_ACTION_INDEX = TV_UI_SETTING_GROUPS.reduce((count, group) => count + group.options.length, TV_UI_FONT_SCALE_ACTION_COUNT);
export const TV_UI_SETTINGS_ACTION_COUNT = TV_UI_SETTINGS_SAVE_ACTION_INDEX + 1;

export const TV_UI_SETTINGS_FOCUS_LAYOUT: FocusLayoutItem[] = [
  { column: 0, index: TV_UI_FONT_SCALE_DECREASE_ACTION_INDEX, row: 0 },
  { column: 2, index: TV_UI_FONT_SCALE_INCREASE_ACTION_INDEX, row: 0 },
  { column: 3, index: TV_UI_FONT_SCALE_RESET_ACTION_INDEX, row: 0 },
  ...TV_UI_SETTING_GROUPS.flatMap((group, row) =>
    group.options.map((_, column) => ({
      column,
      index: TV_UI_SETTING_GROUPS.slice(0, row).reduce((count, item) => count + item.options.length, TV_UI_FONT_SCALE_ACTION_COUNT) + column,
      row: row + 1
    }))
  ),
  {
    column: 0,
    columnSpan: TV_UI_SETTINGS_FOCUS_COLUMNS,
    index: TV_UI_SETTINGS_SAVE_ACTION_INDEX,
    row: TV_UI_SETTING_GROUPS.length + 1
  }
];
