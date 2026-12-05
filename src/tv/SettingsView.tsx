import type { MutableRefObject } from "react";
import appPackage from "../../package.json";
import type { SystemLogEntry } from "../shared/logs";
import type { HomeShelf, MediaCategory, PlayerStatus, Source, SourcePreferenceInput } from "../shared/media";
import type { PlaybackPreferences, PlaybackSurface, Subscription, SubscriptionKind, TvUiPreferences, UpdatePreferences } from "../shared/settings";
import type { ReleaseUpdateInfo } from "../shared/update";
import type { RuntimeDisplaySettings, SystemDisplayReport } from "../shared/system";
import type { SystemRuntimeInfo } from "../shared/systemInfo";
import type { AppHealthReport, DevicePassthroughReport, SubscriptionConnectionResult } from "./api";
import { AudioSettingsPanel } from "./AudioSettingsPanel";
import { DiagnosticsSettingsPanel } from "./DiagnosticsSettingsPanel";
import { HomeShelfSettingsPanel } from "./HomeShelfSettingsPanel";
import type { FocusLayoutItem } from "./focus";
import type { SettingsFocusArea } from "./navigation";
import { PlaybackPolicySettingsPanel } from "./PlaybackPolicySettingsPanel";
import { PLAYBACK_POLICY_ACTION_COUNT } from "./playbackSettingsActions";
import { SourceSettingsPanel } from "./SourceSettingsPanel";
import { SourceToolsPanel } from "./SourceToolsPanel";
import { SubscriptionSettingsPanel } from "./SubscriptionSettingsPanel";
import { TvUiSettingsPanel } from "./TvUiSettingsPanel";
import { UpdateSettingsPanel } from "./UpdateSettingsPanel";

export type SettingsTab = "subscription" | "sources" | "playback" | "diagnostics" | "about";
export type SourceSettingsSection = "homeShelves" | "sourceTools" | "sources" | "ui";
export type DiagnosticsSettingsSection = "diagnostics";

const APP_VERSION = appPackage.version;
const SETTINGS_TAB_LABELS: Array<{ id: SettingsTab; label: string }> = [
  { id: "subscription", label: "订阅" },
  { id: "sources", label: "内容源" },
  { id: "playback", label: "播放" },
  { id: "diagnostics", label: "诊断" },
  { id: "about", label: "关于" }
];
export const SOURCE_SETTINGS_SECTION_LABELS: Array<{ id: SourceSettingsSection; label: string }> = [
  { id: "sources", label: "内容源" },
  { id: "sourceTools", label: "源工具" },
  { id: "homeShelves", label: "首页分类" },
  { id: "ui", label: "界面" }
];
export const DIAGNOSTICS_SETTINGS_SECTION_LABELS: Array<{ id: DiagnosticsSettingsSection; label: string }> = [
  { id: "diagnostics", label: "诊断" }
];

interface PlayerRuntimeView {
  ipcSocket: string;
  status: PlayerStatus;
}

interface SettingsViewProps {
  activeTab: SettingsTab;
  activeSourceSection: SourceSettingsSection;
  activeDiagnosticsSection: DiagnosticsSettingsSection;
  appHealth: AppHealthReport | null;
  devicePassthrough: DevicePassthroughReport | null;
  systemDisplay: SystemDisplayReport | null;
  systemDisplayDraft: RuntimeDisplaySettings;
  systemInfo: SystemRuntimeInfo | null;
  systemLogs: SystemLogEntry[];
  homeShelfCategories: MediaCategory[];
  homeShelfCategoryId: string;
  homeShelfEnabled: boolean;
  isDefaultHomeShelfSelected: boolean;
  homeShelfNameDraft: string;
  homeShelfSelectedId: string;
  homeShelves: HomeShelf[];
  homeShelfSourceId: string;
  isLoadingHomeShelfCategories: boolean;
  isLoadingPlaybackSettings: boolean;
  isPlayingAudioTest: boolean;
  isCheckingUpdate: boolean;
  message: string | null;
  playbackPreferences: PlaybackPreferences;
  playerRuntime: PlayerRuntimeView | null;
  surfaceMode: PlaybackSurface;
  settingsActionFocusIndex: number;
  settingsActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  sourceSettingsActionRefs: MutableRefObject<Array<HTMLElement | null>>;
  settingsFocusArea: SettingsFocusArea;
  settingsSectionTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  settingsTabRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  sources: Source[];
  subscriptions: Subscription[];
  subscriptionActionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  subscriptionDraft: string;
  subscriptionKind: SubscriptionKind;
  subscriptionTypeFocusIndex: number;
  subscriptionTypeRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  tvUiPreferences: TvUiPreferences;
  updateCheckError: string | null;
  updatePreferences: UpdatePreferences;
  updateResult: ReleaseUpdateInfo | null;
  onAddSubscription(): Promise<SubscriptionConnectionResult | undefined>;
  onPlaybackPreferencesChange(value: PlaybackPreferences): void;
  onCreateHomeShelfDraft(): void;
  onDeleteSubscription(id: string): void;
  onDeleteHomeShelf(): void;
  onHomeShelfCategoryChange(value: string): void;
  onHomeShelfEnabledChange(value: boolean): void;
  onHomeShelfNameDraftChange(value: string): void;
  onHomeShelfSourceChange(value: string): void;
  onMoveHomeShelf(direction: "down" | "up"): void;
  onPlayAudioTest(): void;
  onSaveHomeShelf(): void;
  onSavePlaybackPreferences(): void;
  onSaveSubscription(): Promise<SubscriptionConnectionResult | undefined>;
  onSourceActionCountChange(count: number, layout: FocusLayoutItem[]): void;
  onSourcePreferenceChange(value: SourcePreferenceInput): void;
  onSelectDiagnosticsSection(section: DiagnosticsSettingsSection): void;
  onSelectHomeShelf(id: string, index: number): void;
  onSelectSourceSection(section: SourceSettingsSection): void;
  onSelectTab(tab: SettingsTab): void;
  onSubscriptionSync(id: string): void;
  onSubscriptionDraftChange(value: string): void;
  onSubscriptionEnabledChange(id: string, enabled: boolean): void;
  onSubscriptionKindChange(value: SubscriptionKind): void;
  onSubscriptionTest(id: string): Promise<SubscriptionConnectionResult>;
  onTvUiPreferencesChange(value: TvUiPreferences): void;
  onCheckForUpdates(): void;
  onOpenLatestRelease(): void;
  onUpdatePreferencesChange(enabled: boolean): void;
  onSaveTvUiPreferences(): void;
  onSaveSystemDisplaySettings(): void;
  onSystemDisplayDraftChange(value: RuntimeDisplaySettings): void;
  onClearSourceCatalogCache(): Promise<void>;
  onRefreshSystemLogs(): Promise<void>;
}

export function SettingsView(props: SettingsViewProps) {
  const isSourceTab = props.activeTab === "sources";
  const isSourceManagementSection = props.activeSourceSection === "sources";
  const isSourceToolsSection = props.activeSourceSection === "sourceTools";
  const isHomeShelfSection = props.activeSourceSection === "homeShelves";
  const isTvUiSection = props.activeSourceSection === "ui";
  const isSubscriptionTab = props.activeTab === "subscription";
  const isPlaybackTab = props.activeTab === "playback";
  const isDiagnosticsTab = props.activeTab === "diagnostics";
  const isDiagnosticsPanelSection = props.activeDiagnosticsSection === "diagnostics";
  const isAboutTab = props.activeTab === "about";

  return (
    <section className="settings-view" aria-label="设置">
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        {SETTINGS_TAB_LABELS.map((tab, index) => {
          const isSelected = props.activeTab === tab.id;
          return (
            <button
              aria-selected={isSelected}
              className="settings-tab"
              data-focused={props.settingsFocusArea === "tabs" && isSelected}
              key={tab.id}
              ref={(element) => {
                props.settingsTabRefs.current[index] = element;
              }}
              role="tab"
              tabIndex={props.settingsFocusArea === "tabs" && isSelected ? 0 : -1}
              type="button"
              onClick={() => props.onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {isSourceTab ? (
        <>
          <div className="settings-secondary-tabs" role="tablist" aria-label="内容源设置分类">
            {SOURCE_SETTINGS_SECTION_LABELS.map((section, index) => {
              const isSelected = props.activeSourceSection === section.id;
              return (
                <button
                  aria-selected={isSelected}
                  className="settings-secondary-tab"
                  data-focused={props.settingsFocusArea === "sourceSections" && props.settingsActionFocusIndex === index}
                  key={section.id}
                  ref={(element) => {
                    props.settingsSectionTabRefs.current[index] = element;
                  }}
                  role="tab"
                  tabIndex={props.settingsFocusArea === "sourceSections" && props.settingsActionFocusIndex === index ? 0 : -1}
                  type="button"
                  onClick={() => props.onSelectSourceSection(section.id)}
                >
                  {section.label}
                </button>
              );
            })}
          </div>
          {isSourceManagementSection ? (
            <SourceSettingsPanel
              actionFocusIndex={props.settingsActionFocusIndex}
              actionRefs={props.sourceSettingsActionRefs}
              focusArea={props.settingsFocusArea}
              message={null}
              sources={props.sources}
              subscriptions={props.subscriptions}
              onActionCountChange={props.onSourceActionCountChange}
              onChange={props.onSourcePreferenceChange}
            />
          ) : null}
          {isSourceToolsSection ? (
            <SourceToolsPanel
              actionFocusIndex={props.settingsActionFocusIndex}
              actionRefs={props.sourceSettingsActionRefs}
              focusArea={props.settingsFocusArea}
              sources={props.sources}
              onActionCountChange={props.onSourceActionCountChange}
            />
          ) : null}
          {isHomeShelfSection ? (
            <HomeShelfSettingsPanel
              categories={props.homeShelfCategories}
              categoryId={props.homeShelfCategoryId}
              enabled={props.homeShelfEnabled}
              isDefaultShelfSelected={props.isDefaultHomeShelfSelected}
              isLoadingCategories={props.isLoadingHomeShelfCategories}
              message={null}
              nameDraft={props.homeShelfNameDraft}
              selectedId={props.homeShelfSelectedId}
              settingsActionFocusIndex={props.settingsActionFocusIndex}
              settingsActionRefs={props.settingsActionRefs}
              settingsFocusArea={props.settingsFocusArea}
              shelves={props.homeShelves}
              sourceId={props.homeShelfSourceId}
              sources={props.sources}
              onCategoryChange={props.onHomeShelfCategoryChange}
              onCreateDraft={props.onCreateHomeShelfDraft}
              onDelete={props.onDeleteHomeShelf}
              onEnabledChange={props.onHomeShelfEnabledChange}
              onMove={props.onMoveHomeShelf}
              onNameDraftChange={props.onHomeShelfNameDraftChange}
              onSave={props.onSaveHomeShelf}
              onSelectShelf={props.onSelectHomeShelf}
              onSourceChange={props.onHomeShelfSourceChange}
            />
          ) : null}
          {isTvUiSection ? (
            <TvUiSettingsPanel
              actionFocusIndex={props.settingsActionFocusIndex}
              actionRefs={props.settingsActionRefs}
              focusArea={props.settingsFocusArea}
              message={null}
              preferences={props.tvUiPreferences}
              surfaceMode={props.surfaceMode}
              onChange={props.onTvUiPreferencesChange}
              onSave={props.onSaveTvUiPreferences}
            />
          ) : null}
          {props.message ? <p className="settings-message">{props.message}</p> : null}
        </>
      ) : isSubscriptionTab ? (
        <SubscriptionSettingsPanel
          actionFocusIndex={props.settingsActionFocusIndex}
          actionRefs={props.subscriptionActionRefs}
          focusArea={props.settingsFocusArea}
          message={props.message}
          sources={props.sources}
          subscriptions={props.subscriptions}
          subscriptionDraft={props.subscriptionDraft}
          subscriptionKind={props.subscriptionKind}
          subscriptionTypeFocusIndex={props.subscriptionTypeFocusIndex}
          subscriptionTypeRefs={props.subscriptionTypeRefs}
          onAddSubscription={props.onAddSubscription}
          onDeleteSubscription={props.onDeleteSubscription}
          onSaveSubscription={props.onSaveSubscription}
          onSubscriptionSync={props.onSubscriptionSync}
          onSubscriptionDraftChange={props.onSubscriptionDraftChange}
          onSubscriptionEnabledChange={props.onSubscriptionEnabledChange}
          onSubscriptionKindChange={props.onSubscriptionKindChange}
          onSubscriptionTest={props.onSubscriptionTest}
        />
      ) : isPlaybackTab ? (
        <section className="settings-card playback-settings-card" aria-label="播放设置">
          <div className="panel-heading">
            <span>播放</span>
            <strong>{props.isLoadingPlaybackSettings ? "刷新中" : "飞牛控制台"}</strong>
          </div>

          <PlaybackPolicySettingsPanel
            actionFocusIndex={props.settingsActionFocusIndex}
            actionRefs={props.settingsActionRefs}
            focusArea={props.settingsFocusArea}
            preferences={props.playbackPreferences}
            onChange={props.onPlaybackPreferencesChange}
            onSave={props.onSavePlaybackPreferences}
          />

          <AudioSettingsPanel
            actionOffset={PLAYBACK_POLICY_ACTION_COUNT}
            isPlayingAudioTest={props.isPlayingAudioTest}
            settingsActionFocusIndex={props.settingsActionFocusIndex}
            settingsActionRefs={props.settingsActionRefs}
            settingsFocusArea={props.settingsFocusArea}
            systemDisplay={props.systemDisplay}
            systemDisplayDraft={props.systemDisplayDraft}
            onPlayAudioTest={props.onPlayAudioTest}
            onSaveSystemDisplaySettings={props.onSaveSystemDisplaySettings}
            onSystemDisplayDraftChange={props.onSystemDisplayDraftChange}
          />

          <section className="playback-skip-help" aria-label="片头片尾设置">
            <strong>片头片尾按片子保存</strong>
            <p>播放时在控制条记录当前片子的片头和片尾，下次播放同一片子会自动读取。</p>
          </section>
          {props.message ? <p className="settings-message">{props.message}</p> : null}
        </section>
      ) : isDiagnosticsTab ? (
        <>
          <div className="settings-secondary-tabs" role="tablist" aria-label="诊断设置分类">
            {DIAGNOSTICS_SETTINGS_SECTION_LABELS.map((section, index) => {
              const isSelected = props.activeDiagnosticsSection === section.id;
              return (
                <button
                  aria-selected={isSelected}
                  className="settings-secondary-tab"
                  data-focused={props.settingsFocusArea === "diagnosticSections" && props.settingsActionFocusIndex === index}
                  key={section.id}
                  ref={(element) => {
                    props.settingsSectionTabRefs.current[index] = element;
                  }}
                  role="tab"
                  tabIndex={props.settingsFocusArea === "diagnosticSections" && props.settingsActionFocusIndex === index ? 0 : -1}
                  type="button"
                  onClick={() => props.onSelectDiagnosticsSection(section.id)}
                >
                  {section.label}
                </button>
              );
            })}
          </div>
          {isDiagnosticsPanelSection ? (
            <DiagnosticsSettingsPanel
              actionFocusIndex={props.settingsActionFocusIndex}
              actionRefs={props.settingsActionRefs}
              appVersion={APP_VERSION}
              appHealth={props.appHealth}
              devicePassthrough={props.devicePassthrough}
              focusArea={props.settingsFocusArea}
              playerRuntime={props.playerRuntime}
              sources={props.sources}
              subscriptions={props.subscriptions}
              systemDisplay={props.systemDisplay}
              systemInfo={props.systemInfo}
              systemLogs={props.systemLogs}
              onClearSourceCatalogCache={props.onClearSourceCatalogCache}
              onRefreshSystemLogs={props.onRefreshSystemLogs}
            />
          ) : null}
        </>
      ) : isAboutTab ? (
        <>
          <section className="settings-card settings-about-card" aria-label="关于">
            <div className="panel-heading">
              <span>关于</span>
              <strong>BaoTvBox</strong>
            </div>
            <dl className="source-info-grid settings-about-grid">
              <div>
                <dt>应用</dt>
                <dd>BaoTvBox</dd>
              </div>
              <div>
                <dt>版本</dt>
                <dd>{APP_VERSION}</dd>
              </div>
              <div>
                <dt>设备架构</dt>
                <dd>{props.systemInfo?.architecture ?? "unknown/unknown"}</dd>
              </div>
              <div>
                <dt>运行环境</dt>
                <dd>{props.systemInfo?.runtimeLabel || "本地运行"}</dd>
              </div>
              <div>
                <dt>数据目录</dt>
                <dd>{props.systemInfo?.dataDir || "-"}</dd>
              </div>
              <div>
                <dt>主机名</dt>
                <dd>{props.systemInfo?.hostname || "-"}</dd>
              </div>
              <div>
                <dt>CPU</dt>
                <dd>
                  {props.systemInfo?.cpuModel || "未知"} / {props.systemInfo?.cpuCores ?? 0} 核
                </dd>
              </div>
              <div>
                <dt>Node</dt>
                <dd>{props.systemInfo?.nodeVersion || "-"}</dd>
              </div>
            </dl>
          </section>
          <UpdateSettingsPanel
            actionFocusIndex={props.settingsActionFocusIndex}
            actionRefs={props.settingsActionRefs}
            error={props.updateCheckError}
            focusArea={props.settingsFocusArea}
            isChecking={props.isCheckingUpdate}
            preferences={props.updatePreferences}
            result={props.updateResult}
            onCheck={props.onCheckForUpdates}
            onOpenRelease={props.onOpenLatestRelease}
            onToggle={props.onUpdatePreferencesChange}
          />
        </>
      ) : null}
    </section>
  );
}
