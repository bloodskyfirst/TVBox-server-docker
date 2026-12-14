import { describe, expect, it, vi } from "vitest";
import { AndroidSpiderServiceExecutor, type AndroidSpiderExecuteInput } from "../../src/server/androidSpiderExecutor";

const executeInput: AndroidSpiderExecuteInput = {
  args: [true],
  operation: "home",
  source: {
    api: "csp_DemoGuard",
    ext: "",
    jar: "https://cdn.example/spider.jpg;md5;0123456789abcdef",
    sourceKey: "source-digest"
  }
};

describe("Android Spider service executor", () => {
  it("reports bridge readiness without throwing while the optional container starts", async () => {
    const readyFetch = vi.fn(async () => new Response('{"status":"ok"}', { status: 200 })) as unknown as typeof fetch;
    const unavailableFetch = vi.fn(async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as unknown as typeof fetch;

    await expect(new AndroidSpiderServiceExecutor({ fetchImpl: readyFetch, serviceUrl: "http://android-spider.local:9979" }).isReady()).resolves.toBe(true);
    await expect(new AndroidSpiderServiceExecutor({ fetchImpl: unavailableFetch, serviceUrl: "http://android-spider.local:9979" }).isReady()).resolves.toBe(
      false
    );
    await expect(new AndroidSpiderServiceExecutor({ fetchImpl: readyFetch, serviceUrl: "http://android-spider.local:9979" }).getRuntimeState()).resolves.toBe(
      "ready"
    );
    await expect(
      new AndroidSpiderServiceExecutor({ fetchImpl: unavailableFetch, serviceUrl: "http://android-spider.local:9979" }).getRuntimeState()
    ).resolves.toBe("downloading");
    await expect(
      new AndroidSpiderServiceExecutor({
        fetchImpl: vi.fn(
          async () =>
            new Response("starting", {
              headers: {
                "x-baotvbox-android-gateway": "unavailable",
                "x-baotvbox-android-state": "starting"
              },
              status: 503
            })
        ) as unknown as typeof fetch,
        serviceUrl: "http://android-spider.local:9979"
      }).getRuntimeState()
    ).resolves.toBe("starting");
    expect(readyFetch).toHaveBeenCalledWith(
      "http://android-spider.local:9979/health",
      expect.objectContaining({ method: "GET", signal: expect.any(AbortSignal) })
    );
  });

  it("reports an unhealthy bridge after a previously ready APK process disappears", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Android Spider 未就绪：connect ECONNREFUSED" }), {
          headers: { "x-baotvbox-android-gateway": "unavailable" },
          status: 503
        })
      );
    const executor = new AndroidSpiderServiceExecutor({ fetchImpl, serviceUrl: "http://android-gateway.local:5761" });

    await expect(executor.getRuntimeState()).resolves.toBe("ready");
    await expect(executor.getRuntimeState()).resolves.toBe("unhealthy");
  });

  it("reports an unhealthy bridge when the APK health endpoint rejects its controlled egress", async () => {
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl: vi.fn(async () => new Response('{"status":"unavailable","reason":"出口不可达"}', { status: 503 })) as unknown as typeof fetch,
      serviceUrl: "http://android-gateway.local:5761"
    });

    await expect(executor.getRuntimeState()).resolves.toBe("unhealthy");
  });

  it("calls the authenticated bridge and returns the CatVod result", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: "Bearer bridge-token" });
      expect(JSON.parse(String(init?.body))).toEqual(executeInput);
      return new Response(JSON.stringify({ result: { class: [] } }), {
        headers: { "content-type": "application/json" },
        status: 200
      });
    }) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979/",
      token: "bridge-token"
    });

    await expect(executor.execute(executeInput)).resolves.toEqual({ class: [] });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://android-spider.local:9979/v1/spider/execute",
      expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) })
    );
  });

  it("retries connection failures while ReDroid is still starting", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("connect ECONNREFUSED"))
      .mockRejectedValueOnce(new TypeError("connect ECONNREFUSED"))
      .mockResolvedValue(new Response(JSON.stringify({ result: { class: [] } }), { status: 200 }));
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      startupRetryDelaysMs: [0, 0]
    });

    await expect(executor.execute(executeInput)).resolves.toEqual({ class: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry an action after the request may already have reached the third-party JAR", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("socket hang up"));
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      startupRetryDelaysMs: [0, 0]
    });

    await expect(executor.execute({ ...executeInput, args: ["login-cloud"], operation: "action" })).rejects.toThrow("Android Spider 登录动作中断");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retrieves the recorded Android crash reason without replaying the login action", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }))
      .mockRejectedValueOnce(new TypeError("socket hang up"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              failure: "NullPointerException: Context.getTheme() on null（线程 main）"
            }
          }),
          { status: 200 }
        )
      );
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      startupRetryDelaysMs: []
    });

    await expect(executor.getRuntimeState()).resolves.toBe("ready");
    await expect(executor.execute({ ...executeInput, args: ["login-cloud"], operation: "action" })).rejects.toThrow(
      "NullPointerException: Context.getTheme() on null"
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(2, "http://android-spider.local:9979/v1/spider/execute", expect.objectContaining({ method: "POST" }));
    expect(fetchImpl).toHaveBeenNthCalledWith(3, "http://android-spider.local:9979/v1/spider/failure", expect.objectContaining({ method: "POST" }));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("diagnoses a gateway 503 after an action crashes without replaying the action", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Android Spider 未就绪：socket hang up" }), {
          headers: { "x-baotvbox-android-gateway": "unavailable" },
          status: 503
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: { failure: "NullPointerException: Context.getTheme() on null（线程 main）" }
          }),
          { status: 200 }
        )
      );
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      startupRetryDelaysMs: []
    });

    await expect(executor.getRuntimeState()).resolves.toBe("ready");
    await expect(executor.execute({ ...executeInput, args: ["login-cloud"], operation: "action" })).rejects.toThrow(
      "NullPointerException: Context.getTheme() on null"
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith("/v1/spider/execute"))).toHaveLength(1);
  });

  it("forwards a bounded interaction command to the Android login session", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        command: { type: "refresh" },
        sessionId: "login-session",
        source: executeInput.source
      });
      return new Response(
        JSON.stringify({
          result: {
            baotvboxAction: {
              imageDataUrl: "data:image/png;base64,cG5n",
              message: "请扫码登录",
              sessionId: "login-session",
              status: "interaction",
              viewportHeight: 180,
              viewportWidth: 320
            }
          }
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({ fetchImpl, serviceUrl: "http://android-spider.local:9979" });

    await expect(executor.interact({ command: { type: "refresh" }, sessionId: "login-session", source: executeInput.source })).resolves.toMatchObject({
      baotvboxAction: { sessionId: "login-session", status: "interaction" }
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://android-spider.local:9979/v1/spider/interaction",
      expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) })
    );
  });

  it("retries the fixed gateway response while ReDroid is still starting", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Android Spider 未就绪" }), {
          headers: { "x-baotvbox-android-gateway": "unavailable" },
          status: 503
        })
      )
      .mockResolvedValue(new Response(JSON.stringify({ result: { class: [] } }), { status: 200 }));
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-gateway.local:5761",
      startupRetryDelaysMs: [0]
    });

    await expect(executor.execute(executeInput)).resolves.toEqual({ class: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("surfaces bridge errors without leaking response bodies", async () => {
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ error: "JAR MD5 校验失败" }), { status: 422 })) as unknown as typeof fetch,
      serviceUrl: "http://android-spider.local:9979"
    });

    await expect(executor.execute(executeInput)).rejects.toThrow("Android Spider 执行失败：JAR MD5 校验失败");
  });

  it("rejects invalid and oversized JSON responses", async () => {
    const invalidExecutor = new AndroidSpiderServiceExecutor({
      fetchImpl: vi.fn(async () => new Response("not-json", { status: 200 })) as unknown as typeof fetch,
      serviceUrl: "http://android-spider.local:9979"
    });
    const oversizedExecutor = new AndroidSpiderServiceExecutor({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ result: "x".repeat(6 * 1024 * 1024 + 1) }), { status: 200 })) as unknown as typeof fetch,
      serviceUrl: "http://android-spider.local:9979"
    });

    await expect(invalidExecutor.execute(executeInput)).rejects.toThrow("Android Spider 服务返回了无效响应");
    await expect(oversizedExecutor.execute(executeInput)).rejects.toThrow("Android Spider 服务响应过大");
  });

  it("cancels a hanging bridge request when the caller aborts", async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({ fetchImpl, serviceUrl: "http://android-spider.local:9979" });
    const controller = new AbortController();
    const execution = executor.execute(executeInput, controller.signal);

    controller.abort(new Error("调用已取消"));

    await expect(execution).rejects.toThrow("调用已取消");
  });

  it("forwards proxy requests without buffering media bytes", async () => {
    const upstream = new Response("segment-bytes", {
      headers: { "content-type": "video/mp2t", "x-spider-header": "kept" },
      status: 206
    });
    const fetchImpl = vi.fn(async () => upstream) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      token: "bridge-token"
    });

    await expect(
      executor.proxy({
        params: { do: "segment", id: "1" },
        source: executeInput.source
      })
    ).resolves.toBe(upstream);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://android-spider.local:9979/v1/spider/proxy",
      expect.objectContaining({
        body: JSON.stringify({ params: { do: "segment", id: "1" }, source: executeInput.source }),
        method: "POST",
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("serializes bridge executions so concurrent searches never exceed the single JAR worker", async () => {
    let inFlight = 0;
    let peak = 0;
    const fetchImpl = vi.fn(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return new Response('{"result":{"list":[]}}', { status: 200 });
    }) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979"
    });

    // 模拟前端 10 路并发搜索全部命中 Android 源。
    await Promise.all(
      Array.from({ length: 10 }, () => executor.execute({ ...executeInput, operation: "search" }))
    );
    expect(fetchImpl).toHaveBeenCalledTimes(10);
    expect(peak).toBe(1);
  });

  it("keeps the serialization chain alive after a failed bridge execution", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("connect ECONNREFUSED");
      return new Response('{"result":{"list":[]}}', { status: 200 });
    }) as unknown as typeof fetch;
    const executor = new AndroidSpiderServiceExecutor({
      fetchImpl,
      serviceUrl: "http://android-spider.local:9979",
      startupRetryDelaysMs: []
    });

    await expect(executor.execute({ ...executeInput, operation: "search" })).rejects.toThrow();
    await expect(executor.execute({ ...executeInput, operation: "search" })).resolves.toEqual({ list: [] });
    expect(calls).toBe(2);
  });
});
