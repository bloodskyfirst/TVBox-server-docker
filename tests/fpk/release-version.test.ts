import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const verifier = join(rootDir, "scripts/verify-release-version.mjs");

function createGitRepository(): string {
  const directory = mkdtempSync(join(tmpdir(), "baotvbox-release-version-"));
  execFileSync("git", ["init", "--quiet"], { cwd: directory });
  execFileSync("git", ["config", "user.email", "tests@baotvbox.local"], { cwd: directory });
  execFileSync("git", ["config", "user.name", "BaoTvBox Tests"], { cwd: directory });
  writeFileSync(join(directory, "fixture.txt"), "first\n");
  execFileSync("git", ["add", "fixture.txt"], { cwd: directory });
  execFileSync("git", ["commit", "--quiet", "-m", "首次提交"], { cwd: directory });
  return directory;
}

function verifyVersion(repository: string, version: string): string {
  return execFileSync("node", [verifier, "--root", repository, "--version", version], {
    cwd: rootDir,
    encoding: "utf8"
  });
}

describe("release version verifier", () => {
  it("allows a version without an existing Git tag", () => {
    const repository = createGitRepository();

    expect(verifyVersion(repository, "0.2.85")).toContain("release-version: available");
  });

  it("allows rebuilding from the exact commit referenced by the version tag", () => {
    const repository = createGitRepository();
    execFileSync("git", ["tag", "-a", "v0.2.85", "-m", "release"], { cwd: repository });

    expect(verifyVersion(repository, "0.2.85")).toContain("release-version: aligned");
  });

  it("rejects reusing a version tag from a different commit", () => {
    const repository = createGitRepository();
    execFileSync("git", ["tag", "-a", "v0.2.84", "-m", "release"], { cwd: repository });
    writeFileSync(join(repository, "fixture.txt"), "second\n");
    execFileSync("git", ["add", "fixture.txt"], { cwd: repository });
    execFileSync("git", ["commit", "--quiet", "-m", "第二次提交"], { cwd: repository });

    expect(() => verifyVersion(repository, "0.2.84")).toThrow(/版本号已由其他提交发布.*请先递增 package\.json 版本/);
  });
});
