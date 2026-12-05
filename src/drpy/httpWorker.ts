import { pathToFileURL } from "node:url";
import type { DrpyEgressRequest, DrpyEgressResponse } from "./protocol";

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 6 * 1024 * 1024;

async function readInput(): Promise<DrpyEgressRequest> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > MAX_INPUT_BYTES) {
      throw new Error("DRPY 网络请求过大");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as DrpyEgressRequest;
}

export async function runHttpWorker(): Promise<void> {
  try {
    const input = await readInput();
    const egressUrl = (process.env.BAOTVBOX_DRPY_EGRESS_URL ?? "").replace(/\/+$/, "");
    if (!egressUrl) {
      throw new Error("DRPY 出口代理未配置");
    }
    const response = await fetch(`${egressUrl}/fetch`, {
      body: JSON.stringify(input),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(10_000)
    });
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_PROXY_RESPONSE_BYTES) {
      throw new Error("DRPY 出口代理响应过大");
    }
    const payload = JSON.parse(text) as { error?: string; response?: DrpyEgressResponse };
    if (!response.ok || payload.error || !payload.response) {
      throw new Error(payload.error || `DRPY 出口代理返回 HTTP ${response.status}`);
    }
    process.stdout.write(JSON.stringify({ response: payload.response }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error instanceof Error ? error.message : "DRPY 网络请求失败" }));
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) {
  await runHttpWorker();
}
