import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];

type HardwareFixture = {
  appDest: string;
  composePath: string;
  deviceRoot: string;
  procRoot: string;
  runRoot: string;
  tempDir: string;
};

function createFixture(): HardwareFixture {
  const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-hardware-"));
  const appDest = join(tempDir, "target");
  const dockerDir = join(appDest, "docker");
  const composePath = join(dockerDir, "docker-compose.yaml");
  const generatorPath = join(dockerDir, "generate-hardware-compose.sh");
  const deviceRoot = join(tempDir, "dev");
  const procRoot = join(tempDir, "proc");
  const runRoot = join(tempDir, "run");

  tempDirs.push(tempDir);
  mkdirSync(dockerDir, { recursive: true });
  mkdirSync(deviceRoot, { recursive: true });
  mkdirSync(procRoot, { recursive: true });
  mkdirSync(join(runRoot, "udev"), { recursive: true });
  copyFileSync(join(rootDir, "app/docker/docker-compose.yaml"), composePath);
  copyFileSync(join(rootDir, "app/docker/generate-hardware-compose.sh"), generatorPath);
  chmodSync(generatorPath, 0o755);

  return { appDest, composePath, deviceRoot, procRoot, runRoot, tempDir };
}

function addDevice(fixture: HardwareFixture, relativePath: string, directory = false): void {
  const path = join(fixture.deviceRoot, relativePath);
  if (directory) {
    mkdirSync(path, { recursive: true });
    return;
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
}

function runGenerator(fixture: HardwareFixture, env: Record<string, string> = {}): { compose: string; stderr: string } {
  const result = spawnSync("bash", [join(fixture.appDest, "docker/generate-hardware-compose.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      BAOTVBOX_IP_BINARY: join(fixture.tempDir, "missing-ip"),
      BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
      BAOTVBOX_PROC_ROOT: fixture.procRoot,
      BAOTVBOX_RUN_ROOT: fixture.runRoot,
      TRIM_APPDEST: fixture.appDest,
      ...env
    }
  });

  expect(result.status, result.stderr).toBe(0);
  return {
    compose: readFileSync(fixture.composePath, "utf8"),
    stderr: result.stderr
  };
}

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("FPK hardware-aware Compose validation", () => {
  it("persists the fnOS default-route LAN address for localhost remote QR generation", () => {
    const fixture = createFixture();
    const fakeIpPath = join(fixture.tempDir, "fake-ip");
    writeFileSync(
      fakeIpPath,
      `#!/bin/bash
if [ "$*" = "-4 route get 1.1.1.1" ]; then
  printf '%s\n' '1.1.1.1 via 192.168.0.1 dev eno1 src 192.168.0.200 uid 0'
fi
`
    );
    chmodSync(fakeIpPath, 0o755);

    const { compose, stderr } = runGenerator(fixture, { BAOTVBOX_IP_BINARY: fakeIpPath });
    const composeEnv = readFileSync(join(fixture.appDest, "docker/.env"), "utf8");

    expect(compose).toContain("BAOTVBOX_REMOTE_HOST=${baotvbox_host_lan_address:-}");
    expect(composeEnv).toContain("baotvbox_host_lan_address=192.168.0.200");
    expect(stderr).toContain("宿主局域网=192.168.0.200");
  });

  it("keeps a universal Compose definition when the host has no local display devices", () => {
    const fixture = createFixture();
    const originalCompose = readFileSync(fixture.composePath, "utf8");
    const { compose, stderr } = runGenerator(fixture);

    expect(compose).toBe(originalCompose);
    expect(compose).toContain("BAOTVBOX_HARDWARE_PROFILE=auto");
    expect(compose).toContain("/dev:/host/dev");
    expect(compose).toContain("/run:/host/run:ro");
    expect(stderr).toContain("探测结果=web-only");
  });

  it("mounts host ALSA status read-only only when /proc/asound is available", () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.procRoot, "asound"), { recursive: true });

    const { compose, stderr } = runGenerator(fixture);

    expect(compose).toContain(`      - ${fixture.procRoot}/asound:/host/proc/asound:ro`);
    expect(compose).not.toContain(`${fixture.procRoot}:/host/proc`);
    expect(compose).toContain("BAOTVBOX_HOST_ASOUND_ROOT=/host/proc/asound");
    expect(stderr).toContain("ALSA状态=有");
    expect(statSync(fixture.composePath).mode & 0o777).toBe(0o644);
  });

  it("does not add a broken ALSA proc mount when the host has no sound subsystem", () => {
    const fixture = createFixture();

    const { compose, stderr } = runGenerator(fixture);

    expect(compose).not.toContain(":/host/proc/asound:ro");
    expect(stderr).toContain("ALSA状态=无");
  });

  it("removes a stale ALSA proc mount after the host sound subsystem disappears", () => {
    const fixture = createFixture();
    const asoundRoot = join(fixture.procRoot, "asound");
    mkdirSync(asoundRoot, { recursive: true });
    expect(runGenerator(fixture).compose).toContain(`${asoundRoot}:/host/proc/asound:ro`);

    rmSync(asoundRoot, { recursive: true });
    const { compose } = runGenerator(fixture);

    expect(compose).not.toContain(":/host/proc/asound:ro");
  });

  it("reports fbdev-only hosts as web-only without rewriting the universal Compose", () => {
    const fixture = createFixture();
    const originalCompose = readFileSync(fixture.composePath, "utf8");
    addDevice(fixture, "fb0");
    addDevice(fixture, "snd", true);

    const { compose, stderr } = runGenerator(fixture);

    expect(compose).toBe(originalCompose);
    expect(stderr).toContain("探测结果=web-only");
    expect(stderr).toContain("纯 API 网关模式");
  });

  it("keeps DRM hosts in web-only mode because video decoding moved to clients", () => {
    const fixture = createFixture();
    const originalCompose = readFileSync(fixture.composePath, "utf8");
    addDevice(fixture, "dri/card0");

    const { compose, stderr } = runGenerator(fixture);

    expect(compose).toBe(originalCompose);
    expect(stderr).toContain("探测结果=web-only");
    expect(stderr).toContain("容器启动时将再次校验实际生效状态");
  });

  it("stays in web-only mode when DRM exists without the udev runtime", () => {
    const fixture = createFixture();
    addDevice(fixture, "dri/card0");
    rmSync(join(fixture.runRoot, "udev"), { recursive: true });

    const { compose, stderr } = runGenerator(fixture);

    expect(compose).toContain("BAOTVBOX_HARDWARE_PROFILE=auto");
    expect(stderr).toContain("探测结果=web-only");
    expect(stderr).toContain("udev=无");
  });

  it("writes the successful detection result to the fnOS lifecycle log", () => {
    const fixture = createFixture();
    const lifecycleLog = join(fixture.tempDir, "lifecycle.log");
    addDevice(fixture, "dri/card0");
    addDevice(fixture, "snd", true);
    addDevice(fixture, "input", true);

    writeFileSync(lifecycleLog, "已有安装日志\n");
    const { compose } = runGenerator(fixture, {
      TRIM_TEMP_LOGFILE: lifecycleLog
    });
    const report = readFileSync(lifecycleLog, "utf8");

    expect(compose).toContain("BAOTVBOX_HARDWARE_PROFILE=auto");
    expect(compose).not.toContain("SYS_TTY_CONFIG");
    expect(compose).toContain("device_cgroup_rules:");
    expect(report).toContain("已有安装日志");
    expect(report).toContain("[lifecycle:hardware]");
    expect(report).toContain("宿主架构=");
    expect(report).toContain("探测结果=web-only");
    expect(report).toContain("声音=有");
    expect(report).toContain("输入=有");
    expect(report).not.toContain("tty2=");
  });

  it("is idempotent when hardware validation runs repeatedly", () => {
    const fixture = createFixture();
    addDevice(fixture, "dri/card0");
    addDevice(fixture, "input", true);

    const firstCompose = runGenerator(fixture).compose;
    const secondCompose = runGenerator(fixture).compose;

    expect(secondCompose).toBe(firstCompose);
  });

  it("keeps Android Spider disabled by default and enables it only when selected", () => {
    const fixture = createFixture();

    const disabled = runGenerator(fixture).compose;
    expect(disabled).toContain("docker-compose.android-${wizard_android_spider_enabled:-0}.yaml");
    expect(disabled).toContain("BAOTVBOX_ANDROID_SPIDER_ENABLED=${wizard_android_spider_enabled:-0}");
    expect(disabled).toContain("BAOTVBOX_ANDROID_SPIDER_URL=http://baotvbox-drpy-egress:5761");
    expect(disabled).toContain("  android_runtime:\n    internal: false");

    const mainService = disabled.slice(disabled.indexOf("  baotvbox:\n"), disabled.indexOf("  baotvbox-drpy:\n"));
    const egressStart = disabled.indexOf("  baotvbox-drpy-egress:\n");
    const egressService = disabled.slice(egressStart, disabled.indexOf("\nvolumes:\n", egressStart));
    expect(mainService).not.toContain("android_runtime");
    expect(egressService).toContain("      - BAOTVBOX_ANDROID_EGRESS_PORT=5760");
    expect(egressService).toContain("      - BAOTVBOX_ANDROID_BRIDGE_GATEWAY_PORT=5761");
    expect(egressService).toContain("      - android_runtime");

    const androidCompose = readFileSync(join(rootDir, "app/docker/docker-compose.android-1.yaml"), "utf8");
    expect(androidCompose).toContain("androidboot.redroid_net_ndns=1");
    expect(androidCompose).toContain("androidboot.redroid_net_dns1=127.0.0.11");
    expect(androidCompose).toContain("getprop sys.baotvbox.spider.network_policy_ready");

    addDevice(fixture, "binderfs/binder-control");
    const enabledResult = runGenerator(fixture, { wizard_android_spider_enabled: "1" });
    expect(enabledResult.compose).toBe(disabled);
    expect(enabledResult.stderr).toContain("AndroidSpider=启用");
    expect(enabledResult.stderr).toContain("AndroidBinder=有");

    const disabledAgain = runGenerator(fixture, { wizard_android_spider_enabled: "0" });
    expect(disabledAgain.compose).toBe(disabled);
    expect(disabledAgain.stderr).toContain("AndroidSpider=关闭");
  });

  it("persists the Android Spider selection for Docker project rebuilds without wizard variables", () => {
    const fixture = createFixture();
    const composeEnvPath = join(fixture.appDest, "docker/.env");
    addDevice(fixture, "binderfs/binder-control");

    runGenerator(fixture, { wizard_android_spider_enabled: "1" });
    expect(readFileSync(composeEnvPath, "utf8")).toBe("wizard_android_spider_enabled=1\n");

    // 飞牛 Docker 项目管理单独执行“构建”时不会再传应用向导变量，已保存的选择不能因此回退为默认关闭。
    runGenerator(fixture);
    expect(readFileSync(composeEnvPath, "utf8")).toBe("wizard_android_spider_enabled=1\n");

    runGenerator(fixture, { wizard_android_spider_enabled: "0" });
    expect(readFileSync(composeEnvPath, "utf8")).toBe("wizard_android_spider_enabled=0\n");
  });

  it("rejects Android Spider when the host kernel exposes no binder support", () => {
    const fixture = createFixture();
    // 单个残留 binder 节点不能满足 ReDroid 的 binder/hwbinder/vndbinder 需求。
    addDevice(fixture, "binder");
    const result = spawnSync("bash", [join(fixture.appDest, "docker/generate-hardware-compose.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
        BAOTVBOX_PROC_ROOT: fixture.procRoot,
        BAOTVBOX_RUN_ROOT: fixture.runRoot,
        TRIM_APPDEST: fixture.appDest,
        wizard_android_spider_enabled: "1"
      }
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("宿主机未检测到 binder/binderfs");
  });

  it("leaves an invalid Compose untouched and reports a lifecycle error", () => {
    const fixture = createFixture();
    const errorLog = join(fixture.tempDir, "lifecycle-error.log");
    const invalidCompose = readFileSync(fixture.composePath, "utf8").replace(
      "      - BAOTVBOX_HARDWARE_PROFILE=auto\n",
      "      - BAOTVBOX_HARDWARE_PROFILE=web-only\n"
    );
    writeFileSync(fixture.composePath, invalidCompose);

    const result = spawnSync("bash", [join(fixture.appDest, "docker/generate-hardware-compose.sh")], {
      env: {
        ...process.env,
        BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
        BAOTVBOX_PROC_ROOT: fixture.procRoot,
        BAOTVBOX_RUN_ROOT: fixture.runRoot,
        TRIM_APPDEST: fixture.appDest,
        TRIM_TEMP_LOGFILE: errorLog
      }
    });

    expect(result.status).toBe(1);
    expect(readFileSync(fixture.composePath, "utf8")).toBe(invalidCompose);
    expect(readFileSync(errorLog, "utf8")).toContain("Docker Compose 未启用容器内自动硬件探测");
  });
});

describe.each(["install_callback", "upgrade_callback", "config_callback"])("cmd/%s", (scriptName) => {
  it("reports host hardware after fnOS installs files or changes configuration", () => {
    const fixture = createFixture();
    const lifecycleLog = join(fixture.tempDir, `${scriptName}.log`);
    const originalCompose = readFileSync(fixture.composePath, "utf8");
    addDevice(fixture, "dri/card0");

    execFileSync("bash", [join(rootDir, "cmd", scriptName)], {
      env: {
        ...process.env,
        BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
        BAOTVBOX_PROC_ROOT: fixture.procRoot,
        BAOTVBOX_RUN_ROOT: fixture.runRoot,
        TRIM_APPDEST: fixture.appDest,
        TRIM_TEMP_LOGFILE: lifecycleLog
      }
    });

    expect(readFileSync(fixture.composePath, "utf8")).toBe(originalCompose);
    const persisted = readFileSync(lifecycleLog, "utf8");
    expect(persisted).toContain(`[lifecycle:${scriptName.replace("_callback", "")}] 阶段=callback; 开始`);
    expect(persisted).toContain("探测结果=web-only");
    expect(persisted).toContain("已完成硬件探测与 Compose 校验，等待 fnOS 编排容器");
  });
});

describe.each(["install_init", "upgrade_init"])("cmd/%s", (scriptName) => {
  it("accepts the real FPK layout before fnOS extracts app.tgz", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-init-"));
    const packageRoot = join(tempDir, "package");
    const lifecycleLog = join(tempDir, `${scriptName}.log`);
    const appDest = join(tempDir, "target-not-deployed");
    tempDirs.push(tempDir);
    cpSync(join(rootDir, "cmd"), join(packageRoot, "cmd"), { recursive: true });
    // fnpack 的真实安装包只有 app.tgz；install_init/upgrade_init 执行时还没有同级 app 目录。
    writeFileSync(join(packageRoot, "app.tgz"), "packed application placeholder");

    execFileSync("bash", [join(packageRoot, "cmd", scriptName)], {
      env: {
        ...process.env,
        TRIM_APPDEST: appDest,
        TRIM_TEMP_LOGFILE: lifecycleLog
      }
    });

    const action = scriptName.replace("_init", "");
    const persisted = readFileSync(lifecycleLog, "utf8");
    expect(persisted).toContain(`[lifecycle:${action}] 阶段=init; 开始`);
    expect(persisted).toContain("宿主架构=");
    expect(persisted).toContain("阶段=init; 完成; 等待 fnOS 部署");
    expect(persisted).not.toContain("硬件自适配探测脚本不存在或不可执行");
  });
});

describe("cmd/config_init", () => {
  it("prepares the deployed Compose before fnOS recreates containers", () => {
    const fixture = createFixture();
    const lifecycleLog = join(fixture.tempDir, "config_init.log");
    mkdirSync(join(fixture.procRoot, "asound"), { recursive: true });

    execFileSync("bash", [join(rootDir, "cmd/config_init")], {
      env: {
        ...process.env,
        BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
        BAOTVBOX_PROC_ROOT: fixture.procRoot,
        BAOTVBOX_RUN_ROOT: fixture.runRoot,
        TRIM_APPDEST: fixture.appDest,
        TRIM_TEMP_LOGFILE: lifecycleLog
      }
    });

    const compose = readFileSync(fixture.composePath, "utf8");
    expect(compose).toContain(`      - ${fixture.procRoot}/asound:/host/proc/asound:ro`);
    const persisted = readFileSync(lifecycleLog, "utf8");
    expect(persisted).toContain("[lifecycle:config] 阶段=init; 开始");
    expect(persisted).toContain("宿主架构=");
    expect(persisted).toContain("探测结果=web-only");
    expect(persisted).toContain("阶段=init; 完成; 已在容器创建前完成硬件 Compose 生成");
  });
});

describe("FPK lifecycle failures", () => {
  it("records the failed command, line and status when install validation cannot start", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-lifecycle-failure-"));
    const appDest = join(tempDir, "missing-app");
    const isolatedCmdDir = join(tempDir, "cmd");
    const lifecycleLog = join(tempDir, "install-failure.log");
    tempDirs.push(tempDir);
    cpSync(join(rootDir, "cmd"), isolatedCmdDir, { recursive: true });

    const result = spawnSync("bash", [join(isolatedCmdDir, "install_callback")], {
      encoding: "utf8",
      env: {
        ...process.env,
        TRIM_APPDEST: appDest,
        TRIM_TEMP_LOGFILE: lifecycleLog
      }
    });

    expect(result.status).toBe(1);
    const persisted = readFileSync(lifecycleLog, "utf8");
    expect(persisted).toContain("[lifecycle:hardware] 硬件自适配探测脚本不存在或不可执行");
    expect(persisted).toMatch(/\[lifecycle:install\] 阶段=callback; 失败; 状态码=1; 行=\d+; 命令=/);
  });
});

describe("cmd/main start", () => {
  it("rescans and reports hardware on every app start after a host reboot or kernel upgrade", () => {
    const fixture = createFixture();
    const lifecycleLog = join(fixture.tempDir, "start.log");
    addDevice(fixture, "dri/card0");

    execFileSync("bash", [join(rootDir, "cmd/main"), "start"], {
      env: {
        ...process.env,
        BAOTVBOX_DEVICE_ROOT: fixture.deviceRoot,
        BAOTVBOX_PROC_ROOT: fixture.procRoot,
        BAOTVBOX_RUN_ROOT: fixture.runRoot,
        TRIM_APPDEST: fixture.appDest,
        TRIM_TEMP_LOGFILE: lifecycleLog
      }
    });

    expect(readFileSync(fixture.composePath, "utf8")).toContain("BAOTVBOX_HARDWARE_PROFILE=auto");
    expect(readFileSync(lifecycleLog, "utf8")).toContain("探测结果=web-only");
  });
});
