import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createContext, runInContext, SourceTextModule, type Context } from "node:vm";
import { gzipSync, gunzipSync } from "node:zlib";
import { webcrypto } from "node:crypto";
import type { DrpyEgressResponse, DrpyWorkerRequest, DrpyWorkerResponse } from "./protocol";
import { drpyErrorMessage, isDrpyOperation } from "./protocol";

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_ENTRIES = 128;
const MAX_LOCAL_VALUE_BYTES = 32 * 1024;
const HTTP_WORKER_TIMEOUT_MS = 10_000;

const PARSER_BOOTSTRAP = String.raw`
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.global = globalThis;
globalThis.console = Object.freeze({debug(){}, error(){}, info(){}, log(){}, warn(){}});
globalThis.log = function(){};
globalThis.print = function(){};
globalThis.getProxy = function(){ return ""; };
globalThis.getProxyUrl = globalThis.getProxy;

const __localData = new Map(Object.entries(JSON.parse(globalThis.__baotvboxLocalJson)));
globalThis.local = Object.freeze({
  delete(namespace, key) {
    __localData.delete(String(namespace) + "\u0000" + String(key));
  },
  get(namespace, key) {
    return __localData.get(String(namespace) + "\u0000" + String(key)) || "";
  },
  set(namespace, key, value) {
    const normalized = String(value ?? "");
    if (normalized.length <= 32768 && __localData.size < 128) {
      __localData.set(String(namespace) + "\u0000" + String(key), normalized);
    }
  }
});
globalThis.__baotvboxExportLocal = function(){ return Object.fromEntries(__localData); };

globalThis.req = function(url, options) {
  const payload = JSON.parse(globalThis.__baotvboxReq(JSON.stringify({url: String(url || ""), options: options || {}})));
  if (payload.error) throw new Error(payload.error);
  return payload.response;
};
globalThis.joinUrl = function(fromPath, nextPath) {
  const next = String(nextPath || "");
  if (!next || /^(data:|ftp:|magnet:|thunder:|ws:|wss:)/i.test(next)) return next;
  try { return new URL(next, String(fromPath || "")).toString(); } catch { return next; }
};
globalThis.sleep = function(){};
globalThis.zlib = Object.freeze({
  gzip(input) { return Uint8Array.from(atob(globalThis.__baotvboxGzip(String(input))), c => c.charCodeAt(0)); },
  ungzip(input) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer || input);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return Uint8Array.from(atob(globalThis.__baotvboxGunzip(btoa(binary))), c => c.charCodeAt(0));
  }
});

function __loadHtml(html) {
  return globalThis.__baotvboxCheerio.load(String(html ?? ""), null, false);
}
function __select($, selector) {
  let normalized = String(selector || "").trim();
  if (!normalized || normalized === "body") return $.root();
  normalized = normalized.replace(/&&/g, " ");
  const eq = normalized.match(/:eq\((-?\d+)\)\s*$/);
  if (eq) {
    normalized = normalized.slice(0, eq.index).trim();
    return $(normalized).eq(Number(eq[1]));
  }
  return $(normalized);
}
function __pdfhOne(html, parse) {
  const $ = __loadHtml(html);
  const parts = String(parse || "").split("&&").map(item => item.trim()).filter(Boolean);
  let attribute = "Text";
  let selector = "";
  if (parts.length > 1) {
    attribute = parts.pop();
    selector = parts.join(" ");
  } else if (parts.length === 1 && !/^(text|html|outerhtml)$/i.test(parts[0])) {
    selector = parts[0];
  } else if (parts.length === 1) {
    attribute = parts[0];
  }
  const node = __select($, selector).first();
  if (!node || node.length === 0) return "";
  if (/^text$/i.test(attribute)) return node.text().trim();
  if (/^html$/i.test(attribute)) return node.html() || "";
  if (/^outerhtml$/i.test(attribute)) return $.html(node) || "";
  return node.attr(attribute) || "";
}
globalThis.pdfh = function(html, parse) {
  for (const candidate of String(parse || "").split("||")) {
    const value = __pdfhOne(html, candidate);
    if (value) return value;
  }
  return "";
};
globalThis.pdfa = function(html, parse) {
  const $ = __loadHtml(html);
  return __select($, String(parse || "")).toArray().map(element => $.html(element) || "");
};
globalThis.pd = function(html, parse, baseUrl) {
  const value = globalThis.pdfh(html, parse);
  return globalThis.joinUrl(baseUrl || globalThis.MY_URL || "", value);
};
globalThis.pdfl = function(html, listParse, textParse, urlParse, baseUrl) {
  return globalThis.pdfa(html, listParse).map(item =>
    globalThis.pdfh(item, textParse) + "$" + globalThis.pd(item, urlParse, baseUrl)
  );
};
`;

async function readWorkerInput(): Promise<DrpyWorkerRequest> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > MAX_INPUT_BYTES) {
      throw new Error("DRPY 任务过大");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as DrpyWorkerRequest;
}

function validateWorkerInput(input: DrpyWorkerRequest): void {
  if (!input || typeof input !== "object" || !isDrpyOperation(input.operation)) {
    throw new Error("DRPY 操作无效");
  }
  if (typeof input.sourceKey !== "string" || !input.sourceKey || input.sourceKey.length > 200) {
    throw new Error("DRPY 源标识无效");
  }
  if (!Array.isArray(input.args)) {
    throw new Error("DRPY 参数无效");
  }
  if (typeof input.ext !== "string" && (!input.ext || typeof input.ext !== "object" || Array.isArray(input.ext))) {
    throw new Error("DRPY 规则无效");
  }
}

function sanitizeLocalState(input: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!input || typeof input !== "object") {
    return result;
  }
  for (const [key, value] of Object.entries(input).slice(0, MAX_LOCAL_ENTRIES)) {
    if (typeof value === "string" && Buffer.byteLength(value) <= MAX_LOCAL_VALUE_BYTES) {
      result[key] = value;
    }
  }
  return result;
}

function createRequestBridge(httpWorkerPath: string): (input: string) => string {
  const bridge = (input: string): string => {
    try {
      const output = execFileSync(process.execPath, [httpWorkerPath], {
        encoding: "utf8",
        env: {
          BAOTVBOX_DRPY_EGRESS_URL: process.env.BAOTVBOX_DRPY_EGRESS_URL ?? "",
          NODE_ENV: "production"
        },
        input,
        maxBuffer: 7 * 1024 * 1024,
        timeout: HTTP_WORKER_TIMEOUT_MS
      });
      const payload = JSON.parse(output) as { error?: string; response?: DrpyEgressResponse };
      return JSON.stringify(payload);
    } catch (error) {
      return JSON.stringify({ error: drpyErrorMessage(error, "DRPY 网络请求失败") });
    }
  };
  Object.setPrototypeOf(bridge, null);
  return bridge;
}

function createCompressionBridge(operation: "gzip" | "gunzip"): (input: string) => string {
  const bridge = (input: string) => (operation === "gzip" ? gzipSync(Buffer.from(input, "utf8")) : gunzipSync(Buffer.from(input, "base64"))).toString("base64");
  Object.setPrototypeOf(bridge, null);
  return bridge;
}

async function loadModule(code: string, context: Context, identifier: string): Promise<SourceTextModule> {
  return new SourceTextModule(code, {
    context,
    identifier,
    initializeImportMeta(meta) {
      meta.url = identifier;
    }
  });
}

function parseMaybeJson(input: unknown): unknown {
  if (typeof input !== "string") {
    return input;
  }
  const trimmed = input.trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
    return input;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return input;
  }
}

export async function executeDrpyWorker(input: DrpyWorkerRequest): Promise<DrpyWorkerResponse> {
  validateWorkerInput(input);
  const workerDir = dirname(fileURLToPath(import.meta.url));
  const assetRoot = resolve(workerDir, "assets");
  const [cheerioCode, coreCode, engineCode] = await Promise.all([
    readFile(resolve(assetRoot, "lib/cheerio.min.js"), "utf8"),
    readFile(resolve(assetRoot, "dist/drpy-core-fast.min.js"), "utf8"),
    readFile(resolve(assetRoot, "drpy/drpy2-fast.min.js"), "utf8")
  ]);

  const context = createContext(Object.create(null), {
    codeGeneration: { strings: true, wasm: true },
    name: `baotvbox-drpy:${input.sourceKey}`
  });
  Object.assign(context, {
    AbortController,
    ArrayBuffer,
    Buffer,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    Uint8Array,
    WebAssembly,
    atob,
    btoa,
    crypto: webcrypto
  });
  context.__baotvboxLocalJson = JSON.stringify(sanitizeLocalState(input.localState));
  context.__baotvboxReq = createRequestBridge(resolve(workerDir, "httpWorker.js"));
  context.__baotvboxGzip = createCompressionBridge("gzip");
  context.__baotvboxGunzip = createCompressionBridge("gunzip");
  runInContext("globalThis.window=globalThis;globalThis.self=globalThis;globalThis.global=globalThis;", context, { timeout: 1_000 });

  const cheerioModule = await loadModule(cheerioCode, context, "baotvbox:cheerio");
  await cheerioModule.link(() => {
    throw new Error("Cheerio 运行时不允许外部模块");
  });
  await cheerioModule.evaluate({ timeout: 2_000 });
  context.__baotvboxCheerio = cheerioModule.namespace;
  runInContext(PARSER_BOOTSTRAP, context, { timeout: 2_000 });

  const coreModule = await loadModule(coreCode, context, "baotvbox:drpy-core");
  const engineModule = await loadModule(engineCode, context, "baotvbox:drpy2");
  await engineModule.link(async (specifier) => {
    if (specifier === "../dist/drpy-core-fast.min.js") {
      return coreModule;
    }
    throw new Error(`DRPY 运行时禁止导入模块：${specifier}`);
  });
  await engineModule.evaluate({ timeout: 4_000 });

  const engine = (engineModule.namespace as { default?: Record<string, (...args: unknown[]) => unknown> }).default;
  if (!engine || typeof engine.init !== "function" || typeof engine[input.operation] !== "function") {
    throw new Error(`DRPY 运行时不支持操作：${input.operation}`);
  }
  context.__baotvboxExtJson = JSON.stringify(input.ext);
  context.__baotvboxArgsJson = JSON.stringify(input.args);
  const ext = runInContext("JSON.parse(globalThis.__baotvboxExtJson)", context, { timeout: 1_000 }) as unknown;
  const args = runInContext("JSON.parse(globalThis.__baotvboxArgsJson)", context, { timeout: 1_000 }) as unknown[];
  await engine.init(ext);
  const rawResult = await engine[input.operation](...args);
  context.__baotvboxResult = rawResult;
  const serializedResult = runInContext("JSON.stringify(globalThis.__baotvboxResult)", context, { timeout: 1_000 }) as string | undefined;
  const localState = runInContext("globalThis.__baotvboxExportLocal()", context, { timeout: 1_000 }) as Record<string, string>;
  return {
    localState: sanitizeLocalState(localState),
    result: parseMaybeJson(serializedResult ? (JSON.parse(serializedResult) as unknown) : null)
  };
}

export async function runDrpyWorker(): Promise<void> {
  try {
    process.stdout.write(JSON.stringify(await executeDrpyWorker(await readWorkerInput())));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: drpyErrorMessage(error, "DRPY 执行失败") }));
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) {
  await runDrpyWorker();
}
