import { describe, expect, it } from "vitest";
import { parseTvBoxConfigText, readTvBoxConfigResponse, TvBoxConfigNoticeError } from "../../src/server/omnibox/tvboxConfig";
import { parseTvBoxWarehouseText } from "../../src/server/omnibox/tvboxWarehouse";

describe("TVBox config decoder", () => {
  it("parses an ordinary TVBox JSON object", () => {
    expect(parseTvBoxConfigText('\uFEFF {"sites":[{"key":"cms"}],"lives":[]}')).toEqual({
      lives: [],
      sites: [{ key: "cms" }]
    });
  });

  it("accepts TVBox JSON5 syntax without damaging URL text", () => {
    const config = `{
      // 部分影视仓直接把说明写进配置，仍应只按数据解析。
      sites: [
        {
          key: 'json5',
          name: 'JSON5 线路',
          api: 'https://cms.example/api.php?next=https://video.example/a//b',
        },
      ],
      lives: [], // 尾随注释
    }`;

    expect(parseTvBoxConfigText(config)).toEqual({
      lives: [],
      sites: [
        {
          api: "https://cms.example/api.php?next=https://video.example/a//b",
          key: "json5",
          name: "JSON5 线路"
        }
      ]
    });
  });

  it("repairs raw line breaks inside TVBox string values before parsing JSON5", () => {
    const config = `{
      "sites": [{
        "key": "wrapped",
        "name": "优
酷",
        "ext": {
          "flag": ["芒\r
果", "https://video.example/play?token=ab
cd"]
        }
      }]
    }`;

    expect(parseTvBoxConfigText(config)).toEqual({
      sites: [
        {
          ext: {
            flag: ["芒果", "https://video.example/play?token=abcd"]
          },
          key: "wrapped",
          name: "优酷"
        }
      ]
    });
  });

  it("does not execute JavaScript expressions while accepting JSON5", () => {
    expect(() => parseTvBoxConfigText('{"sites": (() => [{"key":"unsafe"}])()}')).toThrow("TVBox 配置不是有效 JSON，也未识别出图片/Base64 封装");
  });

  it("decodes an image-camouflaged Base64 TVBox config", () => {
    const config = {
      lives: [{ name: "直播", type: 0, url: "https://live.example/channels.m3u" }],
      sites: [{ api: "csp_DemoGuard", key: "demo", name: "演示影视源", type: 3 }],
      spider: "https://cdn.example/spider.jpg;md5;0123456789abcdef"
    };
    const encoded = Buffer.from(JSON.stringify(config), "utf8").toString("base64");
    const disguised = `\uFFFD\u0000JFIF\u0000binary-prefix\nvHrUpKxI**${encoded}\n`;

    expect(parseTvBoxConfigText(disguised)).toEqual(config);
  });

  it("rejects malformed wrappers without exposing binary response content", () => {
    expect(() => parseTvBoxConfigText("JFIF-binary\nvHrUpKxI**not-valid-base64%%%")).toThrow("TVBox 图片配置中的 Base64 数据无效");
    expect(() => parseTvBoxConfigText("<html>blocked</html>")).toThrow("TVBox 配置不是有效 JSON，也未识别出图片/Base64 封装");
  });

  it("returns a typed notice for a warehouse landing page without executing its HTML or scripts", () => {
    const html = `<!doctype html>
      <html>
        <body>
          <script>window.location = "https://evil.example/execute"</script>
          <p>微信公众号搜索〖太太太硬了〗获取最新地址</p>
          <a href="https://mp.weixin.qq.com/s/demo_article?from=warehouse&amp;scene=1">查看说明</a>
        </body>
      </html>`;

    try {
      parseTvBoxConfigText(html);
      throw new Error("expected TvBoxConfigNoticeError");
    } catch (error) {
      expect(error).toBeInstanceOf(TvBoxConfigNoticeError);
      expect((error as TvBoxConfigNoticeError).notice).toEqual({
        actionUrl: "https://mp.weixin.qq.com/s/demo_article?from=warehouse&scene=1",
        kind: "wechat",
        message: "上游提示关注公众号“太太太硬了”获取最新地址",
        qrContent: "https://mp.weixin.qq.com/s/demo_article?from=warehouse&scene=1"
      });
      expect((error as Error).message).not.toContain("evil.example");
    }
  });

  it("uses the same safe公众号 notice detection when the address was added as a multi-warehouse", () => {
    const html = '<html><body>关注公众号“太太太硬了”获取最新地址 <a href="https://mp.weixin.qq.com/s/demo">说明</a></body></html>';

    expect(() => parseTvBoxWarehouseText(html)).toThrow(TvBoxConfigNoticeError);
  });

  it("requires the decoded TVBox payload to be an object", () => {
    const encoded = Buffer.from('["not-an-object"]', "utf8").toString("base64");

    expect(() => parseTvBoxConfigText(`AbCd1234**${encoded}`)).toThrow("TVBox 配置根节点必须是对象");
  });

  it("rejects oversized responses before or while buffering the body", async () => {
    const declaredOversized = new Response("{}", {
      headers: { "content-length": String(8 * 1024 * 1024 + 1) }
    });
    await expect(readTvBoxConfigResponse(declaredOversized)).rejects.toThrow("TVBox 配置响应过大");

    const chunk = new Uint8Array(4 * 1024 * 1024);
    const chunkedOversized = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunk);
          controller.enqueue(chunk);
          controller.enqueue(new Uint8Array([1]));
          controller.close();
        }
      })
    );
    await expect(readTvBoxConfigResponse(chunkedOversized)).rejects.toThrow("TVBox 配置响应过大");
  });
});
