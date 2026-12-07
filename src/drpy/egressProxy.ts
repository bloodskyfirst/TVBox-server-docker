import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { createAndroidBridgeGatewayServer, createAndroidForwardProxyServer } from "./androidEgressProxy";
import { fetchDrpyExternal } from "./egressPolicy";
import type { DrpyEgressRequest } from "./protocol";

const MAX_REQUEST_BYTES = 1024 * 1024;

async function readJsonBody(request: IncomingMessage): Promise<DrpyEgressRequest> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > MAX_REQUEST_BYTES) {
      throw new Error("请求体过大");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as DrpyEgressRequest;
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "content-length": Buffer.byteLength(payload),
    "content-type": "application/json; charset=utf-8"
  });
  response.end(payload);
}

export function createDrpyEgressServer() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method !== "POST" || request.url !== "/fetch") {
      sendJson(response, 404, { error: "not found" });
      return;
    }

    try {
      const input = await readJsonBody(request);
      sendJson(response, 200, { response: await fetchDrpyExternal(input) });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : "上游请求失败" });
    }
  });
}

function readPort(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? String(fallback), 10);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} 必须是 1-65535 的端口`);
  }
  return value;
}

async function listen(server: ReturnType<typeof createServer>, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "0.0.0.0");
  });
}

export async function startDrpyEgressProxy(): Promise<void> {
  const drpyPort = readPort("BAOTVBOX_DRPY_EGRESS_PORT", 5759);
  const androidEgressPort = readPort("BAOTVBOX_ANDROID_EGRESS_PORT", 5760);
  const androidBridgeGatewayPort = readPort("BAOTVBOX_ANDROID_BRIDGE_GATEWAY_PORT", 5761);
  const androidBridgeHost = process.env.BAOTVBOX_ANDROID_BRIDGE_HOST?.trim() || "baotvbox-android-spider";
  const androidBridgePort = readPort("BAOTVBOX_ANDROID_BRIDGE_PORT", 9979);
  const servers = [
    { name: "DRPY 公网出口", port: drpyPort, server: createDrpyEgressServer() },
    { name: "Android 公网代理", port: androidEgressPort, server: createAndroidForwardProxyServer() },
    {
      name: "Android Bridge 固定网关",
      port: androidBridgeGatewayPort,
      server: createAndroidBridgeGatewayServer({ upstreamHost: androidBridgeHost, upstreamPort: androidBridgePort })
    }
  ];
  const started: typeof servers = [];
  try {
    for (const item of servers) {
      await listen(item.server, item.port);
      started.push(item);
    }
  } catch (error) {
    for (const item of started.reverse()) {
      item.server.close();
    }
    throw error;
  }
  console.info(
    `[baotvbox-egress] 服务已就绪; ${servers.map((item) => `${item.name}=0.0.0.0:${item.port}`).join("; ")}; AndroidBridge=${androidBridgeHost}:${androidBridgePort}`
  );
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) {
  try {
    await startDrpyEgressProxy();
  } catch (error) {
    console.error("[baotvbox-egress] 服务启动失败", error);
    process.exitCode = 1;
  }
}
