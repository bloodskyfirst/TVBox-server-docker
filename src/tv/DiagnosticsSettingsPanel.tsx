import type { MutableRefObject } from "react";
import { useEffect, useState } from "react";
import type { SystemLogEntry } from "../shared/logs";
import type { PlayerStatus, Source } from "../shared/media";
import type { Subscription } from "../shared/settings";
import type { SystemRuntimeInfo } from "../shared/systemInfo";
import type { SystemDisplayReport } from "../shared/system";
import type { AppHealthReport, DevicePassthroughReport } from "./api";
import { buildDiagnosticsReport, formatDiagnosticBytes } from "./diagnosticsReport";
import type { SettingsFocusArea } from "./navigation";
import { createDiagnosticArchiveDownload, createDiagnosticArchiveShare, type DiagnosticArchiveShare } from "./api";

interface DiagnosticsSettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  appVersion: string;
  appHealth: AppHealthReport | null;
  devicePassthrough: DevicePassthroughReport | null;
  focusArea: SettingsFocusArea;
  playerRuntime: { ipcSocket: string; status: PlayerStatus } | null;
  sources: Source[];
  subscriptions: Subscription[];
  systemDisplay: SystemDisplayReport | null;
  systemInfo: SystemRuntimeInfo | null;
  systemLogs: SystemLogEntry[];
  onClearSourceCatalogCache(): Promise<void>;
  onRefreshSystemLogs(): Promise<void>;
}

async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!copied) {
    throw new Error("copy failed");
  }
}

function serviceStatusLabel(report: AppHealthReport | null): string {
  return report ? (report.ok ? "正常" : "异常") : "未加载";
}

function hardwareProfileLabel(report: DevicePassthroughReport | null): string {
  if (!report) {
    return "未加载";
  }
  return report.profile;
}

function formatSeconds(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "未设置";
  }

  const safeValue = Math.max(0, Math.floor(value));
  const hours = Math.floor(safeValue / 3600);
  const minutes = Math.floor((safeValue % 3600) / 60);
  const seconds = safeValue % 60;
  const paddedMinutes = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${paddedMinutes}:${paddedSeconds}` : `${paddedMinutes}:${paddedSeconds}`;
}

function playerStatusLabel(status: PlayerStatus | undefined): string {
  if (!status?.running) {
    return "未运行";
  }

  return status.paused ? "已暂停" : "播放中";
}

function sourceHealthSummary(sources: Source[]): string {
  if (sources.length === 0) {
    return "未加载";
  }

  const failedCount = sources.filter((source) => source.lastResolveError || (source.resolveFailureCount ?? 0) > 0).length;
  const healthyCount = sources.filter((source) => (source.resolveSuccessCount ?? 0) > 0 && !source.lastResolveError).length;
  return `${healthyCount} 正常 / ${failedCount} 异常 / ${sources.length} 总数`;
}

function subscriptionSyncSummary(subscriptions: Subscription[]): string {
  if (subscriptions.length === 0) {
    return "无订阅";
  }

  const latestSyncAt = subscriptions
    .map((subscription) => subscription.lastSyncAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  const errorCount = subscriptions.filter((subscription) => subscription.healthStatus === "error").length;
  const healthyCount = subscriptions.filter((subscription) => subscription.healthStatus === "healthy").length;
  return `${healthyCount} 正常 / ${errorCount} 异常 / 最近 ${latestSyncAt || "未同步"}`;
}

function downloadBlob(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

export function DiagnosticsSettingsPanel(props: DiagnosticsSettingsPanelProps) {
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [shareConfirmationPending, setShareConfirmationPending] = useState(false);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareResult, setShareResult] = useState<(DiagnosticArchiveShare & { localDownload?: false }) | null>(null);
  const [localArchivePassword, setLocalArchivePassword] = useState<string | null>(null);
  const isCopyFocused = props.focusArea === "diagnostics" && props.actionFocusIndex === 0;
  const isShareFocused = props.focusArea === "diagnostics" && props.actionFocusIndex === 1;
  const isCopyShareFocused = props.focusArea === "diagnostics" && props.actionFocusIndex === 2;
  const isClearCacheFocused = props.focusArea === "diagnostics" && props.actionFocusIndex === 3;
  const isRefreshLogsFocused = props.focusArea === "diagnostics" && props.actionFocusIndex === 4;
  const deviceStatus = props.devicePassthrough ? (props.devicePassthrough.ok ? "正常" : "需要检查") : "未加载";
  const deviceSummary = props.devicePassthrough ? (props.devicePassthrough.ok ? "当前模式可用" : "需要处理") : "未加载";

  const createReportText = () =>
    buildDiagnosticsReport({
      appVersion: props.appVersion,
      appHealth: props.appHealth,
      devicePassthrough: props.devicePassthrough,
      generatedAt: new Date().toISOString(),
      locationHref: typeof window === "undefined" ? "" : window.location.href,
      systemDisplay: props.systemDisplay,
      systemInfo: props.systemInfo,
      userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent
    });

  useEffect(() => {
    if (!shareConfirmationPending) {
      return;
    }
    const timer = window.setTimeout(() => {
      setShareConfirmationPending(false);
      setCopyMessage("上传确认已取消，请重新操作");
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [shareConfirmationPending]);

  const handleCopy = async () => {
    try {
      await copyText(createReportText());
      setCopyMessage("诊断信息已复制");
    } catch {
      setCopyMessage("复制失败，请检查浏览器剪贴板权限");
    }
  };

  const handleShare = async () => {
    if (shareLoading) {
      return;
    }
    if (!shareConfirmationPending) {
      setShareConfirmationPending(true);
      setCopyMessage("诊断包将上传到第三方临时服务；再次点击确认上传");
      return;
    }

    setShareConfirmationPending(false);
    setShareLoading(true);
    setShareResult(null);
    setLocalArchivePassword(null);
    setCopyMessage("正在脱敏、压缩并上传诊断包…");
    const diagnosticsText = createReportText();
    try {
      const result = await createDiagnosticArchiveShare(diagnosticsText);
      setShareResult(result);
      setCopyMessage(`诊断包已通过 ${result.provider} 上传`);
    } catch {
      try {
        const archive = await createDiagnosticArchiveDownload(diagnosticsText);
        downloadBlob(archive.blob, archive.fileName);
        setLocalArchivePassword(archive.password);
        setCopyMessage("临时服务不可用，诊断包已下载到本机");
      } catch {
        setCopyMessage("诊断包生成失败，请稍后重试");
      }
    } finally {
      setShareLoading(false);
    }
  };

  const handleClearCache = async () => {
    try {
      await props.onClearSourceCatalogCache();
      setCopyMessage("缓存已清理");
    } catch {
      setCopyMessage("缓存清理失败");
    }
  };

  const handleCopyShare = async () => {
    if (shareResult) {
      await handleCopyShareValue(`下载地址：${shareResult.shareUrl}\n解压密码：${shareResult.password}`, "分享信息");
      return;
    }
    if (localArchivePassword) {
      await handleCopyShareValue(`解压密码：${localArchivePassword}`, "分享信息");
    }
  };

  const handleRefreshLogs = async () => {
    try {
      await props.onRefreshSystemLogs();
      setCopyMessage("日志已刷新");
    } catch {
      setCopyMessage("日志刷新失败");
    }
  };

  const handleCopyShareValue = async (value: string, label: string) => {
    try {
      await copyText(value);
      setCopyMessage(`${label}已复制`);
    } catch {
      setCopyMessage(`${label}复制失败，请检查浏览器剪贴板权限`);
    }
  };

  return (
    <section className="settings-card diagnostics-settings-card" aria-label="诊断">
      <div className="panel-heading">
        <span>诊断</span>
        <strong>{deviceStatus}</strong>
      </div>
      <dl className="source-info-grid diagnostics-info-grid">
        <div>
          <dt>应用版本</dt>
          <dd>{props.appVersion}</dd>
        </div>
        <div>
          <dt>服务状态</dt>
          <dd>{serviceStatusLabel(props.appHealth)}</dd>
        </div>
        <div>
          <dt>播放器状态</dt>
          <dd>{playerStatusLabel(props.playerRuntime?.status)}</dd>
        </div>
        <div>
          <dt>IPC Socket</dt>
          <dd>{props.playerRuntime?.ipcSocket || "-"}</dd>
        </div>
        <div>
          <dt>播放时间</dt>
          <dd>{formatSeconds(props.playerRuntime?.status.positionSeconds)}</dd>
        </div>
        <div>
          <dt>内容源健康</dt>
          <dd>{sourceHealthSummary(props.sources)}</dd>
        </div>
        <div>
          <dt>订阅同步</dt>
          <dd>{subscriptionSyncSummary(props.subscriptions)}</dd>
        </div>
        <div>
          <dt>设备架构</dt>
          <dd>{props.systemInfo?.architecture ?? "unknown/unknown"}</dd>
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
          <dt>总内存</dt>
          <dd>{formatDiagnosticBytes(props.systemInfo?.totalMemoryBytes ?? 0)}</dd>
        </div>
        <div>
          <dt>设备直通</dt>
          <dd>{deviceSummary}</dd>
        </div>
        <div>
          <dt>硬件模式</dt>
          <dd>{hardwareProfileLabel(props.devicePassthrough)}</dd>
        </div>
        <div>
          <dt>运行配置</dt>
          <dd>{props.systemDisplay?.runtimeFile || "-"}</dd>
        </div>
      </dl>
      <section className="playback-device-list" aria-label="诊断设备直通">
        <div className="detail-section-heading">
          <span>设备直通</span>
          <strong>{props.devicePassthrough ? (props.devicePassthrough.ok ? "正常" : "异常") : "未加载"}</strong>
        </div>
        {(props.devicePassthrough?.items ?? []).map((item) => (
          <article className="playback-rule-item" data-active={item.available && item.readable} key={item.id}>
            <div>
              <strong>{item.label}</strong>
              <span>{item.path}</span>
              <span>{item.reason}</span>
            </div>
            <span className="source-match-empty">{item.suggestion}</span>
          </article>
        ))}
        {!props.devicePassthrough ? <p className="empty-text">设备直通状态加载中</p> : null}
      </section>
      <section className="diagnostics-log-list" aria-label="最近日志">
        <div className="detail-section-heading">
          <span>最近日志</span>
          <strong>{props.systemLogs.length} 条</strong>
        </div>
        {props.systemLogs.length > 0 ? (
          props.systemLogs.slice(0, 5).map((item) => (
            <article className="diagnostics-log-item" data-level={item.level} key={item.id}>
              <span>
                {item.createdAt} · {item.level.toUpperCase()}
              </span>
              <strong>{item.message}</strong>
              <small>
                {item.method ?? "-"} {item.path ?? "-"} · {item.statusCode ?? "-"} · {Math.max(0, Math.round(item.durationMs ?? 0))}ms
              </small>
            </article>
          ))
        ) : (
          <p className="empty-text">暂无日志</p>
        )}
      </section>
      <section className="diagnostics-share-card" aria-label="诊断包分享">
        <div>
          <strong>加密诊断包</strong>
          <span>包含诊断信息和 /var/log/apps/bao-tv-box.log，敏感凭证会在服务端脱敏。</span>
        </div>
        <p>上传到第三方临时服务前会使用 AES-256 加密；可一键复制分享链接和解压密码。</p>
        {shareResult ? (
          <div className="diagnostics-share-result-wrap">
            <dl className="diagnostics-share-result">
              <div>
                <dt>服务</dt>
                <dd>{shareResult.provider}</dd>
              </div>
              <div>
                <dt>分享链接</dt>
                <dd>
                  <a href={shareResult.shareUrl} rel="noreferrer" target="_blank">
                    {shareResult.shareUrl}
                  </a>
                </dd>
              </div>
              <div>
                <dt>解压密码</dt>
                <dd>
                  <code>{shareResult.password}</code>
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
        {localArchivePassword ? (
          <div className="diagnostics-local-password">
            <span>本地诊断包解压密码</span>
            <code>{localArchivePassword}</code>
          </div>
        ) : null}
      </section>
      <div className="settings-actions">
        <button
          className="ghost-button"
          data-focused={isCopyFocused}
          ref={(element) => {
            props.actionRefs.current[0] = element;
          }}
          tabIndex={isCopyFocused ? 0 : -1}
          type="button"
          onClick={handleCopy}
        >
          复制诊断信息
        </button>
        <button
          className="ghost-button"
          data-focused={isShareFocused}
          disabled={shareLoading}
          ref={(element) => {
            props.actionRefs.current[1] = element;
          }}
          tabIndex={isShareFocused ? 0 : -1}
          type="button"
          onClick={handleShare}
        >
          {shareLoading ? "正在生成诊断包…" : shareConfirmationPending ? "确认上传诊断包" : "生成分享链接"}
        </button>
        <button
          className="ghost-button"
          data-focused={isCopyShareFocused}
          disabled={!shareResult && !localArchivePassword}
          ref={(element) => {
            props.actionRefs.current[2] = element;
          }}
          tabIndex={isCopyShareFocused ? 0 : -1}
          type="button"
          onClick={() => void handleCopyShare()}
        >
          复制分享信息
        </button>
        <button
          className="ghost-button"
          data-focused={isClearCacheFocused}
          ref={(element) => {
            props.actionRefs.current[3] = element;
          }}
          tabIndex={isClearCacheFocused ? 0 : -1}
          type="button"
          onClick={handleClearCache}
        >
          清理缓存
        </button>
        <button
          className="ghost-button"
          data-focused={isRefreshLogsFocused}
          ref={(element) => {
            props.actionRefs.current[4] = element;
          }}
          tabIndex={isRefreshLogsFocused ? 0 : -1}
          type="button"
          onClick={handleRefreshLogs}
        >
          刷新日志
        </button>
      </div>
      {copyMessage ? <p className="settings-message">{copyMessage}</p> : null}
    </section>
  );
}
