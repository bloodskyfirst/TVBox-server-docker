import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from "node:http";
import { createConnection, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAndroidBridgeGatewayServer, createAndroidForwardProxyServer } from "../../src/drpy/androidEgressProxy";

const closeCallbacks: Array<() => Promise<void>> = [];

async function listen(server: HttpServer | TcpServer): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("测试服务没有 TCP 地址");
  }
  closeCallbacks.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      })
  );
  return address.port;
}

async function requestThroughProxy(proxyPort: number, targetUrl: string): Promise<{ body: string; statusCode: number }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        headers: { "x-test-header": "kept" },
        host: "127.0.0.1",
        method: "GET",
        path: targetUrl,
        port: proxyPort
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            statusCode: response.statusCode ?? 0
          })
        );
      }
    );
    request.once("error", reject);
    request.end();
  });
}

async function connectThroughProxy(proxyPort: number, authority: string, payload?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = createConnection({ host: "127.0.0.1", port: proxyPort });
    let output = "";
    let tunnelReady = false;
    const timeout = setTimeout(() => {
      client.destroy();
      reject(new Error("CONNECT 测试超时"));
    }, 3_000);

    client.on("connect", () => {
      client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
    });
    client.on("data", (chunk) => {
      output += chunk.toString("utf8");
      if (!tunnelReady && output.includes("\r\n\r\n")) {
        tunnelReady = true;
        if (!payload || !output.startsWith("HTTP/1.1 200")) {
          clearTimeout(timeout);
          client.end();
          resolve(output);
          return;
        }
        output = "";
        client.write(payload);
        return;
      }
      if (tunnelReady && payload && output.includes(payload)) {
        clearTimeout(timeout);
        client.end();
        resolve(output);
      }
    });
    client.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function openConnectTunnel(proxyPort: number, authority: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const client = createConnection({ host: "127.0.0.1", port: proxyPort });
    let output = "";
    const timeout = setTimeout(() => {
      client.destroy();
      reject(new Error("CONNECT tunnel 测试超时"));
    }, 3_000);

    client.on("connect", () => {
      client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
    });
    client.on("data", (chunk) => {
      output += chunk.toString("utf8");
      if (output.includes("\r\n\r\n")) {
        clearTimeout(timeout);
        resolve(client);
      }
    });
    client.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

afterEach(async () => {
  for (const close of closeCallbacks.splice(0).reverse()) {
    await close();
  }
});

describe("Android Spider controlled egress", () => {
  it("rejects HTTP requests to loopback and private targets", async () => {
    const proxyPort = await listen(createAndroidForwardProxyServer());

    await expect(requestThroughProxy(proxyPort, "http://127.0.0.1:8088/api/settings")).resolves.toMatchObject({
      body: expect.stringContaining("禁止访问内网或保留地址"),
      statusCode: 403
    });
  });

  it("pins an allowed HTTP hostname to the validated address and streams the response", async () => {
    const upstream = createHttpServer((request, response) => {
      expect(request.url).toBe("/catalog?page=2");
      expect(request.headers.host).toMatch(/^public\.example:/);
      expect(request.headers["x-test-header"]).toBe("kept");
      response.writeHead(200, { "content-type": "application/json", "x-upstream": "public" });
      response.end('{"ok":true}');
    });
    const upstreamPort = await listen(upstream);
    const resolveAddresses = vi.fn(async () => [{ address: "127.0.0.1", family: 4 as const }]);
    const proxyPort = await listen(createAndroidForwardProxyServer({ resolveAddresses }));

    await expect(requestThroughProxy(proxyPort, `http://public.example:${upstreamPort}/catalog?page=2`)).resolves.toEqual({
      body: '{"ok":true}',
      statusCode: 200
    });
    expect(resolveAddresses).toHaveBeenCalledWith("public.example");
  });

  it("rejects private CONNECT targets before opening a tunnel", async () => {
    const proxyPort = await listen(createAndroidForwardProxyServer());

    await expect(connectThroughProxy(proxyPort, "192.168.0.200:443")).resolves.toContain("HTTP/1.1 403");
  });

  it("creates a CONNECT tunnel only after the hostname resolves to an allowed address", async () => {
    const echo = createTcpServer((socket) => socket.pipe(socket));
    const echoPort = await listen(echo);
    const resolveAddresses = vi.fn(async () => [{ address: "127.0.0.1", family: 4 as const }]);
    const proxyPort = await listen(createAndroidForwardProxyServer({ resolveAddresses }));

    await expect(connectThroughProxy(proxyPort, `public.example:${echoPort}`, "ping-through-proxy")).resolves.toContain("ping-through-proxy");
    expect(resolveAddresses).toHaveBeenCalledWith("public.example");
  });

  it("keeps serving after a CONNECT tunnel is reset", async () => {
    const resetUpstream = createTcpServer((socket) => {
      socket.on("error", () => undefined);
      socket.write("ready");
    });
    const resetPort = await listen(resetUpstream);
    const resolveAddresses = vi.fn(async () => [{ address: "127.0.0.1", family: 4 as const }]);
    const proxyPort = await listen(createAndroidForwardProxyServer({ resolveAddresses }));

    const client = await openConnectTunnel(proxyPort, `public.example:${resetPort}`);
    client.destroy();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    const healthy = createHttpServer((_request, response) => response.end("still-alive"));
    const healthyPort = await listen(healthy);
    await expect(requestThroughProxy(proxyPort, `http://public.example:${healthyPort}/health`)).resolves.toMatchObject({
      body: "still-alive",
      statusCode: 200
    });
  });

  it("exposes a fixed streaming gateway from BaoTvBox to the Android bridge", async () => {
    const upstream = createHttpServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        expect(request.method).toBe("POST");
        expect(request.url).toBe("/v1/spider/execute");
        expect(request.headers.authorization).toBe("Bearer bridge-token");
        expect(Buffer.concat(chunks).toString("utf8")).toBe('{"operation":"home"}');
        response.writeHead(200, { "content-type": "application/json", "x-android-bridge": "kept" });
        response.end('{"result":{"class":[]}}');
      });
    });
    const upstreamPort = await listen(upstream);
    const gatewayPort = await listen(
      createAndroidBridgeGatewayServer({
        upstreamHost: "127.0.0.1",
        upstreamPort
      })
    );

    const response = await new Promise<{ body: string; headers: Record<string, string | string[] | undefined>; statusCode: number }>((resolve, reject) => {
      const request = httpRequest(
        {
          headers: {
            authorization: "Bearer bridge-token",
            "content-type": "application/json"
          },
          host: "127.0.0.1",
          method: "POST",
          path: "/v1/spider/execute",
          port: gatewayPort
        },
        (gatewayResponse) => {
          const chunks: Buffer[] = [];
          gatewayResponse.on("data", (chunk: Buffer) => chunks.push(chunk));
          gatewayResponse.on("end", () =>
            resolve({
              body: Buffer.concat(chunks).toString("utf8"),
              headers: gatewayResponse.headers,
              statusCode: gatewayResponse.statusCode ?? 0
            })
          );
        }
      );
      request.once("error", reject);
      request.end('{"operation":"home"}');
    });

    expect(response).toMatchObject({
      body: '{"result":{"class":[]}}',
      headers: { "x-android-bridge": "kept" },
      statusCode: 200
    });
  });

  it("marks an unavailable Android bridge as a retryable startup response", async () => {
    const placeholder = createTcpServer();
    const unavailablePort = await listen(placeholder);
    const closePlaceholder = closeCallbacks.pop();
    await closePlaceholder?.();
    const gatewayPort = await listen(
      createAndroidBridgeGatewayServer({
        upstreamHost: "127.0.0.1",
        upstreamPort: unavailablePort
      })
    );

    const response = await fetch(`http://127.0.0.1:${gatewayPort}/health`);

    expect(response.status).toBe(503);
    expect(response.headers.get("x-baotvbox-android-gateway")).toBe("unavailable");
    expect(response.headers.get("x-baotvbox-android-state")).toBe("starting");
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("Android Spider 未就绪") });
  });

  it("marks the gateway unhealthy after a previously reachable Android bridge disappears", async () => {
    const upstream = createHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"status":"ok"}');
    });
    const upstreamPort = await listen(upstream);
    const closeUpstream = closeCallbacks[closeCallbacks.length - 1];
    const gatewayPort = await listen(
      createAndroidBridgeGatewayServer({
        upstreamHost: "127.0.0.1",
        upstreamPort
      })
    );

    await expect(fetch(`http://127.0.0.1:${gatewayPort}/health`).then((response) => response.status)).resolves.toBe(200);
    closeCallbacks.splice(closeCallbacks.indexOf(closeUpstream), 1);
    await closeUpstream();

    const response = await fetch(`http://127.0.0.1:${gatewayPort}/health`);
    expect(response.status).toBe(503);
    expect(response.headers.get("x-baotvbox-android-state")).toBe("unhealthy");
  });
});
