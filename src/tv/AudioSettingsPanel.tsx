import type { MutableRefObject } from "react";
import type { AudioOutputDeviceInfo, RuntimeDisplaySettings, SystemDisplayReport } from "../shared/system";
import { FocusableButton, TvSelect } from "./components/TvControls";
import type { SettingsFocusArea } from "./navigation";

interface AudioSettingsPanelProps {
  actionOffset?: number;
  isPlayingAudioTest: boolean;
  settingsActionFocusIndex: number;
  settingsActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  settingsFocusArea: SettingsFocusArea;
  systemDisplay: SystemDisplayReport | null;
  systemDisplayDraft: RuntimeDisplaySettings;
  onPlayAudioTest(): void;
  onSaveSystemDisplaySettings(): void;
  onSystemDisplayDraftChange(settings: RuntimeDisplaySettings): void;
}

function selectableAudioDevices(report: SystemDisplayReport | null, draft: RuntimeDisplaySettings): AudioOutputDeviceInfo[] {
  const devices = report?.audioDevices?.length ? [...report.audioDevices] : [{ description: "自动选择", id: "auto", kind: "auto" as const }];

  // 已保存的设备临时掉线时仍保留选项，避免打开设置页就悄悄把用户选择改成自动。
  if (!devices.some((device) => device.id === draft.mpvAudioDevice)) {
    devices.push({
      description: "已保存，当前未检测到",
      id: draft.mpvAudioDevice,
      kind: "other"
    });
  }
  return devices;
}

function audioDeviceLabel(device: AudioOutputDeviceInfo): string {
  if (device.kind === "hdmi") {
    return `HDMI · ${device.description}`;
  }
  if (device.kind === "analog") {
    return `模拟 · ${device.description}`;
  }
  return device.description;
}

export function AudioSettingsPanel(props: AudioSettingsPanelProps) {
  const audioDevices = selectableAudioDevices(props.systemDisplay, props.systemDisplayDraft);
  const audioTestActionIndex = props.actionOffset ?? 0;
  const saveActionIndex = audioTestActionIndex + 1;

  return (
    <section className="display-settings-panel" aria-label="音频设置">
      <div className="detail-section-heading">
        <span>音频设置</span>
        <strong>当前配置</strong>
      </div>
      <div className="display-settings-grid">
        <TvSelect
          aria-label="音频设备"
          fieldClassName="audio-device-setting"
          footer={
            <>
              <small>HDMI/DP 声音也会作为声卡出现；列表来自服务端 ALSA 声卡。</small>
              <small>播放约 16 秒钢琴测试音，直接使用当前选择，无需先保存。</small>
              {props.systemDisplay?.audioDeviceProbeError ? (
                <small className="display-settings-error">音频设备探测失败：{props.systemDisplay.audioDeviceProbeError}</small>
              ) : null}
            </>
          }
          label="音频设备"
          value={props.systemDisplayDraft.mpvAudioDevice}
          onChange={(event) =>
            props.onSystemDisplayDraftChange({
              ...props.systemDisplayDraft,
              mpvAudioDevice: event.target.value
            })
          }
        >
          {audioDevices.map((device) => (
            <option key={device.id} value={device.id}>
              {audioDeviceLabel(device)}
            </option>
          ))}
        </TvSelect>
        <TvSelect
          aria-label="音频驱动"
          fieldClassName="audio-driver-setting"
          label="音频驱动"
          value={props.systemDisplayDraft.mpvAudioDriver}
          onChange={(event) =>
            props.onSystemDisplayDraftChange({
              ...props.systemDisplayDraft,
              mpvAudioDriver: event.target.value
            })
          }
        >
          {(props.systemDisplay?.audioDriverOptions ?? [props.systemDisplayDraft.mpvAudioDriver]).map((driver) => (
            <option key={driver} value={driver}>
              {driver}
            </option>
          ))}
        </TvSelect>
        <div className="display-settings-actions">
          <FocusableButton
            aria-busy={props.isPlayingAudioTest}
            aria-disabled={props.isPlayingAudioTest}
            className="ghost-button display-audio-test-button"
            focused={props.settingsFocusArea === "playback" && props.settingsActionFocusIndex === audioTestActionIndex}
            ref={(element) => {
              props.settingsActionRefs.current[audioTestActionIndex] = element;
            }}
            onClick={() => {
              if (!props.isPlayingAudioTest) {
                props.onPlayAudioTest();
              }
            }}
          >
            {props.isPlayingAudioTest ? "正在播放测试音" : "播放测试音"}
          </FocusableButton>
          <FocusableButton
            className="ghost-button display-save-button"
            focused={props.settingsFocusArea === "playback" && props.settingsActionFocusIndex === saveActionIndex}
            ref={(element) => {
              props.settingsActionRefs.current[saveActionIndex] = element;
            }}
            onClick={props.onSaveSystemDisplaySettings}
          >
            保存音频设置
          </FocusableButton>
        </div>
      </div>
    </section>
  );
}