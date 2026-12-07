import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";
import { createDiagnosticArchive, redactDiagnosticText, uploadDiagnosticArchive, type DiagnosticArchive } from "../../src/server/diagnosticArchive";

const tempDirectories: string[] = [];

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "baotvbox-diagnostics-"));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

async function readEncryptedEntries(archive: DiagnosticArchive): Promise<Record<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(archive.buffer), { password: archive.password });
  try {
    const entries = await reader.getEntries();
    const contents: Record<string, string> = {};
    for (const entry of entries) {
      if (!entry.directory && entry.getData) {
        contents[entry.filename] = await entry.getData(new TextWriter(), { password: archive.password });
      }
    }
    return contents;
  } finally {
    await reader.close();
  }
}

describe("diagnostic archive", () => {
  it("bounds malformed JSON nesting and resumes redaction on the next log line", () => {
    const input = `${"{".repeat(20_000)}\nprefix {"header":{"value":"SID=after-overflow-secret","name":"Cookie"}}`;
    const startedAt = performance.now();
    const redacted = redactDiagnosticText(input);

    expect(redacted).toContain("[过深或过长的 JSON 片段已省略]");
    expect(redacted).toContain('"value":"[redacted]"');
    expect(redacted).not.toContain("after-overflow-secret");
    expect(performance.now() - startedAt).toBeLessThan(250);

    const shallowUnclosed = redactDiagnosticText('prefix {\nprefix {"header":{"value":"SID=next-line-secret","name":"Cookie"}}');
    expect(shallowUnclosed).toContain("[过深或过长的 JSON 片段已省略]");
    expect(shallowUnclosed).toContain('"value":"[redacted]"');
    expect(shallowUnclosed).not.toContain("next-line-secret");

    const unclosedAtEnd = redactDiagnosticText('prefix {"header":{"value":"SID=eof-secret","name":"Cookie"}');
    expect(unclosedAtEnd).toContain("[过深或过长的 JSON 片段已省略]");
    expect(unclosedAtEnd).not.toContain("eof-secret");

    const invalidJson = redactDiagnosticText(
      [
        'prefix {"header":{"value":"SID=trailing-secret","name":"Cookie",}}',
        'prefix {"header":{"value":"Bearer comment-secret","name":"Authorization"} /* bad */}'
      ].join("\n")
    );
    expect(invalidJson.match(/\[过深或过长的 JSON 片段已省略\]/g)).toHaveLength(2);
    expect(invalidJson).not.toContain("trailing-secret");
    expect(invalidJson).not.toContain("comment-secret");
  });

  it("creates a password-protected ZIP with redacted diagnostics and the unified application log", async () => {
    const directory = await createTempDirectory();
    const logPath = join(directory, "bao-tv-box.log");
    await writeFile(
      logPath,
      [
        "GET /api/play?token=secret-token&keep=ok",
        "Authorization: Bearer bearer-secret",
        "Cookie: BDUSS=baidu-secret; STOKEN=stoken-secret",
        '{"password":"plain-password","url":"https://example.test/play.m3u8"}',
        "GET https://url-user:url-pass@example.test/play?auth_key=url-auth&sign=url-sign&expires=999999",
        '{"x-api-key":"json-api-key","share_token":"json-share-token","safe":"visible"}',
        '{"token":123456,"nested":{"password":true,"safeNumber":42}}',
        JSON.stringify({ token: 'abc"tail-secret', visible: "kept" }),
        "GET https://example.test/play?playSign=compound-sign&AWSAccessKeyId=aws-key-id&visible=yes",
        'token: "alpha beta-secret"',
        "password='correct horse battery staple'",
        JSON.stringify({
          headers: [
            ["Authorization", "Bearer tuple-secret"],
            ["Accept", "application/json"]
          ]
        }),
        JSON.stringify({ header: { name: "Cookie", value: "SID=name-value-secret" } }),
        '2026 stdout F {"headers":[["Authorization","Bearer prefix-secret"]]}',
        'prefix {"header":{"name":"Cookie","value":"SID=prefix-cookie"}}',
        'prefix {"header":{"value":"SID=reverse-secret","name":"Cookie"}}',
        'prefix {"header":{"name":"Authorization","kind":"request","value":"Bearer separated-secret"}}',
        'prefix {"header":{"Name":"Cookie","Value":"SID=case-secret"}}'
      ].join("\n"),
      "utf8"
    );

    const archive = await createDiagnosticArchive({
      diagnosticsText: "订阅：https://example.test/tvbox.json?token=report-secret\n设备：linux/amd64",
      generatedAt: new Date("2026-08-14T08:00:00.000Z"),
      logPath,
      password: "test-password"
    });

    expect(archive.fileName).toBe("baotvbox-diagnostics-20260814-080000.zip");
    expect(archive.password).toBe("test-password");
    expect(archive.buffer.subarray(0, 2).toString("ascii")).toBe("PK");

    const entries = await readEncryptedEntries(archive);
    expect(Object.keys(entries).sort()).toEqual(["bao-tv-box.log", "diagnostics.txt", "manifest.json"]);
    expect(entries["diagnostics.txt"]).toContain("设备：linux/amd64");
    expect(entries["diagnostics.txt"]).toContain("token=[redacted]");
    expect(entries["bao-tv-box.log"]).toContain("Authorization: [redacted]");
    expect(entries["bao-tv-box.log"]).toContain("Cookie: [redacted]");
    expect(entries["bao-tv-box.log"]).toContain('"password":"[redacted]"');
    expect(entries["bao-tv-box.log"]).toContain("https://example.test/play.m3u8");
    expect(entries["bao-tv-box.log"]).toContain('"safe":"visible"');
    expect(entries["bao-tv-box.log"]).toContain('"safeNumber":42');
    expect(entries["bao-tv-box.log"]).toContain('"visible":"kept"');
    expect(entries["bao-tv-box.log"]).toContain("visible=yes");
    expect(entries["bao-tv-box.log"]).toContain("token: [redacted]");
    expect(entries["bao-tv-box.log"]).toContain("password=[redacted]");
    expect(entries["bao-tv-box.log"]).toContain('["Authorization","[redacted]"]');
    expect(entries["bao-tv-box.log"]).toContain('"name":"Cookie","value":"[redacted]"');
    expect(entries["bao-tv-box.log"]).toContain('["Accept","application/json"]');
    expect(JSON.parse(entries["manifest.json"] ?? "{}")).toMatchObject({
      encrypted: true,
      generatedAt: "2026-08-14T08:00:00.000Z",
      log: {
        available: true,
        truncated: false
      }
    });
    expect(JSON.stringify(entries)).not.toContain("secret-token");
    expect(JSON.stringify(entries)).not.toContain("bearer-secret");
    expect(JSON.stringify(entries)).not.toContain("baidu-secret");
    expect(JSON.stringify(entries)).not.toContain("plain-password");
    expect(JSON.stringify(entries)).not.toContain("url-user");
    expect(JSON.stringify(entries)).not.toContain("url-pass");
    expect(JSON.stringify(entries)).not.toContain("url-auth");
    expect(JSON.stringify(entries)).not.toContain("url-sign");
    expect(JSON.stringify(entries)).not.toContain("json-api-key");
    expect(JSON.stringify(entries)).not.toContain("json-share-token");
    expect(JSON.stringify(entries)).not.toContain("123456");
    expect(JSON.stringify(entries)).not.toContain("tail-secret");
    expect(JSON.stringify(entries)).not.toContain("compound-sign");
    expect(JSON.stringify(entries)).not.toContain("aws-key-id");
    expect(JSON.stringify(entries)).not.toContain("beta-secret");
    expect(JSON.stringify(entries)).not.toContain("correct horse battery staple");
    expect(JSON.stringify(entries)).not.toContain("tuple-secret");
    expect(JSON.stringify(entries)).not.toContain("name-value-secret");
    expect(JSON.stringify(entries)).not.toContain("prefix-secret");
    expect(JSON.stringify(entries)).not.toContain("prefix-cookie");
    expect(JSON.stringify(entries)).not.toContain("reverse-secret");
    expect(JSON.stringify(entries)).not.toContain("separated-secret");
    expect(JSON.stringify(entries)).not.toContain("case-secret");
  });

  it("falls back to tmpfile.link only after the GoFile upload fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          downloadLink: "https://d1.tfdl.net/public/2026-08-14/archive-id/baotvbox-diagnostics-test.zip",
          fileName: "baotvbox-diagnostics-test.zip"
        })
      );
    const archive: DiagnosticArchive = {
      buffer: Buffer.from("PK-placeholder"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "test-password"
    };

    await expect(uploadDiagnosticArchive(archive, fetchMock)).resolves.toEqual({
      provider: "tmpfile.link",
      shareUrl: "https://d1.tfdl.net/public/2026-08-14/archive-id/baotvbox-diagnostics-test.zip"
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://upload.gofile.io/uploadfile");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://tmpfile.link/api/upload");
    const fallbackInit = fetchMock.mock.calls[1]?.[1];
    expect(fallbackInit?.body).toBeInstanceOf(FormData);
    const uploadedFile = (fallbackInit?.body as FormData).get("file");
    expect(uploadedFile).toBeInstanceOf(File);
    expect((uploadedFile as File).name).toBe(archive.fileName);
    expect((uploadedFile as File).type).toBe("application/zip");
  });

  it("accepts the documented tmpfile.link safe-file download host", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          downloadLink: "https://d.tmpfile.link/public/2026-08-14/archive-id/baotvbox-diagnostics-test.zip"
        })
      );
    const archive: DiagnosticArchive = {
      buffer: Buffer.from("PK-placeholder"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "test-password"
    };

    await expect(uploadDiagnosticArchive(archive, fetchMock)).resolves.toEqual({
      provider: "tmpfile.link",
      shareUrl: "https://d.tmpfile.link/public/2026-08-14/archive-id/baotvbox-diagnostics-test.zip"
    });
  });

  it("uses the GoFile download page without contacting the fallback provider", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "ok",
        data: { downloadPage: "https://gofile.io/d/example" }
      })
    );
    const archive: DiagnosticArchive = {
      buffer: Buffer.from("PK-placeholder"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "test-password"
    };

    await expect(uploadDiagnosticArchive(archive, fetchMock)).resolves.toEqual({
      provider: "GoFile",
      shareUrl: "https://gofile.io/d/example"
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects an untrusted tmpfile.link download URL", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ downloadLink: "https://evil.example/diagnostics.zip" }));
    const archive: DiagnosticArchive = {
      buffer: Buffer.from("PK-placeholder"),
      fileName: "baotvbox-diagnostics-test.zip",
      password: "test-password"
    };

    await expect(uploadDiagnosticArchive(archive, fetchMock)).rejects.toThrow("诊断包临时分享服务均不可用");
  });
});
