import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];

function createDataFixture(): { dataDir: string; tempDir: string } {
  const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-uninstall-"));
  const dataDir = join(tempDir, "bao-tv-box/data");
  tempDirs.push(tempDir);
  mkdirSync(join(dataDir, "nested"), { recursive: true });
  writeFileSync(join(dataDir, "baotvbox.sqlite"), "database");
  writeFileSync(join(dataDir, ".hidden"), "hidden");
  writeFileSync(join(dataDir, "nested/segment.ts"), "segment");
  return { dataDir, tempDir };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("FPK uninstall lifecycle", () => {
  it("keeps application data by default", () => {
    const { dataDir } = createDataFixture();

    const result = spawnSync("bash", ["cmd/uninstall_init"], {
      cwd: rootDir,
      env: { ...process.env, BAOTVBOX_DATA_DIR: dataDir }
    });

    expect(result.status).toBe(0);
    expect(readdirSync(dataDir).sort()).toEqual([".hidden", "baotvbox.sqlite", "nested"]);
  });

  it("clears all data contents only when delete is selected", () => {
    const { dataDir } = createDataFixture();

    const result = spawnSync("bash", ["cmd/uninstall_init"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BAOTVBOX_DATA_DIR: dataDir,
        wizard_data_action: "delete"
      }
    });

    expect(result.status).toBe(0);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("treats an unknown uninstall action as keep", () => {
    const { dataDir } = createDataFixture();

    const result = spawnSync("bash", ["cmd/uninstall_init"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BAOTVBOX_DATA_DIR: dataDir,
        wizard_data_action: "unexpected"
      }
    });

    expect(result.status).toBe(0);
    expect(readdirSync(dataDir)).toContain("baotvbox.sqlite");
  });

  it("refuses to delete a dangerous filesystem root", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-uninstall-log-"));
    tempDirs.push(tempDir);
    const errorLog = join(tempDir, "error.log");

    const result = spawnSync("bash", ["cmd/uninstall_init"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BAOTVBOX_DATA_DIR: "/",
        TRIM_TEMP_LOGFILE: errorLog,
        wizard_data_action: "delete"
      }
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(errorLog, "utf8")).toContain("拒绝清理危险数据路径");
  });

  it("refuses to delete a directory outside the application data boundary", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-uninstall-unsafe-"));
    tempDirs.push(tempDir);
    const marker = join(tempDir, "keep.txt");
    const errorLog = join(tempDir, "error.log");
    writeFileSync(marker, "keep");

    const result = spawnSync("bash", ["cmd/uninstall_init"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BAOTVBOX_DATA_DIR: tempDir,
        TRIM_TEMP_LOGFILE: errorLog,
        wizard_data_action: "delete"
      }
    });

    expect(result.status).not.toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("keep");
    expect(readFileSync(errorLog, "utf8")).toContain("拒绝清理危险数据路径");
  });
});
