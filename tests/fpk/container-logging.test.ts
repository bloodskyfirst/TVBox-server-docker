import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { force: true, recursive: true });
  }
});

describe("FPK unified container logging", () => {
  it("mounts one fnOS app log into every container with distinguishable prefixes", () => {
    const compose = readFileSync(join(rootDir, "app/docker/docker-compose.yaml"), "utf8");
    const androidCompose = readFileSync(join(rootDir, "app/docker/docker-compose.android-1.yaml"), "utf8");
    const dockerfile = readFileSync(join(rootDir, "Dockerfile"), "utf8");
    const releaseDockerfile = readFileSync(join(rootDir, "Dockerfile.release"), "utf8");
    const androidInit = readFileSync(join(rootDir, "android-spider-bridge/docker/baotvbox-spider.rc"), "utf8");

    expect(compose.match(/\/var\/log\/apps\/bao-tv-box\.log:\/var\/log\/apps\/bao-tv-box\.log/g)).toHaveLength(3);
    expect(compose).toContain("BAOTVBOX_LOG_PREFIX=main");
    expect(compose).toContain("BAOTVBOX_LOG_PREFIX=drpy");
    expect(compose).toContain("BAOTVBOX_LOG_PREFIX=egress");
    expect(androidCompose).toContain("/var/log/apps/bao-tv-box.log:/baotvbox.log");
    expect(androidInit).toContain("[container:android]");
    expect(androidInit).toContain(">> /baotvbox.log 2>&1");
    expect(compose).toContain('command: ["./scripts/container-log-wrapper.sh", "drpy", "node", "dist/drpy/index.js"]');
    expect(compose).toContain('command: ["./scripts/container-log-wrapper.sh", "egress", "node", "dist/drpy/egressProxy.js"]');
    expect(dockerfile).toContain("COPY scripts/container-log-wrapper.sh ./scripts/container-log-wrapper.sh");
    expect(releaseDockerfile).toContain("COPY --chmod=755 scripts/container-log-wrapper.sh ./scripts/container-log-wrapper.sh");
  });

  it("copies stdout and stderr to Docker logs and the shared file with a service prefix", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-container-log-"));
    const appLog = join(tempDir, "bao-tv-box.log");
    tempDirs.push(tempDir);

    const result = spawnSync(
      "bash",
      [join(rootDir, "scripts/container-log-wrapper.sh"), "drpy", "bash", "-c", "printf 'worker-ready\\n'; printf 'worker-error\\n' >&2"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          BAOTVBOX_APP_LOG: appLog
        }
      }
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("[container:drpy] worker-ready");
    expect(result.stdout).toContain("[container:drpy] worker-error");
    const persisted = readFileSync(appLog, "utf8");
    expect(persisted).toContain("[container:drpy] worker-ready");
    expect(persisted).toContain("[container:drpy] worker-error");
    expect(persisted).toContain("容器架构=");
  });

  it("records a silent service exit with its status code", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-container-exit-log-"));
    const appLog = join(tempDir, "bao-tv-box.log");
    tempDirs.push(tempDir);

    const result = spawnSync("bash", [join(rootDir, "scripts/container-log-wrapper.sh"), "egress", "bash", "-c", "exit 7"], {
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_APP_LOG: appLog
      }
    });

    expect(result.status).toBe(7);
    const persisted = readFileSync(appLog, "utf8");
    expect(persisted).toContain("[container:egress] [baotvbox-runtime] 服务=egress; 进程已启动; pid=");
    expect(persisted).toContain("[container:egress] [baotvbox-runtime] 服务=egress; 进程退出; 状态码=7");
  });
});
