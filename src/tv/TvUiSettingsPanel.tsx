import type { MutableRefObject } from "react";
import {
  TV_FONT_SCALE_MAX_PERCENT,
  TV_FONT_SCALE_MIN_PERCENT,
  TV_FONT_SCALE_STEP_PERCENT,
  TV_FONT_SCALE_DEFAULT_PERCENT,
  type PlaybackSurface,
  type TvUiPreferences
} from "../shared/settings";
import type { SettingsFocusArea } from "./navigation";
import {
  TV_UI_FONT_SCALE_ACTION_COUNT,
  TV_UI_FONT_SCALE_DECREASE_ACTION_INDEX,
  TV_UI_FONT_SCALE_INCREASE_ACTION_INDEX,
  TV_UI_FONT_SCALE_RESET_ACTION_INDEX,
  TV_UI_SETTING_GROUPS,
  TV_UI_SETTINGS_SAVE_ACTION_INDEX
} from "./tvUiSettings";

interface TvUiSettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  focusArea: SettingsFocusArea;
  message: string | null;
  preferences: TvUiPreferences;
  surfaceMode: PlaybackSurface;
  onChange(value: TvUiPreferences): void;
  onSave(): void;
}

export function TvUiSettingsPanel(props: TvUiSettingsPanelProps) {
  let actionIndex = TV_UI_FONT_SCALE_ACTION_COUNT;
  const fontScalePercent = props.preferences.fontScalePercent[props.surfaceMode];
  const setFontScalePercent = (nextValue: number) => {
    const normalizedValue = Math.min(TV_FONT_SCALE_MAX_PERCENT, Math.max(TV_FONT_SCALE_MIN_PERCENT, nextValue));
    props.onChange({
      ...props.preferences,
      fontScalePercent: {
        ...props.preferences.fontScalePercent,
        [props.surfaceMode]: normalizedValue
      }
    });
  };
  const fontScaleButton = (input: { actionIndex: number; ariaLabel: string; disabled: boolean; label: string; nextValue: number }) => {
    const isFocused = props.focusArea === "ui" && props.actionFocusIndex === input.actionIndex;
    return (
      <button
        aria-disabled={input.disabled}
        aria-label={input.ariaLabel}
        className="ui-font-scale-button"
        data-focused={isFocused}
        ref={(element) => {
          props.actionRefs.current[input.actionIndex] = element;
        }}
        tabIndex={isFocused ? 0 : -1}
        type="button"
        onClick={() => {
          if (!input.disabled) {
            setFontScalePercent(input.nextValue);
          }
        }}
      >
        {input.label}
      </button>
    );
  };

  return (
    <section className="settings-card ui-settings-card" aria-label="界面设置">
      <div className="panel-heading">
        <span>界面</span>
        <strong>{props.preferences.uiScale === "standard" && fontScalePercent === TV_FONT_SCALE_DEFAULT_PERCENT ? "当前标准" : "实时预览"}</strong>
      </div>
      <div className="ui-preference-grid">
        <section className="ui-preference-group ui-font-scale-group" aria-label="字体大小" role="group">
          <div>
            <span>字体大小</span>
            <strong>{props.surfaceMode === "display" ? "本机显示器单独保存" : "飞牛控制台单独保存"}</strong>
          </div>
          <div className="ui-font-scale-controls">
            {fontScaleButton({
              actionIndex: TV_UI_FONT_SCALE_DECREASE_ACTION_INDEX,
              ariaLabel: "减小字体",
              disabled: fontScalePercent <= TV_FONT_SCALE_MIN_PERCENT,
              label: "−",
              nextValue: fontScalePercent - TV_FONT_SCALE_STEP_PERCENT
            })}
            <output aria-live="polite" className="ui-font-scale-value">
              {fontScalePercent}%
            </output>
            {fontScaleButton({
              actionIndex: TV_UI_FONT_SCALE_INCREASE_ACTION_INDEX,
              ariaLabel: "增大字体",
              disabled: fontScalePercent >= TV_FONT_SCALE_MAX_PERCENT,
              label: "+",
              nextValue: fontScalePercent + TV_FONT_SCALE_STEP_PERCENT
            })}
            {fontScaleButton({
              actionIndex: TV_UI_FONT_SCALE_RESET_ACTION_INDEX,
              ariaLabel: "恢复默认字体",
              disabled: fontScalePercent === TV_FONT_SCALE_DEFAULT_PERCENT,
              label: "恢复默认",
              nextValue: TV_FONT_SCALE_DEFAULT_PERCENT
            })}
          </div>
        </section>
        {TV_UI_SETTING_GROUPS.map((group) => (
          <section className="ui-preference-group" aria-label={group.title} key={group.preferenceKey} role="radiogroup">
            <div>
              <span>{group.title}</span>
              <strong>{group.subtitle}</strong>
            </div>
            <div className="ui-choice-grid" data-compact={group.compact === true}>
              {group.options.map((option) => {
                const currentIndex = actionIndex;
                actionIndex += 1;
                const isFocused = props.focusArea === "ui" && props.actionFocusIndex === currentIndex;
                const isPressed = String(props.preferences[group.preferenceKey]) === option.value;

                return (
                  <button
                    aria-checked={isPressed}
                    className="ui-preference-button"
                    data-focused={isFocused}
                    key={option.value}
                    ref={(element) => {
                      props.actionRefs.current[currentIndex] = element;
                    }}
                    tabIndex={isFocused ? 0 : -1}
                    type="button"
                    role="radio"
                    onClick={() =>
                      props.onChange({
                        ...props.preferences,
                        [group.preferenceKey]: option.value
                      } as TvUiPreferences)
                    }
                  >
                    <span aria-hidden="true" className="ui-preference-button-mark" />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <div className="settings-actions ui-settings-actions">
        <button
          className="ghost-button"
          data-focused={props.focusArea === "ui" && props.actionFocusIndex === TV_UI_SETTINGS_SAVE_ACTION_INDEX}
          ref={(element) => {
            props.actionRefs.current[TV_UI_SETTINGS_SAVE_ACTION_INDEX] = element;
          }}
          tabIndex={props.focusArea === "ui" && props.actionFocusIndex === TV_UI_SETTINGS_SAVE_ACTION_INDEX ? 0 : -1}
          type="button"
          onClick={props.onSave}
        >
          保存界面设置
        </button>
      </div>
      {props.message ? <p className="settings-message">{props.message}</p> : null}
    </section>
  );
}
