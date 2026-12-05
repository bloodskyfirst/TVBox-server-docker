import { existsSync } from "node:fs";
import { cpus, hostname, totalmem, uptime } from "node:os";
import type { SystemRuntimeInfo, SystemRuntimeMode } from "../shared/systemInfo";

interface ReadSystemRuntimeInfoOptions {
  dataDir?: string;
  env?: Record<string, string | undefined>;
  isContainer?: boolean;
}

const runtimeModeLabels: Record<SystemRuntimeMode, string> = {
  docker: "Docker / FPK 容器",
  "fnos-fpk": "飞牛 FPK",
  local: "本地运行"
};

function normalizeNodeArch(arch: string): string {
  if (arch === "x64") {
    return "amd64";
  }
  if (arch === "ia32") {
    return "386";
  }
  return arch || "unknown";
}

function normalizeRuntimeMode(value: string | undefined): SystemRuntimeMode | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "docker" || normalized === "fnos-fpk" || normalized === "local") {
    return normalized;
  }
  return null;
}

function isDockerLikeRuntime(env: Record<string, string | undefined>): boolean {
  if (env.container || env.DOCKER_CONTAINER || env.KUBERNETES_SERVICE_HOST) {
    return true;
  }
  return existsSync("/.dockerenv");
}

function resolveRuntimeMode(env: Record<string, string | undefined>, isContainer: boolean): SystemRuntimeMode {
  const explicitMode = normalizeRuntimeMode(env.BAOTVBOX_RUNTIME_MODE ?? env.BAOTVBOX_RUNTIME_ENV);
  if (explicitMode) {
    return explicitMode;
  }

  // FPK 钩子环境变量只在包生命周期脚本里稳定存在；如果进程能看到它们，优先标记为飞牛 FPK。
  if (env.TRIM_APPDEST || env.FNOS_APP_ID || env.FPK_APP_ID) {
    return "fnos-fpk";
  }

  // 当前 FPK 形态通过 Docker 编排运行，容器内无法稳定拿到宿主 fnOS 包环境，因此标记为 Docker / FPK 容器。
  return isContainer ? "docker" : "local";
}

export function readSystemRuntimeInfo(options: ReadSystemRuntimeInfoOptions = {}): SystemRuntimeInfo {
  const cpuList = cpus();
  const firstCpu = cpuList.find((cpu) => cpu.model.trim().length > 0);
  const nodePlatform = process.platform || "unknown";
  const nodeArch = process.arch || "unknown";
  const env = options.env ?? process.env;
  const runtimeMode = resolveRuntimeMode(env, options.isContainer ?? isDockerLikeRuntime(env));

  // 这里返回的是服务端/容器内看到的架构，用于判断当前镜像和设备是否匹配。
  return {
    architecture: `${nodePlatform}/${normalizeNodeArch(nodeArch)}`,
    cpuCores: cpuList.length,
    cpuModel: firstCpu?.model.trim() ?? "",
    dataDir: options.dataDir ?? env.BAOTVBOX_DATA_DIR ?? "",
    hostname: hostname(),
    nodeArch,
    nodePlatform,
    nodeVersion: process.version,
    runtimeLabel: runtimeModeLabels[runtimeMode],
    runtimeMode,
    totalMemoryBytes: totalmem(),
    uptimeSeconds: Math.max(0, Math.floor(uptime()))
  };
}
