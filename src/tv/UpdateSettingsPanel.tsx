import type { MutableRefObject } from "react";
import type { UpdatePreferences } from "../shared/settings";
import type { ReleaseUpdateInfo } from "../shared/update";
import { FocusableButton } from "./components/TvControls";
import type { SettingsFocusArea } from "./navigation";

interface UpdateSettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  error: string | null;
  focusArea: SettingsFocusArea;
  isChecking: boolean;
  preferences: UpdatePreferences;
  result: ReleaseUpdateInfo | null;
  onCheck(): void;
  onOpenRelease(): void;
  onToggle(enabled: boolean): void;
}

export function getUpdateSettingsActionCount(result: ReleaseUpdateInfo | null): number {
  return result?.updateAvailable ? 3 : 2;
}

export function UpdateSettingsPanel(props: UpdateSettingsPanelProps) {
  const isFocused = (index: number) => props.focusArea === "about" && props.actionFocusIndex === index;
  const statusText = props.isChecking
    ? "正在查询 Gitee Release…"
    : props.error
      ? props.error
      : props.result?.updateAvailable
        ? `发现新版本 ${props.result.latestVersion}`
        : props.result
          ? `已是最新版本 ${props.result.currentVersion}`
          : "默认关闭；开启后每次打开应用检查一次，手动检查不受此开关影响。";

  return (
    <section className="settings-card update-settings-card" aria-label="版本更新">
      <div className="panel-heading">
        <span>版本更新</span>
        <strong>{props.preferences.checkForUpdates ? "已开启提示" : "提示已关闭"}</strong>
      </div>

      <div className="update-settings-summary">
        <div>
          <strong>自动检查更新提示</strong>
          <span>仅查询项目的 Gitee Release；发现新版本后提示，不会自动下载或安装。</span>
        </div>
        <FocusableButton
          aria-checked={props.preferences.checkForUpdates}
          aria-label="自动检查更新提示"
          className="settings-switch"
          data-on={props.preferences.checkForUpdates}
          focused={isFocused(0)}
          ref={(element) => {
            props.actionRefs.current[0] = element;
          }}
          role="switch"
          onClick={() => props.onToggle(!props.preferences.checkForUpdates)}
        >
          <span aria-hidden="true" />
          {props.preferences.checkForUpdates ? "开" : "关"}
        </FocusableButton>
      </div>

      <div className="update-settings-status" data-update-available={props.result?.updateAvailable === true} role={props.error ? "alert" : "status"}>
        <strong>{statusText}</strong>
        {props.result?.releaseName ? <span>{props.result.releaseName}</span> : null}
        {props.result?.notes ? <p>{props.result.notes}</p> : null}
      </div>

      <div className="update-settings-actions">
        <FocusableButton
          className="ghost-button"
          disabled={props.isChecking}
          focused={isFocused(1)}
          ref={(element) => {
            props.actionRefs.current[1] = element;
          }}
          onClick={props.onCheck}
        >
          {props.isChecking ? "检查中…" : "立即检查更新"}
        </FocusableButton>
        {props.result?.updateAvailable ? (
          <FocusableButton
            className="ghost-button primary-update-action"
            focused={isFocused(2)}
            ref={(element) => {
              props.actionRefs.current[2] = element;
            }}
            onClick={props.onOpenRelease}
          >
            {props.result.downloadUrl ? "下载 FPK" : "打开 Release"}
          </FocusableButton>
        ) : null}
      </div>
    </section>
  );
}
