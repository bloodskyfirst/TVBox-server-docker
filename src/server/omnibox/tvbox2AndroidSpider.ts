import { createHash } from "node:crypto";
import type { ResolvedPlay } from "../../shared/media";
import type { AndroidSpiderExecutor } from "../androidSpiderExecutor";

interface AndroidSpiderSite {
  api?: unknown;
  ext?: unknown;
  jar?: unknown;
  type?: unknown;
}

interface AndroidSpiderConfig {
  sites?: unknown;
  spider?: unknown;
}

const ANDROID_BRIDGE_INTERNAL_HOST = "baotvbox-android-spider";
const ANDROID_BRIDGE_INTERNAL_PORT = "9979";

export interface TvBox2AndroidSpiderSiteDefinition {
  api: string;
  ext: string;
  jar: string;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//.test(value);
}

function resolveHttpUrl(value: string, baseUrl: string): string {
  try {
    const url = baseUrl ? new URL(value, baseUrl) : new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function resolveJarSpec(value: unknown, subscriptionUrl: string): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  const markerIndex = trimmed.lastIndexOf(";md5;");
  const source = markerIndex >= 0 ? trimmed.slice(0, markerIndex).trim() : trimmed;
  const checksum = markerIndex >= 0 ? trimmed.slice(markerIndex + ";md5;".length).trim() : "";
  const resolved = resolveHttpUrl(source, subscriptionUrl);
  if (!resolved) {
    return "";
  }
  if (markerIndex < 0) {
    return resolved;
  }
  if (/^[a-f0-9]{32}$/i.test(checksum)) {
    return `${resolved};md5;${checksum}`;
  }
  const checksumUrl = resolveHttpUrl(checksum, subscriptionUrl);
  return checksumUrl ? `${resolved};md5;${checksumUrl}` : "";
}

function normalizeExt(value: unknown, subscriptionUrl: string): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  const ext = String(value).trim();
  if (!ext) {
    return "";
  }
  const looksLikeRelativeFile = /^(?:\.{0,2}\/|\/)/.test(ext) || (!/\s/.test(ext) && /\.(?:json|txt)(?:$|[?#])/i.test(ext));
  if (isHttpUrl(ext) || looksLikeRelativeFile) {
    return resolveHttpUrl(ext, subscriptionUrl) || ext;
  }
  return ext;
}

export function resolveTvBox2AndroidSpiderSite(input: unknown, subscriptionUrl: string, defaultJar: unknown): TvBox2AndroidSpiderSiteDefinition | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return undefined;
  }
  const site = input as AndroidSpiderSite;
  if (site.type !== 3 || typeof site.api !== "string" || !/^csp_[A-Za-z0-9_$]+$/.test(site.api)) {
    return undefined;
  }
  const siteJar = typeof site.jar === "string" && site.jar.trim() ? site.jar : defaultJar;
  const jar = resolveJarSpec(siteJar, subscriptionUrl);
  if (!jar) {
    return undefined;
  }
  return {
    api: site.api,
    ext: normalizeExt(site.ext, subscriptionUrl),
    jar
  };
}

/** 只统计具备 csp_* 类名和可解析 JAR 的站点，避免提示用户开启后仍因缺少 JAR 无法运行。 */
export function countTvBox2AndroidSpiderSites(input: unknown, subscriptionUrl: string): number {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return 0;
  }
  const config = input as AndroidSpiderConfig;
  if (!Array.isArray(config.sites)) {
    return 0;
  }
  return config.sites.filter((site) => Boolean(resolveTvBox2AndroidSpiderSite(site, subscriptionUrl, config.spider))).length;
}

export function createAndroidSpiderSourceKey(subscriptionUrl: string, sourceId: string): string {
  // sourceKey 同时用于 Android 侧的 Spider 实例隔离和本地代理路由，不把原始订阅地址暴露给侧车。
  return createHash("sha256").update("android-spider\u0000").update(subscriptionUrl).update("\u0000").update(sourceId).digest("hex");
}

export function normalizeAndroidSpiderProxyPlay(resolved: ResolvedPlay, executor: AndroidSpiderExecutor, sourceKey: string): ResolvedPlay {
  if (!executor.proxyBaseUrl) {
    return resolved;
  }
  try {
    const bridge = new URL(executor.proxyBaseUrl);
    if (/^proxy:\/\//i.test(resolved.url)) {
      // SpiderApi.webParse 使用 TVBox 私有 proxy:// 协议；在无 Android 播放器的架构中改写为侧车 HTTP 代理。
      const rewritten = new URL("/proxy", bridge.origin);
      const params = resolved.url.replace(/^proxy:\/\//i, "");
      for (const [key, value] of new URLSearchParams(params)) {
        rewritten.searchParams.append(key, value);
      }
      rewritten.searchParams.set("siteKey", sourceKey);
      return { ...resolved, url: rewritten.toString() };
    }

    const target = new URL(resolved.url);
    const isLoopbackTarget = target.hostname === "127.0.0.1" || target.hostname === "localhost" || target.hostname === "[::1]";
    const targetPort = target.port || (target.protocol === "https:" ? "443" : "80");
    const isInternalBridgeTarget = targetPort === ANDROID_BRIDGE_INTERNAL_PORT && (isLoopbackTarget || target.hostname === ANDROID_BRIDGE_INTERNAL_HOST);
    if (isLoopbackTarget && !isInternalBridgeTarget) {
      // 加固 JAR 可能在 Android 内启动独立 Go 代理。它通常只监听 loopback，主容器不能直接访问，
      // 因此通过桥接服务按原端口和路径流式中继；路径结构也能保留 HLS 相对分片的解析基准。
      const relay = new URL(`/relay/${sourceKey}/${target.protocol.slice(0, -1)}/${targetPort}${target.pathname}${target.search}`, bridge.origin);
      return { ...resolved, url: relay.toString() };
    }
    if (target.origin !== bridge.origin && !isInternalBridgeTarget) {
      return resolved;
    }
    const rewritten = new URL(`${target.pathname}${target.search}`, `${bridge.origin}/`);
    rewritten.searchParams.set("siteKey", sourceKey);
    return { ...resolved, url: rewritten.toString() };
  } catch {
    return resolved;
  }
}
