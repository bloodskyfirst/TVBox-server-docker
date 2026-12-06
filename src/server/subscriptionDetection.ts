import type { SubscriptionKind } from "../shared/settings";
import { parseLiveChannels } from "./omnibox/tvbox2Live";
import { parseTvBoxConfigText, readTvBoxConfigResponseText, TvBoxConfigNoticeError } from "./omnibox/tvboxConfig";
import { parseTvBoxWarehouseText } from "./omnibox/tvboxWarehouse";
import { tryDecryptSubscription } from "./subscriptionDecrypt";

interface DetectRemoteSubscriptionKindOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

function isTvBoxConfigDocument(input: Record<string, unknown>): boolean {
  return "sites" in input || "lives" in input || "spider" in input || "parses" in input || "flags" in input;
}

/**
 * 先识别多仓，再识别标准 TVBox 配置，最后尝试 TXT/M3U 直播。
 * 解析过程只读取声明，不执行 JAR 或 JavaScript。
 */
export function detectSubscriptionKindFromText(input: string): SubscriptionKind {
  try {
    parseTvBoxWarehouseText(input);
    return "warehouse";
  } catch (error: unknown) {
    if (error instanceof TvBoxConfigNoticeError) {
      throw error;
    }
  }

  try {
    const config = parseTvBoxConfigText(input);
    if (isTvBoxConfigDocument(config)) {
      return "single";
    }
  } catch (error: unknown) {
    if (error instanceof TvBoxConfigNoticeError) {
      throw error;
    }
  }

  if (parseLiveChannels(input).length > 0) {
    return "live";
  }
  throw new Error("无法识别订阅类型，请确认地址返回单仓、多仓或直播配置");
}

/** 保存前只拉取一次入口内容，避免按三种类型逐个试探造成重复超时。 */
export async function detectRemoteSubscriptionKind(url: string, options: DetectRemoteSubscriptionKindOptions = {}): Promise<SubscriptionKind> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(url, {
    headers: { accept: "application/json,text/plain,application/x-mpegURL,*/*" },
    ...(options.signal ? { signal: options.signal } : {})
  });
  if (!response.ok) {
    throw new Error(`订阅请求失败，HTTP ${response.status}`);
  }

  try {
    return detectSubscriptionKindFromText(await readTvBoxConfigResponseText(response));
  } catch (error: unknown) {
    // 明文解析失败（加密/导航类接口）时，自动交给上游解码服务尝试解密。
    // 成功拿到明文后再解析一次；解密也失败才把原始错误抛出。
    if (error instanceof TvBoxConfigNoticeError) {
      throw error;
    }
    const plaintext = await tryDecryptSubscription(url, fetchImpl);
    if (plaintext) {
      return detectSubscriptionKindFromText(plaintext);
    }
    throw error;
  }
}
