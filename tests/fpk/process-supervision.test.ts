import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, "utf8");
  chmodSync(path, 0o755);
}

// 纯 API 网关：Weston/Chromium 显示会话已退役，本文件只覆盖主服务的进程监督与硬件探测降级。

describe("FPK process supervision", () => {
  it("runs the main server without any display supervisor", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-test-"));
    const binDir = join(tempDir, "bin");
    const processLog = join(tempDir, "process.log");
    mkdirSync(binDir, { recursive: true });
    tempDirs.push(tempDir);
    writeExecutable(
      join(binDir, "node"),
      `#!/bin/bash
printf 'server-started\n' >> "$PROCESS_LOG"
trap 'printf "server-term\\n" >> "$PROCESS_LOG"; exit 0' INT TERM
sleep 0.5
printf 'server-finished\n' >> "$PROCESS_LOG"
`
    );

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_HARDWARE_PROFILE: "drm-kiosk",
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        PROCESS_LOG: processLog
      },
      timeout: 5_000
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readFileSync(processLog, "utf8")).toContain("server-finished");
    expect(readFileSync(processLog, "utf8")).not.toContain("server-term");
    // 历史 drm-kiosk 配置降级为纯服务模式，不再启动显示监督器。
    expect(result.stderr).toContain("最终生效结果=web-only");
    expect(result.stdout).not.toContain("显示监督器");
  });

  it("force-kills a server that ignores TERM during container shutdown", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-kill-test-"));
    const binDir = join(tempDir, "bin");
    mkdirSync(binDir, { recursive: true });
    tempDirs.push(tempDir);
    writeExecutable(
      join(binDir, "node"),
      `#!/bin/bash
entrypoint_pid="$PPID"
trap '' INT TERM
(sleep 0.2; kill -TERM "$entrypoint_pid") &
while true; do sleep 0.1; done
`
    );

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_HARDWARE_PROFILE: "web-only",
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        BAOTVBOX_STOP_WAIT_ATTEMPTS: "2",
        PATH: `${binDir}:${process.env.PATH ?? ""}`
      },
      timeout: 5_000
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toContain("server did not exit after SIGTERM, sending SIGKILL");
  });

  it("resolves the automatic hardware profile to web-only when DRM is unavailable", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-auto-web-"));
    const binDir = join(tempDir, "bin");
    const hostDeviceRoot = join(tempDir, "host-dev");
    const hostRunRoot = join(tempDir, "host-run");
    const containerDeviceRoot = join(tempDir, "container-dev");
    const containerRunRoot = join(tempDir, "container-run");
    const profileLog = join(tempDir, "profile.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(hostDeviceRoot, { recursive: true });
    mkdirSync(hostRunRoot, { recursive: true });
    mkdirSync(containerDeviceRoot, { recursive: true });
    mkdirSync(containerRunRoot, { recursive: true });
    tempDirs.push(tempDir);
    writeExecutable(join(binDir, "node"), '#!/bin/bash\nprintf \'%s\' "$BAOTVBOX_HARDWARE_PROFILE" > "$PROFILE_LOG"\n');

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_CONTAINER_DEVICE_ROOT: containerDeviceRoot,
        BAOTVBOX_CONTAINER_RUN_ROOT: containerRunRoot,
        BAOTVBOX_HARDWARE_PROFILE: "auto",
        BAOTVBOX_HOST_DEVICE_ROOT: hostDeviceRoot,
        BAOTVBOX_HOST_RUN_ROOT: hostRunRoot,
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        PROFILE_LOG: profileLog
      },
      timeout: 5_000
    });

    expect(result.status).toBe(0);
    expect(readFileSync(profileLog, "utf8")).toBe("web-only");
    expect(result.stderr).toContain("最终生效结果=web-only");
    expect(result.stderr).toContain("纯 API 网关模式");
  });

  it("copies main server, architecture and hardware output to the unified application log", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-log-"));
    const binDir = join(tempDir, "bin");
    const hostDeviceRoot = join(tempDir, "host-dev");
    const hostRunRoot = join(tempDir, "host-run");
    const containerDeviceRoot = join(tempDir, "container-dev");
    const containerRunRoot = join(tempDir, "container-run");
    const appLog = join(tempDir, "bao-tv-box.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(hostDeviceRoot, { recursive: true });
    mkdirSync(hostRunRoot, { recursive: true });
    mkdirSync(containerDeviceRoot, { recursive: true });
    mkdirSync(containerRunRoot, { recursive: true });
    tempDirs.push(tempDir);
    writeExecutable(join(binDir, "node"), "#!/bin/bash\nprintf 'server-ready\\n'\n");

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_APP_LOG: appLog,
        BAOTVBOX_CONTAINER_DEVICE_ROOT: containerDeviceRoot,
        BAOTVBOX_CONTAINER_RUN_ROOT: containerRunRoot,
        BAOTVBOX_HARDWARE_PROFILE: "auto",
        BAOTVBOX_HOST_DEVICE_ROOT: hostDeviceRoot,
        BAOTVBOX_HOST_RUN_ROOT: hostRunRoot,
        BAOTVBOX_LOG_PREFIX: "main",
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`
      },
      timeout: 5_000
    });

    expect(result.status, result.stderr).toBe(0);
    const persisted = readFileSync(appLog, "utf8");
    expect(persisted).toContain("[container:main] [baotvbox-runtime] 容器架构=");
    expect(persisted).toContain("[container:main] [baotvbox-runtime] 运行用户=");
    expect(persisted).toContain("数据目录状态=");
    expect(persisted).toContain("[container:main] [baotvbox-runtime] 主服务启动; pid=");
    expect(persisted).toContain("[container:main] [baotvbox-hardware] 最终生效结果=web-only");
    expect(persisted).toContain("[container:main] server-ready");
    expect(persisted).toContain("[container:main] [baotvbox-runtime] 主服务退出; 状态码=0");
    expect(result.stdout).toContain("[container:main] server-ready");
  });

  it("records the main service status when Node exits without output", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-silent-exit-"));
    const binDir = join(tempDir, "bin");
    const appLog = join(tempDir, "bao-tv-box.log");
    mkdirSync(binDir, { recursive: true });
    tempDirs.push(tempDir);
    writeExecutable(join(binDir, "node"), "#!/bin/bash\nexit 9\n");

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_APP_LOG: appLog,
        BAOTVBOX_HARDWARE_PROFILE: "web-only",
        BAOTVBOX_LOG_PREFIX: "main",
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`
      },
      timeout: 5_000
    });

    expect(result.status).toBe(9);
    expect(readFileSync(appLog, "utf8")).toContain("[container:main] [baotvbox-runtime] 主服务退出; 状态码=9");
  });

  it("keeps DRM hosts in web-only mode and bridges only audio and remote devices", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-entrypoint-auto-drm-"));
    const binDir = join(tempDir, "bin");
    const hostDeviceRoot = join(tempDir, "host-dev");
    const hostRunRoot = join(tempDir, "host-run");
    const containerDeviceRoot = join(tempDir, "container-dev");
    const containerRunRoot = join(tempDir, "container-run");
    const profileLog = join(tempDir, "profile.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(hostDeviceRoot, "dri"), { recursive: true });
    mkdirSync(join(hostDeviceRoot, "snd"), { recursive: true });
    mkdirSync(join(hostRunRoot, "udev"), { recursive: true });
    mkdirSync(containerDeviceRoot, { recursive: true });
    mkdirSync(containerRunRoot, { recursive: true });
    writeFileSync(join(hostDeviceRoot, "dri/card0"), "drm");
    writeFileSync(join(hostDeviceRoot, "snd/controlC0"), "alsa");
    tempDirs.push(tempDir);
    writeExecutable(join(binDir, "node"), '#!/bin/bash\nprintf \'%s\' "$BAOTVBOX_HARDWARE_PROFILE" > "$PROFILE_LOG"\n');

    const result = spawnSync("bash", [join(rootDir, "scripts/container-entrypoint.sh")], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_CONTAINER_DEVICE_ROOT: containerDeviceRoot,
        BAOTVBOX_CONTAINER_RUN_ROOT: containerRunRoot,
        BAOTVBOX_HARDWARE_PROFILE: "auto",
        BAOTVBOX_HOST_DEVICE_ROOT: hostDeviceRoot,
        BAOTVBOX_HOST_RUN_ROOT: hostRunRoot,
        BAOTVBOX_RUNTIME_SETTINGS_FILE: join(tempDir, "missing-runtime.env"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        PROFILE_LOG: profileLog
      },
      timeout: 5_000
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    // 有 DRM 也保持纯服务模式；声卡桥接保留给音频诊断，显示设备不再链接。
    expect(readFileSync(profileLog, "utf8")).toBe("web-only");
    expect(readFileSync(join(containerDeviceRoot, "snd/controlC0"), "utf8")).toBe("alsa");
    expect(result.stderr).toContain("最终生效结果=web-only");
    expect(result.stderr).toContain("纯 API 网关模式");
    // DRM 设备即使存在也不再链接进容器；只桥接音频与输入设备。
    expect(existsSync(join(containerDeviceRoot, "dri", "card0"))).toBe(false);
  });
});
