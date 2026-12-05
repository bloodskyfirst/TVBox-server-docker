import { randomBytes } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";

const DEFAULT_APPLICATION_LOG_PATH = "/var/log/apps/bao-tv-box.log";
const MAX_APPLICATION_LOG_BYTES = 32 * 1024 * 1024;
const MAX_DIAGNOSTICS_TEXT_BYTES = 512 * 1024;
const SHARE_UPLOAD_TIMEOUT_MS = 120_000;
const GOFILE_UPLOAD_URL = "https://upload.gofile.io/uploadfile";
const TMPFILE_UPLOAD_URL = "https://tmpfile.link/api/upload";
const MAX_EMBEDDED_JSON_NESTING_DEPTH = 128;
const MAX_EMBEDDED_JSON_FRAGMENT_CHARACTERS = 1024 * 1024;
const OMITTED_MALFORMED_JSON_MARKER = "[过深或过长的 JSON 片段已省略]";

// 诊断日志来自 HTTP、TVBox、网盘和第三方 Spider，敏感字段名称并不固定。
// 使用“名称包含敏感语义”的规则覆盖 playSign、AWSAccessKeyId 等复合字段；
// 诊断包宁可多隐藏一个普通 key，也不能把可复用凭证上传到第三方服务。
const sensitiveKeyPattern = /(auth|bduss|bidupsid|cookie|credential|expires?|key|pass(?:word|wd)?|ptkey|ptpin|secret|session|sign|stoken|token)/i;

function isSensitiveKey(value: string): boolean {
  return sensitiveKeyPattern.test(value.replace(/[^a-z0-9]/gi, ""));
}

function redactStructuredJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    // Node/HTTP 客户端常把请求头序列化成 [name, value] 元组；只看对象键会漏掉这类凭证。
    if (value.length >= 2 && typeof value[0] === "string" && isSensitiveKey(value[0])) {
      return [value[0], "[redacted]", ...value.slice(2).map(redactStructuredJsonValue)];
    }
    return value.map(redactStructuredJsonValue);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const namedHeader = Object.entries(record).find(([key, item]) => key.toLowerCase() === "name" && typeof item === "string")?.[1];
  const sensitiveNamedValue = typeof namedHeader === "string" && isSensitiveKey(namedHeader);
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      isSensitiveKey(key) || (key.toLowerCase() === "value" && sensitiveNamedValue) ? "[redacted]" : redactStructuredJsonValue(item)
    ])
  );
}

function redactJsonLine(value: string): string {
  const leadingWhitespace = value.match(/^\s*/)?.[0] ?? "";
  const trailingWhitespace = value.match(/\s*$/)?.[0] ?? "";
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") && trimmed.endsWith("}")) && !(trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    return value;
  }
  try {
    return `${leadingWhitespace}${JSON.stringify(redactStructuredJsonValue(JSON.parse(trimmed)))}${trailingWhitespace}`;
  } catch {
    return value;
  }
}

function redactJsonLines(value: string): string {
  return value
    .split(/(\r?\n)/)
    .map((item) => (/^\r?\n$/.test(item) ? item : redactJsonLine(item)))
    .join("");
}

function redactEmbeddedJsonFragments(value: string): string {
  // 容器日志常在 JSON 前附加时间、流名称等前缀。这里使用一次线性扫描提取完整 JSON 片段，
  // 再复用结构化脱敏；字段顺序、大小写和中间插入的普通字段都不会影响 name/value 关联。
  // 未闭合或括号错配的异常行原样保留，避免对最大 32 MiB 日志产生重复回扫和事件循环阻塞。
  let output = "";
  let plainStart = 0;
  let fragmentStart = -1;
  let inString = false;
  let escaped = false;
  let skippingMalformedLine = false;
  const closingBrackets: string[] = [];

  const omitMalformedLine = (index: number, character: string): void => {
    output += OMITTED_MALFORMED_JSON_MARKER;
    fragmentStart = -1;
    inString = false;
    escaped = false;
    closingBrackets.length = 0;
    plainStart = index + 1;
    if (character === "\n") {
      output += "\n";
      skippingMalformedLine = false;
    } else {
      skippingMalformedLine = true;
    }
  };

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (fragmentStart < 0) {
      if (skippingMalformedLine) {
        if (character === "\n") {
          output += "\n";
          plainStart = index + 1;
          skippingMalformedLine = false;
        }
        continue;
      }
      if (character === "{" || character === "[") {
        output += value.slice(plainStart, index);
        fragmentStart = index;
        closingBrackets.push(character === "{" ? "}" : "]");
      }
      continue;
    }

    if (index - fragmentStart >= MAX_EMBEDDED_JSON_FRAGMENT_CHARACTERS) {
      omitMalformedLine(index, character);
      continue;
    }
    if (character === "\n") {
      omitMalformedLine(index, character);
      continue;
    }

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      closingBrackets.push(character === "{" ? "}" : "]");
      if (closingBrackets.length > MAX_EMBEDDED_JSON_NESTING_DEPTH) {
        omitMalformedLine(index, character);
      }
      continue;
    }
    if (character !== "}" && character !== "]") {
      continue;
    }

    if (closingBrackets.at(-1) !== character) {
      omitMalformedLine(index, character);
      continue;
    }
    closingBrackets.pop();
    if (closingBrackets.length > 0) {
      continue;
    }

    const fragment = value.slice(fragmentStart, index + 1);
    try {
      output += JSON.stringify(redactStructuredJsonValue(JSON.parse(fragment)));
    } catch {
      // 括号完整但内容并非合法 JSON 时，无法可靠判断其中的 name/value、请求头元组等关联字段。
      // 整段省略比原样上传第三方更安全，后续普通文本和下一条日志仍会继续处理。
      output += OMITTED_MALFORMED_JSON_MARKER;
    }
    plainStart = index + 1;
    fragmentStart = -1;
  }

  if (skippingMalformedLine) {
    return output;
  }
  if (fragmentStart >= 0) {
    return output + OMITTED_MALFORMED_JSON_MARKER;
  }
  return output + value.slice(plainStart);
}

function redactEmbeddedJsonProperties(value: string): string {
  // 非纯 JSON 日志（例如带容器前缀）无法逐行 JSON.parse；此回退规则同时支持
  // 转义字符串、数字、布尔值和 null，避免只替换字符串开头后残留秘密尾部。
  const decodeKey = (encodedKey: string): string => {
    try {
      return JSON.parse(`"${encodedKey}"`) as string;
    } catch {
      return encodedKey;
    }
  };
  const withRedactedTuples = value.replace(
    /(\[\s*"((?:\\.|[^"\\])*)"\s*,\s*)("(?:\\.|[^"\\])*"|-?(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|true|false|null)(\s*\])/g,
    (match, prefix: string, encodedKey: string, _item: string, suffix: string) =>
      isSensitiveKey(decodeKey(encodedKey)) ? `${prefix}"[redacted]"${suffix}` : match
  );
  const withRedactedNamedValues = withRedactedTuples.replace(
    /("name"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"value"\s*:\s*)("(?:\\.|[^"\\])*"|-?(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|true|false|null)/g,
    (match, prefix: string, encodedName: string) => (isSensitiveKey(decodeKey(encodedName)) ? `${prefix}"[redacted]"` : match)
  );
  return withRedactedNamedValues.replace(
    /("((?:\\.|[^"\\])+)"\s*:\s*)("(?:\\.|[^"\\])*"|-?(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|true|false|null)/g,
    (match, prefix: string, encodedKey: string) => {
      return isSensitiveKey(decodeKey(encodedKey)) ? `${prefix}"[redacted]"` : match;
    }
  );
}

export interface DiagnosticArchive {
  buffer: Buffer;
  fileName: string;
  password: string;
}

export interface DiagnosticArchiveInput {
  diagnosticsText: string;
  generatedAt?: Date;
  logPath?: string;
  password?: string;
}

export interface DiagnosticShareResult {
  provider: "GoFile" | "tmpfile.link";
  shareUrl: string;
}

export interface DiagnosticArchiveService {
  create(diagnosticsText: string): Promise<DiagnosticArchive>;
  upload(archive: DiagnosticArchive): Promise<DiagnosticShareResult>;
}

export interface DefaultDiagnosticArchiveServiceOptions {
  fetchImpl?: typeof fetch;
  logPath?: string;
}

interface ApplicationLogSnapshot {
  available: boolean;
  includedBytes: number;
  originalBytes: number;
  text: string;
  truncated: boolean;
}

function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function truncateUtf8(value: string, maxBytes: number): string {
  const data = Buffer.from(value, "utf8");
  if (data.length <= maxBytes) {
    return value;
  }
  return data.subarray(0, maxBytes).toString("utf8");
}

/**
 * 对诊断文本和统一日志做最后一道服务端脱敏。
 *
 * 前端展示层可能已经隐藏部分 token，但上传属于不可逆的外部动作，不能依赖前端脱敏。
 * Cookie、Authorization 整行隐藏；常见 JSON、查询串和 key=value 形式只替换敏感值，保留排障上下文。
 */
export function redactDiagnosticText(value: string): string {
  const withRedactedJson = redactEmbeddedJsonProperties(redactEmbeddedJsonFragments(redactJsonLines(value)));
  const withRedactedUrls = withRedactedJson.replace(/https?:\/\/[^\s"'<>]+/gi, (rawUrl) => {
    try {
      const parsedUrl = new URL(rawUrl);
      // URL 用户信息可能携带代理、订阅或临时下载凭证，诊断包不需要保留这些值。
      parsedUrl.username = "";
      parsedUrl.password = "";
      for (const key of [...parsedUrl.searchParams.keys()]) {
        if (isSensitiveKey(key)) {
          parsedUrl.searchParams.set(key, "[redacted]");
        }
      }
      // URLSearchParams 会把方括号编码；还原固定脱敏标记便于用户和支持人员直接识别。
      return parsedUrl.toString().replace(/%5Bredacted%5D/gi, "[redacted]");
    } catch {
      return rawUrl;
    }
  });

  return withRedactedUrls
    .replace(new RegExp(`((?:cookie|set-cookie)\\s*[:=]\\s*)[^\\r\\n]*`, "gi"), "$1[redacted]")
    .replace(new RegExp(`(authorization\\s*[:=]\\s*)[^\\r\\n]*`, "gi"), "$1[redacted]")
    .replace(
      /(\b([A-Za-z][A-Za-z0-9_.-]{1,80})\s*[=:]\s*)(?!\[redacted\])("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/g,
      (match, prefix: string, key: string) => (isSensitiveKey(key) ? `${prefix}[redacted]` : match)
    );
}

async function readApplicationLog(logPath: string): Promise<ApplicationLogSnapshot> {
  try {
    const fileStat = await stat(logPath);
    const originalBytes = fileStat.size;
    const includedBytes = Math.min(originalBytes, MAX_APPLICATION_LOG_BYTES);
    const offset = Math.max(0, originalBytes - includedBytes);
    const handle = await open(logPath, "r");
    try {
      const data = Buffer.alloc(includedBytes);
      const { bytesRead } = await handle.read(data, 0, includedBytes, offset);
      let text = data.subarray(0, bytesRead).toString("utf8");
      if (offset > 0) {
        const firstLineBreak = text.indexOf("\n");
        text = firstLineBreak >= 0 ? text.slice(firstLineBreak + 1) : text;
        text = `[日志较大，仅包含最后 ${MAX_APPLICATION_LOG_BYTES} 字节]\n${text}`;
      }
      return {
        available: true,
        includedBytes: bytesRead,
        originalBytes,
        text: redactDiagnosticText(text),
        truncated: offset > 0
      };
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : "unknown error";
    return {
      available: false,
      includedBytes: 0,
      originalBytes: 0,
      text: `[统一日志不可用] ${redactDiagnosticText(message)}\n`,
      truncated: false
    };
  }
}

function formatArchiveTimestamp(value: Date): string {
  return value.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function createArchivePassword(): string {
  // 120 bit 随机密码仅在当前诊断结果中返回，不写入日志和 ZIP 内容。
  return randomBytes(15).toString("base64url");
}

function textReader(value: string): Uint8ArrayReader {
  return new Uint8ArrayReader(new TextEncoder().encode(value));
}

export async function createDiagnosticArchive(input: DiagnosticArchiveInput): Promise<DiagnosticArchive> {
  const generatedAt = input.generatedAt ?? new Date();
  const logPath = input.logPath?.trim() || process.env.BAOTVBOX_APP_LOG?.trim() || DEFAULT_APPLICATION_LOG_PATH;
  const password = input.password?.trim() || createArchivePassword();
  const diagnosticsText = redactDiagnosticText(truncateUtf8(input.diagnosticsText, MAX_DIAGNOSTICS_TEXT_BYTES));
  const log = await readApplicationLog(logPath);
  const manifest = {
    archiveFormat: "zip-aes-256",
    encrypted: true,
    files: ["diagnostics.txt", "bao-tv-box.log", "manifest.json"],
    generatedAt: generatedAt.toISOString(),
    log: {
      available: log.available,
      fileName: basename(logPath),
      includedBytes: log.includedBytes,
      originalBytes: log.originalBytes,
      truncated: log.truncated
    },
    redacted: true,
    reportBytes: utf8ByteLength(diagnosticsText)
  };

  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    encryptionStrength: 3,
    level: 6,
    password,
    useWebWorkers: false
  });
  await writer.add("diagnostics.txt", textReader(`${diagnosticsText.trimEnd()}\n`));
  await writer.add("bao-tv-box.log", textReader(log.text));
  await writer.add("manifest.json", textReader(`${JSON.stringify(manifest, null, 2)}\n`));
  const archiveData = await writer.close();

  return {
    buffer: Buffer.from(archiveData),
    fileName: `baotvbox-diagnostics-${formatArchiveTimestamp(generatedAt)}.zip`,
    password
  };
}

function withUploadTimeout(): AbortSignal {
  return AbortSignal.timeout(SHARE_UPLOAD_TIMEOUT_MS);
}

async function uploadToGoFile(archive: DiagnosticArchive, fetchImpl: typeof fetch): Promise<DiagnosticShareResult> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(archive.buffer)], { type: "application/zip" }), archive.fileName);
  const response = await fetchImpl(GOFILE_UPLOAD_URL, {
    body: form,
    method: "POST",
    signal: withUploadTimeout()
  });
  if (!response.ok) {
    throw new Error(`GoFile upload failed with status ${response.status}`);
  }
  const payload = (await response.json()) as { data?: { downloadPage?: unknown }; status?: unknown };
  const shareUrl = typeof payload.data?.downloadPage === "string" ? payload.data.downloadPage.trim() : "";
  if (payload.status !== "ok" || !shareUrl.startsWith("https://gofile.io/d/")) {
    throw new Error("GoFile upload response does not contain a valid download page");
  }
  return { provider: "GoFile", shareUrl };
}

async function uploadToTmpFile(archive: DiagnosticArchive, fetchImpl: typeof fetch): Promise<DiagnosticShareResult> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(archive.buffer)], { type: "application/zip" }), archive.fileName);
  const response = await fetchImpl(TMPFILE_UPLOAD_URL, {
    body: form,
    method: "POST",
    signal: withUploadTimeout()
  });
  if (!response.ok) {
    throw new Error(`tmpfile.link upload failed with status ${response.status}`);
  }
  const payload = (await response.json()) as { downloadLink?: unknown };
  const rawUrl = typeof payload.downloadLink === "string" ? payload.downloadLink.trim() : "";
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error("tmpfile.link upload response does not contain a valid URL");
  }
  const trustedHost =
    parsedUrl.hostname === "d.tmpfile.link" ||
    /^d(?:[1-9]|10)\.tfdl\.net$/.test(parsedUrl.hostname) ||
    /^zip\d+\.tempfilestorage\.link$/.test(parsedUrl.hostname);
  if (parsedUrl.protocol !== "https:" || !trustedHost || !parsedUrl.pathname.toLowerCase().endsWith(".zip")) {
    throw new Error("tmpfile.link upload response does not contain a trusted ZIP URL");
  }
  return { provider: "tmpfile.link", shareUrl: parsedUrl.toString() };
}

export async function uploadDiagnosticArchive(archive: DiagnosticArchive, fetchImpl: typeof fetch = fetch): Promise<DiagnosticShareResult> {
  const errors: unknown[] = [];
  try {
    return await uploadToGoFile(archive, fetchImpl);
  } catch (error: unknown) {
    errors.push(error);
  }
  try {
    return await uploadToTmpFile(archive, fetchImpl);
  } catch (error: unknown) {
    errors.push(error);
  }
  throw new AggregateError(errors, "诊断包临时分享服务均不可用");
}

export class DefaultDiagnosticArchiveService implements DiagnosticArchiveService {
  private readonly fetchImpl: typeof fetch;
  private readonly logPath?: string;

  constructor(options: DefaultDiagnosticArchiveServiceOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.logPath = options.logPath;
  }

  async create(diagnosticsText: string): Promise<DiagnosticArchive> {
    return createDiagnosticArchive({ diagnosticsText, logPath: this.logPath });
  }

  async upload(archive: DiagnosticArchive): Promise<DiagnosticShareResult> {
    return uploadDiagnosticArchive(archive, this.fetchImpl);
  }
}
