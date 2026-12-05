import { describe, expect, it } from "vitest";
import { loadConfig, redactSecret } from "../../src/server/config";

describe("server config", () => {
  it("loads defaults and explicit OmniBox values", () => {
    const config = loadConfig({
      BAOTVBOX_PORT: "9098",
      BAOTVBOX_ANDROID_SPIDER_ENABLED: "1",
      BAOTVBOX_ANDROID_SPIDER_URL: " http://baotvbox-android-spider:9979/ ",
      BAOTVBOX_ANDROID_SPIDER_TIMEOUT_MS: "25000",
      BAOTVBOX_ANDROID_SPIDER_TOKEN: " android-token ",
      BAOTVBOX_DRPY_SOCKET: " /run/baotvbox-drpy/worker.sock ",
      BAOTVBOX_DRPY_TIMEOUT_MS: "12000",
      BAOTVBOX_DRPY_TOKEN: " drpy-token ",
      OMNIBOX_BASE_URL: "http://172.30.0.200:7023",
      OMNIBOX_SUBSCRIPTION_ID: "test-subscription",
      OMNIBOX_TOKEN: "secret-token",
      OMNIBOX_SUBSCRIPTION_URL: " http://172.30.0.200:7023/api/subscription/full-sub/tvbox2?token=full-token "
    });

    expect(config.port).toBe(9098);
    expect(config.androidSpider).toEqual({
      serviceUrl: "http://baotvbox-android-spider:9979",
      timeoutMs: 25_000,
      token: "android-token"
    });
    expect(config.drpy).toEqual({
      serviceUrl: "",
      socketPath: "/run/baotvbox-drpy/worker.sock",
      timeoutMs: 12_000,
      token: "drpy-token"
    });
    expect(config.omnibox.baseUrl).toBe("http://172.30.0.200:7023");
    expect(config.omnibox.subscriptionId).toBe("test-subscription");
    expect(config.omnibox.token).toBe("secret-token");
    expect(config.omnibox.subscriptionUrl).toBe("http://172.30.0.200:7023/api/subscription/full-sub/tvbox2?token=full-token");
  });

  it("loads the fnOS LAN host used by localhost display remote sessions", () => {
    expect(loadConfig({ BAOTVBOX_REMOTE_HOST: " 192.168.0.200 " }).remoteHost).toBe("192.168.0.200");
    expect(loadConfig({ BAOTVBOX_REMOTE_HOST: " " }).remoteHost).toBe("");
  });

  it("accepts generic HTTP TVBox subscription URLs", () => {
    const config = loadConfig({
      OMNIBOX_SUBSCRIPTION_URL: " https://cdn.example/subscriptions/demo.json?token=full-token "
    });

    expect(config.omnibox.subscriptionUrl).toBe("https://cdn.example/subscriptions/demo.json?token=full-token");
  });

  it("loads an optional HTTP DRPY service URL", () => {
    expect(loadConfig({ BAOTVBOX_DRPY_URL: " http://drpy-worker:5758/ " }).drpy.serviceUrl).toBe("http://drpy-worker:5758");
    expect(() => loadConfig({ BAOTVBOX_DRPY_URL: "file:///tmp/drpy.sock" })).toThrow(/BAOTVBOX_DRPY_URL must be a valid http or https URL/);
  });

  it("loads an optional HTTP Android Spider service URL", () => {
    expect(loadConfig({ BAOTVBOX_ANDROID_SPIDER_ENABLED: "1", BAOTVBOX_ANDROID_SPIDER_URL: " http://android-spider:9979/ " }).androidSpider.serviceUrl).toBe(
      "http://android-spider:9979"
    );
    expect(loadConfig({ BAOTVBOX_ANDROID_SPIDER_ENABLED: "0", BAOTVBOX_ANDROID_SPIDER_URL: "http://android-spider:9979" }).androidSpider.serviceUrl).toBe("");
    expect(() => loadConfig({ BAOTVBOX_ANDROID_SPIDER_URL: "file:///tmp/android-spider.sock" })).toThrow(
      /BAOTVBOX_ANDROID_SPIDER_URL must be a valid http or https URL/
    );
  });

  it("redacts token-like values", () => {
    expect(redactSecret("sample-long-token-1234567890")).toBe("samp...[redacted]");
    expect(redactSecret("short-token")).toBe("[redacted]");
    expect(redactSecret("abc")).toBe("[redacted]");
  });

  it("rejects invalid ports", () => {
    expect(() => loadConfig({ BAOTVBOX_PORT: "not-a-number" })).toThrow(/BAOTVBOX_PORT must be an integer between 1 and 65535/);
    expect(() => loadConfig({ BAOTVBOX_PORT: "9098.5" })).toThrow(/BAOTVBOX_PORT must be an integer between 1 and 65535/);
  });

  it("rejects out-of-range ports", () => {
    expect(() => loadConfig({ BAOTVBOX_PORT: "0" })).toThrow(/BAOTVBOX_PORT must be an integer between 1 and 65535/);
    expect(() => loadConfig({ BAOTVBOX_PORT: "65536" })).toThrow(/BAOTVBOX_PORT must be an integer between 1 and 65535/);
  });

  it("falls back to default OmniBox URL when blank", () => {
    const config = loadConfig({ OMNIBOX_BASE_URL: "   " });

    expect(config.omnibox.baseUrl).toBe("http://192.168.0.200:7023");
  });

  it("keeps OmniBox subscription credentials empty when blank", () => {
    const config = loadConfig({ OMNIBOX_SUBSCRIPTION_ID: " ", OMNIBOX_TOKEN: "", OMNIBOX_SUBSCRIPTION_URL: " " });

    expect(config.omnibox.subscriptionId).toBe("");
    expect(config.omnibox.token).toBe("");
    expect(config.omnibox.subscriptionUrl).toBe("");
  });

  it("ignores malformed subscription URLs and keeps the valid ones", () => {
    const config = loadConfig({
      OMNIBOX_SUBSCRIPTION_URL: "not-a-url, https://omnibox.local/subscription.json, ftp://omnibox.local/subscription.json"
    });

    expect(config.omnibox.subscriptionUrls).toEqual(["https://omnibox.local/subscription.json"]);
    expect(config.omnibox.subscriptionUrl).toBe("https://omnibox.local/subscription.json");
  });

  it("parses multiple comma-separated subscription URLs", () => {
    const config = loadConfig({
      OMNIBOX_SUBSCRIPTION_URL: " https://omnibox.local/a.json ,https://omnibox.local/b.json\nhttps://omnibox.local/c.json "
    });

    expect(config.omnibox.subscriptionUrls).toEqual([
      "https://omnibox.local/a.json",
      "https://omnibox.local/b.json",
      "https://omnibox.local/c.json"
    ]);
  });

  it("trims and removes all trailing slashes from OmniBox URL", () => {
    const config = loadConfig({ OMNIBOX_BASE_URL: "  http://172.30.0.200:7023///  " });

    expect(config.omnibox.baseUrl).toBe("http://172.30.0.200:7023");
  });

  it("rejects non-http OmniBox URL protocols", () => {
    expect(() => loadConfig({ OMNIBOX_BASE_URL: "ftp://172.30.0.200:7023" })).toThrow(/OMNIBOX_BASE_URL must be a valid http or https URL/);
  });

  it("rejects malformed OmniBox URLs", () => {
    expect(() => loadConfig({ OMNIBOX_BASE_URL: "not-a-url" })).toThrow(/OMNIBOX_BASE_URL must be a valid http or https URL/);
  });

  it("loads audio runtime settings and ignores retired display variables", () => {
    // 纯 API 网关：显示/autofit/hwdec/遥控设备变量已退役，仅保留音频诊断两项。
    const config = loadConfig({
      BAOTVBOX_DISPLAY_MODE: "1920x1080",
      BAOTVBOX_MPV_AUDIO_DEVICE: "alsa/hdmi:CARD=PCH,DEV=0",
      BAOTVBOX_MPV_AUDIO_DRIVER: "alsa",
      BAOTVBOX_FFMPEG_BINARY: "ffmpeg-custom"
    });

    expect(config.player.audioDevice).toBe("alsa/hdmi:CARD=PCH,DEV=0");
    expect(config.player.audioDriver).toBe("alsa");
    expect(config.player.ffmpegBinary).toBe("ffmpeg-custom");
  });

  it("loads title suggestion OmniBox title scan settings and allows a zero scan budget", () => {
    const config = loadConfig({
      BAOTVBOX_IME_MAX_REMOTE_WORDS: "88",
      BAOTVBOX_IME_OMNIBOX_MAX_CATEGORIES_PER_SOURCE: "3",
      BAOTVBOX_IME_OMNIBOX_MAX_PAGES_PER_CATEGORY: "2",
      BAOTVBOX_IME_OMNIBOX_MAX_SOURCES: "0"
    });

    expect(config.titleSuggestions).toMatchObject({
      maxRemoteWords: 88,
      omniboxMaxCategoriesPerSource: 3,
      omniboxMaxPagesPerCategory: 2,
      omniboxMaxSources: 0
    });
  });
});
