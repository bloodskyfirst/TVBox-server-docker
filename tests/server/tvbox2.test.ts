import { describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/tvbox2-subscription.json";
import {
  parseLiveChannelsFromM3u,
  parseLiveChannelsFromText,
  inspectTvBox2SourceTypes,
  parseOmniboxSubscriptionUrl,
  parseTvBox2Sources,
  TvBox2Adapter
} from "../../src/server/omnibox/tvbox2";
import { liveParseDefaultsFromSource, parseInlineLiveGroups } from "../../src/server/omnibox/tvbox2Live";
import { DEFAULT_SOURCE_CAPABILITIES } from "../../src/shared/media";

const playableSourceCapabilities = {
  ...DEFAULT_SOURCE_CAPABILITIES,
  detail: true,
  headers: true,
  play: true,
  search: true
};

describe("TVBox2 adapter", () => {
  it("counts CMS, DRPY, Android Spider, HTTP Spider, and unsupported sites", () => {
    expect(
      inspectTvBox2SourceTypes(
        {
          spider: "./jar/spider.jar",
          sites: [
            { api: "https://cms.example/api.php", key: "cms", name: "CMS", type: 1 },
            { api: "./lib/drpy2.min.js", ext: "./rules/demo.js", key: "drpy", name: "DRPY", type: 3 },
            { api: "csp_Demo", key: "android", name: "Android", type: 3 },
            { api: "https://spider.example/api", key: "http", name: "HTTP Spider", type: 4 },
            { api: "ftp://unsupported.example/api", key: "unsupported", name: "Unsupported", type: 1 },
            { api: "https://ignored.example/api", name: "Missing key", type: 1 }
          ]
        },
        "https://cdn.example/config/tv.json"
      )
    ).toEqual({
      androidSpider: 1,
      cms: 1,
      drpy: 1,
      httpSpider: 1,
      live: 0,
      unsupported: 1
    });
  });

  it("parses supported and unsupported sources", () => {
    const sources = parseTvBox2Sources(fixture);

    expect(sources).toEqual([
      {
        id: "demo",
        subscriptionId: "default",
        name: "演示源",
        type: "cms",
        enabled: true,
        capabilities: playableSourceCapabilities,
        contentKind: "vod",
        qualityScore: 0,
        quickSearch: true,
        runtime: "http"
      },
      {
        id: "script-source",
        subscriptionId: "default",
        name: "脚本源",
        type: "unsupported",
        enabled: false,
        capabilities: DEFAULT_SOURCE_CAPABILITIES,
        contentKind: "vod",
        qualityScore: 0
      }
    ]);
  });

  it("ignores malformed site entries without throwing", () => {
    const sources = parseTvBox2Sources({
      sites: [
        null,
        "bad-site",
        {},
        {
          key: "valid",
          name: "有效源",
          type: 1,
          api: "https://example.test/valid.php"
        }
      ]
    });

    expect(sources).toEqual([
      {
        id: "valid",
        subscriptionId: "default",
        name: "有效源",
        type: "cms",
        enabled: true,
        capabilities: playableSourceCapabilities,
        contentKind: "vod",
        qualityScore: 0,
        runtime: "http"
      }
    ]);
  });

  it("returns an empty source list when sites are missing", () => {
    expect(parseTvBox2Sources({})).toEqual([]);
    expect(parseTvBox2Sources({ sites: "not-array" })).toEqual([]);
  });

  it("does not enable non-http or incomplete sources as CMS", () => {
    const sources = parseTvBox2Sources({
      sites: [
        {
          key: "ftp-source",
          name: "FTP 源",
          type: 1,
          api: "ftp://example.test/api.php"
        },
        {
          name: "缺少 key",
          type: 1,
          api: "https://example.test/missing-key.php"
        },
        {
          key: "missing-name",
          type: 1,
          api: "https://example.test/missing-name.php"
        }
      ]
    });

    expect(sources).toEqual([
      {
        id: "ftp-source",
        subscriptionId: "default",
        name: "FTP 源",
        type: "unsupported",
        enabled: false,
        capabilities: DEFAULT_SOURCE_CAPABILITIES,
        contentKind: "vod",
        qualityScore: 0
      }
    ]);
  });

  it("builds a tokenized subscription URL without logging the token", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => fixture
    })) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    const sources = await adapter.listSources();

    expect(sources[0].id).toBe("demo");
    expect(fetchImpl).toHaveBeenCalledWith("http://omnibox.local/api/subscription/sub-id/tvbox2?token=secret-token", {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
  });

  it("throws HTTP status without exposing the token on upstream failure", async () => {
    const token = "review-token";
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => fixture
    })) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token,
      fetchImpl
    });

    let caught: unknown;
    try {
      await adapter.listSources();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("HTTP 503");
    expect((caught as Error).message).not.toContain(token);
  });

  it("passes through JSON parse failures", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("bad json");
      }
    })) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "review-token",
      fetchImpl
    });

    await expect(adapter.listSources()).rejects.toThrow("bad json");
  });

  it("encodes trailing-slash base URLs and subscription credentials", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => fixture
    })) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local///",
      subscriptionId: "sub/id with space",
      token: "token value+&=",
      fetchImpl
    });

    await adapter.listSources();

    expect(fetchImpl).toHaveBeenCalledWith("http://omnibox.local/api/subscription/sub%2Fid%20with%20space/tvbox2?token=token+value%2B%26%3D", {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
  });

  it("parses a full OmniBox TVBox2 subscription URL", () => {
    expect(parseOmniboxSubscriptionUrl("http://omnibox.local/api/subscription/test-subscription/tvbox2?token=test-token")).toEqual({
      baseUrl: "http://omnibox.local",
      subscriptionId: "test-subscription",
      subscriptionUrl: "http://omnibox.local/api/subscription/test-subscription/tvbox2?token=test-token",
      token: "test-token"
    });
  });

  it("parses a full OmniBox TVBox subscription URL and preserves the endpoint", () => {
    expect(parseOmniboxSubscriptionUrl("http://omnibox.local/api/subscription/test-subscription/tvbox?token=test-token")).toEqual({
      baseUrl: "http://omnibox.local",
      subscriptionId: "test-subscription",
      subscriptionUrl: "http://omnibox.local/api/subscription/test-subscription/tvbox?token=test-token",
      token: "test-token"
    });
  });

  it("fetches a generic HTTP subscription URL without requiring tvbox in the path", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => fixture
    })) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      ...parseOmniboxSubscriptionUrl("https://cdn.example/subscriptions/demo.json?token=test-token"),
      fetchImpl
    });

    await adapter.listSources();

    expect(fetchImpl).toHaveBeenCalledWith("https://cdn.example/subscriptions/demo.json?token=test-token", {
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal)
    });
  });

  it("decodes an image-camouflaged subscription before listing sources", async () => {
    const protectedConfig = {
      lives: [],
      sites: [{ api: "https://cms.example/api.php", key: "protected-cms", name: "图片配置源", type: 1 }]
    };
    const encoded = Buffer.from(JSON.stringify(protectedConfig), "utf8").toString("base64");
    const fetchImpl = vi.fn(async () => new Response(`\uFFFDJFIF-binary\nvHrUpKxI**${encoded}`, { status: 200 })) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      ...parseOmniboxSubscriptionUrl("http://www.example.test/tv"),
      fetchImpl
    });

    await expect(adapter.listSources()).resolves.toMatchObject([
      {
        enabled: true,
        id: "protected-cms",
        name: "图片配置源",
        type: "cms"
      }
    ]);
  });

  it("parses M3U live channels with groups", () => {
    expect(
      parseLiveChannelsFromM3u(`#EXTM3U
#EXTINF:-1 tvg-id="cctv1" group-title="央视",CCTV1综合
http://live.example/cctv1.m3u8
#EXTINF:-1 group-title="卫视",湖南卫视
http://live.example/hunan.m3u8`)
    ).toEqual([
      {
        epgId: "cctv1",
        id: "m3u:央视:CCTV1综合:0",
        name: "CCTV1综合",
        group: "央视",
        url: "http://live.example/cctv1.m3u8"
      },
      {
        id: "m3u:卫视:湖南卫视:1",
        name: "湖南卫视",
        group: "卫视",
        url: "http://live.example/hunan.m3u8"
      }
    ]);
  });

  it("preserves M3U EPG, logo, catch-up, request headers, and DRM metadata", () => {
    expect(
      parseLiveChannelsFromM3u(`#EXTM3U x-tvg-url="https://epg.example/guide.xml"
#EXTINF:-1 tvg-id="cctv1" tvg-name="CCTV-1" tvg-logo="https://img.example/cctv1.png" tvg-chno="1" group-title="央视" catchup="append" catchup-days="7" catchup-source="?start={utc}" catchup-replace="/live/,/archive/",CCTV1综合
#EXTVLCOPT:http-user-agent=BaoTvBox-Test
#EXTVLCOPT:http-referrer=https://live.example/
#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha
#KODIPROP:inputstream.adaptive.license_key=https://license.example/wv|Authorization=Bearer%20test
https://media.example/cctv1.mpd|Origin=https%3A%2F%2Flive.example`)
    ).toEqual([
      {
        catchup: { days: 7, replace: "/live/,/archive/", source: "?start={utc}", type: "append" },
        drm: {
          headers: { Authorization: "Bearer test" },
          key: "https://license.example/wv",
          type: "com.widevine.alpha"
        },
        epgId: "cctv1",
        epgName: "CCTV-1",
        epgUrl: "https://epg.example/guide.xml",
        group: "央视",
        headers: {
          Origin: "https://live.example",
          Referer: "https://live.example/",
          "User-Agent": "BaoTvBox-Test"
        },
        id: "m3u:央视:CCTV1综合:0",
        logoUrl: "https://img.example/cctv1.png",
        name: "CCTV1综合",
        number: "1",
        url: "https://media.example/cctv1.mpd"
      }
    ]);
  });

  it("parses advanced M3U settings, Kodi DRM properties, and hidden group passwords", () => {
    expect(
      parseLiveChannelsFromM3u(`#EXTM3U
#EXTINF:-1 group-title="测试_24_68",高级频道
parse=1
click=.play-button
format=mpd
forceKey=true
#KODIPROP:inputstream.adaptive.drm_legacy=com.widevine.alpha|https://license.example/wv|X-License=secret
#KODIPROP:inputstream.adaptive.stream_headers=User-Agent=BaoTvBox&Referer=https%3A%2F%2Flive.example%2F
https://media.example/live.mpd`)
    ).toEqual([
      {
        click: ".play-button",
        drm: { forceKey: true, headers: { "X-License": "secret" }, key: "https://license.example/wv", type: "com.widevine.alpha" },
        format: "application/dash+xml",
        group: "测试",
        groupPassword: "24_68",
        headers: { Referer: "https://live.example/", "User-Agent": "BaoTvBox" },
        id: "m3u:测试:高级频道:0",
        name: "高级频道",
        parse: 1,
        url: "https://media.example/live.mpd"
      }
    ]);
  });

  it("derives Kodi DRM metadata from common headers", () => {
    expect(
      parseLiveChannelsFromM3u(`#EXTM3U
#EXTINF:-1 group-title="测试",ClearKey频道
#KODIPROP:inputstream.adaptive.common_headers=drmScheme=clearkey&drmLicense=%7B%22keys%22%3A%5B%5D%7D&User-Agent=BaoTvBox
https://media.example/live.mpd`)
    ).toEqual([
      {
        drm: { key: '{"keys":[]}', type: "clearkey" },
        group: "测试",
        headers: { "User-Agent": "BaoTvBox" },
        id: "m3u:测试:ClearKey频道:0",
        name: "ClearKey频道",
        url: "https://media.example/live.mpd"
      }
    ]);
  });

  it("inherits live defaults and preserves inline JSON channel metadata", () => {
    const defaults = liveParseDefaultsFromSource({
      catchup: { days: "5", source: "?start={utc}", type: "append" },
      click: ".source-play",
      epg: "https://epg.example/{name}.json",
      header: { Authorization: "Bearer source" },
      timeZone: "Asia/Shanghai",
      ua: "Source-UA"
    });

    expect(
      parseInlineLiveGroups(
        [
          {
            name: "隐藏分组_1357",
            channel: [
              {
                catchup: { days: 2, regex: "/live/", replace: "/archive/", source: "?t={utc}", type: "append" },
                click: ".channel-play",
                drm: { forceKey: true, header: { "X-License": "1" }, key: "https://license.example/key", type: "widevine" },
                epg: "https://custom.example/guide.json",
                format: "hls",
                header: { Referer: "https://live.example/" },
                logo: "https://img.example/{name}.png",
                name: "内联频道",
                number: 8,
                parse: 1,
                tvgId: "inline-8",
                tvgName: "内联八套",
                urls: ["https://media.example/inline.m3u8"]
              }
            ]
          }
        ],
        defaults
      )
    ).toEqual([
      {
        catchup: { days: 2, regex: "/live/", replace: "/archive/", source: "?t={utc}", type: "append" },
        click: ".channel-play",
        drm: { forceKey: true, headers: { "X-License": "1" }, key: "https://license.example/key", type: "widevine" },
        epgId: "inline-8",
        epgName: "内联八套",
        epgUrl: "https://custom.example/guide.json",
        format: "application/vnd.apple.mpegurl",
        group: "隐藏分组",
        groupPassword: "1357",
        headers: { Authorization: "Bearer source", Referer: "https://live.example/", "User-Agent": "Source-UA" },
        id: "inline:隐藏分组:内联频道:0",
        logoUrl: "https://img.example/%E5%86%85%E8%81%94%E5%85%AB%E5%A5%97.png",
        name: "内联频道",
        number: "8",
        parse: 1,
        timeZone: "Asia/Shanghai",
        url: "https://media.example/inline.m3u8"
      }
    ]);
  });

  it("supports legacy inline EPG aliases, catch-up fields, resource placeholders, and pass mode", () => {
    const defaults = liveParseDefaultsFromSource({
      epg: "https://epg.example/{epg}/{id}.json",
      logo: "https://logo.example/{logo}/{name}.png",
      pass: true
    });

    expect(
      parseInlineLiveGroups(
        [
          {
            name: "公开分组_无需密码",
            channels: [
              {
                catchup: "append",
                "catchup-replace": "/live/,/archive/",
                "catchup-source": "?start={utc}",
                drm: { key: '{"keys":[]}', type: "clearkey" },
                epg: "guide-8",
                logo: "icon-8",
                name: "兼容频道",
                "tvg-chno": "008",
                "tvg-id": "legacy-8",
                "tvg-name": "兼容八套",
                urls: ["https://media.example/legacy.mpd"]
              }
            ]
          }
        ],
        defaults
      )
    ).toEqual([
      {
        catchup: { replace: "/live/,/archive/", source: "?start={utc}", type: "append" },
        drm: { key: '{"keys":[]}', type: "clearkey" },
        epgId: "legacy-8",
        epgName: "兼容八套",
        epgUrl: "https://epg.example/guide-8/legacy-8.json",
        group: "公开分组",
        id: "inline:公开分组:兼容频道:0",
        logoUrl: "https://logo.example/icon-8/%E5%85%BC%E5%AE%B9%E5%85%AB%E5%A5%97.png",
        name: "兼容频道",
        number: "008",
        url: "https://media.example/legacy.mpd"
      }
    ]);
  });

  it("parses common FFmpeg live protocols from M3U subscriptions", () => {
    expect(
      parseLiveChannelsFromM3u(`#EXTM3U
#EXTINF:-1 group-title="监控",RTSP源
rtsp://camera.example/live/ch1
#EXTINF:-1 group-title="测试",SRT源
srt://live.example:9000?mode=caller
#EXTINF:-1 group-title="组播",UDP源
udp://@239.3.1.10:8000
#EXTINF:-1 group-title="组播",RTP源
rtp://239.3.1.10:8000`)
    ).toEqual([
      {
        id: "m3u:监控:RTSP源:0",
        name: "RTSP源",
        group: "监控",
        url: "rtsp://camera.example/live/ch1"
      },
      {
        id: "m3u:测试:SRT源:1",
        name: "SRT源",
        group: "测试",
        url: "srt://live.example:9000?mode=caller"
      },
      {
        id: "m3u:组播:UDP源:2",
        name: "UDP源",
        group: "组播",
        url: "udp://@239.3.1.10:8000"
      },
      {
        id: "m3u:组播:RTP源:3",
        name: "RTP源",
        group: "组播",
        url: "rtp://239.3.1.10:8000"
      }
    ]);
  });

  it("parses TVBox text live channels with group markers", () => {
    expect(
      parseLiveChannelsFromText(`央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8
CCTV5体育,http://live.example/cctv5.m3u8
卫视,#genre#
湖南卫视,http://live.example/hunan.m3u8`)
    ).toEqual([
      {
        id: "text:央视:CCTV1综合:0",
        name: "CCTV1综合",
        group: "央视",
        url: "http://live.example/cctv1.m3u8"
      },
      {
        id: "text:央视:CCTV5体育:1",
        name: "CCTV5体育",
        group: "央视",
        url: "http://live.example/cctv5.m3u8"
      },
      {
        id: "text:卫视:湖南卫视:2",
        name: "湖南卫视",
        group: "卫视",
        url: "http://live.example/hunan.m3u8"
      }
    ]);
  });

  it("applies TVBox text settings to following channels", () => {
    expect(
      parseLiveChannelsFromText(`测试_4321,#genre#
ua=Text-UA
parse=1
click=.play
format=hls
频道一,https://media.example/one.m3u8`)
    ).toEqual([
      {
        click: ".play",
        format: "application/vnd.apple.mpegurl",
        group: "测试",
        groupPassword: "4321",
        headers: { "User-Agent": "Text-UA" },
        id: "text:测试:频道一:0",
        name: "频道一",
        parse: 1,
        url: "https://media.example/one.m3u8"
      }
    ]);
  });

  it("loads a standalone TXT live subscription without treating it as TVBox JSON", async () => {
    const liveUrl = "https://live.example/channels.txt";
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => `央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8
卫视,#genre#
湖南卫视,http://live.example/hunan.m3u8`
    })) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      ...parseOmniboxSubscriptionUrl(liveUrl),
      fetchImpl,
      subscriptionKind: "live"
    });

    await expect(adapter.listSources()).resolves.toEqual([]);
    await expect(adapter.listLiveGroups()).resolves.toEqual([
      { id: "央视", name: "央视", channelCount: 1 },
      { id: "卫视", name: "卫视", channelCount: 1 }
    ]);
    await expect(adapter.listLiveChannels({ group: "央视" })).resolves.toMatchObject([
      { group: "央视", name: "CCTV1综合", sourceName: "独立直播", url: "http://live.example/cctv1.m3u8" }
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(liveUrl, {
      headers: { accept: "application/vnd.apple.mpegurl,text/plain,*/*" },
      signal: expect.any(AbortSignal)
    });
  });

  it("parses common FFmpeg live protocols from TVBox text subscriptions", () => {
    expect(
      parseLiveChannelsFromText(`测试,#genre#
RTMP源,rtmp://live.example/app/channel
RTSP源,rtsp://camera.example/live/ch1
SRT源,srt://live.example:9000?mode=caller
UDP源,udp://@239.3.1.10:8000
RTP源,rtp://239.3.1.10:8000`)
    ).toEqual([
      {
        id: "text:测试:RTMP源:0",
        name: "RTMP源",
        group: "测试",
        url: "rtmp://live.example/app/channel"
      },
      {
        id: "text:测试:RTSP源:1",
        name: "RTSP源",
        group: "测试",
        url: "rtsp://camera.example/live/ch1"
      },
      {
        id: "text:测试:SRT源:2",
        name: "SRT源",
        group: "测试",
        url: "srt://live.example:9000?mode=caller"
      },
      {
        id: "text:测试:UDP源:3",
        name: "UDP源",
        group: "测试",
        url: "udp://@239.3.1.10:8000"
      },
      {
        id: "text:测试:RTP源:4",
        name: "RTP源",
        group: "测试",
        url: "rtp://239.3.1.10:8000"
      }
    ]);
  });

  it("lists live groups and filters channels from subscription lives", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://live.example/tv.txt") {
        return {
          ok: true,
          status: 200,
          text: async () => `央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8
卫视,#genre#
湖南卫视,http://live.example/hunan.m3u8`
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          lives: [{ name: "咪咕", type: 0, url: "http://live.example/tv.txt" }]
        })
      };
    }) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    await expect(adapter.listLiveGroups()).resolves.toEqual([
      { id: "央视", name: "央视", channelCount: 1 },
      { id: "卫视", name: "卫视", channelCount: 1 }
    ]);
    await expect(adapter.listLiveChannels({ group: "央视", keyword: "CCTV1" })).resolves.toEqual([
      {
        id: "text:央视:CCTV1综合:0",
        name: "CCTV1综合",
        group: "央视",
        url: "http://live.example/cctv1.m3u8",
        sourceName: "咪咕"
      }
    ]);
    expect(fetchImpl).toHaveBeenCalledWith("http://live.example/tv.txt", {
      headers: { accept: "application/vnd.apple.mpegurl,text/plain,*/*" },
      signal: expect.any(AbortSignal)
    });
  });

  it("keeps live channel ids unique across multiple live sources", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://live.example/primary.txt" || url === "http://live.example/backup.txt") {
        return {
          ok: true,
          status: 200,
          text: async () => `央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8`
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          lives: [
            { name: "咪咕", type: 0, url: "http://live.example/primary.txt" },
            { name: "备用", type: 0, url: "http://live.example/backup.txt" }
          ]
        })
      };
    }) as unknown as typeof fetch;

    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    const channels = await adapter.listLiveChannels({ group: "央视", keyword: "CCTV1" });

    expect(channels).toHaveLength(2);
    expect(new Set(channels.map((channel) => channel.id)).size).toBe(2);
    expect(channels.map((channel) => channel.sourceName)).toEqual(["咪咕", "备用"]);
  });

  it("keeps healthy live channels when other live source requests fail", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://live.example/rejected.txt") {
        throw new Error("connection reset");
      }
      if (url === "http://live.example/unavailable.txt") {
        return new Response("upstream unavailable", { status: 503 });
      }
      if (url === "http://live.example/healthy.txt") {
        return new Response(`央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8`);
      }

      return new Response(
        JSON.stringify({
          lives: [
            { name: "异常源", type: 0, url: "http://live.example/rejected.txt" },
            { name: "不可用源", type: 0, url: "http://live.example/unavailable.txt" },
            { name: "健康源", type: 0, url: "http://live.example/healthy.txt" }
          ]
        }),
        { headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl
    });

    await expect(adapter.listLiveChannels()).resolves.toEqual([
      {
        group: "央视",
        id: "text:央视:CCTV1综合:0",
        name: "CCTV1综合",
        sourceName: "健康源",
        url: "http://live.example/cctv1.m3u8"
      }
    ]);
  });

  it("keeps healthy live channels when another live source never settles", async () => {
    let hangingSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://live.example/hanging.txt") {
        hangingSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => undefined);
      }
      if (url === "http://live.example/healthy.txt") {
        return new Response(`央视,#genre#
CCTV1综合,http://live.example/cctv1.m3u8`);
      }

      return new Response(
        JSON.stringify({
          lives: [
            { name: "挂起源", type: 0, url: "http://live.example/hanging.txt" },
            { name: "健康源", type: 0, url: "http://live.example/healthy.txt" }
          ]
        }),
        { headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    const adapter = new TvBox2Adapter({
      baseUrl: "http://omnibox.local",
      subscriptionId: "sub-id",
      token: "secret-token",
      fetchImpl,
      liveSourceTimeoutMs: 20
    });

    await expect(adapter.listLiveChannels()).resolves.toEqual([
      {
        group: "央视",
        id: "text:央视:CCTV1综合:0",
        name: "CCTV1综合",
        sourceName: "健康源",
        url: "http://live.example/cctv1.m3u8"
      }
    ]);
    expect(hangingSignal?.aborted).toBe(true);
  });
});
