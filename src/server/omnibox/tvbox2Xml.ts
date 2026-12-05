import { XMLParser } from "fast-xml-parser";

type XmlRecord = Record<string, unknown>;

const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  isArray: (_name, path) => /(?:^|\.)(?:ty|video|dd)$/.test(String(path)),
  parseAttributeValue: false,
  parseTagValue: false,
  textNodeName: "#text",
  trimValues: true
});

function recordValue(value: unknown): XmlRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as XmlRecord) : undefined;
}

function arrayValue(value: unknown): unknown[] {
  return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
}

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const record = recordValue(value);
  return record ? stringValue(record["#text"]) : "";
}

function firstValue(record: XmlRecord, keys: string[]): string {
  return keys.map((key) => stringValue(record[key])).find(Boolean) ?? "";
}

function parseClass(value: unknown): Array<Record<string, string>> {
  const container = recordValue(value);
  return arrayValue(container?.ty ?? value).flatMap((item) => {
    const record = recordValue(item);
    const id = stringValue(record?.["@_id"] ?? record?.id);
    const name = stringValue(record?.["#text"] ?? record?.name ?? item);
    return id && name ? [{ type_id: id, type_name: name }] : [];
  });
}

function parsePlayGroups(video: XmlRecord): { vod_play_from?: string; vod_play_url?: string } {
  const dl = recordValue(video.dl);
  const groups = arrayValue(dl?.dd ?? video.dd)
    .map((item) => {
      const record = recordValue(item);
      const url = stringValue(record?.["#text"] ?? item);
      if (!url) return undefined;
      return {
        flag: stringValue(record?.["@_flag"] ?? record?.flag),
        url
      };
    })
    .filter((item): item is { flag: string; url: string } => Boolean(item));
  if (groups.length === 0) return {};
  return {
    vod_play_from: groups.map((group, index) => group.flag || `线路${index + 1}`).join("$$$"),
    vod_play_url: groups.map((group) => group.url).join("$$$")
  };
}

function parseVideo(value: unknown): XmlRecord | undefined {
  const video = recordValue(value);
  if (!video) return undefined;
  const id = firstValue(video, ["id", "vod_id"]);
  const name = firstValue(video, ["name", "vod_name"]);
  if (!id || !name) return undefined;

  return {
    vod_id: id,
    vod_name: name,
    vod_pic: firstValue(video, ["pic", "vod_pic"]),
    vod_remarks: firstValue(video, ["note", "remarks", "state", "vod_remarks"]),
    vod_year: firstValue(video, ["year", "vod_year"]),
    vod_content: firstValue(video, ["des", "content", "vod_content"]),
    vod_actor: firstValue(video, ["actor", "vod_actor"]),
    vod_area: firstValue(video, ["area", "vod_area"]),
    vod_director: firstValue(video, ["director", "vod_director"]),
    type_name: firstValue(video, ["type", "type_name"]),
    vod_class: firstValue(video, ["class", "vod_class"]),
    vod_tag: firstValue(video, ["tag", "vod_tag"]),
    ...parsePlayGroups(video)
  };
}

/**
 * 将旧苹果 CMS XML 归一化成与 JSON CMS 相同的 class/list 结构。
 * 这里只读取片库所需字段，不保留 XML 实体、未知节点或可执行内容。
 */
export function parseLegacyCmsXml(input: string): XmlRecord {
  let parsed: unknown;
  try {
    parsed = parser.parse(input);
  } catch {
    throw new Error("旧版 CMS 返回了无效 XML");
  }
  const root = recordValue(recordValue(parsed)?.rss ?? recordValue(parsed)?.videos ?? parsed);
  if (!root) {
    throw new Error("旧版 CMS XML 缺少根节点");
  }
  const listContainer = recordValue(root.list ?? root.videos) ?? root;
  const videos = arrayValue(listContainer.video ?? root.video)
    .map(parseVideo)
    .filter((item): item is XmlRecord => Boolean(item));
  const classes = parseClass(root.class ?? recordValue(root.list)?.class);
  return {
    ...(classes.length > 0 ? { class: classes } : {}),
    list: videos,
    page: stringValue(listContainer["@_page"] ?? listContainer.page),
    pagecount: stringValue(listContainer["@_pagecount"] ?? listContainer.pagecount),
    total: stringValue(listContainer["@_recordcount"] ?? listContainer.recordcount)
  };
}
