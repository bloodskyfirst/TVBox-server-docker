import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const rootDir = resolve(import.meta.dirname, "../..");
const buildDir = join(rootDir, "dist-fpk");

interface WizardField {
  field: string;
  label: string;
  rules?: Array<{ required?: boolean }>;
}

interface WizardStep {
  items: Array<Partial<WizardField>>;
}

function readWizardFields(fileName: "config" | "install"): WizardField[] {
  const steps = JSON.parse(readFileSync(join(rootDir, `wizard/${fileName}`), "utf8")) as WizardStep[];
  return steps.flatMap((step) => step.items).filter((item): item is WizardField => typeof item.field === "string" && typeof item.label === "string");
}

function readAppVersion(): string {
  return readPackageVersion();
}

function readManifestTemplate(): string {
  return readFileSync(join(rootDir, "manifest.template"), "utf8");
}

function readAndroidSpiderVersion(): string {
  return readFileSync(join(rootDir, "android-spider-bridge/VERSION"), "utf8").trim();
}

function readPackageVersion(): string {
  return JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")).version as string;
}

function readPackageLockVersions(): string[] {
  const packageLock = JSON.parse(readFileSync(join(rootDir, "package-lock.json"), "utf8"));
  return [packageLock.version, packageLock.packages?.[""]?.version];
}

function readPngSize(path: string): { height: number; width: number } {
  const buffer = readFileSync(path);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  };
}

function readComposeServiceNames(contents: string): string[] {
  const servicesStart = contents.indexOf("services:\n");
  if (servicesStart < 0) {
    return [];
  }
  const remainder = contents.slice(servicesStart + "services:\n".length);
  const nextTopLevel = remainder.search(/\n[a-zA-Z][a-zA-Z0-9_-]*:\s*(?:\n|$)/);
  const services = nextTopLevel < 0 ? remainder : remainder.slice(0, nextTopLevel);
  return Array.from(services.matchAll(/^ {2}([a-zA-Z0-9][a-zA-Z0-9_-]*):\s*$/gm), (match) => match[1]);
}

function readInitialComposeServices(androidSpiderEnabled: "0" | "1"): string[] {
  const dockerDir = join(rootDir, "app/docker");
  const baseCompose = readFileSync(join(dockerDir, "docker-compose.yaml"), "utf8");
  const androidCompose = readFileSync(join(dockerDir, `docker-compose.android-${androidSpiderEnabled}.yaml`), "utf8");
  return [...readComposeServiceNames(baseCompose), ...readComposeServiceNames(androidCompose)];
}

describe("FPK packaging assets", () => {
  afterEach(() => {
    rmSync(buildDir, { recursive: true, force: true });
  });

  it("uses package.json as the single main application version source", () => {
    const readme = readFileSync(join(rootDir, "README.md"), "utf8");

    expect(existsSync(join(rootDir, "manifest"))).toBe(false);
    expect(readManifestTemplate()).toMatch(/^version\s*=\s*__PACKAGE_VERSION__$/m);
    expect(readPackageLockVersions()).toEqual([readPackageVersion(), readPackageVersion()]);
    expect(readme).toContain("npm version patch --no-git-tag-version");
    expect(readme).toContain("manifest.template");
  });

  it("checks that an existing release tag still points to the packaged commit", () => {
    const packageScript = readFileSync(join(rootDir, "scripts/package-fpk.sh"), "utf8");

    expect(packageScript).toContain('node "${ROOT_DIR}/scripts/verify-release-version.mjs" --root "$ROOT_DIR" --version "$VERSION"');
  });

  it("versions Android Spider independently from the main application", () => {
    const androidBuild = readFileSync(join(rootDir, "android-spider-bridge/app/build.gradle"), "utf8");

    expect(readAndroidSpiderVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(androidBuild).toContain('rootProject.file("VERSION")');
    expect(androidBuild).toContain("versionName androidSpiderVersion");
    expect(androidBuild).toContain("versionCode androidSpiderVersionCode");
  });

  it("pins a reusable multi-arch runtime base to the current production dependency fingerprint", () => {
    const runtimeBase = readFileSync(join(rootDir, "scripts/runtime-base.env"), "utf8");
    const releaseDockerfile = readFileSync(join(rootDir, "Dockerfile.release"), "utf8");
    const lock = JSON.parse(readFileSync(join(rootDir, "package-lock.json"), "utf8"));
    delete lock.version;
    const productionPackages: Record<string, Record<string, unknown>> = {};
    for (const [path, rawValue] of Object.entries(lock.packages as Record<string, Record<string, unknown>>)) {
      const value = structuredClone(rawValue);
      if (path === "") {
        delete value.version;
        delete value.devDependencies;
        productionPackages[path] = value;
      } else if (value.dev !== true) {
        productionPackages[path] = value;
      }
    }
    lock.packages = productionPackages;
    const fingerprint = createHash("sha256").update(JSON.stringify(lock)).digest("hex");

    expect(runtimeBase).toContain(`RUNTIME_BASE_DEPENDENCY_SHA256=${fingerprint}`);
    expect(runtimeBase).toMatch(/RUNTIME_BASE_IMAGE=.*@sha256:[a-f0-9]{64}/);
    expect(releaseDockerfile).toContain("ARG RUNTIME_BASE_IMAGE");
    expect(releaseDockerfile).toContain("FROM ${RUNTIME_BASE_IMAGE}");
    expect(releaseDockerfile).toContain("apt-get install -y --no-install-recommends evtest v4l-utils");
    expect(releaseDockerfile).toContain("COPY dist ./dist");
    expect(releaseDockerfile).not.toContain("npm ci");
  });

  it("bundles the pure-JavaScript XML parser into the release layer instead of changing the runtime base", () => {
    const packageJson = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };

    expect(packageJson.dependencies?.["fast-xml-parser"]).toBeUndefined();
    expect(packageJson.devDependencies?.["fast-xml-parser"]).toBe("5.10.1");
    expect(packageJson.scripts?.["build:server"]).toContain("--alias:fast-xml-parser=./node_modules/fast-xml-parser/src/fxp.js");

    execFileSync("npm", ["run", "build:server"], {
      cwd: rootDir,
      stdio: "pipe"
    });
    const serverBundle = readFileSync(join(rootDir, "dist/server/index.js"), "utf8");
    for (const packageName of ["@nodable/entities", "xml-naming", "strnum", "anynum", "path-expression-matcher", "is-unsafe"]) {
      expect(serverBundle, `${packageName} 不应残留为发布镜像外部依赖`).not.toMatch(
        new RegExp(`(?:from\\s+|import\\s*)["']${packageName.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}(?:["'/])`)
      );
    }
  });

  it("allows the same FPK to install on amd64 and arm64 fnOS devices", () => {
    const manifest = readManifestTemplate();

    expect(manifest).toContain("platform              = all");
  });

  it("does not reserve a fixed host port before Docker applies the wizard mapping", () => {
    const manifest = readManifestTemplate();

    expect(manifest).toContain("service_port          = 8088");
    expect(manifest).toContain("checkport             = false");
  });

  it("uses the versioned public Tencent registry image by default", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const fnpackLog = join(tempDir, "fnpack.log");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeFnpack, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$FNPACK_LOG"\ntouch bao-tv-box.fpk\n', { mode: 0o755 });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        FNPACK_LOG: fnpackLog,
        PATH: `${tempDir}:${process.env.PATH ?? ""}`
      }
    });

    const stagedCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.yaml"), "utf8");
    const stagedAndroidCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.android-1.yaml"), "utf8");
    const stagedManifest = readFileSync(join(buildDir, "stage/bao-tv-box/manifest"), "utf8");
    const stagedGenerator = join(buildDir, "stage/bao-tv-box/app/docker/generate-hardware-compose.sh");
    const stagedLifecycleHelper = join(buildDir, "stage/bao-tv-box/cmd/prepare_hardware_compose");
    const stagedLifecycleLogger = join(buildDir, "stage/bao-tv-box/cmd/lifecycle_logging");
    const stagedFrontendEntry = join(buildDir, "stage/bao-tv-box/app/frontend/index.html");
    const packageScript = readFileSync(join(rootDir, "scripts/package-fpk.sh"), "utf8");
    expect(stagedCompose).toContain(`image: ccr.ccs.tencentyun.com/baotvbox/bao-tv-box:${readAppVersion()}`);
    expect(stagedCompose).toContain("- ../frontend:/app/dist/public:ro");
    expect(stagedAndroidCompose).toContain(`image: ccr.ccs.tencentyun.com/baotvbox/bao-tv-box-android-spider:${readAndroidSpiderVersion()}`);
    expect(existsSync(stagedFrontendEntry)).toBe(true);
    expect(readFileSync(stagedFrontendEntry, "utf8")).toContain('<div id="root"></div>');
    expect(packageScript).toContain("npm run build");
    expect(stagedManifest).toMatch(new RegExp(`^version\\s*=\\s*${readAppVersion().replaceAll(".", "\\.")}$`, "m"));
    expect(stagedManifest).not.toContain("__PACKAGE_VERSION__");
    expect(stagedCompose).toContain("OMNIBOX_SUBSCRIPTION_URL=${wizard_subscription_url:-}");
    expect(stagedCompose).toContain('"${wizard_baotvbox_host_port:-8088}:8088"');
    // 纯 API 网关：显示会话、本地播放器与遥控设备变量不再注入编排。
    expect(stagedCompose).not.toContain("BAOTVBOX_REMOTE_DEVICE");
    expect(stagedCompose).not.toContain("BAOTVBOX_KIOSK");
    expect(stagedCompose).not.toContain("BAOTVBOX_DISPLAY_");
    expect(stagedCompose).not.toContain("BAOTVBOX_MPV_");
    expect(stagedCompose).not.toContain("shm_size");
    expect(stagedCompose).not.toContain("wizard_omnibox_base_url");
    expect(stagedCompose).not.toContain("wizard_omnibox_subscription_id");
    expect(stagedCompose).not.toContain("wizard_omnibox_token");
    expect(statSync(stagedGenerator).mode & 0o111).not.toBe(0);
    expect(statSync(stagedLifecycleHelper).mode & 0o111).not.toBe(0);
    expect(statSync(stagedLifecycleLogger).mode & 0o111).not.toBe(0);
  }, 30000);

  it("records the committed source revision in the packaged application", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeFnpack, "#!/bin/bash\ntouch bao-tv-box.fpk\n", { mode: 0o755 });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BUILD_DIRTY: "false",
        BUILD_REVISION: "0123456789abcdef",
        PATH: `${tempDir}:${process.env.PATH ?? ""}`,
        SKIP_APP_BUILD: "1"
      }
    });

    const buildInfo = readFileSync(join(buildDir, "stage/bao-tv-box/config/BUILD_INFO"), "utf8");
    expect(buildInfo).toContain(`version=${readAppVersion()}`);
    expect(buildInfo).toContain(`release_tag=v${readAppVersion()}`);
    expect(buildInfo).toContain(`android_version=${readAndroidSpiderVersion()}`);
    expect(buildInfo).toContain("commit=0123456789abcdef");
    expect(buildInfo).toContain("dirty=false");
    expect(buildInfo).toContain(`image=ccr.ccs.tencentyun.com/baotvbox/bao-tv-box:${readAppVersion()}`);
    expect(buildInfo).toContain(`android_image=ccr.ccs.tencentyun.com/baotvbox/bao-tv-box-android-spider:${readAndroidSpiderVersion()}`);
  });

  it("marks every install and configuration field as required or optional", () => {
    const installWizard = readFileSync(join(rootDir, "wizard/install"), "utf8");
    const configWizard = readFileSync(join(rootDir, "wizard/config"), "utf8");
    const readme = readFileSync(join(rootDir, "README.md"), "utf8");
    const installFields = readWizardFields("install");
    const configFields = readWizardFields("config");
    const installFieldByName = new Map(installFields.map((field) => [field.field, field]));
    const configFieldByName = new Map(configFields.map((field) => [field.field, field]));

    expect(installWizard).toContain('"field": "wizard_subscription_url"');
    expect(installFieldByName.get("wizard_subscription_url")).toMatchObject({ label: "初始订阅地址（选填）" });
    expect(installFieldByName.get("wizard_subscription_url")?.rules?.some((rule) => rule.required)).not.toBe(true);
    expect(installWizard).toContain("不预置任何第三方源");
    expect(installWizard).toContain("http://www.饭太硬.com/tv");
    expect(installWizard).toContain("必须开启 Android Spider");
    expect(installWizard).toContain("停止 → 构建");
    expect(installWizard).toContain("构建完成后项目会自动启动");
    expect(configWizard).toContain("停止 → 构建");
    for (const contents of [installWizard, configWizard]) {
      expect(contents).toContain("x86_64");
      expect(contents).toContain("下载约 0.9 GB");
      expect(contents).toContain("解压后约占 2.2 GB");
      expect(contents).toContain("arm64");
      expect(contents).toContain("下载约 0.6 GB");
      expect(contents).toContain("解压后约占 1.5 GB");
      expect(contents).toContain("Houdini");
    }
    expect(readme).toMatch(/x86_64 \/ amd64\s*\|\s*约 0\.9 GB\s*\|\s*约 2\.2 GB/);
    expect(readme).toMatch(/arm64 \/ aarch64\s*\|\s*约 0\.6 GB\s*\|\s*约 1\.5 GB/);
    expect(readme).toContain("Houdini");
    expect(installWizard).toContain('"field": "wizard_baotvbox_host_port"');
    expect(installFieldByName.get("wizard_baotvbox_host_port")).toMatchObject({ label: "宿主机访问端口（必填）" });
    expect(installFieldByName.get("wizard_baotvbox_host_port")?.rules).toContainEqual(expect.objectContaining({ required: true }));
    expect(configFieldByName.get("wizard_baotvbox_host_port")).toMatchObject({ label: "宿主机访问端口（必填）" });
    expect(configFieldByName.get("wizard_baotvbox_host_port")?.rules).toContainEqual(expect.objectContaining({ required: true }));
    // 纯 API 网关：显示会话、本地播放器与遥控选项字段均已退役。
    expect(installWizard).not.toContain("wizard_display_mode");
    expect(installWizard).not.toContain("wizard_display_output");
    expect(installWizard).not.toContain("wizard_hdmi_kiosk");
    expect(installWizard).not.toContain("wizard_mpv_");
    expect(installWizard).not.toContain("wizard_remote_device");
    expect(configWizard).not.toContain("wizard_display_mode");
    expect(configWizard).not.toContain("wizard_hdmi_kiosk");
    expect(configWizard).not.toContain("wizard_mpv_");
    expect(configWizard).not.toContain("wizard_remote_device");
    expect(installWizard).not.toContain("wizard_omnibox_base_url");
    expect(installWizard).not.toContain("wizard_omnibox_subscription_id");
    expect(installWizard).not.toContain("wizard_omnibox_token");

    for (const field of [...installFields, ...configFields]) {
      const required = field.rules?.some((rule) => rule.required) ?? false;
      expect(field.label, `${field.field} 必须明确标注必填或选填`).toMatch(required ? /（必填）$/ : /（选填）$/);
    }
  });

  it("keeps installation tips concise and explains when Docker project rebuild is required", () => {
    const installWizard = JSON.parse(readFileSync(join(rootDir, "wizard/install"), "utf8")) as Array<{
      stepTitle: string;
      items: Array<{ helpText?: string; type: string }>;
    }>;
    const configWizard = JSON.parse(readFileSync(join(rootDir, "wizard/config"), "utf8")) as Array<{
      stepTitle: string;
      items: Array<{ helpText?: string; type: string }>;
    }>;
    const readTips = (wizard: typeof installWizard, stepTitle: string): string =>
      wizard.find((step) => step.stepTitle === stepTitle)?.items.find((item) => item.type === "tips")?.helpText ?? "";

    const installSpiderTips = readTips(installWizard, "Android Spider 兼容");
    const configSpiderTips = readTips(configWizard, "Android Spider 兼容");

    expect(installSpiderTips.length).toBeLessThanOrEqual(500);
    expect(configSpiderTips.length).toBeLessThanOrEqual(500);
    expect(installSpiderTips).toContain("同版本测试包");
    expect(installSpiderTips).toContain("停止 → 构建");
    expect(installSpiderTips).toContain("构建完成后项目会自动启动");
    expect(configSpiderTips).toContain("保存后");
    expect(configSpiderTips).toContain("停止 → 构建");
    expect(configSpiderTips).toContain("构建完成后项目会自动启动");
  });

  it("connects the uninstall data choice to the lifecycle script", () => {
    const uninstallWizard = readFileSync(join(rootDir, "wizard/uninstall"), "utf8");
    const uninstallInit = readFileSync(join(rootDir, "cmd/uninstall_init"), "utf8");

    expect(uninstallWizard).toContain('"field": "wizard_data_action"');
    expect(uninstallWizard).toContain('"value": "keep"');
    expect(uninstallWizard).toContain('"value": "delete"');
    expect(uninstallInit).toContain("wizard_data_action");
    expect(uninstallInit).toContain("TRIM_DATA_SHARE_PATHS");
  });

  it("declares the fnOS docker project and writable app data share", () => {
    const resource = JSON.parse(readFileSync(join(rootDir, "config/resource"), "utf8"));

    expect(resource["docker-project"].projects).toContainEqual({
      name: "bao-tv-box",
      path: "docker"
    });
    expect(resource["data-share"].shares).toEqual(
      expect.arrayContaining([
        {
          name: "bao-tv-box",
          permission: { rw: ["docker-bao-tv-box"] }
        },
        {
          name: "bao-tv-box/data",
          permission: { rw: ["docker-bao-tv-box"] }
        }
      ])
    );
    expect(resource.memory).toBeGreaterThanOrEqual(2048);
    expect(resource.storage).toBeGreaterThanOrEqual(2048);
  });

  it("runs package scripts as the fnOS package user", () => {
    const privilege = JSON.parse(readFileSync(join(rootDir, "config/privilege"), "utf8"));

    expect(privilege.defaults["run-as"]).toBe("package");
    expect(privilege.username).toBe("docker-bao-tv-box");
    expect(privilege.groupname).toBe("docker-bao-tv-box");
  });

  it("ships a universal Compose file that resolves host hardware inside the container", () => {
    const compose = readFileSync(join(rootDir, "app/docker/docker-compose.yaml"), "utf8");
    const disabledAndroidCompose = readFileSync(join(rootDir, "app/docker/docker-compose.android-0.yaml"), "utf8");
    const enabledAndroidCompose = readFileSync(join(rootDir, "app/docker/docker-compose.android-1.yaml"), "utf8");

    // 纯 API 网关：显示会话与本地播放器配置已退役。
    expect(compose).not.toContain("BAOTVBOX_KIOSK");
    expect(compose).not.toContain("BAOTVBOX_DISPLAY_");
    expect(compose).not.toContain("BAOTVBOX_MPV_");
    expect(compose).not.toContain("shm_size");
    expect(compose).not.toContain("BAOTVBOX_REMOTE_DEVICE");
    expect(compose).toContain('"${wizard_baotvbox_host_port:-8088}:8088"');
    expect(compose).toContain("BAOTVBOX_HARDWARE_PROFILE=auto");
    expect(compose).not.toContain("SYS_TTY_CONFIG");
    expect(compose).not.toContain('"c 4:* rwm"');
    expect(compose).not.toContain('"c 5:* rwm"');
    expect(compose).not.toContain('"c 226:* rwm"');
    expect(compose).toContain("device_cgroup_rules:");
    expect(compose).toContain('      - "c 13:* rwm"');
    expect(compose).toContain('      - "c 116:* rwm"');
    expect(compose).toContain("/dev:/host/dev");
    expect(compose).toContain("/run:/host/run:ro");
    expect(compose).toContain("BAOTVBOX_HOST_ASOUND_ROOT=/host/proc/asound");
    expect(compose).toContain("# BAOTVBOX_DYNAMIC_ASOUND_BEGIN");
    expect(compose).toContain("# BAOTVBOX_DYNAMIC_ASOUND_END");
    expect(compose).not.toContain("/dev/dri:/dev/dri");
    const mainService = compose.split("\n  baotvbox-drpy:")[0];
    expect(mainService).not.toContain("privileged: true");
    expect(compose).toContain("docker-compose.android-${wizard_android_spider_enabled:-0}.yaml");
    expect(compose).not.toContain("\n  baotvbox-android-spider:");
    expect(disabledAndroidCompose).not.toContain("baotvbox-android-spider:");
    expect(disabledAndroidCompose).not.toContain("image:");
    expect(enabledAndroidCompose).toContain("baotvbox-android-spider:");
    expect(enabledAndroidCompose).toContain("privileged: true");
    expect(enabledAndroidCompose).toContain("mem_limit: 1536m");
    expect(enabledAndroidCompose).toContain("pids_limit: 2048");
    expect(enabledAndroidCompose).not.toContain("/dev:/host/dev");
    expect(enabledAndroidCompose).not.toContain("baotvbox_android_data:/data");
    expect(enabledAndroidCompose).toContain("baotvbox_android_app_data:/baotvbox-persist");
    expect(enabledAndroidCompose).toContain("baotvbox_android_app_data:");
    expect(enabledAndroidCompose).not.toMatch(/:\/data(?:\/|\s|$)/);
    expect(enabledAndroidCompose).not.toContain(":/data/user/0/com.baotvbox.spiderbridge/");
  });

  it("selects three or four services before fnOS runs lifecycle callbacks", () => {
    expect(readInitialComposeServices("0")).toEqual(["baotvbox", "baotvbox-drpy", "baotvbox-drpy-egress"]);
    expect(readInitialComposeServices("1")).toEqual(["baotvbox", "baotvbox-drpy", "baotvbox-drpy-egress", "baotvbox-android-spider"]);
  });

  it("uses the current device host in the management launcher", () => {
    const html = readFileSync(join(rootDir, "app/ui/index.html"), "utf8");

    expect(html).not.toContain("127.0.0.1");
    expect(html).toContain('<link rel="icon" type="image/png" sizes="32x32" href="images/icon_32.png" />');
    expect(html).toContain("window.location.hostname");
    expect(html).toContain("window.location.port");
    expect(html).not.toContain(":8088");
    expect(html).toContain("?surface=console");
  });

  it("uses the packaged app icon as the web favicon", () => {
    const html = readFileSync(join(rootDir, "index.html"), "utf8");
    const favicon = readFileSync(join(rootDir, "public/favicon.png"));
    const appIcon = readFileSync(join(rootDir, "app/ui/images/icon_32.png"));

    expect(html).toContain('<link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />');
    expect(Buffer.compare(favicon, appIcon)).toBe(0);
    expect(readPngSize(join(rootDir, "public/favicon.png"))).toEqual({ width: 32, height: 32 });
  });

  it("uses a fixed desktop title and packages app icon assets", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const fnpackLog = join(tempDir, "fnpack.log");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeFnpack, '#!/bin/bash\nprintf \'%s\n\' "$*" >> "$FNPACK_LOG"\ntouch bao-tv-box.fpk\n', { mode: 0o755 });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        FNPACK_LOG: fnpackLog,
        PATH: `${tempDir}:${process.env.PATH ?? ""}`,
        SKIP_APP_BUILD: "1"
      }
    });

    const desktopConfig = JSON.parse(readFileSync(join(buildDir, "stage/bao-tv-box/app/ui/config"), "utf8"));
    expect(desktopConfig[".url"]["bao-tv-box.Application"].title).toBe("BaoTvBox");
    expect(desktopConfig[".url"]["bao-tv-box.Application"].port).toBe("${wizard_baotvbox_host_port}");
    expect(desktopConfig[".url"]["bao-tv-box.Application"].url).toBe("/?surface=console");
    expect(JSON.stringify(desktopConfig)).not.toContain("${entry.title}");
    expect(readPngSize(join(buildDir, "stage/bao-tv-box/ICON.PNG"))).toEqual({ width: 128, height: 128 });
    expect(readPngSize(join(buildDir, "stage/bao-tv-box/ICON_256.PNG"))).toEqual({ width: 256, height: 256 });
    expect(readPngSize(join(buildDir, "stage/bao-tv-box/app/ui/images/icon_128.png"))).toEqual({
      width: 128,
      height: 128
    });
    expect(readPngSize(join(buildDir, "stage/bao-tv-box/app/ui/images/icon_256.png"))).toEqual({
      width: 256,
      height: 256
    });
  });

  it("can build the Docker image before creating the FPK when requested", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const dockerLog = join(tempDir, "docker.log");
    const fnpackLog = join(tempDir, "fnpack.log");
    const fakeDocker = join(tempDir, "docker");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeDocker, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$DOCKER_LOG"\n', { mode: 0o755 });
    writeFileSync(fakeFnpack, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$FNPACK_LOG"\ntouch bao-tv-box.fpk\n', { mode: 0o755 });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BUILD_IMAGE: "1",
        DOCKER_LOG: dockerLog,
        FNPACK_LOG: fnpackLog,
        ANDROID_IMAGE_TAG: "local/bao-tv-box-android-spider:test",
        IMAGE_TAG: "local/bao-tv-box:test",
        PATH: `${tempDir}:${process.env.PATH ?? ""}`,
        SKIP_APP_BUILD: "1",
        USE_RUNTIME_BASE: "0"
      }
    });

    const dockerLogText = readFileSync(dockerLog, "utf8");
    expect(dockerLogText).toContain(`build -f ${join(rootDir, "Dockerfile")} -t local/bao-tv-box:test`);
    expect(dockerLogText).toContain(`build -f ${join(rootDir, "Dockerfile.android-spider")} -t local/bao-tv-box-android-spider:test`);
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAppVersion()}`);
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAndroidSpiderVersion()}`);
    expect(dockerLogText).toContain("--label org.opencontainers.image.revision=");
    expect(readFileSync(fnpackLog, "utf8")).toContain("build --directory");
    expect(existsSync(join(buildDir, `bao-tv-box_${readAppVersion()}_all.fpk`))).toBe(true);
  });

  it("does not accidentally publish the Android sidecar to the default registry with a custom main image tag", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const fakeDocker = join(tempDir, "docker");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeDocker, "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(fakeFnpack, "#!/bin/bash\ntouch bao-tv-box.fpk\n", { mode: 0o755 });

    expect(() =>
      execFileSync("bash", ["scripts/package-fpk.sh"], {
        cwd: rootDir,
        env: {
          ...process.env,
          BUILD_IMAGE: "1",
          IMAGE_TAG: "registry.example.com/baotvbox/bao-tv-box:test",
          PATH: `${tempDir}:${process.env.PATH ?? ""}`,
          USE_RUNTIME_BASE: "0"
        },
        stdio: "pipe"
      })
    ).toThrow();
  });

  it("can push the Docker image and package an FPK that pulls the registry image", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const dockerLog = join(tempDir, "docker.log");
    const fnpackLog = join(tempDir, "fnpack.log");
    const fakeDocker = join(tempDir, "docker");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeDocker, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$DOCKER_LOG"\n', { mode: 0o755 });
    writeFileSync(fakeFnpack, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$FNPACK_LOG"\ntouch bao-tv-box.fpk\n', {
      mode: 0o755
    });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        DOCKER_LOG: dockerLog,
        FNPACK_LOG: fnpackLog,
        ANDROID_IMAGE_TAG: "registry.example.com/baotvbox/bao-tv-box-android-spider:20260701",
        IMAGE_PLATFORM: "linux/amd64",
        IMAGE_TAG: "registry.example.com/baotvbox/bao-tv-box:20260701",
        PATH: `${tempDir}:${process.env.PATH ?? ""}`,
        PUSH_IMAGE: "1",
        SKIP_APP_BUILD: "1",
        USE_RUNTIME_BASE: "0"
      }
    });

    const dockerLogText = readFileSync(dockerLog, "utf8");
    const stagedCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.yaml"), "utf8");
    const stagedAndroidCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.android-1.yaml"), "utf8");
    expect(dockerLogText).toContain(
      `buildx build -f ${join(rootDir, "Dockerfile")} -t registry.example.com/baotvbox/bao-tv-box:20260701 --provenance=false --output=type=registry,oci-mediatypes=false --platform linux/amd64`
    );
    expect(dockerLogText).toContain(
      `buildx build -f ${join(rootDir, "Dockerfile.android-spider")} -t registry.example.com/baotvbox/bao-tv-box-android-spider:20260701 --provenance=false --output=type=registry,oci-mediatypes=false --platform linux/amd64`
    );
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAppVersion()}`);
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAndroidSpiderVersion()}`);
    expect(dockerLogText).toContain("--label org.opencontainers.image.revision=");
    expect(stagedCompose).toContain("image: registry.example.com/baotvbox/bao-tv-box:20260701");
    expect(stagedAndroidCompose).toContain("image: registry.example.com/baotvbox/bao-tv-box-android-spider:20260701");
    expect(readFileSync(fnpackLog, "utf8")).toContain("build --directory");
  });

  it("pushes a stable version tag and a latest alias by default", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const dockerLog = join(tempDir, "docker.log");
    const fnpackLog = join(tempDir, "fnpack.log");
    const fakeDocker = join(tempDir, "docker");
    const fakeFnpack = join(tempDir, "fnpack");

    writeFileSync(fakeDocker, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$DOCKER_LOG"\n', { mode: 0o755 });
    writeFileSync(fakeFnpack, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$FNPACK_LOG"\ntouch bao-tv-box.fpk\n', {
      mode: 0o755
    });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        DOCKER_LOG: dockerLog,
        FNPACK_LOG: fnpackLog,
        PATH: `${tempDir}:${process.env.PATH ?? ""}`,
        PUSH_IMAGE: "1",
        SKIP_APP_BUILD: "1",
        USE_RUNTIME_BASE: "0"
      }
    });

    const dockerLogText = readFileSync(dockerLog, "utf8");
    const stagedCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.yaml"), "utf8");
    const stagedAndroidCompose = readFileSync(join(buildDir, "stage/bao-tv-box/app/docker/docker-compose.android-1.yaml"), "utf8");
    expect(dockerLogText).toContain(
      `buildx build -f ${join(rootDir, "Dockerfile")} -t ccr.ccs.tencentyun.com/baotvbox/bao-tv-box:${readAppVersion()} -t ccr.ccs.tencentyun.com/baotvbox/bao-tv-box:latest --provenance=false --output=type=registry,oci-mediatypes=false --platform linux/amd64,linux/arm64`
    );
    expect(dockerLogText).toContain(
      `buildx build -f ${join(rootDir, "Dockerfile.android-spider")} -t ccr.ccs.tencentyun.com/baotvbox/bao-tv-box-android-spider:${readAndroidSpiderVersion()} -t ccr.ccs.tencentyun.com/baotvbox/bao-tv-box-android-spider:latest --provenance=false --output=type=registry,oci-mediatypes=false --platform linux/amd64,linux/arm64`
    );
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAppVersion()}`);
    expect(dockerLogText).toContain(`--label org.opencontainers.image.version=${readAndroidSpiderVersion()}`);
    expect(dockerLogText).toContain("--label org.opencontainers.image.revision=");
    expect(stagedCompose).toContain(`image: ccr.ccs.tencentyun.com/baotvbox/bao-tv-box:${readAppVersion()}`);
    expect(stagedAndroidCompose).toContain(`image: ccr.ccs.tencentyun.com/baotvbox/bao-tv-box-android-spider:${readAndroidSpiderVersion()}`);
  });

  it("uses the pinned runtime base for fast release image builds", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "baotvbox-fpk-"));
    const dockerLog = join(tempDir, "docker.log");
    const fnpackLog = join(tempDir, "fnpack.log");
    const npmLog = join(tempDir, "npm.log");
    const fakeDocker = join(tempDir, "docker");
    const fakeFnpack = join(tempDir, "fnpack");
    const fakeNpm = join(tempDir, "npm");

    writeFileSync(fakeDocker, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$DOCKER_LOG"\n', { mode: 0o755 });
    writeFileSync(fakeFnpack, "#!/bin/bash\ntouch bao-tv-box.fpk\n", { mode: 0o755 });
    writeFileSync(fakeNpm, '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$NPM_LOG"\n', { mode: 0o755 });

    execFileSync("bash", ["scripts/package-fpk.sh"], {
      cwd: rootDir,
      env: {
        ...process.env,
        BUILD_IMAGE: "1",
        DOCKER_LOG: dockerLog,
        FNPACK_LOG: fnpackLog,
        NPM_LOG: npmLog,
        PATH: `${tempDir}:${process.env.PATH ?? ""}`
      }
    });

    const dockerLogText = readFileSync(dockerLog, "utf8");
    const runtimeBase = /^RUNTIME_BASE_IMAGE=(.+)$/m.exec(readFileSync(join(rootDir, "scripts/runtime-base.env"), "utf8"))?.[1];
    expect(readFileSync(npmLog, "utf8")).toContain("run build");
    expect(dockerLogText).toContain(`-f ${join(rootDir, "Dockerfile.release")}`);
    expect(dockerLogText).toContain(`--build-arg RUNTIME_BASE_IMAGE=${runtimeBase}`);
    expect(dockerLogText).toContain(`-f ${join(rootDir, "Dockerfile.android-spider")}`);
  });
});
