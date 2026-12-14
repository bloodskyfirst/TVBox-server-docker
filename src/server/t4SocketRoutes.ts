import type { FastifyInstance } from "fastify";

/**
 * T4 的 WebSocket 加速链路。
 *
 * 设计约束（与 LG-TVbox 双链路方案对齐）：
 *  - 一条全局 WS 连接上可并发多条订阅，每条订阅带 requestId + token；
 *  - 每条订阅只做一件事：把 action/args 还原成一次标准 GET /t4/:siteKey，
 *    通过 app.inject 复用现有 T4 handler（首页/分类/搜索/详情/播放、缓存、
 *    android 串行闸门、超时口径全部原样生效），服务端不重复实现任何查询逻辑；
 *  - 每条订阅返回即推一包（done:true），客户端“首包清 loading + 递增追加”；
 *  - token 由客户端透传、服务端原样回传，客户端本地比对后丢弃过期包；
 *  - 单条订阅失败不影响其它订阅，也不关闭连接。
 *
 * 协议（JSON 文本帧）：
 *   客户端 -> 服务端 { requestId:number, token:number, action:string, siteKey:string, args?:object }
 *   服务端 -> 客户端 { requestId:number, token:number, done:true, payload?:unknown, error?:string }
 *   心跳：客户端 { type:"ping" } -> 服务端 { type:"pong" }
 */

const WS_OPEN = 1;
const MAX_MESSAGE_BYTES = 64 * 1024;
const SUPPORTED_ACTIONS = new Set(["home", "category", "search", "detail", "play"]);

interface SocketSubscribeMessage {
  requestId?: unknown;
  token?: unknown;
  action?: unknown;
  siteKey?: unknown;
  args?: unknown;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function readInt(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(readString(value), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 把订阅 action 还原成 T4 HTTP query；与 source.js 各方法拼出的参数保持一致。 */
function actionToQuery(action: string, args: Record<string, unknown>): Record<string, string> {
  const query: Record<string, string> = {};
  const put = (key: string, value: unknown): void => {
    if (value === undefined || value === null || value === "") return;
    query[key] = typeof value === "string" ? value : String(value);
  };
  switch (action) {
    case "home":
      query.filter = "true";
      break;
    case "category":
      query.ac = "detail";
      put("t", args.t);
      put("pg", args.pg ?? 1);
      break;
    case "search":
      put("wd", args.wd);
      put("pg", args.pg ?? 1);
      put("quick", args.quick ?? 0);
      break;
    case "detail":
      query.ac = "detail";
      put("ids", args.ids);
      break;
    case "play":
      put("flag", args.flag);
      put("play", args.play);
      break;
  }
  // T4 接口要求把站点 ext 原样作为 extend 参数传回（drpy-node 等需要）。
  put("extend", args.extend);
  return query;
}

export function registerT4SocketRoutes(app: FastifyInstance): void {
  app.get("/socket", { websocket: true }, (socket) => {
    socket.on("message", (raw: unknown) => {
      const text = typeof raw === "string" ? raw : (raw as { toString(): string }).toString();
      if (Buffer.byteLength(text, "utf8") > MAX_MESSAGE_BYTES) return;

      let message: SocketSubscribeMessage;
      try {
        message = JSON.parse(text) as SocketSubscribeMessage;
      } catch {
        return;
      }

      // 应用层心跳：webOS 的 WebSocket 无法发协议层 ping，用文本帧代替。
      if ((message as { type?: unknown }).type === "ping") {
        if (socket.readyState === WS_OPEN) socket.send(JSON.stringify({ type: "pong" }));
        return;
      }

      const action = readString(message.action);
      const siteKey = readString(message.siteKey);
      if (!SUPPORTED_ACTIONS.has(action) || !siteKey) return;

      const requestId = readInt(message.requestId, 0);
      const token = readInt(message.token, 0);
      const rawArgs = message.args && typeof message.args === "object" && !Array.isArray(message.args)
        ? (message.args as Record<string, unknown>)
        : {};
      const query = actionToQuery(action, rawArgs);
      const search = new URLSearchParams(query).toString();
      const injectUrl = `/t4/${encodeURIComponent(siteKey)}${search ? `?${search}` : ""}`;

      void app
        .inject({ method: "GET", url: injectUrl })
        .then((response) => {
          if (socket.readyState !== WS_OPEN) return;
          let payload: unknown;
          try {
            payload = JSON.parse(response.body);
          } catch {
            payload = { code: -1, msg: "订阅返回了无效数据", list: [] };
          }
          socket.send(JSON.stringify({ requestId, token, done: true, payload }));
        })
        .catch((error: unknown) => {
          if (socket.readyState !== WS_OPEN) return;
          const msg = error instanceof Error && error.message ? error.message : "订阅处理失败";
          socket.send(JSON.stringify({ requestId, token, done: true, error: msg, payload: { code: -1, msg, list: [] } }));
        });
    });
  });
}
