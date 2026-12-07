# Android Spider amd64 Houdini 运行时实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** amd64 Android Spider 改用固定摘要的 Houdini ReDroid 基座以运行 ARM64 Spider 原生库，arm64 继续使用官方 ReDroid，并发布可供飞牛测试的新镜像与 FPK。

**Architecture:** `Dockerfile.android-spider` 使用 `runtime-amd64`、`runtime-arm64` 两个架构阶段，再通过 `FROM runtime-${TARGETARCH}` 生成同一多架构镜像。amd64 阶段显式启用 `libhoudini.so`，arm64 阶段保持原生执行；Compose、网络隔离和 1.5 GiB 内存上限不变。

**Tech Stack:** Docker Buildx、ReDroid 12、Houdini、Android Gradle、Vitest、fnOS FPK。

---

### Task 1: 锁定架构基座行为

**Files:**
- Modify: `tests/fpk/dockerfile.test.ts`

- [ ] **Step 1: 写入失败测试**

```ts
expect(androidDockerfile).toContain("ARG TARGETARCH");
expect(androidDockerfile).toMatch(/FROM --platform=linux\/amd64 erstt\/redroid:12\.0\.0_houdini_WSA@sha256:[a-f0-9]{64} AS runtime-amd64/);
expect(androidDockerfile).toMatch(/FROM --platform=linux\/arm64 redroid\/redroid:12\.0\.0_64only-latest@sha256:[a-f0-9]{64} AS runtime-arm64/);
expect(androidDockerfile).toContain("FROM runtime-${TARGETARCH} AS runtime");
expect(androidDockerfile).toContain('"ro.dalvik.vm.native.bridge=libhoudini.so"');
```

- [ ] **Step 2: 验证测试先失败**

Run: `npm test -- tests/fpk/dockerfile.test.ts --reporter=dot`

Expected: FAIL，指出尚未存在 Houdini amd64 阶段。

### Task 2: 实现按架构选择的 Android 运行时

**Files:**
- Modify: `Dockerfile.android-spider`

- [ ] **Step 1: 增加两个固定摘要的运行时阶段**

```dockerfile
ARG TARGETARCH
FROM --platform=linux/amd64 erstt/redroid:12.0.0_houdini_WSA@sha256:7c1f4355fa245e55cc15fa46ff3be8c347cee73c3eeb5c8b7a6def93013eb54d AS runtime-amd64
ENTRYPOINT ["/init", "qemu=1", "androidboot.hardware=redroid", "ro.enable.native.bridge.exec64=1", "ro.dalvik.vm.native.bridge=libhoudini.so"]
FROM --platform=linux/arm64 redroid/redroid:12.0.0_64only-latest@sha256:a6c464bbedcf1dcb67dbf91f329fbb19bee5b50631f0ca6bda6ed7c41b0e64e2 AS runtime-arm64
FROM runtime-${TARGETARCH} AS runtime
```

- [ ] **Step 2: 保持桥接 APK 与 init rc 的复制路径不变**

```dockerfile
COPY --from=apk-build --chown=0:0 --chmod=0755 /workspace/app/build/outputs/apk/release/app-release.apk /system/app/BaoTvBoxSpiderBridge/BaoTvBoxSpiderBridge.apk
COPY --chmod=0644 android-spider-bridge/docker/baotvbox-spider.rc /system/etc/init/baotvbox-spider.rc
```

- [ ] **Step 3: 验证目标测试转绿**

Run: `npm test -- tests/fpk/dockerfile.test.ts --reporter=dot`

Expected: PASS。

### Task 3: 更新版本和资源说明

**Files:**
- Modify: `android-spider-bridge/VERSION`
- Modify: `manifest`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `README.md`
- Modify: `wizard/install`
- Modify: `wizard/config`
- Modify: `src/tv/SubscriptionSettingsPanel.tsx`
- Modify: `tests/fpk/package.test.ts`
- Modify: `tests/tv/SubscriptionSettingsPanel.test.tsx`

- [ ] **Step 1: 更新版本**

```text
BaoTvBox: 0.2.83
Android Spider: 0.1.2
```

- [ ] **Step 2: 更新用户可见资源提示并补测试**

```text
x86_64：下载约 0.9 GB，解压后约占 2.2 GB；arm64：下载约 0.6 GB，解压后约占 1.5 GB；建议至少预留 1.5 GB 内存。
```

README 同时记录 x86_64 全量 46 源测试约 1.0 GiB 内存、Houdini 第三方运行时风险，以及 arm64 继续使用官方原生基座。

- [ ] **Step 3: 运行说明与打包测试**

Run: `npm test -- tests/fpk/package.test.ts tests/tv/SubscriptionSettingsPanel.test.tsx --reporter=dot`

Expected: PASS。

### Task 4: 完整验证和镜像验证

**Files:**
- Verify only

- [ ] **Step 1: 运行项目完整门禁**

Run: `npm run lint && npm run format:check && npm test -- --reporter=dot && npm run build && git diff --check`

Expected: 全部退出码为 0。

- [ ] **Step 2: 本地构建 amd64 Android 镜像**

Run: `docker buildx build --platform linux/amd64 -f Dockerfile.android-spider --load -t bao-tv-box-android-spider:0.1.2-test .`

Expected: 镜像构建成功，配置入口含 Houdini 参数。

- [ ] **Step 3: 在飞牛 1.5 GiB 限制下检查 amd64 容器**

检查 `sys.boot_completed=1`、`ro.dalvik.vm.native.bridge=libhoudini.so`、Bridge `/health` 返回 200，并确认容器未 OOM/重启。

### Task 5: 提交、推送、镜像发布和飞牛交付

**Files:**
- Commit all task files

- [ ] **Step 1: 提交并推送开发分支**

```bash
git add Dockerfile.android-spider android-spider-bridge/VERSION manifest package.json package-lock.json README.md wizard/install wizard/config src/tv/SubscriptionSettingsPanel.tsx tests/fpk/dockerfile.test.ts tests/fpk/package.test.ts tests/tv/SubscriptionSettingsPanel.test.tsx docs/superpowers/plans/2026-07-21-amd64-houdini-runtime.md
git commit -m "feat: improve x86 Android Spider compatibility"
git push origin feat/android-spider-bridge
```

- [ ] **Step 2: 构建并推送多架构镜像、生成 FPK**

Run: `npm run docker:login && npm run package:fpk:push`

Expected: `0.1.2` Android 镜像和 `0.2.83` 主镜像都包含 amd64/arm64 manifest；FPK 构建信息记录当前干净提交。

- [ ] **Step 3: 上传并核对 FPK**

Run: `scp dist-fpk/bao-tv-box_0.2.83_all.fpk 'admin@172.30.0.200:/vol2/1000/网盘/'`

Expected: 本地和飞牛端 SHA256 一致。
