import { describe, expect, it } from "vitest";
import { parseTvBox2Categories, parseTvBox2MediaDetail, parseTvBox2MediaItems } from "../../src/server/omnibox/tvbox2";
import { parseLegacyCmsXml } from "../../src/server/omnibox/tvbox2Xml";

describe("legacy TVBox XML CMS", () => {
  it("normalizes classes, posters, details, and multi-line episodes", () => {
    const response = parseLegacyCmsXml(`<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <class><ty id="1">电影</ty><ty id="2">电视剧</ty></class>
        <list page="1" pagecount="8" recordcount="80">
          <video>
            <id>v1</id><name>旧站影片</name><pic>https://img.example/v1.jpg</pic>
            <note>HD</note><year>2026</year><des>剧情简介</des><type>电影</type>
            <dl>
              <dd flag="线路一">第1集$https://media.example/1.m3u8#第2集$https://media.example/2.m3u8</dd>
              <dd flag="线路二">正片$https://media.example/main.mp4</dd>
            </dl>
          </video>
        </list>
      </rss>`);

    expect(parseTvBox2Categories(response, "xml_demo")).toEqual([
      { id: "1", name: "电影", sourceId: "xml_demo" },
      { id: "2", name: "电视剧", sourceId: "xml_demo" }
    ]);
    expect(parseTvBox2MediaItems(response, "xml_demo")[0]).toMatchObject({
      coverUrl: "https://img.example/v1.jpg",
      description: "剧情简介",
      id: "v1",
      subtitle: "HD",
      tags: ["电影"],
      title: "旧站影片",
      year: "2026"
    });
    expect(parseTvBox2MediaDetail(response, "xml_demo")?.episodes).toHaveLength(3);
    expect(parseTvBox2MediaDetail(response, "xml_demo")?.episodes[2]).toMatchObject({
      playFrom: "线路二",
      playUrl: "https://media.example/main.mp4",
      title: "正片"
    });
  });
});
