import type { SystemRuntimeInfo } from "../shared/systemInfo";
import { DEFAULT_RUNTIME_DISPLAY_SETTINGS, type SystemDisplayReport } from "../shared/system";
import type { AppHealthReport, DevicePassthroughReport } from "./api";

interface BuildDiagnosticsReportInput {
  appVersion: string;
  appHealth: AppHealthReport | null;
  devicePassthrough: DevicePassthroughReport | null;
  generatedAt: string;
  locationHref: string;
  systemDisplay: SystemDisplayReport | null;
  systemInfo: SystemRuntimeInfo | null;
  userAgent: string;
}

function serviceStatusLabel(report: AppHealthReport | null): string {
  return report ? (report.ok ? "正常" : "异常") : "未加载";
}

export function formatDiagnosticBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "未知";
  }

  const gibibytes = value / 1024 / 1024 / 1024;
  if (gibibytes >= 1) {
    return `${gibibytes.toFixed(1)} GB`;
  }

  const mebibytes = value / 1024 / 1024;
  return `${mebibytes.toFixed(0)} MB`;
}

function formatDevicePassthrough(report: DevicePassthroughReport | null): string[] {
  if (!report) {
    return ["状态: 未加载"];
  }

  return [
    `状态: ${report.ok ? "正常" : "需要处理"}`,
    `硬件模式: ${report.profile}`,
    ...report.items.map(
      (item) => `- ${item.label} ${item.path} available=${item.available} readable=${item.readable} reason=${item.reason} suggestion=${item.suggestion}`
    )
  ];
}

function formatDisplay(report: SystemDisplayReport | null): string[] {
  if (!report) {
    return ["状态: 未加载"];
  }

  const settings = report.settings ?? DEFAULT_RUNTIME_DISPLAY_SETTINGS;
  return [
    `runtimeFile: ${report.runtimeFile || "-"}`,
    `mpvAudioDevice: ${settings.mpvAudioDevice}`,
    `mpvAudioDriver: ${settings.mpvAudioDriver}`,
    `audioDeviceProbeError: ${report.audioDeviceProbeError || "-"}`,
    ...(report.audioDevices ?? []).map((device) => `- audioDevice: ${device.id} kind=${device.kind} description=${device.description}`)
  ];
}

export function buildDiagnosticsReport(input: BuildDiagnosticsReportInput): string {
  const systemInfo = input.systemInfo;
  const cpuLabel = systemInfo ? `${systemInfo.cpuModel || "未知"} / ${systemInfo.cpuCores || 0} 核` : "未知";
  const lines = [
    "BaoTvBox 诊断信息",
    `生成时间: ${input.generatedAt}`,
    `应用版本: ${input.appVersion}`,
    `页面地址: ${input.locationHref || "-"}`,
    `浏览器: ${input.userAgent || "-"}`,
    "",
    "[服务]",
    `服务状态: ${serviceStatusLabel(input.appHealth)}`,
    "",
    "[系统]",
    `设备架构: ${systemInfo?.architecture ?? "unknown/unknown"}`,
    `运行环境: ${systemInfo?.runtimeLabel || "-"} (${systemInfo?.runtimeMode || "local"})`,
    `数据目录: ${systemInfo?.dataDir || "-"}`,
    `主机名: ${systemInfo?.hostname || "-"}`,
    `CPU: ${cpuLabel}`,
    `总内存: ${formatDiagnosticBytes(systemInfo?.totalMemoryBytes ?? 0)}`,
    `系统运行时长: ${systemInfo?.uptimeSeconds ?? 0}s`,
    `Node: ${systemInfo?.nodeVersion || "-"} (${systemInfo?.nodePlatform || "-"}/${systemInfo?.nodeArch || "-"})`,
    "",
    "[设备直通]",
    ...formatDevicePassthrough(input.devicePassthrough),
    "",
    "[音频]",
    ...formatDisplay(input.systemDisplay)
  ];

  return lines.join("\n");
}
