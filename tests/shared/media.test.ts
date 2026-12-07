import { describe, expect, it } from "vitest";
import { isBrowsableMediaSource, isQuickSearchableMediaSource, isSearchableMediaSource, type Source } from "../../src/shared/media";

function source(contentKind: Source["contentKind"], search = true): Source {
  return {
    capabilities: {
      audiobook: false,
      detail: true,
      headers: true,
      live: false,
      music: false,
      play: true,
      requiresProxy: false,
      search
    },
    contentKind,
    enabled: true,
    id: contentKind ?? "legacy",
    name: contentKind ?? "旧源",
    type: "tvbox2"
  };
}

describe("media source purposes", () => {
  it("keeps TVBox tools out of media browsing and search aggregation", () => {
    expect(isBrowsableMediaSource(source("utility"))).toBe(false);
    expect(isSearchableMediaSource(source("utility"))).toBe(false);
    expect(isBrowsableMediaSource(source("vod"))).toBe(true);
    expect(isSearchableMediaSource(source("search"))).toBe(true);
  });

  it("respects disabled and explicitly non-searchable sources", () => {
    expect(isSearchableMediaSource(source("vod", false))).toBe(false);
    expect(isBrowsableMediaSource({ ...source("vod"), enabled: false })).toBe(false);
  });

  it("keeps quickSearch=0 available for explicit search but out of aggregate quick search", () => {
    const explicitOnly = { ...source("vod"), quickSearch: false };
    expect(isSearchableMediaSource(explicitOnly)).toBe(true);
    expect(isQuickSearchableMediaSource(explicitOnly)).toBe(false);
  });
});
