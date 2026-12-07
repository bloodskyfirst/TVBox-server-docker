import type { FastifyInstance, FastifyRequest } from "fastify";
import { readString } from "./routeReaders";
import { tryDecryptSubscription } from "./subscriptionDecrypt";

/**
 * 订阅解密中转端点：`GET /subscription-decrypt?url=<加密/导航源地址>`。
 * 把目标地址交给上游解码服务，返回明文 TVBox 配置，供订阅探测识别为「单仓」。
 * 解密核心逻辑见 subscriptionDecrypt.ts（无路由依赖，供探测与适配器复用）。
 */

interface SubscriptionDecryptRouteOptions {
  app: FastifyInstance;
  fetchImpl?: typeof fetch;
}

export function registerSubscriptionDecryptRoutes(options: SubscriptionDecryptRouteOptions): void {
  const { app } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  app.get<{ Querystring: { url?: unknown } }>("/subscription-decrypt", { logLevel: "warn" }, async (request: FastifyRequest, reply) => {
    const query = (request.query ?? {}) as { url?: unknown };
    const targetUrl = readString(query.url);
    if (!targetUrl) {
      reply.code(400);
      return { error: "url 必须是有效的 http 或 https 地址" };
    }

    try {
      const plaintext = await tryDecryptSubscription(targetUrl, fetchImpl);
      if (!plaintext) {
        reply.code(502);
        return { error: "订阅解码失败" };
      }
      reply.header("content-type", "application/json; charset=utf-8");
      reply.header("cache-control", "no-store");
      return plaintext;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "订阅解码失败";
      request.log.warn({ err: error, targetUrl }, "subscription decrypt fetch failed");
      reply.code(502);
      return { error: message };
    }
  });
}
