import { describe, expect, it, vi } from "vitest";
import { fetchLivePrograms, parseLiveEpgResponse } from "../../src/server/liveEpg";
import { buildLiveCatchupUrl, resolveLiveResourceTemplate } from "../../src/server/omnibox/tvbox2Live";
import type { LiveChannel } from "../../src/shared/media";

const channel: LiveChannel = {
  catchup: {
    days: 3,
    source: "?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}",
    type: "append"
  },
  epgId: "CCTV1",
  epgName: "CCTV-1 综合",
  epgUrl: "https://epg.example/?ch={name}&date={date}",
  group: "央视",
  id: "cctv1",
  name: "CCTV1 综合",
  url: "https://live.example/cctv1.m3u8"
};

describe("live EPG compatibility", () => {
  it("expands TVBox EPG templates and catchup time placeholders", () => {
    const date = new Date(2026, 6, 22, 12, 0, 0);
    expect(resolveLiveResourceTemplate(channel.epgUrl!, channel, date)).toBe("https://epg.example/?ch=CCTV-1%20%E7%BB%BC%E5%90%88&date=2026-07-22");
    expect(buildLiveCatchupUrl(channel, new Date(2026, 6, 22, 10, 5, 6), new Date(2026, 6, 22, 11, 0, 0), new Date(2026, 6, 22, 12, 0, 0))).toBe(
      "https://live.example/cctv1.m3u8?playseek=20260722100506-20260722110000"
    );
  });

  it("parses TVBox JSON EPG and attaches past-program catchup URLs", () => {
    const programs = parseLiveEpgResponse(
      JSON.stringify({ epg_data: [{ start: "10:00", end: "11:00", title: "新闻直播间", desc: "新闻节目" }] }),
      channel,
      new Date(2020, 6, 22, 12, 0, 0)
    );
    expect(programs).toEqual([
      expect.objectContaining({
        catchupUrl: "https://live.example/cctv1.m3u8?playseek=20200722100000-20200722110000",
        description: "新闻节目",
        title: "新闻直播间"
      })
    ]);
  });

  it("uses the live source timeZone for template dates and time-only programme values", () => {
    const zonedChannel = { ...channel, timeZone: "America/Los_Angeles" };
    expect(resolveLiveResourceTemplate(channel.epgUrl!, zonedChannel, new Date("2026-07-22T01:00:00.000Z"))).toContain("date=2026-07-21");

    const programs = parseLiveEpgResponse(
      JSON.stringify({ epg_data: [{ end: "11:00", start: "10:00", title: "西岸节目" }] }),
      zonedChannel,
      new Date("2026-07-22T12:00:00.000Z")
    );
    expect(programs[0]?.startAt).toBe("2026-07-22T17:00:00.000Z");
    expect(programs[0]?.endAt).toBe("2026-07-22T18:00:00.000Z");
  });

  it("parses XMLTV by tvg-id and ignores other channels", () => {
    const programs = parseLiveEpgResponse(
      `<?xml version="1.0"?><tv>
        <programme start="20260722100000 +0800" stop="20260722110000 +0800" channel="CCTV1"><title>新闻直播间</title></programme>
        <programme start="20260722110000 +0800" stop="20260722120000 +0800" channel="CCTV2"><title>财经节目</title></programme>
      </tv>`,
      channel,
      new Date(2026, 6, 22)
    );
    expect(programs).toHaveLength(1);
    expect(programs[0].title).toBe("新闻直播间");
    expect(programs[0].startAt).toBe("2026-07-22T02:00:00.000Z");
  });

  it("fetches a templated EPG URL with channel headers", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ epg_data: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchLivePrograms({ ...channel, headers: { Referer: "https://live.example/" } }, new Date(2026, 6, 22), fetchImpl)).resolves.toEqual([]);
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://epg.example/?ch=CCTV-1%20%E7%BB%BC%E5%90%88&date=2026-07-22"),
      expect.objectContaining({ headers: expect.objectContaining({ Referer: "https://live.example/" }) })
    );
  });
});
