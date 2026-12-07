import { describe, expect, it } from "vitest";
import type { LiveChannel } from "../../src/shared/media";
import { getLiveChannelSources, liveChannelForLine, liveChannelSourceId, orderLiveChannelLines } from "../../src/tv/liveChannelLines";

const channel: LiveChannel = {
  group: "央视",
  id: "live:cctv:1",
  lines: [
    {
      id: "migu-signed-new",
      name: "CCTV1综合",
      sourceName: "migu(优)",
      url: "https://migu.example/cctv1/index.m3u8?timestamp=2&sign=new"
    },
    {
      id: "migu-signed-old",
      name: "CCTV1超清",
      sourceName: "migu(优)",
      url: "https://migu.example/cctv1/index.m3u8?timestamp=1&sign=old"
    },
    {
      id: "itv-primary",
      name: "CCTV-1",
      sourceName: "iTV",
      url: "https://itv.example/cctv1.m3u8"
    }
  ],
  name: "CCTV1 综合",
  sourceName: "migu(优)",
  url: "https://migu.example/cctv1/index.m3u8?timestamp=2&sign=new"
};

describe("live channel sources", () => {
  it("groups signed and backup URLs under one visible source", () => {
    expect(getLiveChannelSources(channel)).toEqual([
      {
        id: liveChannelSourceId("migu(优)"),
        lines: channel.lines?.slice(0, 2),
        name: "migu(优)"
      },
      {
        id: liveChannelSourceId("iTV"),
        lines: channel.lines?.slice(2),
        name: "iTV"
      }
    ]);
  });

  it("tries every candidate in the selected source before another source", () => {
    expect(orderLiveChannelLines(channel, { preferredSourceId: liveChannelSourceId("iTV") }).map((line) => line.id)).toEqual([
      "itv-primary",
      "migu-signed-new",
      "migu-signed-old"
    ]);
    expect(
      orderLiveChannelLines(channel, {
        preferredLineId: "migu-signed-old",
        preferredSourceId: liveChannelSourceId("migu(优)")
      }).map((line) => line.id)
    ).toEqual(["migu-signed-old", "migu-signed-new", "itv-primary"]);
  });

  it("uses the selected line request headers instead of the first aggregated line", () => {
    const selected = liveChannelForLine(channel, {
      headers: { Referer: "https://itv.example/" },
      id: "itv-header",
      name: "CCTV-1",
      sourceName: "iTV",
      url: "https://itv.example/header-required.m3u8"
    });
    expect(selected).toMatchObject({
      headers: { Referer: "https://itv.example/" },
      sourceName: "iTV",
      url: "https://itv.example/header-required.m3u8"
    });
  });

  it("restores advanced channel fields when switching an aggregated line", () => {
    const selected = liveChannelForLine(channel, {
      click: ".play",
      format: "application/vnd.apple.mpegurl",
      id: "advanced-line",
      name: "CCTV-1",
      parse: 1,
      sourceName: "高级源",
      timeZone: "Asia/Shanghai",
      url: "https://page.example/live?id=1"
    });
    expect(selected).toMatchObject({
      click: ".play",
      format: "application/vnd.apple.mpegurl",
      parse: 1,
      timeZone: "Asia/Shanghai"
    });
  });
});
