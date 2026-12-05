import { describe, expect, it } from "vitest";
import { detectSubscriptionKindFromText } from "../../src/server/subscriptionDetection";

describe("subscription type detection", () => {
  it("distinguishes warehouse, TVBox config, and live text before saving", () => {
    expect(detectSubscriptionKindFromText('{"urls":[{"name":"仓一","url":"https://cdn.example/a.json"}]}')).toBe("warehouse");
    expect(detectSubscriptionKindFromText('{"sites":[{"key":"cms","name":"CMS","type":1,"api":"https://cms.example/api.php"}]}')).toBe("single");
    expect(detectSubscriptionKindFromText("央视频道,#genre#\nCCTV-1,https://live.example/cctv1.m3u8")).toBe("live");
  });

  it("rejects unrecognized pages instead of silently treating them as single subscriptions", () => {
    expect(() => detectSubscriptionKindFromText("<html><body>not a config</body></html>")).toThrow("无法识别订阅类型");
  });
});
