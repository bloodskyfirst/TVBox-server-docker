import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");

function createFixture() {
  const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-cmd-"));
  const appDir = join(tempDir, "app");
  const binDir = join(tempDir, "bin");
  const composePath = join(appDir, "docker/docker-compose.yaml");
  const logPath = join(tempDir, "docker.log");

  mkdirSync(join(appDir, "docker"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(composePath, "services:\n  baotvbox:\n    container_name: bao-tv-box-test\n");
  writeFileSync(
    join(binDir, "docker"),
    `#!/bin/bash
printf 'docker %s\\n' "$*" >> "$DOCKER_LOG"
if [ "$1" = "compose" ] && [ "$2" = "version" ]; then
  exit 0
fi
if [ "$1" = "inspect" ]; then
  if [ "\${FAKE_DOCKER_DENY:-0}" = "1" ]; then
    echo "permission denied while trying to connect to the Docker daemon socket" >&2
    exit 125
  fi
  printf '{"State":{"Status":"%s"}}\\n' "\${FAKE_CONTAINER_STATUS:-exited}"
  exit 0
fi
`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(binDir, "curl"),
    `#!/bin/bash
printf 'curl %s\\n' "$*" >> "$DOCKER_LOG"
if [ "\${FAKE_HEALTH_STATUS:-ok}" = "ok" ]; then
  exit 0
fi
exit 7
`,
    { mode: 0o755 }
  );

  return { appDir, binDir, logPath, tempDir };
}

function createPackagedFixture() {
  const fixture = createFixture();
  const packageRoot = join(fixture.tempDir, "package-root");
  mkdirSync(join(packageRoot, "app"), { recursive: true });
  execFileSync("cp", ["-R", fixture.appDir, join(packageRoot, "app/bao-tv-box")]);
  return {
    ...fixture,
    appDir: join(packageRoot, "app/bao-tv-box"),
    packageRoot
  };
}

describe("FPK cmd/main", () => {
  let tempDirs: string[] = [];

  beforeEach(() => {
    tempDirs = [];
  });

  afterEach(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves start and stop to fnOS App Center docker orchestration", () => {
    const fixture = createFixture();
    tempDirs.push(fixture.tempDir);

    const env = {
      ...process.env,
      DOCKER_LOG: fixture.logPath,
      PATH: `${fixture.binDir}:${process.env.PATH ?? ""}`,
      TRIM_APPDEST: fixture.appDir
    };

    execFileSync("bash", ["cmd/main", "start"], { cwd: rootDir, env });
    execFileSync("bash", ["cmd/main", "stop"], { cwd: rootDir, env });

    expect(existsSync(fixture.logPath)).toBe(false);
  });

  it("does not invoke docker compose when TRIM_APPDEST points to the packaged app root", () => {
    const fixture = createPackagedFixture();
    tempDirs.push(fixture.tempDir);

    execFileSync("bash", ["cmd/main", "start"], {
      cwd: rootDir,
      env: {
        ...process.env,
        DOCKER_LOG: fixture.logPath,
        PATH: `${fixture.binDir}:${process.env.PATH ?? ""}`,
        TRIM_APPDEST: fixture.packageRoot
      }
    });

    expect(existsSync(fixture.logPath)).toBe(false);
  });

  it("returns healthy status from the app health endpoint without docker socket access", () => {
    const fixture = createFixture();
    tempDirs.push(fixture.tempDir);

    const baseEnv = {
      ...process.env,
      DOCKER_LOG: fixture.logPath,
      PATH: `${fixture.binDir}:${process.env.PATH ?? ""}`,
      TRIM_APPDEST: fixture.appDir
    };

    const healthy = spawnSync("bash", ["cmd/main", "status"], {
      cwd: rootDir,
      env: { ...baseEnv, FAKE_DOCKER_DENY: "1", FAKE_HEALTH_STATUS: "ok" }
    });
    const unhealthy = spawnSync("bash", ["cmd/main", "status"], {
      cwd: rootDir,
      env: { ...baseEnv, FAKE_DOCKER_DENY: "1", FAKE_HEALTH_STATUS: "fail" }
    });
    const log = readFileSync(fixture.logPath, "utf8");

    expect(healthy.status).toBe(0);
    expect(unhealthy.status).toBe(3);
    expect(log).toContain("curl -fsS --max-time 2 http://127.0.0.1:8088/api/health");
    expect(log).not.toContain("docker inspect");
  });

  it("appends health failures to the fnOS application log", () => {
    const fixture = createFixture();
    const appLog = join(fixture.tempDir, "bao-tv-box.log");
    tempDirs.push(fixture.tempDir);

    const result = spawnSync("bash", ["cmd/main", "status"], {
      cwd: rootDir,
      encoding: "utf8",
      env: {
        ...process.env,
        DOCKER_LOG: fixture.logPath,
        FAKE_HEALTH_STATUS: "fail",
        PATH: `${fixture.binDir}:${process.env.PATH ?? ""}`,
        TRIM_APPDEST: fixture.appDir,
        TRIM_TEMP_LOGFILE: appLog
      }
    });

    expect(result.status).toBe(3);
    expect(readFileSync(appLog, "utf8")).toContain("[lifecycle:health] 健康检查失败：http://127.0.0.1:8088/api/health");
  });

  it("uses the configured host port for status checks", () => {
    const fixture = createFixture();
    tempDirs.push(fixture.tempDir);

    const result = spawnSync("bash", ["cmd/main", "status"], {
      cwd: rootDir,
      env: {
        ...process.env,
        DOCKER_LOG: fixture.logPath,
        PATH: `${fixture.binDir}:${process.env.PATH ?? ""}`,
        TRIM_APPDEST: fixture.appDir,
        wizard_baotvbox_host_port: "19090"
      }
    });

    expect(result.status).toBe(0);
    expect(readFileSync(fixture.logPath, "utf8")).toContain("curl -fsS --max-time 2 http://127.0.0.1:19090/api/health");
  });
});
