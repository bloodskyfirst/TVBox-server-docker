import type { FastifyInstance } from "fastify";
import appPackage from "../../package.json";
import { compareReleaseVersions, normalizeReleaseVersion, type ReleaseUpdateInfo } from "../shared/update";

const GITEE_LATEST_RELEASE_API = "https://gitee.com/api/v5/repos/ostaer/bao-tv-box/releases/latest";
const GITEE_RELEASE_BASE_URL = "https://gitee.com/ostaer/bao-tv-box/releases";
const RELEASE_CACHE_TTL_MS = 15 * 60 * 1000;
const RELEASE_FETCH_TIMEOUT_MS = 8_000;
const MAX_RELEASE_NAME_LENGTH = 160;
const MAX_RELEASE_NOTES_LENGTH = 4_000;

interface GiteeReleaseAsset {
  browser_download_url?: unknown;
  name?: unknown;
}

interface GiteeReleaseResponse {
  assets?: unknown;
  body?: unknown;
  created_at?: unknown;
  name?: unknown;
  prerelease?: unknown;
  tag_name?: unknown;
}

interface ReleaseUpdateRouteOptions {
  app: FastifyInstance;
  fetchImpl?: typeof fetch;
}

function readLimitedText(input: unknown, maxLength: number): string {
  return typeof input === "string" ? input.trim().slice(0, maxLength) : "";
}

/** Release 附件来自第三方接口，下载入口只放行本项目 Gitee Release 下的 FPK。 */
function readOfficialFpkDownloadUrl(assets: unknown): string | undefined {
  if (!Array.isArray(assets)) {
    return undefined;
  }

  for (const rawAsset of assets) {
    const asset = rawAsset && typeof rawAsset === "object" ? (rawAsset as GiteeReleaseAsset) : undefined;
    const name = readLimitedText(asset?.name, 240);
    const rawUrl = readLimitedText(asset?.browser_download_url, 2_000);
    if (!name.toLowerCase().endsWith(".fpk") || !rawUrl) {
      continue;
    }

    try {
      const url = new URL(rawUrl);
      if (
        url.protocol === "https:" &&
        url.hostname === "gitee.com" &&
        url.pathname.startsWith("/ostaer/bao-tv-box/releases/download/") &&
        url.pathname.toLowerCase().endsWith(".fpk")
      ) {
        return url.toString();
      }
    } catch {
      // 单个附件地址无效时继续寻找其它架构的官方 FPK，不让脏数据中断整次检查。
    }
  }
  return undefined;
}

function parseReleaseResponse(input: unknown): ReleaseUpdateInfo {
  const release = input && typeof input === "object" ? (input as GiteeReleaseResponse) : undefined;
  const latestVersion = normalizeReleaseVersion(release?.tag_name);
  if (!latestVersion) {
    throw new Error("Gitee Release 返回无效版本");
  }

  const currentVersion = normalizeReleaseVersion(appPackage.version);
  if (!currentVersion) {
    throw new Error("当前应用版本无效");
  }

  const rawTag = readLimitedText(release?.tag_name, 80);
  const notes = readLimitedText(release?.body, MAX_RELEASE_NOTES_LENGTH);
  const publishedAt = readLimitedText(release?.created_at, 80);
  const releaseName = readLimitedText(release?.name, MAX_RELEASE_NAME_LENGTH) || `BaoTvBox ${latestVersion}`;
  const downloadUrl = readOfficialFpkDownloadUrl(release?.assets);
  return {
    checkedAt: new Date().toISOString(),
    currentVersion,
    ...(downloadUrl ? { downloadUrl } : {}),
    latestVersion,
    ...(notes ? { notes } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    releaseName,
    releaseUrl: `${GITEE_RELEASE_BASE_URL}/tag/${encodeURIComponent(rawTag)}`,
    updateAvailable: release?.prerelease !== true && compareReleaseVersions(latestVersion, currentVersion) > 0
  };
}

export function registerReleaseUpdateRoutes(options: ReleaseUpdateRouteOptions): void {
  const { app } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  let cached: { expiresAt: number; value: ReleaseUpdateInfo } | undefined;

  app.get<{ Querystring: { refresh?: string } }>("/api/releases/latest", async (request, reply) => {
    const forceRefresh = request.query.refresh === "1";
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), RELEASE_FETCH_TIMEOUT_MS);
    try {
      const response = await fetchImpl(GITEE_LATEST_RELEASE_API, {
        headers: { Accept: "application/json", "User-Agent": `BaoTvBox/${appPackage.version}` },
        signal: abortController.signal
      });
      if (!response.ok) {
        throw new Error(`Gitee Release 请求失败：HTTP ${response.status}`);
      }

      const value = parseReleaseResponse(await response.json());
      cached = { expiresAt: Date.now() + RELEASE_CACHE_TTL_MS, value };
      return value;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "未知错误";
      app.log.warn({ err: error }, "BaoTvBox release update check failed");
      reply.code(502);
      return {
        error: detail === "Gitee Release 返回无效版本" ? `检查更新失败：${detail}` : "检查更新失败：无法访问 Gitee Release"
      };
    } finally {
      clearTimeout(timeout);
    }
  });
}
