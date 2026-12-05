import { useEffect, useState, type MutableRefObject } from "react";
import type { Source } from "../shared/media";
import {
  DEFAULT_SUBSCRIPTION_ID,
  type AndroidSpiderRequirementReport,
  type Subscription,
  type SubscriptionConfigProfile,
  type SubscriptionHealthStatus,
  type SubscriptionKind,
  type SubscriptionProbeNotice,
  type SubscriptionSourceTypeCounts,
  type SubscriptionType
} from "../shared/settings";
import { fetchAndroidSpiderStatus, SubscriptionProbeRequestError, type SubscriptionConnectionResult } from "./api";
import type { SettingsFocusArea } from "./navigation";
import { createQrCodeDataUrl } from "./qrCode";

interface SubscriptionSettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  focusArea: SettingsFocusArea;
  message: string | null;
  sources: Source[];
  subscriptions: Subscription[];
  subscriptionDraft: string;
  subscriptionKind: SubscriptionKind;
  subscriptionTypeFocusIndex: number;
  subscriptionTypeRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  onAddSubscription(): Promise<SubscriptionConnectionResult | undefined>;
  onDeleteSubscription(id: string): void;
  onSaveSubscription(): Promise<SubscriptionConnectionResult | undefined>;
  onSubscriptionSync(id: string): void;
  onSubscriptionDraftChange(value: string): void;
  onSubscriptionEnabledChange(id: string, enabled: boolean): void;
  onSubscriptionKindChange(value: SubscriptionKind): void;
  onSubscriptionTest(id: string): Promise<SubscriptionConnectionResult>;
}

interface SubscriptionTestViewState {
  alternateUrl?: string;
  androidSpider?: AndroidSpiderRequirementReport;
  configProfile?: SubscriptionConfigProfile;
  detectedKind?: SubscriptionKind;
  message: string;
  notice?: SubscriptionProbeNotice;
  noticeQrDataUrl?: string;
  scanComplete?: boolean;
  status: "error" | "loading" | "notice" | "success";
  sourceTypes?: SubscriptionSourceTypeCounts;
}

const SUBSCRIPTION_KIND_OPTIONS: Array<{ help: string; kind: SubscriptionKind; label: string }> = [
  { help: "TVBox / TVBox2 JSON 点播配置，可同时读取配置内直播", kind: "single", label: "单仓" },
  { help: "包含多个单仓地址的仓库配置，保存后自动展开", kind: "warehouse", label: "多仓" },
  { help: "独立 TXT、M3U 或 M3U8 直播订阅", kind: "live", label: "直播" }
];

const ANDROID_SPIDER_STATUS_POLL_MS = 2_000;
const ANDROID_SPIDER_DOWNLOAD_CONFIRM_CHECKS = 2;
const ANDROID_SPIDER_STATUS_MAX_POLLS = (10 * 60 * 1_000) / ANDROID_SPIDER_STATUS_POLL_MS;

function maskSubscriptionUrl(url: string): string {
  if (!url) {
    return "未设置";
  }

  const maskedUrl = url.replace(/([?&][^=&#]*(?:token|key|secret|password)[^=&#]*=)([^&#]*)/gi, (_match, prefix: string, value: string) => {
    return `${prefix}${value ? `${value.slice(0, 3)}…` : "…"}`;
  });

  return maskedUrl.length > 96 ? `${maskedUrl.slice(0, 95)}…` : maskedUrl;
}

function subscriptionTypeLabel(type: SubscriptionType): string {
  return type === "tvbox2" ? "TVBox2" : type;
}

function subscriptionKindLabel(kind: SubscriptionKind): string {
  if (kind === "warehouse") {
    return "多仓";
  }
  if (kind === "live") {
    return "直播";
  }
  return "单仓";
}

function subscriptionCountLabel(subscription: Subscription, sources: Source[], subscriptions: Subscription[]): string {
  if (subscription.kind === "warehouse") {
    return `${subscriptions.filter((item) => item.parentId === subscription.id).length} 个子仓`;
  }
  if (subscription.kind === "live") {
    return "直播频道";
  }
  return `${countSubscriptionSources(subscription, sources)} 个源`;
}

function subscriptionTestCountLabel(subscription: Pick<Subscription, "kind">, count: number): string {
  if (subscription.kind === "warehouse") {
    return `${count} 个子仓`;
  }
  if (subscription.kind === "live") {
    return `${count} 个频道`;
  }
  return `${count} 个源`;
}

function subscriptionHealthLabel(status: SubscriptionHealthStatus): string {
  if (status === "healthy") {
    return "健康";
  }
  if (status === "error") {
    return "异常";
  }
  return "未知";
}

function subscriptionRuntimeLabel(subscription: Pick<Subscription, "enabled" | "healthStatus">): string {
  if (!subscription.enabled) {
    return "停用";
  }
  return subscription.healthStatus === "error" ? "异常暂停" : "启用";
}

function countSubscriptionSources(subscription: Subscription, sources: Source[]): number {
  return sources.filter((source) => (source.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID) === subscription.id).length;
}

function noticeTargetHost(actionUrl?: string): string {
  if (!actionUrl) {
    return "";
  }
  try {
    return new URL(actionUrl).hostname;
  } catch {
    return "";
  }
}

async function createTestViewState(result: SubscriptionConnectionResult, successMessage: string): Promise<SubscriptionTestViewState> {
  let noticeQrDataUrl: string | undefined;
  if (result.notice?.qrContent) {
    try {
      noticeQrDataUrl = await createQrCodeDataUrl(result.notice.qrContent);
    } catch {
      noticeQrDataUrl = undefined;
    }
  }
  return {
    ...(result.androidSpider ? { androidSpider: result.androidSpider } : {}),
    ...(result.configProfile ? { configProfile: result.configProfile } : {}),
    ...(result.detectedKind ? { detectedKind: result.detectedKind } : {}),
    message: result.ok ? successMessage : (result.notice?.message ?? "订阅地址当前不可用"),
    ...(result.notice ? { notice: result.notice } : {}),
    ...(noticeQrDataUrl ? { noticeQrDataUrl } : {}),
    status: result.ok ? "success" : result.notice ? "notice" : "error",
    ...(typeof result.scanComplete === "boolean" ? { scanComplete: result.scanComplete } : {}),
    ...(result.sourceTypes ? { sourceTypes: result.sourceTypes } : {})
  };
}

function SubscriptionSourceSummary({ counts, scanComplete }: { counts: SubscriptionSourceTypeCounts; scanComplete?: boolean }) {
  const nonLiveCount = counts.androidSpider + counts.cms + counts.drpy + counts.httpSpider + counts.unsupported;
  const items =
    counts.live > 0 && nonLiveCount === 0
      ? [["直播频道", counts.live]]
      : [
          ["CMS", counts.cms],
          ["DRPY", counts.drpy],
          ["Android Spider", counts.androidSpider],
          ...(counts.httpSpider > 0 ? [["HTTP Spider", counts.httpSpider]] : []),
          ...(counts.unsupported > 0 ? [["暂不支持", counts.unsupported]] : [])
        ];
  return (
    <section className="subscription-source-summary" aria-label="订阅源类型统计">
      <strong>源类型统计</strong>
      <div>
        {items.map(([label, count]) => (
          <span data-kind={label === "Android Spider" && Number(count) > 0 ? "android" : undefined} key={String(label)}>
            {label} {count}
          </span>
        ))}
      </div>
      {scanComplete === false ? <p>当前仅完成部分配置统计，实际数量可能更多。</p> : null}
    </section>
  );
}

function androidSpiderRuntimeState(report?: AndroidSpiderRequirementReport) {
  return report?.state ?? (report?.ready ? "ready" : report?.configured ? "starting" : "disabled");
}

function useObservedAndroidSpiderStatus(initialReport?: AndroidSpiderRequirementReport) {
  const [sourceReport, setSourceReport] = useState(initialReport);
  const [report, setReport] = useState(initialReport);
  const [pollCount, setPollCount] = useState(0);

  if (sourceReport !== initialReport) {
    // 新的订阅检测结果必须在本次提交中立即显示，不能先短暂渲染上一次本地轮询状态。
    setSourceReport(initialReport);
    setReport(initialReport);
    setPollCount(0);
  }

  const state = androidSpiderRuntimeState(report);
  const pending = Boolean(report?.configured && (state === "downloading" || state === "starting"));
  const timedOut = pending && pollCount >= ANDROID_SPIDER_STATUS_MAX_POLLS;

  useEffect(() => {
    if (!pending || timedOut) {
      return;
    }

    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      void fetchAndroidSpiderStatus()
        .then((status) => {
          if (cancelled) {
            return;
          }
          setReport((current) =>
            current
              ? {
                  ...current,
                  configured: status.configured,
                  ready: status.ready,
                  state: status.state
                }
              : current
          );
        })
        .catch(() => {
          // 短暂断网与容器准备中无法仅凭一次请求区分；保留上次状态，按固定间隔继续复检。
        })
        .finally(() => {
          if (!cancelled) {
            setPollCount((current) => current + 1);
          }
        });
    }, ANDROID_SPIDER_STATUS_POLL_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [pending, pollCount, timedOut]);

  return {
    confirmingDownload: state === "downloading" && pollCount < ANDROID_SPIDER_DOWNLOAD_CONFIRM_CHECKS,
    report,
    state,
    timedOut
  };
}

function SubscriptionProbeDetails({ state, onUseAlternate }: { state: SubscriptionTestViewState; onUseAlternate?(url: string): void }) {
  const observedAndroidSpider = useObservedAndroidSpiderStatus(state.androidSpider);
  const androidSpider = observedAndroidSpider.report;
  const notice = state.notice;
  if (!androidSpider && !notice && !state.sourceTypes && !state.configProfile && !state.alternateUrl) {
    return null;
  }
  const androidSpiderState = observedAndroidSpider.state;
  const androidSpiderStatus = !androidSpider?.configured
    ? "required"
    : androidSpiderState === "ready"
      ? "ready"
      : androidSpiderState === "unhealthy" || observedAndroidSpider.timedOut
        ? "error"
        : "loading";
  const androidSpiderTitle = observedAndroidSpider.confirmingDownload
    ? "正在确认 Android Spider 状态"
    : observedAndroidSpider.timedOut
      ? "Android Spider 长时间未就绪"
      : !androidSpider?.configured
        ? "需要开启 Android Spider"
        : androidSpiderState === "ready"
          ? "Android Spider 已就绪"
          : androidSpiderState === "unhealthy"
            ? "Android Spider 解析进程异常"
            : androidSpiderState === "downloading"
              ? "Android Spider 正在下载"
              : "Android Spider 正在启动";

  return (
    <div className="subscription-probe-details">
      {state.sourceTypes ? <SubscriptionSourceSummary counts={state.sourceTypes} scanComplete={state.scanComplete} /> : null}
      {state.configProfile ? (
        <section className="subscription-config-profile" aria-label="TVBox 根配置附加信息">
          <strong>已识别 TVBox 根配置附加信息</strong>
          {state.configProfile.notice ? <p>公告：{state.configProfile.notice}</p> : null}
          <div className="subscription-config-profile-tags">
            {state.configProfile.logoUrl ? <em>Logo</em> : null}
            {state.configProfile.wallpaperUrl ? <em>壁纸</em> : null}
            {state.configProfile.danmakuUrl ? <em>弹幕 API</em> : null}
          </div>
          {state.configProfile.ignoredFields.length > 0 ? (
            <p>
              为避免第三方仓库接管主服务网络，未应用：{state.configProfile.ignoredFields.join("、")}。这些字段只记录存在，不会修改 BaoTvBox 的
              DNS、代理或全局请求头。
            </p>
          ) : null}
        </section>
      ) : null}
      {androidSpider ? (
        <section aria-label="Android Spider 兼容" className="subscription-requirement" data-status={androidSpiderStatus}>
          <div>
            <strong>{androidSpiderTitle}</strong>
            <p>
              检测到 {androidSpider.sourceCount} 个 csp_* + JAR 影视源
              {!androidSpider.scanComplete ? "；部分子仓未完成检测，实际数量可能更多" : ""}。
            </p>
          </div>
          {observedAndroidSpider.confirmingDownload ? (
            <p className="subscription-requirement-copy">正在复核已启用容器的健康状态，连续两次未通过后才显示镜像准备状态。</p>
          ) : !androidSpider.configured ? (
            <div className="subscription-requirement-copy">
              <p>请到飞牛应用中心 → BaoTvBox → 应用设置，开启“Android Spider 兼容”后保存。</p>
              <p>再到飞牛 Docker → 项目管理 → bao-tv-box，依次执行“停止 → 构建”；构建完成后会自动启动，不需要再点“启动”。</p>
              <p>x86_64 需下载约 0.9 GB、解压后约占 2.2 GB；arm64 需下载约 0.6 GB、解压后约占 1.5 GB；两种架构均建议至少预留 1.5 GB 可用内存。</p>
              <p>x86_64 运行时还包含第三方 Houdini 兼容二进制，固定镜像摘要只能避免内容漂移，不能证明其供应链或再分发安全。</p>
            </div>
          ) : androidSpiderState === "ready" ? (
            <p className="subscription-requirement-copy">容器已通过健康检查，可以加载 Android Spider 源。</p>
          ) : androidSpiderState === "unhealthy" ? (
            <div className="subscription-requirement-copy">
              <p>解析进程已异常退出，应用会自动重新拉起；导致异常的源会被临时停用 15 分钟，避免拖死其它 CSP 源。</p>
              <p>请稍后重新测试。若持续异常，可在飞牛 Docker 中重启 bao-tv-box-android-spider 容器后再试。</p>
            </div>
          ) : observedAndroidSpider.timedOut ? (
            <div className="subscription-requirement-copy">
              <p>连续检查 10 分钟仍未就绪，已停止自动轮询；请检查 Docker 项目和容器日志后重新“测试连接”。</p>
            </div>
          ) : (
            <div className="subscription-requirement-copy">
              <div
                aria-label="Android Spider 启动进度"
                aria-valuetext={androidSpiderState === "downloading" ? "等待飞牛下载 Android Spider 镜像" : "等待 Android Spider 启动"}
                className="subscription-activation-progress"
                role="progressbar"
              >
                <span />
              </div>
              <p>若刚从应用设置开启，请先在飞牛 Docker 项目管理中对 bao-tv-box 执行“停止 → 构建”；构建完成后会自动启动。</p>
            </div>
          )}
          <p className="subscription-requirement-risk">
            <strong>高风险功能，仅建议高级用户：</strong>
            此类仓会执行第三方提供并可持续更新的 Android JAR，代码和更新权由源提供者控制。代码仍可经受控出口访问公网；Android
            直连回环、局域网和保留地址会被阻止，BaoTvBox 主服务访问 OmniBox 不受影响。若 JAR、ext 或接口本身位于局域网，该源将无法使用。ReDroid
            必须使用特权模式，即使不直接挂载主数据目录，也仍存在影响飞牛主机及其数据的潜在风险；网络隔离和 MD5
            校验都不能证明代码安全，请仅在能够核验来源并愿意承担风险时谨慎开启。
          </p>
        </section>
      ) : null}
      {notice ? (
        <section className="subscription-notice" data-kind={notice.kind}>
          {state.noticeQrDataUrl ? <img alt="公众号二维码" src={state.noticeQrDataUrl} /> : null}
          <div>
            <strong>第三方公众号提示（未经验证）</strong>
            <p>{notice.message}</p>
            {noticeTargetHost(notice.actionUrl) ? <p>二维码目标：{noticeTargetHost(notice.actionUrl)}</p> : null}
            <p>扫码会离开 BaoTvBox，目标可能包含推广、钓鱼或失效内容；应用只展示链接，不会自动打开或执行页面代码。</p>
            {notice.actionUrl ? (
              <a href={notice.actionUrl} rel="noreferrer" target="_blank">
                打开公众号说明
              </a>
            ) : null}
          </div>
        </section>
      ) : null}
      {state.alternateUrl ? (
        <section className="subscription-alternate-address">
          <div>
            <strong>可尝试饭太硬备用地址</strong>
            <p>{state.alternateUrl}</p>
          </div>
          <button className="ghost-button" type="button" onClick={() => onUseAlternate?.(state.alternateUrl!)}>
            使用饭太硬备用地址
          </button>
        </section>
      ) : null}
    </div>
  );
}

export function SubscriptionSettingsPanel(props: SubscriptionSettingsPanelProps) {
  const [testStates, setTestStates] = useState<Record<string, SubscriptionTestViewState>>({});
  const [draftTestState, setDraftTestState] = useState<SubscriptionTestViewState | null>(null);
  const [draftAction, setDraftAction] = useState<"add" | "save" | null>(null);
  const subscriptionById = new Map(props.subscriptions.map((subscription) => [subscription.id, subscription]));
  const selectedKind = SUBSCRIPTION_KIND_OPTIONS.find((option) => option.kind === props.subscriptionKind) ?? SUBSCRIPTION_KIND_OPTIONS[0];

  const updateTestStates = (update: (current: Record<string, SubscriptionTestViewState>) => Record<string, SubscriptionTestViewState>) => {
    setTestStates(update);
  };

  const testSubscription = (subscription: Subscription) => {
    if (testStates[subscription.id]?.status === "loading") {
      return;
    }

    updateTestStates((current) => ({
      ...current,
      [subscription.id]: { message: "测试中", status: "loading" }
    }));

    void props
      .onSubscriptionTest(subscription.id)
      .then(async (result) => {
        const state = await createTestViewState(result, `测试成功 · ${subscriptionTestCountLabel(subscription, result.sourceCount)}`);
        updateTestStates((current) => ({
          ...current,
          [subscription.id]: state
        }));
      })
      .catch((error: unknown) => {
        const message = error instanceof Error && error.message ? error.message : "连接失败";
        updateTestStates((current) => ({
          ...current,
          [subscription.id]: {
            ...(error instanceof SubscriptionProbeRequestError && error.alternateUrl ? { alternateUrl: error.alternateUrl } : {}),
            message: `测试失败 · ${message}`,
            status: "error"
          }
        }));
      });
  };

  const runDraftAction = (action: "add" | "save") => {
    if (draftAction) {
      return;
    }
    setDraftAction(action);
    setDraftTestState({ message: action === "add" ? "正在检测并添加" : "正在检测并保存", status: "loading" });
    const operation = action === "add" ? props.onAddSubscription : props.onSaveSubscription;
    void Promise.resolve(operation())
      .then(async (result) => {
        if (!result) {
          setDraftTestState(null);
          return;
        }
        const detectedKind = result.detectedKind ?? props.subscriptionKind;
        setDraftTestState(
          await createTestViewState(
            result,
            `自动识别为${subscriptionKindLabel(detectedKind)} · ${subscriptionTestCountLabel({ kind: detectedKind }, result.sourceCount)}`
          )
        );
      })
      .catch((error: unknown) => {
        setDraftTestState({
          ...(error instanceof SubscriptionProbeRequestError && error.alternateUrl ? { alternateUrl: error.alternateUrl } : {}),
          message: error instanceof Error ? error.message : "订阅检测失败",
          status: "error"
        });
      })
      .finally(() => setDraftAction(null));
  };

  return (
    <section className="settings-card subscription-card" aria-label="订阅设置">
      <div className="panel-heading">
        <span>订阅地址</span>
        <strong>{props.subscriptions.length > 0 ? `${props.subscriptions.length} 个订阅` : "默认"}</strong>
      </div>
      <div className="subscription-list" aria-label="订阅列表">
        {props.subscriptions.length > 0 ? (
          props.subscriptions.map((subscription, index) => {
            const actionOffset = 2 + index * 4;
            const testState = testStates[subscription.id];
            const isTesting = testState?.status === "loading";
            return (
              <article
                className="subscription-item"
                aria-label={`订阅 ${subscription.name}`}
                data-child={subscription.parentId ? "true" : "false"}
                data-kind={subscription.kind}
                key={subscription.id}
              >
                <div className="subscription-item-main">
                  <div className="subscription-item-heading">
                    <strong>{subscription.name}</strong>
                    <em
                      aria-label={`${subscription.name} 健康状态 ${subscriptionHealthLabel(subscription.healthStatus)}`}
                      className="subscription-health-status"
                      data-status={subscription.healthStatus}
                    >
                      {subscriptionHealthLabel(subscription.healthStatus)}
                    </em>
                    {subscription.parentId ? (
                      <span className="subscription-parent-label">来自 {subscriptionById.get(subscription.parentId)?.name ?? "多仓"}</span>
                    ) : null}
                  </div>
                  <span title={maskSubscriptionUrl(subscription.url)}>{maskSubscriptionUrl(subscription.url)}</span>
                </div>
                <div className="subscription-item-meta" aria-label={`${subscription.name} 信息`}>
                  <em className="subscription-kind-badge" data-kind={subscription.kind}>
                    {subscriptionKindLabel(subscription.kind)}
                  </em>
                  <em>{subscriptionTypeLabel(subscription.type)}</em>
                  <em
                    className="subscription-runtime-status"
                    data-status={subscription.enabled && subscription.healthStatus === "error" ? "paused" : subscription.enabled ? "enabled" : "disabled"}
                  >
                    {subscriptionRuntimeLabel(subscription)}
                  </em>
                  <em>{subscriptionCountLabel(subscription, props.sources, props.subscriptions)}</em>
                </div>
                <div className="subscription-item-actions">
                  <button
                    aria-label={`${subscription.enabled ? "停用" : "启用"} ${subscription.name}`}
                    className="ghost-button"
                    data-focused={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset}
                    ref={(element) => {
                      props.actionRefs.current[actionOffset] = element;
                    }}
                    tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset ? 0 : -1}
                    type="button"
                    onClick={() => props.onSubscriptionEnabledChange(subscription.id, !subscription.enabled)}
                  >
                    {subscription.enabled ? "停用" : "启用"}
                  </button>
                  <button
                    aria-busy={isTesting}
                    aria-disabled={isTesting || undefined}
                    aria-label={`${isTesting ? "正在测试" : "测试连接"} ${subscription.name}`}
                    className="ghost-button subscription-test-button"
                    data-focused={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 1}
                    ref={(element) => {
                      props.actionRefs.current[actionOffset + 1] = element;
                    }}
                    tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 1 ? 0 : -1}
                    type="button"
                    onClick={() => testSubscription(subscription)}
                  >
                    {isTesting ? <span aria-hidden="true" className="subscription-test-spinner" /> : null}
                    {isTesting ? "测试中" : "测试连接"}
                  </button>
                  <button
                    aria-label={`立即同步 ${subscription.name}`}
                    className="ghost-button"
                    data-focused={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 2}
                    ref={(element) => {
                      props.actionRefs.current[actionOffset + 2] = element;
                    }}
                    tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 2 ? 0 : -1}
                    type="button"
                    onClick={() => props.onSubscriptionSync(subscription.id)}
                  >
                    立即同步
                  </button>
                  <button
                    aria-label={`删除 ${subscription.name}`}
                    className="ghost-button"
                    data-focused={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 3}
                    ref={(element) => {
                      props.actionRefs.current[actionOffset + 3] = element;
                    }}
                    tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === actionOffset + 3 ? 0 : -1}
                    type="button"
                    onClick={() => props.onDeleteSubscription(subscription.id)}
                  >
                    删除
                  </button>
                </div>
                {testState ? (
                  <div className="subscription-test-feedback">
                    <span
                      className="subscription-test-result"
                      data-status={testState.status}
                      role={testState.status === "error" ? "alert" : "status"}
                      title={testState.message}
                    >
                      {testState.status === "loading" ? <span aria-hidden="true" className="subscription-test-spinner" /> : null}
                      {testState.message}
                    </span>
                  </div>
                ) : null}
                {testState ? <SubscriptionProbeDetails state={testState} onUseAlternate={props.onSubscriptionDraftChange} /> : null}
              </article>
            );
          })
        ) : (
          <p className="subscription-empty">暂无订阅</p>
        )}
      </div>
      <div className="subscription-type-group" role="radiogroup" aria-label="添加方式">
        {SUBSCRIPTION_KIND_OPTIONS.map((option, index) => (
          <button
            aria-checked={props.subscriptionKind === option.kind}
            aria-label={option.label}
            className="subscription-type-button"
            data-focused={props.focusArea === "subscriptionType" && props.subscriptionTypeFocusIndex === index}
            key={option.kind}
            ref={(element) => {
              props.subscriptionTypeRefs.current[index] = element;
            }}
            role="radio"
            tabIndex={props.focusArea === "subscriptionType" && props.subscriptionTypeFocusIndex === index ? 0 : -1}
            title={option.help}
            type="button"
            onClick={() => props.onSubscriptionKindChange(option.kind)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <label htmlFor="subscription-url">{selectedKind.label}地址</label>
      <div className="subscription-row">
        <input
          aria-label="订阅地址"
          id="subscription-url"
          spellCheck={false}
          type="url"
          value={props.subscriptionDraft}
          onChange={(event) => props.onSubscriptionDraftChange(event.target.value)}
        />
        <button
          className="ghost-button"
          data-focused={props.focusArea === "subscription" && props.actionFocusIndex === 0}
          ref={(element) => {
            props.actionRefs.current[0] = element;
          }}
          tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === 0 ? 0 : -1}
          type="button"
          disabled={Boolean(draftAction)}
          onClick={() => runDraftAction("save")}
        >
          {draftAction === "save" ? "检测中" : "保存默认配置"}
        </button>
        <button
          className="ghost-button"
          data-focused={props.focusArea === "subscription" && props.actionFocusIndex === 1}
          ref={(element) => {
            props.actionRefs.current[1] = element;
          }}
          tabIndex={props.focusArea === "subscription" && props.actionFocusIndex === 1 ? 0 : -1}
          type="button"
          disabled={Boolean(draftAction)}
          onClick={() => runDraftAction("add")}
        >
          {draftAction === "add" ? "检测中" : `添加${selectedKind.label}`}
        </button>
      </div>
      {draftTestState ? (
        <div className="subscription-draft-result" data-status={draftTestState.status} role={draftTestState.status === "error" ? "alert" : "status"}>
          {draftTestState.status === "loading" ? <span aria-hidden="true" className="subscription-test-spinner" /> : null}
          <strong>{draftTestState.message}</strong>
          <SubscriptionProbeDetails state={draftTestState} onUseAlternate={props.onSubscriptionDraftChange} />
        </div>
      ) : null}
      <p className="settings-message">{selectedKind.help}</p>
      {props.message ? <p className="settings-message">{props.message}</p> : null}
    </section>
  );
}
