import JSON5 from "json5";

const MAX_TVBOX_CONFIG_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TVBOX_CONFIG_DECODED_BYTES = 4 * 1024 * 1024;
const IMAGE_BASE64_MARKER_PATTERN = /[A-Za-z0-9]{8}\*\*/;
const WECHAT_ARTICLE_URL_PATTERN = /https:\/\/mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]+(?:\?[^\s"'<>]*)?/i;

export interface TvBoxConfigNotice {
  actionUrl?: string;
  kind: "wechat";
  message: string;
  qrContent?: string;
}

export class TvBoxConfigNoticeError extends Error {
  readonly notice: TvBoxConfigNotice;

  constructor(notice: TvBoxConfigNotice) {
    super(notice.message);
    this.name = "TvBoxConfigNoticeError";
    this.notice = notice;
  }
}

export interface TvBoxConfigDocument {
  lives?: unknown[];
  sites?: unknown[];
  spider?: unknown;
  [key: string]: unknown;
}

function requireConfigObject(input: unknown): TvBoxConfigDocument {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("TVBox 配置根节点必须是对象");
  }
  return input as TvBoxConfigDocument;
}

function repairRawStringControlCharacters(input: string): string {
  let output = "";
  let state: "block-comment" | "code" | "line-comment" | "string" = "code";
  let stringQuote: '"' | "'" | undefined;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const nextCharacter = input[index + 1];

    if (state === "line-comment") {
      output += character;
      if (character === "\n" || character === "\r") {
        state = "code";
      }
      continue;
    }

    if (state === "block-comment") {
      output += character;
      if (character === "*" && nextCharacter === "/") {
        output += nextCharacter;
        index += 1;
        state = "code";
      }
      continue;
    }

    if (state === "code") {
      if (character === "/" && nextCharacter === "/") {
        output += `${character}${nextCharacter}`;
        index += 1;
        state = "line-comment";
        continue;
      }
      if (character === "/" && nextCharacter === "*") {
        output += `${character}${nextCharacter}`;
        index += 1;
        state = "block-comment";
        continue;
      }
      if (character === '"' || character === "'") {
        state = "string";
        stringQuote = character;
      }
      output += character;
      continue;
    }

    if (character === "\\") {
      // JSON 转义保持原样；同时跳过下一个字符，避免把转义引号误判为字符串结束。
      output += character;
      if (nextCharacter !== undefined) {
        output += nextCharacter;
        index += 1;
      }
      continue;
    }
    if (character === stringQuote) {
      output += character;
      state = "code";
      stringQuote = undefined;
      continue;
    }
    if (character === "\r") {
      // 上游常把长数组或 URL 强制折行；字符串内直接拼接才能恢复“优酷”等原始值。
      if (nextCharacter === "\n") {
        index += 1;
      }
      continue;
    }
    if (character === "\n" || character === "\u2028" || character === "\u2029") {
      continue;
    }
    if (character.charCodeAt(0) < 0x20) {
      const escape =
        character === "\b" ? "\\b" : character === "\f" ? "\\f" : character === "\t" ? "\\t" : `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
      output += escape;
      continue;
    }
    output += character;
  }

  return output;
}

function parseJsonObject(input: string): TvBoxConfigDocument {
  try {
    return requireConfigObject(JSON.parse(input) as unknown);
  } catch (error) {
    if (error instanceof Error && error.message === "TVBox 配置根节点必须是对象") {
      throw error;
    }
  }

  // JSON5 只解析数据，不执行 JavaScript；先修复部分影视仓把字符串强制折行形成的非标准内容。
  return requireConfigObject(JSON5.parse(repairRawStringControlCharacters(input)) as unknown);
}

function decodeHtmlText(input: string): string {
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function readTvBoxConfigNotice(input: string): TvBoxConfigNotice | undefined {
  if (!/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(input)) {
    return undefined;
  }
  const text = decodeHtmlText(input);
  const articleUrl = WECHAT_ARTICLE_URL_PATTERN.exec(input.replace(/&amp;/gi, "&"))?.[0];
  if (!articleUrl && !/公众号|微信公众/i.test(text)) {
    return undefined;
  }
  const accountName = /(?:公众号(?:微信)?搜索|微信公众号搜索|关注公众号)[〖「『“"']?([^〗」』”"'，。；;\s]{2,32})/i.exec(text)?.[1];
  const message = accountName ? `上游提示关注公众号“${accountName}”获取最新地址` : "上游提示关注公众号获取最新地址";
  return {
    ...(articleUrl ? { actionUrl: articleUrl, qrContent: articleUrl } : {}),
    kind: "wechat",
    message
  };
}

function decodeImageBase64Payload(input: string, markerIndex: number, markerLength: number): string {
  const encoded = input
    .slice(markerIndex + markerLength)
    .trim()
    .replace(/\s+/g, "");
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
    throw new Error("TVBox 图片配置中的 Base64 数据无效");
  }

  const padded = encoded.padEnd(encoded.length + ((4 - (encoded.length % 4)) % 4), "=");
  const decoded = Buffer.from(padded, "base64");
  if (decoded.byteLength === 0 || decoded.byteLength > MAX_TVBOX_CONFIG_DECODED_BYTES) {
    throw new Error("TVBox 图片配置中的 Base64 数据无效");
  }
  return decoded
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trim();
}

export async function readTvBoxConfigResponseText(response: Response): Promise<string> {
  const contentLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_TVBOX_CONFIG_RESPONSE_BYTES) {
    throw new Error("TVBox 配置响应过大");
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_TVBOX_CONFIG_RESPONSE_BYTES) {
      throw new Error("TVBox 配置响应过大");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const buffer = Buffer.from(chunk.value);
      byteLength += buffer.byteLength;
      if (byteLength > MAX_TVBOX_CONFIG_RESPONSE_BYTES) {
        await reader.cancel("TVBox 配置响应过大");
        throw new Error("TVBox 配置响应过大");
      }
      chunks.push(buffer);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 读取普通 TVBox JSON/JSON5，以及影视仓常见的“图片字节 + 八位标记 + ** + Base64(JSON)”封装。
 * 这里只解开配置传输层，不执行配置中的 JAR、JavaScript 或其它远端代码。
 */
export function parseTvBoxConfigText(input: string): TvBoxConfigDocument {
  if (Buffer.byteLength(input) > MAX_TVBOX_CONFIG_RESPONSE_BYTES) {
    throw new Error("TVBox 配置响应过大");
  }

  const normalized = input.replace(/^\uFEFF/, "").trim();
  try {
    return parseJsonObject(normalized);
  } catch (error) {
    if (error instanceof Error && error.message === "TVBox 配置根节点必须是对象") {
      throw error;
    }
  }

  const notice = readTvBoxConfigNotice(normalized);
  if (notice) {
    throw new TvBoxConfigNoticeError(notice);
  }

  const marker = IMAGE_BASE64_MARKER_PATTERN.exec(input);
  if (!marker || marker.index < 0) {
    throw new Error("TVBox 配置不是有效 JSON，也未识别出图片/Base64 封装");
  }

  const decoded = decodeImageBase64Payload(input, marker.index, marker[0].length);
  try {
    return parseJsonObject(decoded);
  } catch (error) {
    if (error instanceof Error && error.message === "TVBox 配置根节点必须是对象") {
      throw error;
    }
    throw new Error("TVBox 图片配置解码后不是有效 JSON");
  }
}

/** 在读取网络响应时就执行 8 MiB 上限，避免先由 response.text() 无界缓冲。 */
export async function readTvBoxConfigResponse(response: Response): Promise<TvBoxConfigDocument> {
  return parseTvBoxConfigText(await readTvBoxConfigResponseText(response));
}
