import { describe, expect, it } from "vitest";
import type { LiveChannel } from "../../src/shared/media";
import { aggregateLiveChannels, filterAggregatedLiveChannels, listAggregatedLiveGroups } from "../../src/server/liveAggregation";

function channel(name: string, sourceName: string, url: string, group = "央视"): LiveChannel {
  return {
    group,
    id: `${sourceName}:${name}`,
    name,
    sourceName,
    url
  };
}

describe("live channel aggregation", () => {
  it("merges high-confidence CCTV aliases into stable ordered lines", () => {
    const result = aggregateLiveChannels([
      channel("CCTV1综合", "咪咕", "https://live.example/migu-cctv1.m3u8"),
      channel("CCTV-1高清", "Omnibox直播", "https://live.example/omnibox-cctv1.m3u8"),
      channel("央视一套", "备用源", "https://live.example/backup-cctv1.m3u8")
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      group: "央视",
      id: "live:cctv:1",
      name: "CCTV1 综合",
      sourceName: "咪咕",
      url: "https://live.example/migu-cctv1.m3u8"
    });
    expect(result[0]?.lines).toMatchObject([
      { name: "CCTV1综合", sourceName: "咪咕", url: "https://live.example/migu-cctv1.m3u8" },
      { name: "CCTV-1高清", sourceName: "Omnibox直播", url: "https://live.example/omnibox-cctv1.m3u8" },
      { name: "央视一套", sourceName: "备用源", url: "https://live.example/backup-cctv1.m3u8" }
    ]);
    expect(new Set(result[0]?.lines?.map((line) => line.id)).size).toBe(3);
  });

  it("keeps similar but distinct CCTV and local channels separate", () => {
    const result = aggregateLiveChannels([
      channel("CCTV5体育", "源一", "https://live.example/cctv5.m3u8"),
      channel("CCTV5+体育赛事", "源二", "https://live.example/cctv5plus.m3u8"),
      channel("CCTV4中文国际", "源三", "https://live.example/cctv4.m3u8"),
      channel("CCTV4欧洲", "源四", "https://live.example/cctv4-eu.m3u8"),
      channel("CCTV4美洲", "源五", "https://live.example/cctv4-us.m3u8"),
      channel("湖南卫视", "源六", "https://live.example/hunan.m3u8", "卫视"),
      channel("湖南经视", "源七", "https://live.example/hunan-jingshi.m3u8", "卫视")
    ]);

    expect(result.map((item) => item.id)).toEqual([
      "live:cctv:5",
      "live:cctv:5-plus",
      "live:cctv:4",
      "live:cctv:4-europe",
      "live:cctv:4-america",
      "live:satellite:%E6%B9%96%E5%8D%97%E5%8D%AB%E8%A7%86",
      "源七:湖南经视"
    ]);
  });

  it("merges satellite aliases but does not aggregate event groups", () => {
    const result = aggregateLiveChannels([
      channel("东方卫视", "源一", "https://live.example/dragon-1.m3u8", "卫视"),
      channel("东方卫视HD", "源二", "https://live.example/dragon-2.m3u8", "卫视"),
      channel("东方卫视频道", "源三", "https://live.example/dragon-3.m3u8", "卫视"),
      channel("足球直播", "赛事源一", "https://live.example/match-1.m3u8", "体育赛事"),
      channel("足球直播", "赛事源二", "https://live.example/match-2.m3u8", "体育赛事")
    ]);

    expect(result[0]).toMatchObject({
      group: "卫视",
      id: "live:satellite:%E4%B8%9C%E6%96%B9%E5%8D%AB%E8%A7%86",
      name: "东方卫视"
    });
    expect(result[0]?.lines).toHaveLength(3);
    expect(result.slice(1)).toHaveLength(2);
    expect(result.slice(1).every((item) => item.lines?.length === 1)).toBe(true);
  });

  it("filters canonical names, raw aliases and source names after aggregation", () => {
    const channels = aggregateLiveChannels([
      channel("央视一套", "咪咕", "https://live.example/cctv1-a.m3u8"),
      channel("CCTV-1高清", "Omnibox直播", "https://live.example/cctv1-b.m3u8"),
      channel("东方卫视HD", "地方源", "https://live.example/dragon.m3u8", "卫视")
    ]);

    expect(filterAggregatedLiveChannels(channels, { group: "央视", keyword: "CCTV1" })).toHaveLength(1);
    expect(filterAggregatedLiveChannels(channels, { keyword: "央视一套" })).toHaveLength(1);
    expect(filterAggregatedLiveChannels(channels, { keyword: "Omnibox" })).toHaveLength(1);
    expect(filterAggregatedLiveChannels(channels, { group: "卫视" })).toMatchObject([{ name: "东方卫视" }]);
  });

  it("counts aggregated channels instead of duplicate source lines", () => {
    const channels = aggregateLiveChannels([
      channel("CCTV1综合", "源一", "https://live.example/cctv1-a.m3u8"),
      channel("央视一套", "源二", "https://live.example/cctv1-b.m3u8"),
      channel("CCTV2财经", "源一", "https://live.example/cctv2.m3u8"),
      channel("东方卫视", "源一", "https://live.example/dragon.m3u8", "卫视")
    ]);

    expect(listAggregatedLiveGroups(channels)).toEqual([
      { id: "央视", name: "央视", channelCount: 2 },
      { id: "卫视", name: "卫视", channelCount: 1 }
    ]);
  });

  it("keeps advanced playback metadata on every aggregated line", () => {
    const channels = aggregateLiveChannels([
      {
        ...channel("CCTV1综合", "高级源", "https://page.example/live?id=1"),
        click: ".play",
        format: "application/vnd.apple.mpegurl",
        parse: 1,
        timeZone: "Asia/Shanghai"
      }
    ]);

    expect(channels[0]?.lines?.[0]).toMatchObject({
      click: ".play",
      format: "application/vnd.apple.mpegurl",
      parse: 1,
      timeZone: "Asia/Shanghai"
    });
  });
});
