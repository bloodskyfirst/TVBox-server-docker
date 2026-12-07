# BaoTvBox Review Remediation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 记录 2026-07-17 代码审查发现的非安全类问题，并按可独立验证的批次逐项完成整改。

**Architecture:** 优先修复会造成安装失败、数据串用、错误播放和资源残留的问题。跨模块修改先补回归测试，再沿用现有 Fastify、React hooks、SQLite 和 fnOS FPK 结构做最小改动，避免在同一批次重写整个应用架构。

**Tech Stack:** TypeScript、React 19、Fastify 5、SQLite、Vitest、Docker Compose、fnOS FPK、mpv、FFmpeg。

---

## 使用边界

- 部署环境是可信内网，订阅源由用户确认可信。
- API 鉴权、SSRF 私网拦截、Chromium 沙箱和 URL 日志脱敏不作为当前发布阻塞项。
- 普通网络故障、慢源、损坏播放列表和设备节点缺失仍属于需要处理的稳定性问题。

## 长期整改清单

### P1：安装、数据和播放正确性

- [x] **FPK 硬件兼容**（本轮完成）
  - `app/docker/docker-compose.yaml` 现在默认是无固定设备的 `web-only` 安全配置，不会因为宿主机缺少显示器、声卡、输入设备、TTY 或 framebuffer 而阻断容器创建。
  - `app/docker/generate-hardware-compose.sh` 在 fnOS 宿主机扫描 DRM、声卡、输入设备和配置的 TTY，只把真实存在且当前模式需要的设备原子写入 Compose；重复执行不会产生重复配置。
  - fnpack 1.2.0 明确 `install_init` 和 `upgrade_init` 发生在目标文件安装前，因此两者保持安全空操作；`install_callback`、`upgrade_callback` 和 `config_callback` 在新 `target` 就绪后自动重新扫描，`cmd/main start` 也会在每次应用启动时重扫，避免重启或内核升级后沿用旧设备结果。
  - 检测到 `/dev/dri/card*`、`/run/udev` 且用户启用本机界面时使用 `drm-kiosk`；声卡、输入设备和 TTY 均为可选映射。缺少 DRM/udev 或用户关闭 Kiosk 时回退 `web-only`，容器入口不会启动 Weston/Chromium。
  - 当前镜像中的 Weston 10.0.1 只有 DRM、headless、RDP、Wayland 和 X11 backend，没有 fbdev backend；因此 fbdev-only 主机明确回退 `web-only`，不再映射实际无效的 `/dev/fb0`。
  - 设备诊断会返回当前硬件档位；`drm-kiosk` 只把 DRM 和 udev 视为必需项，`web-only` 不要求任何设备直通，避免缺少可选声卡或输入设备时误报整体异常。
  - 自动测试覆盖无设备、仅 fbdev、仅 DRM、缺少 udev、DRM 缺可选设备、完整 HDMI、关闭 Kiosk、重复生成、损坏标记保护、安装/升级/配置回调重扫和每次启动重扫。

- [x] **多订阅完整生效**（本轮完成）
  - 所有启用订阅都能提供内容源，不再只读取第一个启用订阅。
  - 分类、列表、搜索、详情和播放解析始终携带 `subscriptionId`。
  - 源偏好和解析统计使用 `subscriptionId + sourceId` 作为作用域，兼容已有默认订阅数据。
  - 同名 `sourceId` 在不同订阅中可以独立启停、分组、搜索和播放。

- [x] **播放最新意图控制**（本轮完成）
  - 剧集、直播、换源和转码回退只允许最新播放请求提交状态。
  - 返回页面、停止播放或发起新播放时，使旧请求失效，并清理旧请求已经创建的流。
  - 播放器状态轮询禁止重叠或使用请求序号丢弃乱序响应。

- [x] **mpv 生命周期准确化**（本轮完成）
  - 等待 mpv 进入可确认的运行状态后再向路由返回成功。
  - 区分自然播放结束、用户退出和异常退出，用户按 `ESC` 不触发自动下一集。
  - 停止时保留进程所有权，等待退出并在超时后升级为 `SIGKILL`。
  - 修复 Lua 直播路径 `.m3u8` 的纯文本匹配。

### P2：性能、配置和交互

- [x] 缓存订阅配置，搜索超时向底层传递 `AbortSignal`，并设置整次搜索总期限。
- [x] 单个直播源失败或挂起时保留其他健康直播源的结果。
- [x] 自定义宿主端口同步到 Compose、桌面入口和 `cmd/main` 健康检查。
- [x] `mpv` 附加参数追加到必要默认参数之后，不再替换默认参数。
- [x] 内容源搜索、筛选、批量操作、订阅开关和失败源重试接入电视 D-pad 焦点图。
- [x] 统一搜索结果选择键为 `subscriptionId + sourceId + mediaId`。
- [x] 为 FFmpeg 启动加互斥和代次控制，清理失败进程与切片目录。
- [x] 监督 Chromium/Weston 进程；启用 Kiosk 时异常退出应重启或上报不健康。
- [x] 容器收到 `SIGTERM` 时先停止 Fastify 接流量并取消后台任务，再停止 FFmpeg/mpv、关闭 SQLite，最后结束 Kiosk。
- [x] 订阅同步完成后重新读取最新设置再合并健康状态，避免旧快照覆盖并发编辑。
- [x] 写入订阅列表时使用严格请求校验；非法项返回 400，不静默删除有效配置。
- [x] 为缓存失效增加 generation，旧请求和旧预热完成后不得写回缓存或当日预热标记。
- [x] 卸载向导的“保留/删除数据”接入实际生命周期脚本。

### P3：架构和工程门禁

- [x] 按业务控制器拆分 `src/tv/App.tsx`，减少跨页面共享状态和陈旧闭包。
- [x] 按设置、内容源、媒体库、诊断拆分 `src/server/routes.ts`。
- [x] 将多键 SQLite 设置写入放入事务。
- [x] 增加 ESLint、格式检查和 CI，修复现有 React `act(...)` 测试警告。
- [x] 完成搜索结果分组虚拟化，并将 HLS、MPEG-TS 播放库拆为按需加载 chunk。

## 本轮实施计划

### Task 1：多订阅目录和持久化作用域

**Files:**
- Modify: `src/shared/media.ts`
- Modify: `src/server/routes.ts`
- Modify: `src/server/storage/sqliteStore.ts`
- Modify: `src/tv/api.ts`
- Modify: `src/tv/useMediaCatalog.ts`
- Modify: `src/tv/mediaItemsRequestCache.ts`
- Modify: `src/tv/App.tsx`
- Modify: `src/tv/useResolvedPlayCache.ts`
- Modify: `src/tv/hooks/useEpisodePlayback.ts`
- Modify: `src/tv/sourceSwitching.ts`
- Test: `tests/server/routes.test.ts`
- Test: `tests/server/sqliteStore.test.ts`
- Test: `tests/tv/api.test.ts`
- Test: `tests/tv/App.keyboard.test.tsx`

- [x] 写入失败测试：多个启用订阅的 `/api/sources` 聚合返回并保留 `subscriptionId`。
- [x] 写入失败测试：同名源偏好在两个订阅中独立保存和读取。
- [x] 写入失败测试：分类、媒体、详情和解析请求携带正确的 `subscriptionId`。
- [x] 实现聚合源目录、SQLite 迁移和客户端作用域传递。
- [x] 运行 `npx vitest run tests/server/routes.test.ts tests/server/sqliteStore.test.ts tests/tv/api.test.ts tests/tv/App.keyboard.test.tsx`。

### Task 2：播放请求代次

**Files:**
- Modify: `src/tv/App.tsx`
- Modify: `src/tv/hooks/useEpisodePlayback.ts`
- Modify: `src/tv/hooks/useLivePlayback.ts`
- Modify: `src/tv/hooks/usePlaybackController.ts`
- Test: `tests/tv/useEpisodePlayback.test.tsx`
- Test: `tests/tv/useLivePlayback.test.tsx`
- Test: `tests/tv/App.keyboard.test.tsx`

- [x] 写入失败测试：A、B 请求乱序完成时只提交 B。
- [x] 写入失败测试：退出或停止后，旧转码/直播请求不能恢复播放。
- [x] 增加共享播放 intent generation，并在每个异步边界后验证当前代次。
- [x] 旧请求已经创建流时调用现有停止接口清理资源。
- [x] 运行 `npx vitest run tests/tv/useEpisodePlayback.test.tsx tests/tv/useLivePlayback.test.tsx tests/tv/App.keyboard.test.tsx`。

### Task 3：mpv 启动、退出与停止

**Files:**
- Modify: `src/shared/media.ts`
- Modify: `src/server/player/mpv.ts`
- Modify: `src/server/playerRoutes.ts`
- Modify: `src/tv/App.tsx`
- Modify: `config/mpv-input.conf`
- Modify: `config/mpv-control-overlay.lua`
- Test: `tests/server/mpv.test.ts`
- Test: `tests/server/routes.test.ts`
- Test: `tests/tv/App.keyboard.test.tsx`

- [x] 写入失败测试：spawn 异步 `error` 时播放接口返回失败而不是成功。
- [x] 写入失败测试：用户退出状态不触发自动下一集，自然 EOF 仍触发。
- [x] 写入失败测试：不响应 `SIGTERM` 的 mpv 会被升级为 `SIGKILL`。
- [x] 实现启动确认、退出原因和停止升级逻辑。
- [x] 修正 `.m3u8` 直播识别并增加静态断言。
- [x] 运行 `npx vitest run tests/server/mpv.test.ts tests/server/routes.test.ts tests/tv/App.keyboard.test.tsx tests/fpk/dockerfile.test.ts`。

### Task 4：最终验证和记录

**Files:**
- Modify: `REVIEW_FIXES.md`

- [x] 更新已完成任务的复选框和验证结果。
- [x] 运行 `npm test`。
- [x] 运行 `npm run build`。
- [x] 运行 `git diff --check` 和 `git status --short --branch`。

**2026-07-17 验证结果：**

- `npm test -- --reporter=dot`：47 个测试文件、611 个测试全部通过。
- `npm run build`：TypeScript、服务端 bundle 和 Vite 生产构建全部通过。
- `git diff --check`：通过。
- 现有 React `act(...)` 警告仍归入 P3；Vite 主包和拼音字典的大 chunk 警告仍归入 P3 的拆包评估，不阻塞本轮正确性整改。

**2026-07-17 FPK 硬件兼容验证结果：**

- `npm run lint`：TypeScript 校验通过。
- `npm test -- --reporter=dot`：48 个测试文件、627 个测试全部通过。
- `npm run build`：TypeScript、服务端 bundle 和 Vite 生产构建全部通过。
- `npm run package:fpk`：fnpack 校验和打包通过，生成当前测试包 `bao-tv-box_0.2.75_all.fpk`；版本号未增加。
- 本机和 `172.30.0.200` 上的 `docker compose config` 均通过；真机 `bao-nas` 自动识别为 `drm-kiosk`，仅生成其实际存在的 DRM、声卡、输入设备和 `tty0/tty1` 映射。
- 正式 FPK 升级安装随最后的版本更新发版步骤执行。

**2026-07-17 P2 性能、配置和交互验证结果：**

- `npm run lint`：TypeScript 校验通过。
- `npm test -- --reporter=dot`：50 个测试文件、672 个测试全部通过。
- `npm run build`：TypeScript、服务端 bundle 和 Vite 生产构建全部通过；现有大 chunk 告警继续归入 P3。
- `npm run package:fpk`：fnpack 校验和打包通过，生成当前测试包 `bao-tv-box_0.2.75_all.fpk`；版本号未增加。
- `tests/fpk/process-supervision.test.ts` 已真实执行 Chromium/Weston 异常退出、Kiosk 健康退出转失败、服务端 TERM 和 TERM 超时升级 KILL；不再只做脚本文本断言。
- `bash -n cmd/main cmd/uninstall_init scripts/container-entrypoint.sh scripts/start-hdmi-kiosk.sh` 与 `git diff --check` 均通过。
- 现有 React `act(...)` 告警仍归入 P3，不阻塞本轮 P2 行为整改。

**2026-07-17 P3 架构和工程门禁验证结果：**

- `npm run verify`：ESLint、Prettier、53 个测试文件中的 686 个测试、TypeScript、服务端 bundle 和 Vite 生产构建全部通过，未再出现 React `act(...)` 告警。
- `src/server/routes.ts` 从 2032 行拆分到 583 行；设置、内容源、媒体库和诊断路由均由独立模块注册。
- `src/tv/App.tsx` 拆分搜索、详情和播放列表控制器后为 3946 行；异步请求分别具备取消、代次保护和串行持久化控制。
- 搜索结果按分组虚拟化；生产构建主入口为 561.86 kB，HLS 和 MPEG-TS 分别拆为 525.03 kB、274.30 kB 的按需加载 chunk。
- FPK 打包脚本会把版本、Git commit、工作区脏状态和镜像地址写入 `BUILD_INFO`，并写入 OCI version/revision 标签；正式包必须在提交后构建。

### Task 5：发版前版本更新

- [x] 将 `manifest`、`package.json`、`package-lock.json` 中的版本统一从 `0.2.75` 更新到 `0.2.76`，确认全部一致后提交并构建 FPK。
