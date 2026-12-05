import { Readable } from "node:stream";
import type { StreamRouteOptions } from "./routeContracts";
import { fetchPlaybackResource } from "./playbackFetch";
import { isHlsPlaylistResponse, normalizeHttpProxyUrl, rewriteHlsPlaylist } from "./playbackRuntime";
import { buildRemoteAccessBaseUrl } from "./remoteAccess";
import { readHeaderString, readString } from "./routeReaders";
import { buildStreamProxyUrl, readStreamProxyHeaders } from "./t4Adapter";

/**
 * 视频流反代：webOS 的 <video> 标签无法注入请求头，需要 Referer/Cookie 的防盗链源
 * 由这里补头后做纯 HTTP 字节流转发。不解码、不转码、不落盘，CPU 占用极低。
 * m3u8 清单内的分片/子清单地址会被改写为继续走本反代，保证整条 HLS 链路都带上请求头。
 */

const STREAM_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
/** 上游连接/首包超时；建立流之后不再限时，避免长片播放中途被掐断。 */
const STREAM_CONNECT_TIMEOUT_MS = 15_000;
const STREAM_MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;

export function registerStreamRoutes(options: StreamRouteOptions): void {
  const { app } = options;
  const fetchImpl = options.fetchImpl;

  app.get<{ Querystring: Record<string, unknown> }>("/stream", { logLevel: "warn" }, async (request, reply) => {
    const targetUrl = normalizeHttpProxyUrl(readString(request.query.u));
    if (!targetUrl) {
      reply.code(400);
      return { error: "stream url must be http or https" };
    }

    // h[referer]/h[cookie] 等由 T4 播放响应生成；兼容文档中的 r=<referer> 简写。
    const headers: Record<string, string> = { "user-agent": STREAM_USER_AGENT, ...readStreamProxyHeaders(request.query) };
    const referer = readString(request.query.r);
    if (referer && !headers.referer) {
      headers.referer = referer;
    }
    const range = readHeaderString(request.headers.range);
    if (range) {
      headers.range = range;
    }

    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(new Error("上游连接超时")), STREAM_CONNECT_TIMEOUT_MS);
    connectTimer.unref?.();
    // 客户端断开（换集/退出播放）时立即中止上游请求，避免 NAS 带宽空转。
    // 必须监听响应侧 close：GET 请求体接收完毕就会触发 request 的 close，挂在请求侧会误杀正常播放。
    const onClientClose = () => {
      if (!reply.raw.writableEnded) {
        controller.abort(new Error("客户端已断开"));
      }
    };
    reply.raw.once("close", onClientClose);

    let upstream: Response;
    try {
      upstream = await (fetchImpl
        ? fetchImpl(targetUrl, { headers, redirect: "follow", signal: controller.signal })
        : fetchPlaybackResource(targetUrl, { headers, redirect: "follow", signal: controller.signal }));
    } catch (error: unknown) {
      clearTimeout(connectTimer);
      reply.raw.off("close", onClientClose);
      if (controller.signal.aborted && !reply.raw.destroyed) {
        reply.code(504);
        return { error: "上游连接超时" };
      }
      request.log.warn({ err: error, targetUrl }, "stream upstream fetch failed");
      reply.code(502);
      return { error: "上游请求失败" };
    }
    clearTimeout(connectTimer);

    const baseUrl = buildRemoteAccessBaseUrl({ fallbackHost: options.remoteHost, fallbackPort: options.port, headers: request.headers });
    const upstreamBaseUrl = normalizeHttpProxyUrl(upstream.url) ?? targetUrl;
    const contentType = upstream.headers.get("content-type") ?? "";

    if (isHlsPlaylistResponse(upstreamBaseUrl, contentType)) {
      let text: string;
      try {
        text = await upstream.text();
      } catch {
        reply.raw.off("close", onClientClose);
        reply.code(502);
        return { error: "上游清单读取失败" };
      }
      reply.raw.off("close", onClientClose);
      if (text.length > STREAM_MAX_PLAYLIST_BYTES) {
        reply.code(502);
        return { error: "上游清单过大" };
      }
      reply.code(upstream.status);
      reply.type("application/vnd.apple.mpegurl");
      reply.header("cache-control", "no-store");
      // 分片与子清单继续走 /stream，同一组请求头随 URL 传递；否则防盗链分片会 403。
      return rewriteHlsPlaylist(text, upstreamBaseUrl, (nextUrl) => {
        const normalized = normalizeHttpProxyUrl(nextUrl);
        return normalized ? buildStreamProxyUrl(baseUrl, normalized, headers) : nextUrl;
      });
    }

    reply.raw.writeHead(upstream.status, {
      "Content-Type": contentType || "video/mp4",
      "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
      ...(upstream.headers.get("content-length") ? { "Content-Length": upstream.headers.get("content-length") as string } : {}),
      ...(upstream.headers.get("content-range") ? { "Content-Range": upstream.headers.get("content-range") as string } : {}),
      "Cache-Control": "no-store"
    });

    if (!upstream.body) {
      reply.raw.off("close", onClientClose);
      reply.raw.end();
      return reply;
    }

    const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    const cleanup = () => {
      clearTimeout(connectTimer);
      reply.raw.off("close", onClientClose);
      body.destroy();
    };
    body.once("end", cleanup);
    body.once("error", cleanup);
    body.once("close", cleanup);
    body.pipe(reply.raw);
    return reply;
  });
}
