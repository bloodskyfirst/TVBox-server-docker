import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import appPackage from "../../package.json";
import { registerReleaseUpdateRoutes } from "../../src/server/releaseUpdateRoutes";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("release update routes", () => {
  it("returns a newer stable Gitee Release and caches successful checks", async () => {
    const [major, minor, patch] = appPackage.version.split(".").map(Number);
    const latestVersion = `${major}.${minor}.${patch + 1}`;
    const releaseTag = `v${latestVersion}`;
    const releaseUrl = `https://gitee.com/ostaer/bao-tv-box/releases/tag/${releaseTag}`;
    const downloadUrl = `https://gitee.com/ostaer/bao-tv-box/releases/download/${releaseTag}/bao-tv-box_${latestVersion}_x86_64.fpk`;
    const releaseFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            assets: [
              {
                browser_download_url: downloadUrl,
                name: `bao-tv-box_${latestVersion}_x86_64.fpk`
              },
              {
                browser_download_url: "https://evil.example/bao-tv-box.fpk",
                name: "untrusted.fpk"
              }
            ],
            body: "本次更新说明",
            created_at: "2026-07-22T00:00:00.000Z",
            name: `BaoTvBox ${latestVersion}`,
            prerelease: false,
            tag_name: releaseTag
          }),
          { status: 200 }
        )
    ) as unknown as typeof fetch;
    const app = Fastify({ logger: false });
    registerReleaseUpdateRoutes({ app, fetchImpl: releaseFetch });

    const first = await app.inject({ method: "GET", url: "/api/releases/latest" });
    const second = await app.inject({ method: "GET", url: "/api/releases/latest" });

    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      checkedAt: expect.any(String),
      currentVersion: appPackage.version,
      downloadUrl,
      latestVersion,
      notes: "本次更新说明",
      publishedAt: "2026-07-22T00:00:00.000Z",
      releaseName: `BaoTvBox ${latestVersion}`,
      releaseUrl,
      updateAvailable: true
    });
    expect(JSON.parse(second.body)).toEqual(JSON.parse(first.body));
    expect(releaseFetch).toHaveBeenCalledOnce();
    await app.close();
  });

  it("rejects invalid upstream release responses", async () => {
    const releaseFetch = vi.fn(async () => new Response(JSON.stringify({ tag_name: "latest" }), { status: 200 })) as unknown as typeof fetch;
    const app = Fastify({ logger: false });
    registerReleaseUpdateRoutes({ app, fetchImpl: releaseFetch });

    const response = await app.inject({ method: "GET", url: "/api/releases/latest?refresh=1" });

    expect(response.statusCode).toBe(502);
    expect(JSON.parse(response.body)).toEqual({ error: "检查更新失败：Gitee Release 返回无效版本" });
    await app.close();
  });
});
