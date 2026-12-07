/**
 * 订阅解密核心逻辑（纯函数，无路由/适配器依赖）。
 *
 * 背景：不少第三方订阅源（加密/导航类接口，例如摸鱼系 www.y456y.com）返回的是
 * 密文或导航页，而不是可直接解析的 TVBox 明文 JSON。这类源的解密密钥与算法都
 * 在上游服务端，本模块只负责把目标地址交给上游解码服务、拿到明文，不在本地实现
 * 任何加解密算法。因此上游接口的参数或响应格式变化时，只需调整这里的请求构造。
 *
 * 当前默认对接摸鱼系解码服务（/helper/api.php 的 fetch_content），未来可扩展
 * 支持其它采用同构「服务端解码」模式的源（按 URL 前缀路由到不同解码器）。
 */

/** 摸鱼系解码服务端点；后续若接入其它解码源，可按 URL 前缀路由到不同解码器。 */
const DECRYPT_SERVICE_API = "http://www.y456y.com/helper/api.php";
const DECRYPT_SERVICE_ORIGIN = "http://www.y456y.com";
const DECRYPT_SERVICE_REFERER = "http://www.y456y.com/helper/";
const DECRYPT_FETCH_TIMEOUT_MS = 30_000;
/** 解码服务返回的 formattedContent 是解密后的完整 TVBox 明文配置。 */
const MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024;
const DECRYPT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

interface DecryptServiceResponse {
  status?: string;
  message?: string;
  formattedContent?: string;
}

function normalizeDecryptTarget(input: unknown): string {
  if (typeof input !== "string") {
    return "";
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return url.toString();
  } catch {
    return "";
  }
}

async function fetchDecryptedPlaintext(fetchImpl: typeof fetch, url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("订阅解码超时")), DECRYPT_FETCH_TIMEOUT_MS);
  timer.unref?.();

  let response: Response;
  try {
    response = await fetchImpl(DECRYPT_SERVICE_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": DECRYPT_USER_AGENT,
        Origin: DECRYPT_SERVICE_ORIGIN,
        Referer: DECRYPT_SERVICE_REFERER
      },
      body: JSON.stringify({
        action: "fetch_content",
        params: { url },
        ts: Math.floor(Date.now() / 1000)
      }),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`订阅解码服务返回 HTTP ${response.status}`);
  }

  const payload = (await response.json()) as DecryptServiceResponse;
  if (payload.status !== "success" || typeof payload.formattedContent !== "string") {
    throw new Error(payload.message || "订阅解码服务未返回明文配置");
  }

  const plaintext = payload.formattedContent;
  if (Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES) {
    throw new Error("订阅解码结果过大");
  }
  return plaintext;
}

/**
 * 尝试把目标地址交给上游解码服务解密。成功返回明文配置文本，失败返回 null（不抛错，
 * 让调用方自行决定后续处理）。供订阅探测、路由、以及源适配器统一复用。
 */
export async function tryDecryptSubscription(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const normalized = normalizeDecryptTarget(url);
  if (!normalized) {
    return null;
  }
  try {
    return await fetchDecryptedPlaintext(fetchImpl, normalized);
  } catch {
    return null;
  }
}
