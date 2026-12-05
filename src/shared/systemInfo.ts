export type SystemRuntimeMode = "docker" | "fnos-fpk" | "local";

export interface SystemRuntimeInfo {
  architecture: string;
  cpuCores: number;
  cpuModel: string;
  dataDir: string;
  hostname: string;
  nodeArch: string;
  nodePlatform: string;
  nodeVersion: string;
  runtimeLabel: string;
  runtimeMode: SystemRuntimeMode;
  totalMemoryBytes: number;
  uptimeSeconds: number;
}

export const DEFAULT_SYSTEM_RUNTIME_INFO: SystemRuntimeInfo = {
  architecture: "unknown/unknown",
  cpuCores: 0,
  cpuModel: "",
  dataDir: "",
  hostname: "",
  nodeArch: "",
  nodePlatform: "",
  nodeVersion: "",
  runtimeLabel: "本地运行",
  runtimeMode: "local",
  totalMemoryBytes: 0,
  uptimeSeconds: 0
};
