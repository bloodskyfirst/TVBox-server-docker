import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const dockerfile = readFileSync(resolve(rootDir, "Dockerfile"), "utf8");
const releaseDockerfile = readFileSync(resolve(rootDir, "Dockerfile.release"), "utf8");
const androidDockerfile = readFileSync(resolve(rootDir, "Dockerfile.android-spider"), "utf8");
const runtimeBaseDockerfile = readFileSync(resolve(rootDir, "Dockerfile.runtime-base"), "utf8");
const runtimeBaseScript = readFileSync(resolve(rootDir, "scripts/build-runtime-base.sh"), "utf8");
const ytDlpFetchScript = readFileSync(resolve(rootDir, "scripts/fetch-yt-dlp.sh"), "utf8");
const dockerIgnore = readFileSync(resolve(rootDir, ".dockerignore"), "utf8");
const androidSpiderVersion = readFileSync(resolve(rootDir, "android-spider-bridge/VERSION"), "utf8").trim();
const gradleWrapper = readFileSync(resolve(rootDir, "android-spider-bridge/gradle/wrapper/gradle-wrapper.properties"), "utf8");
const bridgeNetworkPolicy = readFileSync(
  resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/BridgeNetworkPolicy.java"),
  "utf8"
);
const bridgeSettings = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/BridgeSettings.java"), "utf8");
const bridgeService = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderBridgeService.java"), "utf8");
const bridgeHttpServer = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/BridgeHttpServer.java"), "utf8");
const spiderRuntime = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderRuntime.java"), "utf8");
const spiderInteractionActivity = readFileSync(
  resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderInteractionActivity.java"),
  "utf8"
);
const spiderInteractionManager = readFileSync(
  resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderInteractionManager.java"),
  "utf8"
);
const catVodProxy = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/github/catvod/Proxy.java"), "utf8");
const spiderCrashCircuitBreaker = readFileSync(
  resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderCrashCircuitBreaker.java"),
  "utf8"
);
const spiderExecutionGuard = readFileSync(
  resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/SpiderExecutionGuard.java"),
  "utf8"
);
const spiderInitRc = readFileSync(resolve(rootDir, "android-spider-bridge/docker/baotvbox-spider.rc"), "utf8");
const spiderControlBridge = readFileSync(resolve(rootDir, "android-spider-bridge/docker/baotvbox-control-bridge.sh"), "utf8");
const dockerDnsResolver = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/baotvbox/spiderbridge/DockerDnsResolver.java"), "utf8");
const spiderDebugCompat = readFileSync(resolve(rootDir, "android-spider-bridge/app/src/main/java/com/github/catvod/crawler/SpiderDebug.java"), "utf8");
const packageJson = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
};
const containerEntrypointScript = readFileSync(resolve(rootDir, "scripts/container-entrypoint.sh"), "utf8");
const stages = dockerfile.split(/\n(?=FROM )/);
const buildStage = stages.find((stage) => stage.includes(" AS build")) ?? "";
const prodDepsStage = stages.find((stage) => stage.includes(" AS prod-deps")) ?? "";
const ytDlpDownloadBaseStage = stages.find((stage) => stage.includes(" AS yt-dlp-download-base")) ?? "";
const ytDlpDownloadStage = stages.find((stage) => / AS yt-dlp-download\r?\n/.test(stage)) ?? "";
const runtimeBaseStage = stages.find((stage) => stage.includes(" AS runtime-base")) ?? "";
const amd64RuntimeStage = stages.find((stage) => stage.includes(" AS runtime-amd64")) ?? "";
const arm64RuntimeStage = stages.find((stage) => stage.includes(" AS runtime-arm64")) ?? "";
const finalRuntimeStage = stages.find((stage) => stage.includes("runtime-${TARGETARCH} AS runtime")) ?? "";
const runtimeStage = [runtimeBaseStage, amd64RuntimeStage, finalRuntimeStage].join("\n");

describe("Dockerfile", () => {
  it("publishes Spider.action support under an Android Spider version newer than the legacy 0.1.2 image", () => {
    const [major, minor, patch] = androidSpiderVersion.split(".").map(Number);
    const versionCode = major * 10_000 + minor * 100 + patch;

    expect(spiderRuntime).toContain('"action".equals(operation)');
    expect(spiderRuntime).toContain("startActionOnMainThread");
    expect(spiderRuntime).toContain("activity.runOnUiThread(task)");
    expect(spiderRuntime).toContain("interactionManager.awaitInteraction(prepared, actionTask)");
    expect(spiderRuntime).not.toContain("Object actionResult = executeActionOnMainThread");
    expect(spiderRuntime).toContain('"play".equals(operation)');
    expect(spiderRuntime).toContain("executePlayerWithActivity");
    expect(spiderRuntime).toContain("interactionManager.preparePlayback(source.sourceKey)");
    expect(spiderRuntime).toContain("bindGlobalInitContext(loaded, context)");
    expect(spiderRuntime).not.toContain('initClass.getMethod("init", Context.class).invoke(null, targetContext)');
    expect(spiderRuntime).toContain("restoreApplicationContext");
    expect(spiderInteractionActivity).toContain("awaitCurrentAfter");
    expect(spiderInteractionActivity).toContain("instanceGeneration > previousGeneration");
    expect(spiderInteractionActivity).toContain("static boolean hasCurrent()");
    expect(spiderInteractionActivity).toContain("onWindowFocusChanged");
    expect(spiderInteractionActivity).toContain("lostWindowFocusSince");
    expect(spiderInteractionManager).toContain("SESSION_IDLE_TIMEOUT_MS");
    expect(spiderInteractionManager).toContain("expireSession(session)");
    expect(spiderInteractionManager).toContain("if (!SpiderInteractionActivity.hasCurrent())");
    expect(spiderInteractionManager).toContain("prepared.session.baselineFocusSequence");
    expect(spiderInteractionManager).toContain("FutureTask<Object> actionTask");
    expect(spiderInteractionManager).toContain("actionTask.isDone()");
    expect(spiderControlBridge).toContain("immersive_mode_confirmations");
    expect(spiderControlBridge).toContain('"confirmed"');
    expect(versionCode).toBeGreaterThan(102);
  });

  it("builds the Android Spider APK and installs it into an isolated ReDroid image", () => {
    expect(androidDockerfile).toContain("ARG ANDROID_SDK_PLATFORM=linux/amd64");
    expect(androidDockerfile).toMatch(/FROM --platform=\$\{ANDROID_SDK_PLATFORM\} ghcr\.io\/cirruslabs\/android-sdk:34@sha256:[a-f0-9]{64} AS apk-build/);
    expect(androidDockerfile).toContain("ARG ANDROID_NDK_VERSION=26.3.11579264");
    expect(androidDockerfile).toContain('sdkmanager --install "ndk;${ANDROID_NDK_VERSION}"');
    expect(gradleWrapper).toContain("networkTimeout=60000");
    // 预置 Gradle 发行包：构建不依赖联网下载，规避构建环境继承本地代理时拿到截断 zip。
    expect(existsSync(resolve(rootDir, "vendor/gradle/gradle-8.7-bin.zip"))).toBe(true);
    expect(existsSync(resolve(rootDir, "vendor/gradle/gradle-8.7-bin.zip.sha256"))).toBe(true);
    expect(androidDockerfile).toContain("COPY vendor/gradle/ /opt/gradle/");
    expect(androidDockerfile).toContain("distributionUrl=file\\\\:/opt/gradle/gradle-8.7-bin.zip");
    expect(androidDockerfile).toContain("./gradlew --no-daemon :app:assembleRelease");
    expect(androidDockerfile).toContain("ARG TARGETARCH");
    expect(androidDockerfile).toMatch(/FROM --platform=linux\/amd64 erstt\/redroid:12\.0\.0_houdini_WSA@sha256:[a-f0-9]{64} AS runtime-amd64/);
    expect(androidDockerfile).toMatch(/FROM --platform=linux\/arm64 redroid\/redroid:12\.0\.0_64only-latest@sha256:[a-f0-9]{64} AS runtime-arm64/);
    expect(androidDockerfile).toContain("FROM runtime-${TARGETARCH} AS runtime");
    expect(androidDockerfile).toContain('"ro.enable.native.bridge.exec64=1"');
    expect(androidDockerfile).toContain('"ro.dalvik.vm.native.bridge=libhoudini.so"');
    expect(androidDockerfile).toContain("--chown=0:0 --chmod=0755");
    expect(androidDockerfile).toContain("/system/app/BaoTvBoxSpiderBridge/BaoTvBoxSpiderBridge.apk");
    expect(androidDockerfile).toContain("/system/etc/init/baotvbox-spider.rc");
    expect(dockerIgnore).toContain("android-spider-bridge/.gradle");
    expect(dockerIgnore).toContain("android-spider-bridge/app/build");
  });

  it("installs the controlled Android network policy before loading third-party Spider code", () => {
    expect(bridgeService.indexOf("BridgeNetworkPolicy.install(getApplicationContext())")).toBeLessThan(bridgeService.indexOf("new SpiderRuntime"));
    expect(bridgeService).toContain("new Thread(this::initializeBridge");
    expect(bridgeService).toContain("initializationThread.interrupt()");
    expect(bridgeNetworkPolicy).toContain("ProxySelector.setDefault");
    expect(bridgeNetworkPolicy).toContain("new Proxy(Proxy.Type.HTTP, address)");
    expect(bridgeNetworkPolicy).toContain('System.setProperty("http.proxyHost", host)');
    expect(bridgeNetworkPolicy).toContain('System.setProperty("https.proxyHost", host)');
    expect(bridgeNetworkPolicy).toContain('"127.0.0.1".equals(host)');
    expect(bridgeNetworkPolicy).toContain('"::1".equals(host)');
    expect(bridgeSettings).toContain('PROXY_BASE_URL = "http://" + readEgressHost() + ":" + readBridgeGatewayPort()');
    expect(bridgeNetworkPolicy).toContain("controlled-proxy");
    expect(spiderInitRc).toContain("baotvbox-spider-control");
    expect(spiderControlBridge).toContain("settings put global http_proxy");
    expect(androidDockerfile).toContain("/system/bin/baotvbox-control-bridge");
  });

  it("allows direct public Spider traffic while keeping private networks unreachable", () => {
    expect(spiderControlBridge).toContain('NETWORK_POLICY_READY_PROPERTY="sys.baotvbox.spider.network_policy_ready"');
    expect(spiderControlBridge).toContain("prepare_public_network_policy");
    expect(spiderControlBridge).toContain("/system/bin/ip route replace blackhole");
    expect(spiderControlBridge).toContain("10.0.0.0/8");
    expect(spiderControlBridge).toContain("172.16.0.0/12");
    expect(spiderControlBridge).toContain("192.168.0.0/16");
    expect(spiderControlBridge).toContain('table "${NETWORK_ROUTE_TABLE}"');
    expect(spiderControlBridge).toContain('setprop "${NETWORK_POLICY_READY_PROPERTY}" 1');
    expect(spiderControlBridge.indexOf("prepare_public_network_policy")).toBeLessThan(
      spiderControlBridge.lastIndexOf('setprop "${PERSISTENCE_READY_PROPERTY}" 1')
    );
  });

  it("prepares persisted Spider login directories before starting the Android app", () => {
    expect(spiderControlBridge).toContain("prepare_persistent_app_dirs");
    expect(spiderControlBridge).toContain("cmd package list packages -U com.baotvbox.spiderbridge");
    expect(spiderControlBridge).toContain("for directory in shared_prefs app_webview databases files");
    expect(spiderControlBridge).toContain('chown -R "${resolved_uid}:${resolved_uid}"');
    expect(spiderControlBridge).toContain('PERSIST_ROOT="/baotvbox-persist"');
    expect(spiderControlBridge).toContain('mount --bind "${persistent}" "${target}"');
    expect(spiderControlBridge).toContain("sys.baotvbox.spider.persistence_ready");
    expect(spiderControlBridge).toContain('if [ "${1:-}" = "supervise" ]');
    expect(spiderInitRc).toContain("/system/bin/baotvbox-control-bridge supervise");
  });

  it("keeps transient control locking outside the watched and persisted login directories", () => {
    expect(spiderControlBridge).toContain('LOCK_DIR="/data/local/tmp/baotvbox-control-bridge.lock"');
    expect(spiderControlBridge).not.toContain('LOCK_DIR="${CONTROL_DIR}/.handler-lock"');
    expect(spiderControlBridge).toContain('should_handle_event "$@" || exit 0');
    expect(spiderControlBridge).toContain(".handler-lock|result-*|screen-*|payload-*|command.work");
  });

  it("retries the controlled Android proxy during startup without adding a permanent polling loop", () => {
    expect(spiderControlBridge).toContain("retry_system_proxy");
    expect(spiderControlBridge).toContain('PROXY_SYNC_MAX_ATTEMPTS="30"');
    expect(spiderControlBridge).toContain('PROXY_SYNC_RETRY_SECONDS="2"');
    expect(spiderControlBridge).toContain('verified_proxy="$(/system/bin/settings get global http_proxy');
    expect(spiderControlBridge).toContain('verified_exclusion="$(/system/bin/settings get global global_http_proxy_exclusion_list');
    expect(spiderControlBridge).toContain('wait_for_configuration="${1:-0}"');
    expect(spiderControlBridge).toContain("retry_system_proxy 1 || true");
    expect(spiderControlBridge).toContain("controlled-proxy) handle_events 1");
    expect(spiderControlBridge).toContain("command) handle_events 0");
    expect(spiderControlBridge).toContain("exec /system/bin/inotifyd");
    expect(spiderControlBridge.indexOf("retry_system_proxy")).toBeLessThan(spiderControlBridge.indexOf("exec /system/bin/inotifyd"));
  });

  it("reports Android Spider ready only when its controlled egress is reachable", () => {
    expect(bridgeNetworkPolicy).toContain("assertEgressReachable()");
    expect(bridgeNetworkPolicy).toContain("DockerDnsResolver.resolveIpv4");
    expect(bridgeNetworkPolicy).toContain("socket.connect(resolveEgressAddress(true)");
    expect(bridgeHttpServer).toContain("BridgeNetworkPolicy.assertEgressReachable()");
    expect(bridgeHttpServer).toContain("Response.Status.SERVICE_UNAVAILABLE");
    expect(bridgeSettings).toContain("readDockerDnsServer()");
    expect(dockerDnsResolver).toContain("new DatagramSocket()");
    expect(dockerDnsResolver).toContain("DNS_PORT");
    expect(dockerDnsResolver).toContain("TYPE_A");
  });

  it("restarts a crashed Spider APK and quarantines the source that interrupted the process", () => {
    expect(spiderControlBridge).toContain("while true");
    expect(spiderControlBridge).toContain("pidof com.baotvbox.spiderbridge");
    expect(spiderControlBridge).toContain("am start-foreground-service -n com.baotvbox.spiderbridge/.SpiderBridgeService");
    expect(spiderControlBridge).not.toContain("am broadcast -a com.baotvbox.spiderbridge.START");
    expect(spiderInitRc).not.toContain("oneshot");
    expect(bridgeHttpServer).toContain("SpiderCrashCircuitBreaker");
    expect(bridgeHttpServer).toContain("crashCircuitBreaker.call(source.sourceKey, source.api, source.jar, operation");
    expect(spiderCrashCircuitBreaker).toContain("SharedPreferences");
    expect(spiderCrashCircuitBreaker).toContain("ACTIVE_SOURCE_KEY");
    expect(spiderCrashCircuitBreaker).toContain("ACTIVE_JAR_FINGERPRINT_KEY");
    expect(spiderCrashCircuitBreaker).toContain("quarantineKey(sourceKey");
    expect(spiderCrashCircuitBreaker).toContain("PLAYER_STABILITY_GRACE_MS");
    expect(spiderCrashCircuitBreaker).toContain('"play".equals(operation)');
    expect(spiderCrashCircuitBreaker).toContain("Build.SUPPORTED_ABIS");
    expect(spiderCrashCircuitBreaker).toContain("当前源疑似与 x86 Android Spider 兼容层不兼容");
    expect(spiderCrashCircuitBreaker).toContain("当前源导致 Android Spider 原生进程异常退出");
    expect(spiderCrashCircuitBreaker).toContain("Thread.setDefaultUncaughtExceptionHandler");
    expect(spiderCrashCircuitBreaker).toContain("ACTIVE_FAILURE_KEY");
    expect(spiderCrashCircuitBreaker).toContain("ACTIVE_LEASE_TIMEOUT_MS");
    expect(spiderCrashCircuitBreaker).toContain("retainsInteractionLease");
    // 看门狗归因竞态：时间戳标记 + 新鲜窗口，避免 kill 延迟窗口内下一个任务被误隔离。
    expect(spiderExecutionGuard).toContain("restartScheduled.get()");
    expect(spiderExecutionGuard).toContain("restartScheduled.compareAndSet(false, true)");
    expect(spiderExecutionGuard).toContain("SpiderCrashCircuitBreaker.markWatchdogRestart()");
    expect(spiderCrashCircuitBreaker).toContain("WATCHDOG_KILL_AT_KEY");
    expect(spiderCrashCircuitBreaker).toContain("WATCHDOG_MARK_FRESH_MS");
    expect(spiderCrashCircuitBreaker).toContain("watchdogInitiated");
    expect(spiderCrashCircuitBreaker).toContain("lease cleared without quarantine");
    expect(bridgeHttpServer).toContain('"/v1/spider/failure"');
    expect(bridgeHttpServer).toContain("describeFailure(source.sourceKey, source.api, source.jar)");
  });

  it("provides the standard TVBox local proxy probe on compatibility port 9978", () => {
    expect(bridgeSettings).toContain("COMPATIBILITY_PROXY_PORT = 9978");
    expect(bridgeService).toContain("compatibilityServer");
    expect(bridgeService).toContain("BridgeSettings.COMPATIBILITY_PROXY_PORT");
    expect(bridgeHttpServer).toContain("isCompatibilityProbe");
    expect(bridgeHttpServer).toContain('"ok"');
    expect(spiderRuntime).toContain("Proxy.set(BridgeSettings.COMPATIBILITY_PROXY_PORT)");
    expect(catVodProxy).toContain('? "http://127.0.0.1:"');
    expect(catVodProxy).toContain("BridgeSettings.COMPATIBILITY_PROXY_PORT");
  });

  it("reports a repository JAR that does not contain the configured Spider class", () => {
    expect(spiderRuntime).toContain("catch (ClassNotFoundException error)");
    expect(spiderRuntime).toContain("当前仓库引用的 Spider 类未包含在 JAR 中");
    expect(spiderRuntime).toContain("请更新仓库地址或 Spider JAR");
  });

  it("provides the CatVod SpiderDebug compatibility API required by current JARs", () => {
    expect(spiderDebugCompat).toContain("class SpiderDebug");
    expect(spiderDebugCompat).toContain("static void log(Throwable");
    expect(spiderDebugCompat).toContain("static void log(String");
  });

  it("ships the packaged audio device test excerpt in full and release images", () => {
    expect(dockerfile).toContain("COPY assets/audio ./assets/audio");
    expect(releaseDockerfile).toContain("COPY assets/audio ./assets/audio");
  });

  it("builds native Node and better-sqlite3 layers for each requested target platform", () => {
    expect(dockerfile).toContain("FROM node:22-bookworm-slim AS build");
    expect(dockerfile).toContain("FROM node:22-bookworm AS prod-deps");
    expect(runtimeBaseStage).toContain("FROM node:22-bookworm-slim AS runtime-base");
    expect(finalRuntimeStage).toContain("FROM runtime-${TARGETARCH} AS runtime");
    expect(dockerfile).not.toContain("ARG BAOTVBOX_IMAGE_PLATFORM=linux/amd64");
  });

  it("skips native install scripts in the build stage", () => {
    expect(buildStage).toContain("RUN npm ci --ignore-scripts");
    expect(buildStage).not.toContain("RUN npm prune");
  });

  it("installs production dependencies in a separate prebuilt dependency stage", () => {
    const npmCiIndex = prodDepsStage.indexOf("RUN npm ci --omit=dev --foreground-scripts");

    expect(prodDepsStage).not.toBe("");
    expect(npmCiIndex).toBeGreaterThanOrEqual(0);
    expect(prodDepsStage).not.toContain("clang");
    expect(runtimeStage).toContain("COPY --from=prod-deps /app/node_modules ./node_modules");
    expect(runtimeStage).not.toContain("COPY --from=build /app/node_modules ./node_modules");
    expect(runtimeStage).not.toContain("npm ci --omit=dev");
  });

  it("runs the compiled server bundle in production without tsx", () => {
    expect(packageJson.scripts?.build).toContain("npm run build:server");
    expect(packageJson.scripts?.build).toContain("vite build");
    expect(packageJson.scripts?.["build:server"]).toContain("dist/server/index.js");
    expect(packageJson.dependencies ?? {}).not.toHaveProperty("tsx");
    expect(packageJson.devDependencies ?? {}).toHaveProperty("tsx");
    expect(runtimeStage).toContain("COPY --from=build /app/dist ./dist");
    expect(runtimeStage).not.toContain("COPY --from=build /app/src ./src");
    expect(runtimeStage).not.toContain("COPY --from=build /app/tsconfig.json ./tsconfig.json");
    expect(containerEntrypointScript).toContain("node dist/server/index.js &");
    expect(containerEntrypointScript).not.toContain("npx tsx");
    expect(containerEntrypointScript).not.toContain("src/server/index.ts");
  });

  it("keeps frontend and build-only packages out of production dependencies", () => {
    const productionDependencies = packageJson.dependencies ?? {};
    const developmentDependencies = packageJson.devDependencies ?? {};
    const buildOnlyPackages = ["hls.js", "mpegts.js", "pinyin-ime", "react", "react-dom", "webworkify-webpack"];

    for (const packageName of buildOnlyPackages) {
      expect(productionDependencies).not.toHaveProperty(packageName);
      expect(developmentDependencies).toHaveProperty(packageName);
    }
  });

  it("keeps native addon build tools out of the final runtime stage", () => {
    expect(prodDepsStage).not.toContain("apt-get install");
    expect(runtimeStage).not.toContain("python3");
    expect(runtimeStage).not.toContain("make");
    expect(runtimeStage).not.toContain("g++");
  });

  it("packages a lean API-gateway runtime without local playback or display kiosk", () => {
    // 纯 API 网关：视频解码由客户端完成；ffmpeg 仅保留音频兜底转码。
    expect(runtimeStage).toContain("ffmpeg");
    expect(runtimeStage).toContain("evtest");
    expect(runtimeStage).toContain("v4l-utils");
    expect(runtimeStage).not.toContain("COPY config/mpv");
    expect(runtimeBaseStage).not.toMatch(/runtime_packages="[^"]*\bmpv\b/);
    expect(runtimeBaseStage).not.toMatch(/runtime_packages="[^"]*\bweston\b/);
    expect(runtimeBaseStage).not.toMatch(/runtime_packages="[^"]*\bchromium\b/);
    expect(runtimeStage).not.toContain("fonts-noto-cjk");
    expect(runtimeStage).not.toContain("COPY scripts/display-supervisor.sh");
    expect(runtimeStage).not.toContain("COPY scripts/start-hdmi-kiosk.sh");
    expect(runtimeStage).not.toContain("COPY config/mpv-input.conf");
    expect(runtimeStage).not.toContain("COPY config/mpv-control-overlay.lua");
    expect(releaseDockerfile).not.toContain("display-supervisor");
    expect(releaseDockerfile).not.toContain("start-hdmi-kiosk");
    expect(releaseDockerfile).not.toContain("mpv-input.conf");
    expect(runtimeStage).toContain("COPY scripts/container-entrypoint.sh ./scripts/container-entrypoint.sh");
    expect(runtimeStage).toContain('CMD ["./scripts/container-entrypoint.sh"]');
  });

  it("installs a pinned architecture-native yt-dlp runtime", () => {
    expect(ytDlpDownloadBaseStage).toContain("FROM --platform=$BUILDPLATFORM");
    expect(ytDlpDownloadStage).toContain("ARG YT_DLP_VERSION=2026.07.04");
    expect(ytDlpDownloadStage).toContain("yt-dlp_linux_aarch64");
    expect(ytDlpDownloadStage).toContain("yt-dlp_linux");
    expect(ytDlpDownloadStage).toContain("6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae");
    expect(ytDlpDownloadStage).toContain("b6ce97646773070d7a7ffd6bbbdcaecb47c48483909c54c915bf08a7a9b5e0b1");
    expect(ytDlpDownloadStage).toContain("ARG YT_DLP_GITHUB_PROXY=https://gh-proxy.com/");
    expect(ytDlpDownloadStage).toContain("--retry-all-errors");
    expect(ytDlpDownloadStage).toContain('"${YT_DLP_GITHUB_PROXY}${yt_dlp_url}"');
    expect(ytDlpDownloadStage).toContain("--speed-time 20");
    expect(runtimeBaseStage).toContain("COPY --from=yt-dlp-download /yt-dlp /usr/local/bin/yt-dlp");
    expect(runtimeBaseStage).toContain("/usr/local/bin/yt-dlp");
    expect(finalRuntimeStage).toContain("COPY config/yt-dlp.conf /etc/yt-dlp.conf");
  });

  it("keeps Chromium and its graphics libraries out of the API-gateway image", () => {
    expect(dockerfile).not.toContain("trim-chromium");
    expect(dockerfile).not.toContain("stable-chromium");
    expect(runtimeBaseStage).not.toMatch(/runtime_packages="[^"]*\bchromium\b/);
    expect(runtimeStage).not.toContain("libgtk-3-0");
    expect(runtimeStage).not.toContain("libnss3");
    expect(runtimeStage).not.toContain("libx11-6");
    expect(arm64RuntimeStage).toContain("FROM runtime-base AS runtime-arm64");
    expect(finalRuntimeStage).toContain("FROM runtime-${TARGETARCH} AS runtime");
  });

  it("uses an overridable Debian mirror for repeatable multi-platform builds", () => {
    expect(runtimeBaseStage).toContain("ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian");
    expect(runtimeBaseStage).toContain("ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security");
    expect(runtimeBaseStage).toContain("/etc/apt/sources.list.d/debian.sources");
  });

  it("never launches a local display kiosk from the container entrypoint", () => {
    expect(containerEntrypointScript).not.toContain("display-supervisor.sh");
    expect(containerEntrypointScript).not.toContain("start-hdmi-kiosk");
    expect(containerEntrypointScript).not.toContain("WAYLAND_DISPLAY");
    expect(containerEntrypointScript).not.toContain("build_default_mpv_args");
    expect(containerEntrypointScript).not.toContain("build_effective_mpv_args");
    // 本机 Kiosk、DRM 探测与遥控监听均已退役，入口脚本不得再出现对应函数或变量。
    expect(containerEntrypointScript).not.toContain("kiosk_enabled");
    expect(containerEntrypointScript).not.toContain("has_drm_card");
    expect(containerEntrypointScript).toContain("纯 API 网关");
  });

  it("terminates the Node server gracefully on container shutdown", () => {
    expect(containerEntrypointScript).toContain("terminate_child");
    expect(containerEntrypointScript).toContain('terminate_child "$server_pid" "server"');
    expect(containerEntrypointScript).not.toContain("display_supervisor_pid");
  });

  it("builds a self-hosted runtime base equivalent to the legacy Tencent CCR base", () => {
    // 基座必须包含分架构生产 node_modules：better-sqlite3 原生模块 amd64/arm64 不通用。
    expect(runtimeBaseDockerfile).toContain("FROM node:22-bookworm AS prod-deps");
    expect(runtimeBaseDockerfile).toContain("RUN npm ci --omit=dev --foreground-scripts");
    expect(runtimeBaseDockerfile).toContain("COPY --from=prod-deps /app/node_modules ./node_modules");
    expect(runtimeBaseDockerfile).toContain("FROM node:22-bookworm-slim AS runtime-base");
    // yt-dlp 版本与 sha256 必须与主 Dockerfile 对齐，避免基座与发版层能力不一致。
    for (const pinned of [
      "2026.07.04",
      "6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae",
      "b6ce97646773070d7a7ffd6bbbdcaecb47c48483909c54c915bf08a7a9b5e0b1"
    ]) {
      expect(runtimeBaseDockerfile).toContain(pinned);
      expect(dockerfile).toContain(pinned);
    }
    expect(runtimeBaseDockerfile).toContain("COPY --from=yt-dlp-download /yt-dlp /usr/local/bin/yt-dlp");
    // 预置优先：本机预下载的二进制命中 sha256 后直接 COPY，跳过 GitHub 慢下载。
    expect(runtimeBaseDockerfile).toContain("COPY vendor/yt-dlp/ /prebuilt-yt-dlp/");
    expect(runtimeBaseDockerfile).toContain("sha256sum --check --status");
    expect(runtimeBaseDockerfile).toContain('prebuilt="/prebuilt-yt-dlp/$yt_dlp_asset"');
    expect(runtimeBaseDockerfile).toContain('cp "$prebuilt" /yt-dlp');
    expect(runtimeBaseDockerfile).toContain('"${YT_DLP_GITHUB_PROXY}${yt_dlp_url}"');
    expect(runtimeBaseDockerfile).toContain('runtime_packages="ffmpeg ca-certificates curl evtest v4l-utils libasound2"');
    expect(runtimeBaseDockerfile).toContain("ENV NODE_ENV=production");
    expect(runtimeBaseDockerfile).toContain("WORKDIR /app");
    // 基座不含 dist：dist 由发版层 Dockerfile.release 覆盖，基座只提供依赖与运行时。
    expect(runtimeBaseDockerfile).not.toContain("COPY --from=build /app/dist");
  });

  it("pushes the runtime base as a multi-arch manifest and pins runtime-base.env atomically", () => {
    expect(runtimeBaseScript).toContain('-f "$RUNTIME_BASE_DOCKERFILE"');
    expect(runtimeBaseScript).toContain("--target runtime-base");
    expect(runtimeBaseScript).toContain('--platform "$IMAGE_PLATFORM"');
    expect(runtimeBaseScript).toContain("linux/amd64,linux/arm64");
    expect(runtimeBaseScript).toContain("--output=type=registry,oci-mediatypes=false");
    expect(runtimeBaseScript).toContain("buildx imagetools inspect");
    expect(runtimeBaseScript).toContain("/^[[:space:]]*Digest:[[:space:]]*sha256:/");
    expect(runtimeBaseScript).toContain("^sha256:[a-f0-9]{64}$");
    // 指纹计算必须与 package-fpk.sh / 测试一致，只统计生产依赖。
    expect(runtimeBaseScript).toContain("delete root.devDependencies");
    expect(runtimeBaseScript).toContain("value.dev !== true");
    expect(runtimeBaseScript).toContain("RUNTIME_BASE_IMAGE=${PINNED_IMAGE}");
    expect(runtimeBaseScript).toContain("RUNTIME_BASE_DEPENDENCY_SHA256=${DEPENDENCY_SHA256}");
    expect(runtimeBaseScript).toContain('mv "$TMP_CONFIG" "$RUNTIME_BASE_CONFIG"');
    expect(packageJson.scripts ?? {}).toHaveProperty("runtime-base:push");
  });

  it("keeps runtime settings compatibility while retiring local playback", () => {
    expect(containerEntrypointScript).toContain("BAOTVBOX_HARDWARE_PROFILE:-auto");
    expect(containerEntrypointScript).toContain("resolve_hardware_profile");
    expect(containerEntrypointScript).toContain("prepare_host_hardware");
    expect(containerEntrypointScript).toContain('export BAOTVBOX_HARDWARE_PROFILE="$resolved_hardware_profile"');
    expect(containerEntrypointScript).toContain("最终生效结果=");
    // 音频设备/驱动配置继续读取导出（音频诊断与测试音仍在使用）。
    expect(containerEntrypointScript).toContain("read_runtime_setting BAOTVBOX_MPV_AUDIO_DEVICE");
    expect(containerEntrypointScript).toContain("read_runtime_setting BAOTVBOX_MPV_AUDIO_DRIVER");
    // 显示会话、mpv 播放参数与遥控监听已退役：对应环境变量不得再注入。
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_DISPLAY_MODE");
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_DISPLAY_OUTPUT");
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_MPV_AUTOFIT");
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_MPV_HWDEC");
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_MPV_EXTRA_ARGS");
    expect(containerEntrypointScript).not.toContain("BAOTVBOX_REMOTE_DEVICE");
    expect(containerEntrypointScript).not.toContain("--input-conf=/app/config/mpv-input.conf");
    expect(containerEntrypointScript).not.toContain("--script=/app/config/mpv-control-overlay.lua");
  });

  it("pre-downloads yt-dlp locally with resume and sha256 verification", () => {
    expect(ytDlpFetchScript).toContain('ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"');
    expect(ytDlpFetchScript).toContain('DEST_DIR="${ROOT_DIR}/vendor/yt-dlp"');
    expect(ytDlpFetchScript).toContain('VERSION="2026.07.04"');
    expect(ytDlpFetchScript).toContain("6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae");
    expect(ytDlpFetchScript).toContain("b6ce97646773070d7a7ffd6bbbdcaecb47c48483909c54c915bf08a7a9b5e0b1");
    // 断点续传与多节点轮换，跨过国内链路的单次超时。
    expect(ytDlpFetchScript).toContain("-C -");
    expect(ytDlpFetchScript).toContain("yt-dlp_linux_aarch64");
    expect(ytDlpFetchScript).toContain('fetch_asset "yt-dlp_linux"');
    expect(ytDlpFetchScript).toContain('fetch_asset "yt-dlp_linux_aarch64"');
    expect(ytDlpFetchScript).toContain('sha256sum "$file"');
    // 已校验通过的文件跳过，保证可重复运行。
    expect(ytDlpFetchScript).toContain("[skip] $asset 已存在且 sha256 校验通过");
    expect(packageJson.scripts ?? {}).toHaveProperty("yt-dlp:fetch");
    // 预置目录不得被 .dockerignore 排除，否则 COPY 拿不到文件。
    expect(dockerIgnore).not.toMatch(/vendor\/yt-dlp/);
    expect(dockerIgnore).not.toMatch(/vendor/);
  });
});
