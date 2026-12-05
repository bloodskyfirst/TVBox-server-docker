import { describe, expect, it, vi } from "vitest";
import { createIndirectPlayResolver, MissingSourcePlayUrlError, resolveSourcePlayWithFallback } from "../../src/server/indirectPlayResolver";

describe("indirect play resolver", () => {
  it("returns extensionless media URLs directly when the probe recognizes the stream", async () => {
    const fetchImpl = vi.fn();
    const runYtDlp = vi.fn();
    const resolver = createIndirectPlayResolver({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      probePlaybackType: vi.fn(async () => "hls" as const),
      runYtDlp
    });

    await expect(resolver({ url: "https://media.example/play?id=1" })).resolves.toEqual({
      parse: 0,
      url: "https://media.example/play?id=1"
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runYtDlp).not.toHaveBeenCalled();
  });

  it("extracts a static HLS address from a share page before invoking yt-dlp", async () => {
    const runYtDlp = vi.fn();
    const fetchImpl = vi.fn(
      async () =>
        new Response('<html><script>var main = "/20250918/1320_87b40f5a/index.m3u8?sign=test-sign";</script></html>', {
          headers: { "content-type": "text/html; charset=utf-8" },
          status: 200
        })
    ) as unknown as typeof fetch;
    const resolver = createIndirectPlayResolver({
      fetchImpl,
      probePlaybackType: vi.fn(async () => undefined),
      runYtDlp
    });

    await expect(resolver({ url: "https://v.example/share/episode-1" })).resolves.toEqual({
      headers: { Referer: "https://v.example/share/episode-1" },
      parse: 0,
      url: "https://v.example/20250918/1320_87b40f5a/index.m3u8?sign=test-sign"
    });
    expect(runYtDlp).not.toHaveBeenCalled();
  });

  it("uses yt-dlp for HTML pages without a statically embedded media URL", async () => {
    const runYtDlp = vi.fn(async () => ({
      http_headers: {
        Referer: "https://page.example/watch/1",
        "User-Agent": "BaoTvBox test"
      },
      url: "https://media.example/resolved/index.m3u8"
    }));
    const resolver = createIndirectPlayResolver({
      fetchImpl: vi.fn(async () => new Response("<html><body>动态播放器</body></html>", { status: 200 })) as unknown as typeof fetch,
      probePlaybackType: vi.fn(async () => undefined),
      runYtDlp
    });

    await expect(resolver({ url: "https://page.example/watch/1" })).resolves.toEqual({
      headers: {
        Referer: "https://page.example/watch/1",
        "User-Agent": "BaoTvBox test"
      },
      parse: 0,
      url: "https://media.example/resolved/index.m3u8"
    });
    expect(runYtDlp).toHaveBeenCalledWith("https://page.example/watch/1");
  });

  it("falls back from a missing source play response to the original address", async () => {
    const adapter = {
      resolvePlay: vi.fn(async () => {
        throw new MissingSourcePlayUrlError("TVBox 源解析器未返回播放地址。");
      })
    };
    const indirectResolver = vi.fn(async () => ({ parse: 0, url: "https://media.example/index.m3u8" }));

    await expect(
      resolveSourcePlayWithFallback(
        adapter,
        {
          playFrom: "liangzi",
          playUrl: "https://v.example/share/episode-1",
          sourceId: "量子资源"
        },
        indirectResolver
      )
    ).resolves.toEqual({ parse: 0, url: "https://media.example/index.m3u8" });
    expect(indirectResolver).toHaveBeenCalledWith({ url: "https://v.example/share/episode-1" });
  });

  it("reports an unresolved relative episode address without invoking the web resolver", async () => {
    const adapter = {
      resolvePlay: vi.fn(async () => {
        throw new MissingSourcePlayUrlError("Android Spider 源解析器未返回播放地址。");
      })
    };
    const indirectResolver = vi.fn();

    await expect(
      resolveSourcePlayWithFallback(
        adapter,
        {
          playFrom: "饭太硬",
          playUrl: "/mp3/example.html",
          sourceId: "易听音乐"
        },
        indirectResolver
      )
    ).rejects.toThrow("Android Spider 源解析器未返回播放地址，原始剧集地址又是相对路径，无法确定上游站点。");
    expect(indirectResolver).not.toHaveBeenCalled();
  });

  it("resolves parse-required source responses through the indirect resolver", async () => {
    const adapter = {
      resolvePlay: vi.fn(async () => ({
        headers: { Referer: "https://site.example/" },
        parse: 1,
        url: "https://page.example/watch/1"
      }))
    };
    const indirectResolver = vi.fn(async () => ({ parse: 0, url: "https://media.example/index.m3u8" }));

    await resolveSourcePlayWithFallback(
      adapter,
      {
        playUrl: "https://page.example/watch/1",
        sourceId: "demo"
      },
      indirectResolver
    );

    expect(indirectResolver).toHaveBeenCalledWith({
      headers: { Referer: "https://site.example/" },
      url: "https://page.example/watch/1"
    });
  });
});
