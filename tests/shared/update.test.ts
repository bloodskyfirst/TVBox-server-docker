import { describe, expect, it } from "vitest";
import { compareReleaseVersions, normalizeReleaseVersion } from "../../src/shared/update";

describe("release version comparison", () => {
  it("normalizes stable release tags", () => {
    expect(normalizeReleaseVersion("v0.2.84")).toBe("0.2.84");
    expect(normalizeReleaseVersion("0.10.0")).toBe("0.10.0");
    expect(normalizeReleaseVersion("latest")).toBeNull();
  });

  it("compares numeric version components instead of strings", () => {
    expect(compareReleaseVersions("0.2.84", "0.2.83")).toBe(1);
    expect(compareReleaseVersions("v0.2.83", "0.2.83")).toBe(0);
    expect(compareReleaseVersions("0.9.9", "0.10.0")).toBe(-1);
  });
});
