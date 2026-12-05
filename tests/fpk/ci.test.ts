import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const workflow = readFileSync(resolve(rootDir, ".github/workflows/ci.yml"), "utf8");

describe("continuous integration", () => {
  it("audits production dependencies through the official npm security endpoint", () => {
    expect(workflow).toContain("npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org");
  });

  it("checks release version alignment after fetching all Git tags", () => {
    expect(workflow).toContain("fetch-depth: 0");
    expect(workflow).toContain("node scripts/verify-release-version.mjs");
  });

  it("compiles the Android Spider release APK", () => {
    expect(workflow).toContain("android-spider-bridge/gradlew");
    expect(workflow).toContain(":app:assembleRelease");
    expect(workflow).toContain("ndk;26.3.11579264");
  });
});
