import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DefaultCloudDriveService, parseCloudDrivePayload } from "../../src/server/cloudDriveService";

const temporaryDirectories: string[] = [];

async function createCredentialFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "baotvbox-cloud-"));
  temporaryDirectories.push(directory);
  return join(directory, "cloud-drive-credentials.json");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe("cloud drive payload detection", () => {
  it("recognizes the real WoGG Quark payload shape", () => {
    expect(
      parseCloudDrivePayload(
        JSON.stringify({
          fid: "file-id",
          flag: "夸父盘",
          sId: "share-id",
          sToken: "share-token",
          share_fid_token: "file-token"
        })
      )
    ).toEqual({
      fileId: "file-id",
      fileToken: "file-token",
      provider: "quark",
      shareId: "share-id",
      shareToken: "share-token"
    });
  });

  it("distinguishes UC and Baidu payloads without treating ordinary JSON as cloud media", () => {
    expect(
      parseCloudDrivePayload({
        fid: "uc-file",
        flag: "UC盘",
        sId: "uc-share",
        sToken: "uc-token",
        share_fid_token: "uc-file-token"
      })
    ).toMatchObject({ provider: "uc" });
    expect(parseCloudDrivePayload({ flag: "嘟嘟盘", fs_id: "baidu-file", seKey: "secret", share_id: "baidu-share" })).toMatchObject({
      provider: "baidu"
    });
    expect(parseCloudDrivePayload({ flag: "普通线路", url: "https://media.example/video.m3u8" })).toBeUndefined();
  });

  it("unwraps a cloud payload embedded in a TVBox play response URL field", () => {
    expect(
      parseCloudDrivePayload({
        parse: 0,
        url: JSON.stringify({
          fid: "wrapped-file",
          flag: "夸父盘",
          sId: "wrapped-share",
          sToken: "wrapped-token",
          share_fid_token: "wrapped-file-token"
        })
      })
    ).toEqual({
      fileId: "wrapped-file",
      fileToken: "wrapped-file-token",
      provider: "quark",
      shareId: "wrapped-share",
      shareToken: "wrapped-token"
    });
    expect(parseCloudDrivePayload({ url: JSON.stringify({ title: "普通 TVBox JSON", value: 1 }) })).toBeUndefined();
  });

  it("recognizes the remaining cloud-drive payload shapes and keeps provider metadata", () => {
    expect(parseCloudDrivePayload({ file_id: "ali-file", flag: "阿里云盘", share_id: "ali-share", share_pwd: "2468" })).toMatchObject({
      fileId: "ali-file",
      provider: "ali",
      shareId: "ali-share",
      sharePwd: "2468"
    });
    expect(
      parseCloudDrivePayload({
        Etag: "etag",
        FileId: "123-file",
        FileName: "movie.mp4",
        S3KeyFlag: "s3",
        ShareKey: "123-share",
        Size: 1024,
        flag: "123盘"
      })
    ).toMatchObject({
      etag: "etag",
      fileId: "123-file",
      fileName: "movie.mp4",
      provider: "pan123",
      s3KeyFlag: "s3",
      shareId: "123-share",
      size: 1024
    });
    expect(parseCloudDrivePayload({ contentId: "root/mobile-file", flag: "移动云盘", linkID: "mobile-share" })).toMatchObject({
      fileId: "root/mobile-file",
      provider: "mobile",
      shareId: "mobile-share"
    });
    expect(parseCloudDrivePayload({ fileId: "189-file", flag: "天翼云盘", shareId: "189-share" })).toMatchObject({
      provider: "tianyi"
    });
    expect(
      parseCloudDrivePayload({
        file_id: "xun-file",
        flag: "迅雷云盘",
        pass_code: "abcd",
        pass_code_token: "pass-token",
        share_id: "xun-share"
      })
    ).toMatchObject({
      fileId: "xun-file",
      provider: "xunlei",
      shareId: "xun-share",
      sharePwd: "abcd",
      shareToken: "pass-token"
    });
  });
});

describe("DefaultCloudDriveService", () => {
  it("exposes login or credential actions for every supported cloud provider", async () => {
    const service = new DefaultCloudDriveService({ credentialFile: await createCredentialFile(), fetchImpl: vi.fn() as unknown as typeof fetch });

    expect((await service.listActions("source")).map((item) => item.action)).toEqual([
      "baotvbox-cloud-login:quark",
      "baotvbox-cloud-login:uc",
      "baotvbox-cloud-login:baidu",
      "baotvbox-cloud-login:ali",
      "baotvbox-cloud-login:pan123",
      "baotvbox-cloud-login:tianyi",
      "baotvbox-cloud-login:mobile",
      "baotvbox-cloud-login:xunlei"
    ]);
  });

  it("logs in with Quark QR and resolves the saved file to a playable original URL", async () => {
    const credentialFile = await createCredentialFile();
    const calls: Array<{ body: string; headers: Headers; url: string }> = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        body: typeof init?.body === "string" ? init.body : (init?.body?.toString() ?? ""),
        headers: new Headers(init?.headers),
        url
      });

      if (url.includes("getTokenForQrcodeLogin")) {
        return Response.json({ data: { members: { token: "qr-token" } } }, { headers: { "set-cookie": "_UP_SESSION=qr-session; Path=/; HttpOnly" } });
      }
      if (url.includes("getServiceTicketByQrcodeToken")) {
        // 真实接口将状态放在顶层，登录票据位于 data.members。
        return Response.json({ data: { members: { service_ticket: "service-ticket" } }, status: 2000000 });
      }
      if (url.includes("/account/info")) {
        return new Response("", { headers: { "set-cookie": "SID=login-cookie; Path=/; HttpOnly" }, status: 302 });
      }
      if (url.includes("/file/sort?")) {
        return new Response("{}", { headers: { "set-cookie": "KPS=refreshed; Path=/" } });
      }
      if (url.includes("/share/sharepage/save?")) {
        return Response.json({ data: { task_id: "save-task" } });
      }
      if (url.includes("/task?")) {
        return Response.json({ data: { save_as: { save_as_top_fids: ["saved-file"] } } });
      }
      if (url.includes("drive-pc.quark.cn") && url.includes("/file/download?")) {
        return Response.json({ data: [{ download_url: "https://download.example/original.mp4" }] });
      }
      if (url.includes("/file?")) {
        return Response.json({ data: { fid: "temporary-folder" } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const service = new DefaultCloudDriveService({ credentialFile, fetchImpl: fetchImpl as typeof fetch });

    const started = await service.executeAction("baotvbox-cloud-login:quark");
    expect(started?.interaction?.imageDataUrl).toMatch(/^data:image\/png;base64,/);
    const sessionId = started?.interaction?.sessionId ?? "";
    await expect(service.interactAction(sessionId, { type: "refresh" })).resolves.toEqual({
      message: "夸克登录成功，已安全保存播放凭证。"
    });
    expect((await service.listActions("source")).find((item) => item.action === "baotvbox-cloud-login:quark")).toMatchObject({
      subtitle: "播放凭证已保存；选择后可重新扫码切换账号",
      title: "夸克已登录（重新登录）"
    });

    const resolved = await service.resolve({
      fid: "shared-file",
      flag: "夸父盘",
      sId: "shared-id",
      sToken: "shared-token",
      share_fid_token: "shared-file-token"
    });
    expect(resolved).toEqual({
      headers: expect.objectContaining({ Cookie: "SID=login-cookie; KPS=refreshed", Referer: "https://pan.quark.cn/" }),
      parse: 0,
      url: "https://download.example/original.mp4"
    });
    expect(calls.find((call) => call.url.includes("/share/sharepage/save?"))?.body).toContain('"to_pdir_fid":"temporary-folder"');
    expect(calls.find((call) => call.url.includes("getServiceTicketByQrcodeToken"))?.headers.get("cookie")).toContain("_UP_SESSION=qr-session");
    expect(calls.find((call) => call.url.includes("/account/info"))?.headers.get("cookie")).toContain("_UP_SESSION=qr-session");
    const tokenRequestId = new URLSearchParams(calls.find((call) => call.url.includes("getTokenForQrcodeLogin"))?.body).get("request_id");
    const ticketRequestId = new URL(calls.find((call) => call.url.includes("getServiceTicketByQrcodeToken"))?.url ?? "").searchParams.get("request_id");
    expect(ticketRequestId).toBeTruthy();
    expect(ticketRequestId).not.toBe(tokenRequestId);
    expect(calls.some((call) => call.url.includes("/chat/conv/msg/batch_send"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/chat/conv/file/acquire_dl_token"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/file/delete?"))).toBe(false);
    expect(await readFile(credentialFile, "utf8")).not.toContain("qr-token");
  });

  it("gives actionable login errors for QR and credential-based providers", async () => {
    const service = new DefaultCloudDriveService({ credentialFile: await createCredentialFile(), fetchImpl: vi.fn() as unknown as typeof fetch });
    await expect(service.resolve({ fid: "file", flag: "夸父盘", sId: "share", sToken: "token", share_fid_token: "file-token" })).rejects.toMatchObject({
      challenge: {
        action: "baotvbox-cloud-login:quark",
        mode: "qr",
        provider: "quark",
        providerName: "夸克"
      },
      message: expect.stringContaining("需要先登录夸克")
    });
    await expect(service.resolve({ flag: "嘟嘟盘", fs_id: "file", seKey: "token", share_id: "share" })).rejects.toMatchObject({
      challenge: {
        action: "baotvbox-cloud-login:baidu",
        mode: "credential",
        provider: "baidu",
        providerName: "百度网盘"
      },
      message: expect.stringContaining("需要先登录百度网盘")
    });
  });

  it("accepts provider credentials through a dedicated text interaction", async () => {
    const credentialFile = await createCredentialFile();
    const service = new DefaultCloudDriveService({ credentialFile, fetchImpl: vi.fn() as unknown as typeof fetch });

    const started = await service.executeAction("baotvbox-cloud-login:baidu");
    expect(started?.interaction).toMatchObject({
      inputLabel: "百度网盘 Cookie",
      kind: "credential",
      sessionId: expect.stringMatching(/^cloud_credential_/)
    });
    await expect(
      service.interactAction(started?.interaction?.sessionId ?? "", {
        text: "BDUSS=secret-cookie; STOKEN=secret-token",
        type: "text"
      })
    ).resolves.toEqual({ message: "百度网盘凭证已安全保存。" });
    const stored = await readFile(credentialFile, "utf8");
    expect(stored).toContain("BDUSS=secret-cookie");
    expect(stored).not.toContain("cloud_credential_");
  });
});
