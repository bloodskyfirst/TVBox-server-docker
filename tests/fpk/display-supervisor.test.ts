import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];
const runningProcesses: ChildProcess[] = [];

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, "utf8");
  chmodSync(path, 0o755);
}

function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(25);
  }
  throw new Error(message);
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  await new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
}

afterEach(async () => {
  for (const child of runningProcesses.splice(0)) {
    await stopProcess(child);
  }
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

interface DisplaySupervisorFixture {
  drmRoot: string;
  processLog: string;
  runtimeSettingsFile: string;
  scriptsDir: string;
  tempDir: string;
}

function createFixture(): DisplaySupervisorFixture {
  const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-display-supervisor-"));
  const drmRoot = join(tempDir, "drm");
  const scriptsDir = join(tempDir, "scripts");
  const processLog = join(tempDir, "process.log");
  const runtimeSettingsFile = join(tempDir, "runtime-settings.env");
  mkdirSync(drmRoot, { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });
  tempDirs.push(tempDir);

  writeExecutable(
    join(scriptsDir, "start-hdmi-kiosk.sh"),
    `#!/bin/bash
printf 'start:%s:force=%s\n' "\${BAOTVBOX_DISPLAY_OUTPUT:-}" "\${BAOTVBOX_DISPLAY_FORCE:-0}" >> "$PROCESS_LOG"
if [ -n "\${KIOSK_EXIT_CODE:-}" ]; then
  exit "$KIOSK_EXIT_CODE"
fi
trap 'printf "stop:%s\\n" "\${BAOTVBOX_DISPLAY_OUTPUT:-}" >> "$PROCESS_LOG"; exit 0' INT TERM
while true; do sleep 0.05; done
`
  );

  return { drmRoot, processLog, runtimeSettingsFile, scriptsDir, tempDir };
}

function writeConnector(fixture: DisplaySupervisorFixture, name: string, status: "connected" | "disconnected", modes: string[] = [], edidBytes = 0): void {
  const connectorDir = join(fixture.drmRoot, name);
  mkdirSync(connectorDir, { recursive: true });
  writeFileSync(join(connectorDir, "status"), `${status}\n`, "utf8");
  writeFileSync(join(connectorDir, "modes"), modes.length > 0 ? `${modes.join("\n")}\n` : "", "utf8");
  writeFileSync(join(connectorDir, "edid"), Buffer.alloc(edidBytes));
}

function runSupervisor(fixture: DisplaySupervisorFixture, overrides: NodeJS.ProcessEnv = {}) {
  let stderr = "";
  const child = spawn("bash", [join(rootDir, "scripts/display-supervisor.sh")], {
    cwd: fixture.tempDir,
    env: {
      ...process.env,
      BAOTVBOX_DISPLAY_DISCONNECT_POLLS: "2",
      BAOTVBOX_DISPLAY_POLL_SECONDS: "0.05",
      BAOTVBOX_DRM_SYS_CLASS_ROOT: fixture.drmRoot,
      BAOTVBOX_KIOSK_SCRIPT: join(fixture.scriptsDir, "start-hdmi-kiosk.sh"),
      BAOTVBOX_KIOSK_RETRY_SECONDS: "0.05",
      BAOTVBOX_RUNTIME_SETTINGS_FILE: fixture.runtimeSettingsFile,
      BAOTVBOX_STOP_WAIT_ATTEMPTS: "20",
      PROCESS_LOG: fixture.processLog,
      ...overrides
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  runningProcesses.push(child);
  return { child, stderr: () => stderr };
}

describe("display supervisor", () => {
  it("keeps the kiosk stopped when only an untrusted Unknown connector is reported as connected", async () => {
    const fixture = createFixture();
    writeConnector(fixture, "card0-Unknown-1", "connected", ["800x600"]);
    writeConnector(fixture, "card1-HDMI-A-1", "disconnected");

    const running = runSupervisor(fixture);
    await waitUntil(() => running.stderr().includes("等待可信显示器连接"), "未记录等待显示器状态");

    expect(readText(fixture.processLog)).toBe("");
    expect(running.stderr()).toContain("等待可信显示器连接");
  });

  it("prefers a real HDMI connector, starts on connection and stops after a stable disconnect", async () => {
    const fixture = createFixture();
    writeConnector(fixture, "card0-Unknown-1", "connected", ["800x600"]);
    writeConnector(fixture, "card1-HDMI-A-1", "connected", ["2560x1440", "1920x1080"], 256);

    const running = runSupervisor(fixture);
    await waitUntil(() => readText(fixture.processLog).includes("start:HDMI-A-1:force=0"), "真实 HDMI 接口连接后未启动 Kiosk");
    expect(running.stderr()).toContain("检测到可信显示输出 HDMI-A-1，启动本机显示进程");

    writeConnector(fixture, "card1-HDMI-A-1", "disconnected");
    await waitUntil(() => readText(fixture.processLog).includes("stop:HDMI-A-1"), "HDMI 接口稳定断开后未停止 Kiosk");
    expect(running.stderr()).toContain("显示输出 HDMI-A-1 已稳定断开，停止本机显示进程；Web 后端继续运行");
  });

  it("does not force a stale automatic output but allows a user-selected output to start explicitly", async () => {
    const automaticFixture = createFixture();
    writeConnector(automaticFixture, "card1-HDMI-A-1", "disconnected");
    writeFileSync(automaticFixture.runtimeSettingsFile, "BAOTVBOX_DISPLAY_OUTPUT=HDMI-A-1\nBAOTVBOX_DISPLAY_OUTPUT_SOURCE=auto\n", "utf8");
    const automatic = runSupervisor(automaticFixture);
    await delay(200);
    expect(readText(automaticFixture.processLog)).toBe("");
    await stopProcess(automatic.child);

    const manualFixture = createFixture();
    writeConnector(manualFixture, "card1-HDMI-A-1", "disconnected");
    writeFileSync(manualFixture.runtimeSettingsFile, "BAOTVBOX_DISPLAY_OUTPUT=HDMI-A-1\nBAOTVBOX_DISPLAY_OUTPUT_SOURCE=user\n", "utf8");
    runSupervisor(manualFixture);

    await waitUntil(() => readText(manualFixture.processLog).includes("start:HDMI-A-1:force=1"), "用户显式选择的接口未强制启动 Kiosk");
  });

  it("retries a failed display stack without exiting the supervisor", async () => {
    const fixture = createFixture();
    writeConnector(fixture, "card1-HDMI-A-1", "connected", ["1920x1080"], 256);

    const running = runSupervisor(fixture, { KIOSK_EXIT_CODE: "7" });
    await waitUntil(() => readText(fixture.processLog).split("start:HDMI-A-1").length >= 3, "显示进程失败后未重试");

    expect(running.child.exitCode).toBeNull();
    expect(running.stderr()).toContain("显示进程退出; 状态码=7; 主服务保持运行");
  });
});
