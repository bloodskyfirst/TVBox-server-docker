# TvBoxServer 项目说明

**🇨🇳 简体中文** ｜ [🇬🇧 English](./README.en.md)

> 中英文为两份文档，仓库预览时点击上面的语言即可切换。中文为基准版本，英文内容与其中文原文保持一致。

TvBoxServer 是一个部署在飞牛 fnOS / NAS 上的电视端影院应用，以 Docker + FPK 交付。它的核心工作是**把用户自行添加的 TVBox 系订阅配置变成可以直接浏览和播放的影视与直播内容**：服务端负责订阅解析、内容源调度、播放地址获取和数据持久化，视频解码由客户端完成 —— 在浏览器里打开页面播放，或让电视端应用直接订阅本项目的接口出口。局域网内任意设备都能用浏览器访问同一个实例进行配置和播放，服务端不依赖本机显示器和显卡。

> 本项目不提供、也不维护任何影视内容，也不预置任何订阅源。请在安装向导或设置页自行添加你有权访问的订阅，并遵守所在地法律和内容服务条款。

## 工作原理

```
浏览器 TV UI / 局域网设备 / LG-TVbox 等 T4 客户端
        │  REST API + 静态页 + /t4 协议（HTTP / WebSocket 订阅）
        ▼  宿主端口（默认 8088，安装向导可改）
┌──────────────────────────────────────────────────────────────┐
│ tv-box-server 主服务 · 容器内固定 8088                         │
│ Fastify 网关：订阅聚合、源调度、播放解析、/stream 反代          │
└──┬─────────────────────┬────────────────────────┬────────────┘
   │ Unix socket         │ HTTP :5759             │ HTTP :5761
   ▼                     ▼                        ▼
tv-box-drpy        tv-box-drpy-egress       tv-box-android-spider
无 TCP 端口         5759 DRPY 公网出口       9979 APK Bridge（容器内）
worker.sock         5760 Android 公网代理    （开启 Android Spider 才有）
                    5761 Android Bridge 网关
   │                     │                        │
   └───────────┬─────────┴────────────┬───────────┘
               ▼
SQLite（订阅、源状态、收藏、历史、进度、播放列表、跳过规则）
```

订阅里的每个站点按声明选择执行方式，最终都收敛成同一套内部数据结构（源、分类、影片条目、详情、播放结果），上层页面不关心底层是什么类型的源：

| 源声明                            | 执行方式                                    |
| ------------------------------ | --------------------------------------- |
| `type=0/1/2/4` + HTTP(S) `api` | 主容器直接请求 CMS / HTTP Spider 接口            |
| `type=3` + `drpy2*.js`         | DRPY2 容器执行 JavaScript 规则                |
| `type=3` + `csp_*` + JAR       | Android Spider 容器（ReDroid）执行 CatVod JAR |
| 未知或缺少运行描述                      | 标记为不支持，不执行未知脚本、JAR 或网页代码                |

## 容器、镜像与端口

普通安装运行三个容器，开启 Android Spider 后增加第四个。**容器内部端口全部固定**（写在 Compose 环境变量与代码默认值里），只有主服务的宿主端口可以改。

| 角色 | 容器名（= Compose 服务名） | 镜像 | 端口 | 是否发布到宿主 | 用途 |
| --- | --- | --- | --- | --- | --- |
| 主服务 | `tv-box-server` | `bloodskyfirst/tv-box-server:<tag>` | 容器内固定 `8088`；宿主默认 `8088` | **是（唯一对外端口）** | Web UI、REST API、`/t4` 协议出口、`/stream` 流反代 |
| DRPY 运行时 | `tv-box-drpy` | `bloodskyfirst/tv-box-drpy:<tag>` | 无 TCP 端口 | 否 | 通过共享卷 `tv-box-drpy-run` 上的 Unix socket `/run/baotvbox-drpy/worker.sock` 与主服务通信；只挂在 internal 的 `drpy_runtime` 网络，公网请求一律转交受控出口 |
| 受控出口 | `tv-box-drpy-egress` | `bloodskyfirst/tv-box-drpy-egress:<tag>` | `5759` / `5760` / `5761` | 否 | `5759` DRPY 公网出口（`POST /fetch`、`GET /health`）；`5760` Android 公网正向代理；`5761` Android Bridge 固定网关（转发到 Android 容器 `9979`） |
| Android Spider（可选） | `tv-box-android-spider` | `bloodskyfirst/tv-box-android-spider:<tag>` | `9979` | 否 | APK 内的 Bridge HTTP 服务；主服务经 `http://tv-box-drpy-egress:5761` 访问，不直接连容器 |

命名约定：

* **项目与容器**：Compose 项目名 `tv-box-server`；容器名与 Compose 服务名保持一致。容器之间用**服务名**做 DNS 互访（例如主服务访问 `http://tv-box-drpy-egress:5761`），不是用 `container_name`，所以改名时两者要一起改。

* **三个 Node 镜像是同一份代码**：主服务、DRPY、受控出口只是启动命令不同（`dist/server/index.js` / `dist/drpy/index.js` / `dist/drpy/egressProxy.js`）。构建一次、打三个标签即可，推送时镜像层共享；改了 `src/drpy/*` 必须三个一起重新打标签，只改 `src/server/*` 或前端则只需重建主服务。

* **镜像标签用不可变日期标签**（如 `20261208`），不要依赖 `:latest`。本机部署用 `docker compose up -d --no-build --pull never`；远程服务器用 `docker compose pull` 后再 `up -d`。

* **运行时基座可自托管**：快速发版镜像（`Dockerfile.release`）复用一份预构建基座，里面含分架构生产 `node_modules`（`better-sqlite3` 等原生模块）、系统包与 yt-dlp；基座地址与依赖指纹固定在 `scripts/runtime-base.env`，默认指向项目作者的腾讯云 CCR。若要摆脱该外部依赖、把基座托管到自己的 Docker Hub，执行 `npm run docker:login` 后运行 `npm run runtime-base:push`（双架构 `buildx`，推送 `bloodskyfirst/bao-tv-box-runtime-base`），脚本会自动把新摘要与依赖指纹写回 `scripts/runtime-base.env`。此后 `USE_RUNTIME_BASE=1`（默认）发版即从自己的基座构建；运行时拉到的成品镜像始终自包含，不依赖基座仓库在线。应急兜底仍可用 `USE_RUNTIME_BASE=0` 从 `Dockerfile` 全量构建。

* **yt-dlp 预下载（可选加速）**：基座构建时若从 GitHub 现下 yt-dlp，国内链路常低于 100KB/s、易触发构建内 600s 超时。可先在本机运行 `npm run yt-dlp:fetch`，把两个架构的二进制预下载到 `vendor/yt-dlp/`（断点续传 + 多节点轮换 + sha256 校验，可重复运行）。随后 `npm run runtime-base:push` 构建基座时会优先 COPY 本地文件、跳过网络；预置缺失或校验失败才回退原下载。`vendor/yt-dlp/` 未被 `.dockerignore` 排除，会进入构建上下文（约 80MB）。

* **命名卷**：`tv-box-drpy-run`（DRPY socket 运行时目录，重建即重新生成）；`tv-box-android-app-data`（Android 登录凭证与 WebView 数据，删除或换新卷会丢失登录状态）。

* **不要改的路径**：fnOS 上的宿主数据目录 `/var/apps/bao-tv-box/shares/bao-tv-box/data` 与日志文件 `/var/log/apps/bao-tv-box.log` 属于 fnOS 应用契约（`appname=bao-tv-box`，卸载脚本会校验），与容器/镜像改名无关；日志文件必须先存在且是普通文件，否则 Docker 会建成同名目录导致容器起不来。部署到非 fnOS 主机时改成自己的路径即可。

网络划分：主服务与受控出口在 `default`（可出公网）；DRPY 只在 `drpy_runtime`（`internal: true`，无外网路由）；Android Spider 在 `android_runtime`。因此除主服务的宿主端口外，其余端口都只在 Docker 内部网络可见，局域网设备无法直接访问。

## 功能板块

* **订阅管理**：支持 TVBox 单仓、多仓、直播三类订阅；可添加多个地址、逐个启停、测试连通、同步，并展示识别到的 CMS / DRPY / Android Spider / 直播源数量与健康状态。多仓最多展开 100 个子仓，未变地址保留原有启停和健康状态。配置解析使用 JSON5 容错，兼容注释、单引号和尾逗号，但不执行其中的 JavaScript 表达式。

* **内容源管理**：按订阅与分组浏览全部源，支持单个源启停、隐藏、设定搜索参与范围、查看解析偏好，以及批量启停和失败源重试。测试失败的源保留配置但暂停参与聚合，重新测试或同步成功后自动恢复。

* **影视浏览与搜索**：首页分类与推荐位、二级分类与筛选、跨源聚合搜索（只查询已启用的源，按运行时分别限流并持续返回结果，页面断开即停止任务）、带拼音候选的搜索输入（片名索引由后台同步生成）。

* **详情与选集**：按「内容源 → 线路 → 剧集」三级组织，展示海报、年份、地区、演员、导演、简介，支持收藏与加入播放列表。

* **直播**：聚合相同频道的多个来源与线路，保留 EPG 节目单元数据，支持分组浏览和关键词过滤。

* **播放**：浏览器内 HLS/MSE 或代理直通，支持选集、切线路、换源（切线路尽量保持当前集数）、上一集下一集与自动连播（不跨线路）、字幕与弹幕覆盖层。页面播放失败时按策略由服务端 FFmpeg 兜底。

* **片库状态**：收藏、观看历史、播放进度、播放队列与播放列表、按影片或来源配置的片头片尾跳过规则。

* **网盘交互**：识别源返回的网盘分享地址，提供登录、转存与取可播地址的能力，覆盖阿里云盘、百度网盘、中国移动云盘、123 云盘、夸克、天翼云盘、UC、迅雷云盘八类，其中夸克与 UC 走扫码登录，其余走 Cookie 或凭证。注意这里指的是各网盘「HTTP 分享链接」的转存与取直链，不包含任何 P2P / BT / 磁力 / ed2k / 迅雷下载协议；`magnet:`、`ed2k:`、`thunder:`、`p2p:` 等非 HTTP 地址会被识别并标注为磁力 / 推送 / 工具类源，但不参与点播浏览，也不支持离线下载或秒传。

* **对外接口出口**：除自有页面外，网关可输出 TVBox `type=4` 协议的订阅与接口，其他 TVBox 系客户端可把它当作一个站点直接订阅，浏览、搜索、详情、播放走同一入口；需要防盗链请求头的地址由流反向代理补头转发，直链源仍由客户端直连源站。

* **诊断与运维**：健康检查、设备直通状态、系统信息、统一日志查看、缓存清理、音频设备探测与测试音、诊断信息归档与分享。

* **更新检查**：可手动或自动检查新版本，只显示更新内容和下载入口。

## 对外接口（T4 / type=4）

主服务在同一个端口上同时提供自有 REST API 与 TVBox `type=4` 协议出口，电视端（LG-TVbox 等）把它当作一个站点订阅即可。所有 T4 端点都是裸 `GET`、不校验 User-Agent，响应恒为 JSON 且带 `cache-control: no-store`。

### 订阅入口

| 端点 | 返回内容 |
| --- | --- |
| `GET /t4` | 只含一个聚合站 `main`（名称「server聚合」，`api` 指向 `/t4/main`） |
| `GET /t4/subscription` | 与 `/t4` 完全相同，兼容旧客户端 |
| `GET /t4/sites` | 聚合站 + 每个内部源一个独立站；`key` 为 `<sourceId>@<subscriptionId>`，`api` 为 `/t4/<URL 编码后的 key>` |
| `GET /t4/sites-socket` | 与 `/t4/sites` 相同的站点，顶层额外带 `socket` 标记：LG-TVbox 识别后改用 WebSocket 订阅链路（`api` 仍是 HTTP，作为回退） |

站点字段固定为 `type: 4`、`searchable: 1`、`quickSearch: 1`、`filterable: 1`、`ext: ""`。

#### WebSocket 加速链路（可选，与 HTTP 双链路并存）

> **定位**：这是一条**为 LG-TVbox 调用而做的可选优化链路**，不是必需功能。本项目自有的网页 TV UI 仍走原有 HTTP 链路；只有 TVBox 系的外部电视客户端（目前是 LG-TVbox）在订阅 `/t4/sites-socket` 并识别 `socket` 标记后，才会改走 WebSocket。两条链路并存、互不影响：不支持的客户端继续用 HTTP，功能与体验都不变。

它优化的是「多源逐条返回」的体验：聚合搜索、首页逐源订阅时，HTTP 链路要等服务端把所有源跑完才返回一次；WebSocket 则让每个源的查询独立订阅、结果一到就推给客户端渲染，首包更快出画、慢源不阻塞其余结果，同时省去大量短连接握手。

`/t4/sites-socket` 返回的 `socket` 形如 `{"url":"ws://<host>:<port>/socket","protocol":1}`，`url` 按客户端访问订阅时的 Host 动态生成。仅支持该协议的客户端（如新版本 LG-TVbox）会：识别标记 → 连 `ws://<host>:<port>/socket` → 把查询以订阅消息发出 → 收到即渲染；未识别的客户端忽略 `socket` 字段，站点 `api` 照常走 HTTP，**完全向后兼容**。

`WS /socket` 协议（JSON 文本帧，全局单条连接、按 `requestId` 路由并发订阅）：

| 方向 | 报文 |
| --- | --- |
| 客户端 → 服务端 | `{requestId, token, action, siteKey, args}`；`action` ∈ `home`/`category`/`search`/`detail`/`play`，`args` 为对应 query 参数 |
| 服务端 → 客户端 | `{requestId, token, done:true, payload}`，每条订阅返回即推一包（首包清 loading、后续递增追加） |
| 心跳 | 客户端 `{type:"ping"}` → 服务端 `{type:"pong"}` |

服务端把每条订阅还原成一次标准 `GET /t4/:siteKey?<args>` 并通过内部 `app.inject` 执行，因此**首页/分类/搜索/详情/播放、缓存、超时口径、Android 串行闸门全部与 HTTP 链路共用同一套实现**，无重复逻辑。搜索多源时客户端对每个源发一条订阅，Android 源仍由 executor 的串行闸门排队（peak=1），不会并发打到 bridge。客户端断线自动重连（指数退避）、拒绝/服务关闭会提示，任何订阅失败都会降级回 HTTP，不会让 loading 卡住。

* **独立站必须带订阅 ID**：不同订阅里的同名源否则会生成完全相同的 `key` 与 `api`，客户端去重后只剩一个，且请求会回落到主订阅。`siteKey` 不带 `@` 时按默认（主）订阅解析。

* **跨订阅重名标签**：同名源出现多次时，展示名追加 ` 单N`（单仓）或 ` 多N`（多仓展开的子仓），`N` 是该源在所属订阅源列表中的原始序号；未重名不加标签。聚合首页的分类名格式为 `源名·分类名 单3`。直播源不进入 T4，因此没有直播标签。

### 站点接口 `GET /t4/:siteKey`

`siteKey` 为 `main`（聚合站）或 `<sourceId>@<subscriptionId>`（独立站），靠 query 区分五类操作：

| 操作 | query | 说明 |
| --- | --- | --- |
| 首页 | `filter=true` | 返回 `class`（分类）+ `list`（第一个分类第一页的推荐位）。聚合站最多并入前 6 个源 |
| 搜索 | `wd=<关键词>&pg=<页>` | 不缓存。统一按 `quick=true` 搜索（苹果CMS/drpy 源只有快速模式才返回结果），聚合站搜索全部可搜索源（不截断），单源超时 15 秒独立失败，慢源不影响其余结果 |
| 详情 | `ac=detail&ids=<id[,id...]>` | 只取第一个 id；`ids` 优先于 `t` |
| 分类列表 | `ac=detail\|videolist\|list&t=<分类>&pg=<页>&extend=<JSON>` | `extend` 为对象且含 `filters` 时并入筛选参数 |
| 播放 | `flag=<线路>&play=<剧集地址>` | 恒返回 `parse: 0`；需要 Referer/Cookie/Origin 的地址改走 `/stream` 反代补头 |

* **聚合站的源定位**：`type_id` / `vod_id` 是复合编号 `subscriptionId::sourceId::payload`，详情里的剧集地址带 `baotvbox:` 前缀。播放请求只带 `flag+play` 也能还原到具体订阅与源。

* **播放串分隔符**：线路 `$$$`、剧集 `#`、集名与地址 `$`。剧集值只剔除 `p2p:` / `thunder:` / `magnet:` / `ed2k:` / `ftp:` / `sftp:` / `file:` / `data:` 这类电视端无解的协议，第三方 JAR 的自定义令牌（如 `hg1dm:`、`pgc@...`）原样保留；播放结果则只接受 http/https。

* **错误口径**：未知请求返回 `{code:0,msg:"unsupported",list:[]}`；出错也返回 HTTP 200 与 `{code:-1,msg,list:[]}`，避免客户端把错误页当成 JSON 解析失败。

* **流反代**：`GET /stream?u=<上游地址>&h[referer]=...&h[cookie]=...`（兼容 `r=<referer>` 简写）做纯字节流转发，不解码、不转码、不落盘；HLS 清单里的分片与子清单会被改写为继续走 `/stream`，保证整条链路都带请求头。

### 时间预算与缓存

LG-TVbox 的 `Http.get` 默认超时已放宽到 45 秒（慢网环境需要）；服务端首页、播放等链路仍按「小于 15 秒」设计以保证快速出画，只有聚合搜索是例外（见下表）：

| 项目 | 预算 |
| --- | --- |
| 单次 Spider 调用（源列表 / 分类 / 列表 / 详情） | 10 秒 |
| 搜索单源（聚合站与单站） | 15 秒，独立失败不拖垮整次搜索；搜索不设总时限，全部源跑完才返回 |
| 聚合首页单项 | 3.5 秒 |
| 聚合首页总预算 | 8.5 秒，到点先返回已完成部分，在途任务继续跑完供下次缓存使用 |
| 播放解析 | 12 秒 |
| 聚合并发 | 源列表 4，搜索 10，首页 4 |

首页与分类列表走 15 分钟内存缓存（最多 256 条）；搜索与播放地址不缓存（地址多带动态 Token 或时间戳）。T4 播放路径不经过 `/api/player/resolve` 的解析结果缓存。

## 设置项

设置分五个页签，应用内保存后立即生效；开启或关闭 Android Spider、修改容器环境或硬件参数需要重新创建容器。

| 页签  | 可配置内容                                                                                             |
| --- | ------------------------------------------------------------------------------------------------- |
| 订阅  | 添加与删除订阅地址、区分单仓 / 多仓 / 直播类型、逐个启用停用、连通性测试、同步、查看源类型统计与健康状态                                           |
| 内容源 | 源列表与分组、单个源启停与隐藏、搜索参与范围、解析偏好与失败重试、源工具批量操作；首页分类（自定义首页货架、选择展示的分类与源、排序）；界面（海报尺寸、列数、封面裁切、字体与界面缩放、播控尺寸） |
| 播放  | 按内容类型（视频 / 音乐 / 有声书 / 直播）选择播放方式、页面播放失败自动转码兜底、默认音量；音频设置（输出设备与驱动，可播放测试音）                            |
| 诊断  | 健康检查、设备直通、系统信息、运行日志、缓存清理、音频诊断、诊断归档                                                                |
| 关于  | 当前版本、更新检查开关与结果、新版本下载入口                                                                            |

## 支持范围

**支持**

* TVBox 与 TVBox2 配置协议：单仓、多仓、直播三类订阅，常见 `sites`、`lives`、`spider`、`flags`、受限 `parses`、`Vod.action`。

* 点播能力：分类、筛选、分页、搜索、详情、选集、播放，兼容旧式 XML CMS。

* 播放响应兼容常见 `url` / `playUrl` / `play_url`、`parse`、header、字幕、弹幕、格式与续播字段；HLS、MP4、FLV 等直链优先直接播放，无扩展名地址先探测媒体响应，网页或间接地址进入解析器与 yt-dlp 兜底。

* 直播输入：TVBox TXT 与扩展 M3U，协议覆盖 HTTP (S)、RTMP (S)、RTSP、SRT、UDP、RTP。

* `searchable=0` 关闭普通搜索，`quickSearch=0` 仅退出跨源快搜。

* 架构：`linux/amd64` 与 `linux/arm64`。

**不支持或存在边界**

* 不执行未知脚本、未知 JAR、未知二进制和未声明的执行协议；没有 TVBox 插件 UI 与账号体系，也不复刻 Android TVBox 的全部能力。

* 订阅根级的 `hosts`、`proxy`、`doh`、`headers`、`ads`、`rules` 只做检测提示，不接管主容器网络和全局请求。

* 网盘登录入口不等于对应网盘的转存和直链一定可用，最终取决于具体源能否返回可播放地址。

* 磁力、推送、工具类源会被识别并标注，但不参与点播浏览；不下载、不解析 P2P / BT / 磁力 / ed2k / 迅雷（`thunder:`）协议，也不提供离线下载、秒传或做种能力。

* Android `csp_* + JAR` 的兼容性以具体 JAR、CPU 架构和真机结果为准，不保证所有历史 JAR 与已失效接口可用；依赖局域网接口、QUIC、UDP 或自定义 Socket 的 JAR 可能不可用。

* 服务端不播放视频，无本机显示、遥控与硬件解码能力；字幕、多音轨、倍速等播放体验取决于客户端设备。

* 更新只提示不自动安装，不会自动重启应用或迁移数据。

## 注意点

* **容器与资源**：普通安装运行三个容器（主服务、DRPY 运行时、受控出口），开启 Android Spider 后增加第四个。Spider 容器为特权模式，镜像 x86\_64 约 0.9 GB、arm64 约 0.6 GB，建议至少预留 1.5 GB 可用内存，非必要不开启。

* **第三方代码的安全边界**：远程 JAR、`ext` 与后续更新由第三方提供者控制，可以执行代码并联网。网络隔离、固定摘要和 MD5 只能降低部分风险，不能证明代码安全。DRPY 与 Android 侧只能经受控出口访问公网，内网、链路本地与元数据地址被阻断。

* **首开与慢源**：单仓配置缓存 5 分钟，分类与媒体列表缓存 24 小时并在启动后与每日凌晨预热；首次访问、上游慢或缓存失效时加载会较久，属正常现象。

* **播放地址不缓存**：多数源的地址携带动态 Token 或时间戳，缓存会导致播放失败。日志可能记录搜索词、频道、内容源与播放地址，对外分享前请检查其中的短期签名与隐私信息。

* **数据与备份**：数据目录 `/var/apps/bao-tv-box/shares/bao-tv-box/data`（SQLite、音频设置、片名索引、直播临时 HLS）。迁移或备份前先停止应用再整体备份；诊断页的「清理缓存」不会删除 SQLite 数据。Android 侧登录凭证与 WebView 数据保存在命名卷 `tv-box-android-app-data`，卸载时删除数据、手动删卷或换新卷都会丢失登录状态。

* **重复安装同版本**：同版本覆盖推送镜像后飞牛可能保留旧缓存，需要在「Docker → 项目管理」对应项目里执行「停止 → 构建」。构建只是重读 Compose、拉取镜像并创建容器，不是在 NAS 上编译，不要删除项目或应用数据。通过 FPK 安装时 fnOS 侧的项目名仍是 `bao-tv-box`；手写 Compose 部署时项目名为 `tv-box-server`。

* **日志位置**：统一日志 `/var/log/apps/bao-tv-box.log`，按 `[lifecycle:*]` 与 `[container:main|drpy|egress|android]` 前缀区分阶段与容器，排障时结合设备架构和脱敏日志反馈。

## 技术栈

TypeScript + Node.js 22、Fastify 5、React 19 + Vite 6、better-sqlite3、Vitest、esbuild、hls.js 与 mpegts.js；部署形态为 Docker Compose + fnOS FPK，FFmpeg 与 yt-dlp 作为服务端兜底工具。

## 致谢

本项目的接口协议与运行时能力来自公开的 TVBox 生态，感谢以下源项目及其维护者：

* 上游项目 BaoTvBox：[https://gitee.com/ostaer/bao-tv-box](https://gitee.com/ostaer/bao-tv-box) —— 本项目基于该仓库修改而来。

* TVBox 及其配置协议：[https://github.com/o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)

* 影视 TV 与 CatVod 爬虫接口体系：[https://github.com/FongMi/TV](https://github.com/FongMi/TV) 、[https://github.com/FongMi/CatVodSpider](https://github.com/FongMi/CatVodSpider) 、[https://github.com/catvod/CatVodTVSpider](https://github.com/catvod/CatVodTVSpider)

* DRPY /drpy2 规则运行时：[https://github.com/hjdhnx/dr\_py](https://github.com/hjdhnx/dr_py) ，构建依赖 [https://github.com/hjdhnx/drpy-webpack](https://github.com/hjdhnx/drpy-webpack)

* `type=4` 协议参考实现：[https://github.com/sec-an/TV\_Spider](https://github.com/sec-an/TV_Spider)
