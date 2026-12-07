import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { isRoutinePollingRequest, registerSystemLogHooks, SystemLogBuffer } from "../../src/server/systemLogs";

describe("system request logs", () => {
  it("recognizes only the routine polling endpoints", () => {
    expect(isRoutinePollingRequest("/api/health")).toBe(true);
    expect(isRoutinePollingRequest("/api/health?source=docker")).toBe(true);
    // 手机遥控轮询已随遥控链路退役，不再属于例行轮询白名单。
    expect(isRoutinePollingRequest("/api/remote/events?after=12")).toBe(false);
    expect(isRoutinePollingRequest("/api/health/details")).toBe(false);
    expect(isRoutinePollingRequest("/api/player/status")).toBe(false);
  });

  it("keeps routine polling failures but omits successful polling responses", async () => {
    const app = Fastify({ logger: false });
    const logBuffer = new SystemLogBuffer();
    const errorLog = vi.spyOn(app.log, "error");
    registerSystemLogHooks(app, logBuffer);
    app.get("/api/health", (request, reply) => {
      if (request.url.includes("fail=1")) {
        reply.code(503);
        return { error: "主服务未就绪" };
      }
      return { ok: true };
    });
    await app.inject({ method: "GET", url: "/api/health" });
    const failedResponse = await app.inject({ method: "GET", url: "/api/health?fail=1" });

    expect(failedResponse.statusCode).toBe(503);
    expect(logBuffer.list()).toEqual([
      expect.objectContaining({
        level: "error",
        path: "/api/health?fail=1",
        statusCode: 503
      })
    ]);
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "主服务未就绪",
        path: "/api/health?fail=1",
        statusCode: 503
      }),
      "BaoTvBox request failed"
    );
    await app.close();
  });

  it("records the response error reason for a controlled server failure", async () => {
    const app = Fastify({ logger: false });
    const logBuffer = new SystemLogBuffer();
    const errorLog = vi.spyOn(app.log, "error");
    registerSystemLogHooks(app, logBuffer);
    app.get("/controlled-failure", (_request, reply) => {
      reply.code(502);
      return { error: "直播源连接超时", errorCode: "source_timeout", url: "https://media.example/live.m3u8" };
    });

    const response = await app.inject({ method: "GET", url: "/controlled-failure" });

    expect(response.statusCode).toBe(502);
    expect(logBuffer.list(1)[0]?.message).toContain(
      "GET /controlled-failure 502 直播源连接超时; errorCode=source_timeout; url=https://media.example/live.m3u8"
    );
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "直播源连接超时; errorCode=source_timeout; url=https://media.example/live.m3u8",
        method: "GET",
        path: "/controlled-failure",
        statusCode: 502
      }),
      "BaoTvBox request failed"
    );
    await app.close();
  });

  it("does not add a separate failure log for a successful response", async () => {
    const app = Fastify({ logger: false });
    const logBuffer = new SystemLogBuffer();
    const warnLog = vi.spyOn(app.log, "warn");
    const errorLog = vi.spyOn(app.log, "error");
    registerSystemLogHooks(app, logBuffer);
    app.get("/healthy", async () => ({ ok: true }));

    const response = await app.inject({ method: "GET", url: "/healthy" });

    expect(response.statusCode).toBe(200);
    expect(logBuffer.list(1)[0]?.message).toBe("GET /healthy 200");
    expect(warnLog).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
    await app.close();
  });
});
