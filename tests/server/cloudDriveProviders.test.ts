import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DefaultCloudDriveService, type CloudDriveProvider } from "../../src/server/cloudDriveService";

const temporaryDirectories: string[] = [];

async function createService(fetchImpl: typeof fetch): Promise<DefaultCloudDriveService> {
  const directory = await mkdtemp(join(tmpdir(), "baotvbox-cloud-providers-"));
  temporaryDirectories.push(directory);
  return new DefaultCloudDriveService({
    credentialFile: join(directory, "credentials.json"),
    fetchImpl
  });
}

async function saveCredential(service: DefaultCloudDriveService, provider: CloudDriveProvider, text: string): Promise<void> {
  const started = await service.executeAction(`baotvbox-cloud-login:${provider}`);
  const sessionId = started?.interaction?.sessionId ?? "";
  await service.interactAction(sessionId, { text, type: "text" });
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe("additional cloud-drive providers", () => {
  it("resolves an Aliyun share through refresh, copy and download APIs", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v2/account/token")) {
        return Response.json({
          access_token: "ali-access",
          default_drive_id: "ali-drive",
          refresh_token: "ali-refreshed",
          token_type: "Bearer"
        });
      }
      if (url.includes("/v2/share_link/get_share_token")) return Response.json({ share_token: "ali-share-token" });
      if (url.includes("/adrive/v2/file/createWithFolders")) return Response.json({ file_id: "ali-folder" });
      if (url.includes("/adrive/v2/file/copy")) return Response.json({ file_id: "ali-saved-file" });
      if (url.includes("/v2/file/get_download_url")) return Response.json({ url: "https://download.example/ali.mp4" });
      if (url.includes("/adrive/v3/file/delete")) return Response.json({});
      throw new Error(`unexpected request: ${url}`);
    });
    const service = await createService(fetchImpl as typeof fetch);
    await saveCredential(service, "ali", "ali-refresh-token");

    await expect(service.resolve({ file_id: "ali-file", flag: "阿里云盘", share_id: "ali-share" })).resolves.toMatchObject({
      parse: 0,
      url: "https://download.example/ali.mp4"
    });
  });

  it("resolves a Baidu share through a unique transfer folder", async () => {
    const requests: Array<{ body: string; headers: Headers; url: string }> = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ body: init?.body instanceof URLSearchParams ? init.body.toString() : "", headers: new Headers(init?.headers), url });
      if (url.includes("/api/create")) return Response.json({ errno: 0, fs_id: "baidu-folder" });
      if (url.includes("/share/transfer")) {
        return Response.json({ errno: 0, extra: { list: [{ to: "/BaoTvBox-unit/movie.mp4" }] } });
      }
      if (url.includes("/api/download")) return Response.json({ errno: 0, info: { dlink: "https://download.example/baidu.mp4" } });
      if (url.includes("/api/mediainfo")) throw new Error("普通下载成功后不应调用 DLNA");
      if (url.includes("/api/gettemplatevariable")) return Response.json({ result: { bdstoken: "bd-token" } });
      if (url.includes("/api/filemanager")) return Response.json({ errno: 0 });
      throw new Error(`unexpected request: ${url}`);
    });
    const service = await createService(fetchImpl as typeof fetch);
    await saveCredential(service, "baidu", "BDUSS=baidu-cookie; BAIDUID=baidu-id");

    await expect(
      service.resolve({
        file_name: "movie.mp4",
        flag: "嘟嘟盘",
        from: "baidu-owner",
        fs_id: "baidu-file",
        seKey: "baidu%2Fsekey%3D",
        surl: "1baidu-short",
        share_id: "baidu-share"
      })
    ).resolves.toMatchObject({
      headers: expect.objectContaining({
        Cookie: "BDUSS=baidu-cookie; BAIDUID=baidu-id",
        "User-Agent": "pan.baidu.com"
      }),
      parse: 0,
      url: "https://download.example/baidu.mp4"
    });
    expect(requests.find((request) => request.url.includes("/api/create"))?.url).toContain("bdstoken=bd-token");
    const transferUrl = new URL(requests.find((request) => request.url.includes("/share/transfer"))?.url ?? "https://invalid.example");
    expect(transferUrl.searchParams.get("bdstoken")).toBe("bd-token");
    expect(transferUrl.searchParams.get("sekey")).toBe("baidu/sekey=");
    expect(transferUrl.searchParams.get("logid")).toBe(Buffer.from("baidu-id", "utf8").toString("base64"));
    const transferRequest = requests.find((request) => request.url.includes("/share/transfer"));
    expect(transferRequest?.headers.get("cookie")).toContain("BDCLND=baidu%2Fsekey%3D");
    expect(transferRequest?.headers.get("origin")).toBe("https://pan.baidu.com");
    expect(transferRequest?.headers.get("referer")).toBe("https://pan.baidu.com/s/1baidu-short");
    expect(transferRequest?.headers.get("x-requested-with")).toBe("XMLHttpRequest");
  });

  it("resolves a 123 cloud share with a saved token", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/download/info")) {
        const encoded = Buffer.from("https://download.example/123.mp4", "utf8").toString("base64");
        return Response.json({ code: 0, data: { DownloadURL: `https://gateway.example/file?params=${encodeURIComponent(encoded)}` } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const service = await createService(fetchImpl as typeof fetch);
    await saveCredential(service, "pan123", JSON.stringify({ token: "123-token" }));

    await expect(
      service.resolve({
        Etag: "etag",
        FileId: "123-file",
        S3KeyFlag: "s3",
        ShareKey: "123-share",
        Size: 2048,
        flag: "123盘"
      })
    ).resolves.toMatchObject({ parse: 0, url: "https://download.example/123.mp4" });
  });

  it("resolves Tianyi, China Mobile and Xunlei public share playback", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("getNewVlcVideoPlayUrl")) return Response.json({ normal: { url: "https://download.example/tianyi.mp4" } });
      if (url === "https://download.example/tianyi.mp4") return new Response(null, { status: 200 });
      if (url.includes("getContentInfoFromOutLink")) {
        return Response.json({ data: { contentInfo: { presentURL: "https://download.example/mobile.mp4" } } });
      }
      if (url.includes("/v1/shield/captcha/init")) return Response.json({ captcha_token: "xun-captcha" });
      if (url.includes("/drive/v1/share/file_info")) {
        return Response.json({
          file_info: {
            medias: [
              { link: { url: "https://download.example/xun-720.m3u8" }, media_name: "720P" },
              { link: { url: "https://download.example/xun-1080.m3u8" }, media_name: "1080P" }
            ]
          }
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const service = await createService(fetchImpl as typeof fetch);

    await expect(service.resolve({ fileId: "189-file", flag: "天翼云盘", shareId: "189-share" })).resolves.toMatchObject({
      url: "https://download.example/tianyi.mp4"
    });
    await expect(service.resolve({ contentId: "root/mobile-file", flag: "移动云盘", linkID: "mobile-share" })).resolves.toMatchObject({
      url: "https://download.example/mobile.mp4"
    });
    await expect(
      service.resolve({
        file_id: "xun-file",
        flag: "迅雷云盘",
        pass_code: "abcd",
        pass_code_token: "pass-token",
        share_id: "xun-share"
      })
    ).resolves.toMatchObject({
      url: "https://web-vod-xdrive.xunlei.com/ts_downloader?url=https%3A%2F%2Fdownload.example%2Fxun-1080.m3u8"
    });
  });

  it("uses a provider-marked direct URL without asking for credentials", async () => {
    const service = await createService(vi.fn() as unknown as typeof fetch);
    await expect(
      service.resolve({
        flag: "阿里云盘",
        headers: { Referer: "https://www.alipan.com/" },
        url: "https://download.example/already-resolved.mp4"
      })
    ).resolves.toEqual({
      headers: { Referer: "https://www.alipan.com/" },
      parse: 0,
      url: "https://download.example/already-resolved.mp4"
    });
  });
});
