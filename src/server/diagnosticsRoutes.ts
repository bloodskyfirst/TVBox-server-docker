import {
  AUDIO_DRIVER_OPTIONS,
  normalizeAudioDevice,
  normalizeAudioDriver,
  type RuntimeDisplaySettings,
  type SystemDisplayReport
} from "../shared/system";
import { randomBytes } from "node:crypto";
import { AUDIO_TEST_DESCRIPTION, defaultAudioTestPlayer } from "./audioTest";
import { checkDevicePassthrough } from "./deviceDiagnostics";
import type { DiagnosticsRouteOptions } from "./routeContracts";
import { readString } from "./routeReaders";
import { readRuntimeDisplaySettings, runtimeDisplaySettingsPath, writeRuntimeDisplaySettings } from "./runtimeDisplaySettings";
import { readSystemRuntimeInfo } from "./systemInfo";
import { defaultAudioDeviceProbe } from "./audioDiagnostics";
import { fetchPosterResource } from "./posterProxy";
import { DefaultDiagnosticArchiveService } from "./diagnosticArchive";

const MAX_CLIENT_DIAGNOSTICS_BYTES = 512 * 1024;
const MAX_DIAGNOSTIC_AUTHORIZATIONS = 64;
const DIAGNOSTIC_AUTHORIZATION_TTL_MS = 2 * 60 * 1000;
const DIAGNOSTIC_SESSION_COOKIE = "baotvbox_diag_session";

function isLocalRequestAddress(value: string): boolean {
  return value === "127.0.0.1" || value === "::1" || value === "::ffff:127.0.0.1";
}

function readCookie(value: string | undefined, name: string): string {
  for (const item of value?.split(";") ?? []) {
    const [key, ...rest] = item.trim().split("=");
    if (key === name) {
      return rest.join("=");
    }
  }
  return "";
}

function isSameOriginBrowserRequest(request: { headers: Record<string, unknown>; ip: string }): boolean {
  if (isLocalRequestAddress(request.ip)) {
    return true;
  }
  const origin = typeof request.headers.origin === "string" ? request.headers.origin.trim() : "";
  const forwardedHost = typeof request.headers["x-forwarded-host"] === "string" ? request.headers["x-forwarded-host"].split(",", 1)[0]?.trim() : "";
  const host = forwardedHost || (typeof request.headers.host === "string" ? request.headers.host.trim() : "");
  if (!origin || !host) {
    return false;
  }
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function normalizePosterProxyUrl(value: unknown): string | undefined {
  const rawUrl = readString(value);
  if (!rawUrl) {
    return undefined;
  }

  try {
    const parsedUrl = new URL(rawUrl);
    return parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:" ? parsedUrl.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function registerDiagnosticsRoutes(options: DiagnosticsRouteOptions): void {
  const {
    app,
    audioDeviceProbe = defaultAudioDeviceProbe,
    audioTestPlayer = defaultAudioTestPlayer,
    config,
    diagnosticArchiveService = new DefaultDiagnosticArchiveService(),
    player,
    sourceCatalogCache,
    systemLogBuffer
  } = options;
  let audioTestRunning = false;
  const diagnosticAuthorizations = new Map<string, { expiresAt: number; ip: string; sessionId: string }>();
  const pruneDiagnosticAuthorizations = (reserveSlots = 0): void => {
    const now = Date.now();
    for (const [authorization, record] of diagnosticAuthorizations) {
      if (record.expiresAt <= now) {
        diagnosticAuthorizations.delete(authorization);
      }
    }
    // Map 保持插入顺序；容量不足时淘汰最早签发且尚未使用的授权，避免重复请求造成无界内存增长。
    while (diagnosticAuthorizations.size + reserveSlots > MAX_DIAGNOSTIC_AUTHORIZATIONS) {
      const oldestAuthorization = diagnosticAuthorizations.keys().next().value as string | undefined;
      if (!oldestAuthorization) {
        break;
      }
      diagnosticAuthorizations.delete(oldestAuthorization);
    }
  };
  const displaySettingsFallback = (): RuntimeDisplaySettings => ({
    mpvAudioDevice: config.player.audioDevice,
    mpvAudioDriver: config.player.audioDriver
  });
  const readSystemDisplayReport = async (): Promise<SystemDisplayReport> => {
    const [settings, audioDeviceReport] = await Promise.all([
      readRuntimeDisplaySettings(config.dataDir, displaySettingsFallback()),
      audioDeviceProbe()
    ]);
    return {
      audioDeviceProbeError: audioDeviceReport.error,
      audioDevices: audioDeviceReport.devices,
      audioDriverOptions: AUDIO_DRIVER_OPTIONS,
      runtimeFile: runtimeDisplaySettingsPath(config.dataDir),
      settings
    };
  };

  // 容器健康只表示 Web/后端主服务可响应；纯 API 网关不再有本机显示或播放子进程。
  app.get("/api/health", async () => ({
    ok: true
  }));

  app.get("/api/device/passthrough", async () => checkDevicePassthrough());

  app.get("/api/system/info", async () => readSystemRuntimeInfo({ dataDir: config.dataDir }));

  app.get("/api/system/logs", async (request) => {
    const query = request.query as { limit?: string };
    const limit = Number.parseInt(query.limit ?? "", 10);
    return {
      items: systemLogBuffer.list(Number.isInteger(limit) ? limit : undefined)
    };
  });

  const readClientDiagnosticsText = (value: unknown): string | undefined => {
    if (typeof value !== "string" || !value.trim()) {
      return undefined;
    }
    return value;
  };

  const createClientDiagnosticArchive = async (diagnosticsText: unknown, reply: { code(statusCode: number): unknown }) => {
    const normalizedText = readClientDiagnosticsText(diagnosticsText);
    if (!normalizedText) {
      reply.code(400);
      return { error: "诊断信息不能为空" } as const;
    }
    if (Buffer.byteLength(normalizedText, "utf8") > MAX_CLIENT_DIAGNOSTICS_BYTES) {
      reply.code(413);
      return { error: "诊断信息过大，请刷新页面后重试" } as const;
    }
    return diagnosticArchiveService.create(normalizedText);
  };

  const consumeDiagnosticAuthorization = (request: { headers: Record<string, unknown>; ip: string }): boolean => {
    pruneDiagnosticAuthorizations();
    const authorization =
      typeof request.headers["x-baotvbox-diagnostic-authorization"] === "string" ? request.headers["x-baotvbox-diagnostic-authorization"].trim() : "";
    const sessionId = readCookie(typeof request.headers.cookie === "string" ? request.headers.cookie : undefined, DIAGNOSTIC_SESSION_COOKIE);
    const record = authorization ? diagnosticAuthorizations.get(authorization) : undefined;
    if (!record || record.expiresAt < Date.now() || record.ip !== request.ip || record.sessionId !== sessionId) {
      if (record?.expiresAt && record.expiresAt < Date.now()) {
        diagnosticAuthorizations.delete(authorization);
      }
      return false;
    }
    // 授权仅允许执行一次敏感诊断动作，上传失败后的本地下载会重新申请独立授权。
    diagnosticAuthorizations.delete(authorization);
    return true;
  };

  app.post("/api/system/diagnostics/authorize", async (request, reply) => {
    if (!isSameOriginBrowserRequest(request)) {
      reply.code(403);
      return { error: "诊断包只允许由当前 BaoTvBox 页面生成" };
    }
    const sessionId = randomBytes(24).toString("base64url");
    const authorization = randomBytes(32).toString("base64url");
    // 同一客户端重新确认时，旧授权立即失效；既符合一次性语义，也避免单个页面刷新占满容量。
    for (const [existingAuthorization, record] of diagnosticAuthorizations) {
      if (record.ip === request.ip) {
        diagnosticAuthorizations.delete(existingAuthorization);
      }
    }
    pruneDiagnosticAuthorizations(1);
    diagnosticAuthorizations.set(authorization, {
      expiresAt: Date.now() + DIAGNOSTIC_AUTHORIZATION_TTL_MS,
      ip: request.ip,
      sessionId
    });
    reply.header(
      "set-cookie",
      `${DIAGNOSTIC_SESSION_COOKIE}=${sessionId}; Path=/api/system/diagnostics; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DIAGNOSTIC_AUTHORIZATION_TTL_MS / 1000)}`
    );
    return {
      authorization,
      expiresInSeconds: Math.floor(DIAGNOSTIC_AUTHORIZATION_TTL_MS / 1000)
    };
  });

  app.post<{ Body: { diagnosticsText?: unknown } }>("/api/system/diagnostics/share", async (request, reply) => {
    if (!consumeDiagnosticAuthorization(request)) {
      reply.code(403);
      return { error: "诊断包授权无效或已过期，请重新确认" };
    }
    const archive = await createClientDiagnosticArchive(request.body?.diagnosticsText, reply);
    if ("error" in archive) {
      return archive;
    }
    try {
      const result = await diagnosticArchiveService.upload(archive);
      request.log.info({ fileName: archive.fileName, provider: result.provider }, "diagnostic archive shared");
      return {
        fileName: archive.fileName,
        password: archive.password,
        provider: result.provider,
        shareUrl: result.shareUrl
      };
    } catch (error: unknown) {
      request.log.warn({ err: error, fileName: archive.fileName }, "diagnostic archive upload failed");
      reply.code(502);
      return { error: "临时分享服务不可用，请下载诊断包后手动发送" };
    }
  });

  app.post<{ Body: { diagnosticsText?: unknown } }>("/api/system/diagnostics/archive", async (request, reply) => {
    if (!consumeDiagnosticAuthorization(request)) {
      reply.code(403);
      return { error: "诊断包授权无效或已过期，请重新确认" };
    }
    const archive = await createClientDiagnosticArchive(request.body?.diagnosticsText, reply);
    if ("error" in archive) {
      return archive;
    }
    reply.type("application/zip");
    reply.header("content-disposition", `attachment; filename="${archive.fileName}"`);
    reply.header("x-baotvbox-archive-password", archive.password);
    return archive.buffer;
  });

  app.delete("/api/system/cache/source-catalog", async () => {
    // 只清理当前共享实例中的订阅源目录/媒体列表缓存，不删除收藏、历史、进度等持久数据。
    sourceCatalogCache.invalidateAll();
    return { ok: true };
  });

  app.get("/api/system/display", async () => readSystemDisplayReport());

  app.post<{ Body: { mpvAudioDevice?: unknown; mpvAudioDriver?: unknown } }>("/api/system/display/test-audio", async (request, reply) => {
    if (player.isRunning()) {
      reply.code(409);
      return { error: "请先停止当前播放，再测试音频设备" };
    }
    if (audioTestRunning) {
      reply.code(409);
      return { error: "测试音正在播放，请稍候" };
    }

    const fallback = displaySettingsFallback();
    const audioDevice = normalizeAudioDevice(request.body?.mpvAudioDevice, fallback.mpvAudioDevice);
    const audioDriver = normalizeAudioDriver(request.body?.mpvAudioDriver, fallback.mpvAudioDriver);
    audioTestRunning = true;
    try {
      app.log.info({ audioDevice, audioDriver }, "audio device test started");
      await audioTestPlayer({
        audioDevice,
        audioDriver,
        ffmpegBinary: config.player.ffmpegBinary
      });
      app.log.info({ audioDevice, audioDriver }, "audio device test completed");
      return {
        message: "测试音播放完成",
        description: AUDIO_TEST_DESCRIPTION
      };
    } catch (error: unknown) {
      const message = error instanceof Error && error.message.trim() ? error.message.trim() : "测试音播放失败";
      app.log.warn({ audioDevice, audioDriver, err: error }, "audio device test failed");
      reply.code(500);
      return { error: message };
    } finally {
      audioTestRunning = false;
    }
  });

  app.get<{ Querystring: { url?: unknown } }>("/api/posters/proxy", async (request, reply) => {
    const targetUrl = normalizePosterProxyUrl(request.query.url);
    if (!targetUrl) {
      reply.code(400);
      return { error: "poster url must be http or https" };
    }

    try {
      const upstream = await fetchPosterResource(targetUrl);
      const contentType = upstream.contentType;
      if (!contentType.toLowerCase().startsWith("image/")) {
        reply.code(415);
        return { error: "poster response must be image" };
      }

      reply.code(upstream.status);
      reply.type(contentType);
      reply.header("cache-control", "public, max-age=86400");
      if (upstream.retried) {
        request.log.warn({ resolvedAddress: upstream.resolvedAddress, targetUrl }, "poster proxy recovered after DNS address retry");
      }
      return upstream.body;
    } catch (error: unknown) {
      request.log.warn({ err: error, targetUrl }, "poster proxy request failed");
      reply.code(502);
      return { error: "poster request failed" };
    }
  });

  app.put<{ Body: Partial<RuntimeDisplaySettings> }>("/api/system/display", async (request) => {
    const input = request.body ?? {};
    const current = await readRuntimeDisplaySettings(config.dataDir, displaySettingsFallback());
    await writeRuntimeDisplaySettings(config.dataDir, input, current);
    return readSystemDisplayReport();
  });
}
