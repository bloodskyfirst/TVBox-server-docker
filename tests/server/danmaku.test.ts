import { describe, expect, it, vi } from "vitest";
import { fetchDanmakuComments, parseDanmakuResponse } from "../../src/server/danmaku";

describe("TVBox 弹幕兼容", () => {
  it("解析 Bilibili XML 弹幕的时间、位置和颜色", () => {
    expect(parseDanmakuResponse('<i><d p="1.5,1,25,16711680,0,0,0,comment-1">滚动弹幕</d><d p="3,5,25,16777215,0,0,0,comment-2">顶部弹幕</d></i>')).toEqual([
      { color: "#ff0000", id: "comment-1", mode: "scroll", text: "滚动弹幕", timeSeconds: 1.5 },
      { color: "#ffffff", id: "comment-2", mode: "top", text: "顶部弹幕", timeSeconds: 3 }
    ]);
  });

  it("解析常见 JSON 弹幕并把毫秒进度换算成秒", () => {
    expect(parseDanmakuResponse(JSON.stringify({ comments: [{ id: "a", progress: 125000, content: "JSON 弹幕", mode: 4 }] }))).toEqual([
      { id: "a", mode: "bottom", text: "JSON 弹幕", timeSeconds: 125 }
    ]);
  });

  it("通过后端请求远端弹幕，避免浏览器跨域限制", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"list":[{"time":1,"text":"远端弹幕"}]}', { status: 200 })) as unknown as typeof fetch;
    await expect(fetchDanmakuComments("https://danmaku.example/video.json", fetchImpl)).resolves.toEqual([
      { id: "json:0:1", mode: "scroll", text: "远端弹幕", timeSeconds: 1 }
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://danmaku.example/video.json"),
      expect.objectContaining({ headers: expect.objectContaining({ accept: expect.stringContaining("application/json") }) })
    );
  });
});
