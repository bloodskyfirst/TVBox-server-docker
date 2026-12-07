import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DrpyServiceExecutor } from "../../src/server/drpyExecutor";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

describe("DRPY service executor", () => {
  it("calls a configured HTTP worker and returns its result", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: "Bearer test-token" });
      expect(JSON.parse(String(init?.body))).toMatchObject({ operation: "home", sourceKey: "demo" });
      return new Response(JSON.stringify({ result: { class: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const executor = new DrpyServiceExecutor({
      fetchImpl,
      serviceUrl: "http://drpy.local:5758/",
      token: "test-token"
    });

    await expect(executor.execute({ args: [true], ext: {}, operation: "home", sourceKey: "demo" })).resolves.toEqual({
      class: []
    });
  });

  it("uses the isolated Docker Unix socket when configured", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "baotvbox-drpy-socket-"));
    tempDirs.push(tempDir);
    const socketPath = join(tempDir, "worker.sock");
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      expect(request.headers.authorization).toBe("Bearer socket-token");
      expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toMatchObject({ operation: "search" });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ result: { list: [] } }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    const executor = new DrpyServiceExecutor({ socketPath, token: "socket-token" });

    await expect(executor.execute({ args: ["电影", false, 1], ext: {}, operation: "search", sourceKey: "demo" })).resolves.toEqual({
      list: []
    });
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("surfaces worker errors without returning a partial result", async () => {
    const executor = new DrpyServiceExecutor({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ error: "规则执行失败" }), { status: 400 })) as unknown as typeof fetch,
      serviceUrl: "http://drpy.local:5758"
    });

    await expect(executor.execute({ args: [], ext: {}, operation: "home", sourceKey: "demo" })).rejects.toThrow("DRPY 执行失败：规则执行失败");
  });

  it("does not start a Unix socket request when the caller already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("调用已取消"));
    const executor = new DrpyServiceExecutor({ socketPath: "/tmp/baotvbox-missing-drpy.sock" });

    await expect(executor.execute({ args: [], ext: {}, operation: "home", sourceKey: "demo" }, controller.signal)).rejects.toThrow("调用已取消");
  });
});
