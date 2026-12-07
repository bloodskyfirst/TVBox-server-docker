import { constants } from "node:fs";
import { access as nodeAccess, stat as nodeStat } from "node:fs/promises";
import type { HardwareProfile } from "../shared/system";

export interface DevicePassthroughItem {
  id: "input" | "snd" | "udev";
  label: string;
  path: string;
  available: boolean;
  readable: boolean;
  reason: string;
  suggestion: string;
}

export interface DevicePassthroughReport {
  ok: boolean;
  profile: HardwareProfile;
  items: DevicePassthroughItem[];
}

interface DeviceDefinition {
  id: DevicePassthroughItem["id"];
  label: string;
  path: string;
  missingSuggestion: string;
  deniedSuggestion: string;
}

export interface DeviceAccessAdapter {
  access(path: string, mode: number): Promise<void>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
}

const deviceDefinitions: DeviceDefinition[] = [
  {
    id: "snd",
    label: "音频直通",
    path: "/dev/snd",
    missingSuggestion: "在 FPK/Docker 配置中映射 /dev/snd，用于音频诊断与测试音输出。",
    deniedSuggestion: "确认容器已映射 /dev/snd，并给运行用户授予音频设备访问权限。"
  },
  {
    id: "input",
    label: "输入设备",
    path: "/dev/input",
    missingSuggestion: "在 FPK/Docker 配置中映射 /dev/input，用于 HDMI PCM 插孔检测（evtest）。",
    deniedSuggestion: "确认容器已映射 /dev/input，并允许运行用户读取输入设备。"
  },
  {
    id: "udev",
    label: "设备事件",
    path: "/run/udev",
    missingSuggestion: "在 FPK/Docker 配置中映射 /run/udev，用于识别设备热插拔。",
    deniedSuggestion: "确认容器已映射 /run/udev，并允许运行用户读取 udev 设备信息。"
  }
];

const defaultAdapter: DeviceAccessAdapter = {
  access: nodeAccess,
  stat: nodeStat
};

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
}

async function checkDevice(definition: DeviceDefinition, adapter: DeviceAccessAdapter): Promise<DevicePassthroughItem> {
  try {
    await adapter.stat(definition.path);
  } catch (error: unknown) {
    const code = errorCode(error);
    const reason = code === "EACCES" || code === "EPERM" ? `当前进程无法访问 ${definition.path}` : `未找到 ${definition.path}`;
    return {
      id: definition.id,
      label: definition.label,
      path: definition.path,
      available: false,
      readable: false,
      reason,
      suggestion: code === "EACCES" || code === "EPERM" ? definition.deniedSuggestion : definition.missingSuggestion
    };
  }

  try {
    await adapter.access(definition.path, constants.R_OK);
    return {
      id: definition.id,
      label: definition.label,
      path: definition.path,
      available: true,
      readable: true,
      reason: "可访问",
      suggestion: "无需处理。"
    };
  } catch {
    return {
      id: definition.id,
      label: definition.label,
      path: definition.path,
      available: true,
      readable: false,
      reason: `当前进程无法访问 ${definition.path}`,
      suggestion: definition.deniedSuggestion
    };
  }
}

export async function checkDevicePassthrough(adapter: DeviceAccessAdapter = defaultAdapter): Promise<DevicePassthroughReport> {
  const items = await Promise.all(deviceDefinitions.map((definition) => checkDevice(definition, adapter)));

  // 纯 API 网关：唯一档案是 web-only，没有强制依赖的宿主机设备；清单仅供诊断页参考。
  return {
    ok: true,
    profile: "web-only",
    items
  };
}
