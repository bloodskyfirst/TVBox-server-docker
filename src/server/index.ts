import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance, LogController } from "fastify";
import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type BaoTvBoxConfig, loadConfig, redactSecret } from "./config";
import {
  applyHardwareDefaultsToEnvironment,
  detectAndPersistHardwareDefaults,
  type DetectHardwareDefaultsOptions,
  type HardwareDefaultDetectionResult
} from "./hardwareDefaultDetection";
import { registerRoutes } from "./routes";
import { registerT4SocketRoutes } from "./t4SocketRoutes";
import { isRoutinePollingRequest } from "./systemLogs";
import type { RuntimeDisplaySettings } from "../shared/system";

interface CreateAppOptions {
  publicDir?: string;
  logger?: boolean;
}

interface ShutdownSignalSource {
  exitCode?: string | number | null;
  off(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

interface GracefulShutdownApp {
  close(): Promise<unknown>;
  log: {
    error(data: unknown, message?: string): unknown;
    info(data: unknown, message?: string): unknown;
  };
}

interface HardwareDefaultBootstrapLogger {
  error(message: string): unknown;
  info(message: string): unknown;
}

interface InitializeHardwareDefaultsOptions {
  detectHardwareDefaults?: (options: DetectHardwareDefaultsOptions) => Promise<HardwareDefaultDetectionResult>;
  logger?: HardwareDefaultBootstrapLogger;
}

const defaultHardwareBootstrapLogger: HardwareDefaultBootstrapLogger = {
  error: (message) => console.error(message),
  info: (message) => console.info(message)
};

function runtimeDisplaySettingsFromConfig(config: BaoTvBoxConfig): RuntimeDisplaySettings {
  return {
    mpvAudioDevice: config.player.audioDevice,
    mpvAudioDriver: config.player.audioDriver
  };
}

function hardwareDefaultErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : "未知错误";
}

function canonicalRequestPath(url: string): string {
  const rawPath = url.split(/[?#]/, 1)[0].replaceAll("\\", "/");
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    // 非法百分号编码不能阻断 404 处理；保持原始路径并按普通页面请求处理。
  }
  return posix.normalize(`/${decodedPath.replace(/^\/+/, "")}`);
}

export async function initializeHardwareDefaults(
  env: NodeJS.ProcessEnv = process.env,
  options: InitializeHardwareDefaultsOptions = {}
): Promise<HardwareDefaultDetectionResult | undefined> {
  const initialConfig = loadConfig(env);
  const detectHardwareDefaults = options.detectHardwareDefaults ?? detectAndPersistHardwareDefaults;
  const logger = options.logger ?? defaultHardwareBootstrapLogger;

  try {
    const result = await detectHardwareDefaults({
      dataDir: initialConfig.dataDir,
      fallbackSettings: runtimeDisplaySettingsFromConfig(initialConfig)
    });
    applyHardwareDefaultsToEnvironment(env, result.settings, result);
    logger.info(
      [
        "[hardware-default] 探测完成",
        `changed=${result.changed ? "yes" : "no"}`,
        `audioCandidates=${result.audio.candidates.join(",") || "none"}`,
        `audioSelected=${result.audio.selected || "auto"}`,
        `audioReason=${result.audio.reason}`
      ].join("; ")
    );
    return result;
  } catch (error: unknown) {
    // 首次探测属于增强能力；设备目录或数据目录异常时保留 auto，并继续提供 Web 服务。
    logger.error(`[hardware-default] 探测失败; error=${hardwareDefaultErrorMessage(error)}; 保持现有配置并继续启动`);
    return undefined;
  }
}

export function installGracefulShutdown(app: GracefulShutdownApp, signalSource: ShutdownSignalSource = process): () => void {
  let closing = false;
  const shutdown = (signal: "SIGINT" | "SIGTERM") => {
    if (closing) {
      return;
    }
    closing = true;
    app.log.info({ signal }, "BaoTvBox graceful shutdown started");
    void app
      .close()
      .then(() => {
        signalSource.exitCode = 0;
      })
      .catch((error: unknown) => {
        signalSource.exitCode = 1;
        app.log.error({ err: error, signal }, "BaoTvBox graceful shutdown failed");
      });
  };
  const onSigterm = () => shutdown("SIGTERM");
  const onSigint = () => shutdown("SIGINT");

  signalSource.once("SIGTERM", onSigterm);
  signalSource.once("SIGINT", onSigint);
  return () => {
    signalSource.off("SIGTERM", onSigterm);
    signalSource.off("SIGINT", onSigint);
  };
}

export async function createApp(config: BaoTvBoxConfig, options: CreateAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    // Docker/FnOS 健康检查会持续轮询。关闭 Fastify 自带的两条成功日志，
    // 失败仍由 systemLogs 的 onError/onResponse 钩子写入统一日志并携带错误摘要。
    logController: new LogController({
      disableRequestLogging: (request) => isRoutinePollingRequest(request.url)
    }),
    logger: options.logger ?? true
  });

  await app.register(websocket);
  await registerRoutes(app, config);
  // T4 WebSocket 加速链路：必须在 websocket 插件注册后单独挂载，
  // 与 registerRoutes 解耦以免未装插件的测试实例注册失败。
  registerT4SocketRoutes(app);

  const publicDir = options.publicDir ?? resolve("dist/public");
  if (existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/"
    });
    app.setNotFoundHandler((request, reply) => {
      // 生产环境只把非 API 路径回退到前端入口，避免 API 404 被 index.html 吞掉。
      const requestPath = canonicalRequestPath(request.url);
      if (requestPath === "/api" || requestPath.startsWith("/api/")) {
        reply.code(404).send({ error: "api route not found" });
        return;
      }
      reply.sendFile("index.html");
    });
  }

  return app;
}

export async function startServer(): Promise<void> {
  await initializeHardwareDefaults(process.env);
  const config = loadConfig();
  const app = await createApp(config);
  const removeShutdownHandlers = installGracefulShutdown(app);
  app.addHook("onClose", async () => {
    removeShutdownHandlers();
  });

  await app.listen({ host: "0.0.0.0", port: config.port });

  app.log.info(
    {
      architecture: `${process.platform}/${process.arch === "x64" ? "amd64" : process.arch}`,
      hardwareProfile: process.env.BAOTVBOX_HARDWARE_PROFILE ?? "unknown",
      nodeVersion: process.version,
      port: config.port,
      omniboxBaseUrl: config.omnibox.baseUrl,
      subscriptionId: config.omnibox.subscriptionId,
      subscriptionUrl: config.omnibox.subscriptionUrl ? redactSecret(config.omnibox.subscriptionUrl) : "",
      token: config.omnibox.token ? redactSecret(config.omnibox.token) : ""
    },
    "BaoTvBox server started"
  );
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";

if (import.meta.url === entrypoint) {
  try {
    await startServer();
  } catch (error) {
    // 配置、数据库、端口监听或依赖初始化失败时给容器日志一个稳定检索前缀，随后交由 Docker 重启策略处理。
    console.error("[baotvbox-server] 主服务启动失败", error);
    process.exitCode = 1;
  }
}
