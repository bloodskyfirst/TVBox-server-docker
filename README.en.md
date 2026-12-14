# TvBoxServer Project Overview

[🇨🇳 Chinese](./README.md) ｜ **🇬🇧 English**

> The Chinese and English versions live in two separate files; click the language above to switch while previewing the repository. `README.md` is the authoritative version.

TvBoxServer is a TV-oriented media app that runs on fnOS / NAS and ships as Docker plus an FPK package. What it does is turn **TVBox-style subscription configs that you add yourself into browsable, playable on-demand and live content**: the server handles subscription parsing, source scheduling, playback resolution and persistence, while video decoding happens on the client — either in a browser page or inside a TV app that subscribes to the gateway's `type=4` endpoint. Any device on the LAN can open the same instance in a browser for configuration and playback; the server does not need a local display or GPU.

> This project provides and maintains no media content and ships with no preconfigured subscriptions. Add subscriptions you are entitled to access yourself in the install wizard or settings page, and comply with local law and the content provider's terms.

## How it works

```
Browser TV UI / LAN devices / T4 clients such as LG-TVbox
        |  REST API + static pages + /t4 protocol (HTTP / WebSocket subscriptions)
        v  host port (8088 by default, changeable in the install wizard)
+--------------------------------------------------------------+
| tv-box-server main service - fixed 8088 inside the container  |
| Fastify gateway: subscription aggregation, source scheduling, |
|                   playback resolution, /stream reverse proxy   |
+--+---------------------+------------------------+-------------+
   | Unix socket         | HTTP :5759             | HTTP :5761
   v                     v                        v
tv-box-drpy        tv-box-drpy-egress       tv-box-android-spider
no TCP port         5759 DRPY public egress  9979 APK bridge (in-container)
worker.sock         5760 Android forward     (only when Android Spider
                         proxy                    is enabled)
                    5761 Android bridge gateway
   |                     |                        |
   +----------+----------+------------+-----------+
              v
SQLite (subscriptions, source health, favourites, history,
        progress, playlists, skip rules)
```

Every site in a subscription is dispatched according to what it declares, and all of them converge on one internal shape (source, category, vod item, detail, play result). The pages above never care which underlying source type produced the data:

| What a source declares        | How it is executed                                       |
| ----------------------------- | -------------------------------------------------------- |
| `type=0/1/2/4` + HTTP(S) `api` | The main container calls the CMS / HTTP Spider API directly |
| `type=3` + `drpy2*.js`        | The DRPY2 container executes the JavaScript rule         |
| `type=3` + `csp_*` + JAR      | The Android Spider container (ReDroid) runs the CatVod JAR |
| Unknown, or no runtime described | Marked unsupported — unknown scripts, JARs and page code are never executed |

## Containers, images and ports

A normal install runs three containers, and a fourth one is added when Android Spider is enabled. **Every in-container port is fixed** (pinned in the Compose environment and in the code defaults); only the host port of the main service can be changed.

| Role | Container name (= Compose service name) | Image | Ports | Published to host | Purpose |
| --- | --- | --- | --- | --- | --- |
| Main service | `tv-box-server` | `bloodskyfirst/tv-box-server:<tag>` | fixed `8088` in-container; host side `8088` by default | **Yes (the only exposed port)** | Web UI, REST API, `/t4` protocol endpoints, `/stream` reverse proxy |
| DRPY runtime | `tv-box-drpy` | `bloodskyfirst/tv-box-drpy:<tag>` | no TCP port | No | Talks to the main service over the Unix socket `/run/baotvbox-drpy/worker.sock` on the shared volume `tv-box-drpy-run`; attached only to the internal `drpy_runtime` network, and every public request is handed to the controlled egress |
| Controlled egress | `tv-box-drpy-egress` | `bloodskyfirst/tv-box-drpy-egress:<tag>` | `5759` / `5760` / `5761` | No | `5759` DRPY public egress (`POST /fetch`, `GET /health`); `5760` Android forward proxy; `5761` Android bridge gateway (forwards to `9979` on the Android container) |
| Android Spider (optional) | `tv-box-android-spider` | `bloodskyfirst/tv-box-android-spider:<tag>` | `9979` | No | Bridge HTTP server inside the APK; the main service reaches it through `http://tv-box-drpy-egress:5761` and never connects to the container directly |

Naming conventions:

* **Project and containers**: the Compose project is `tv-box-server`, and container names match the Compose service names. Containers reach each other by **service name** over DNS (for example the main service calls `http://tv-box-drpy-egress:5761`), not by `container_name`, so rename both together.

* **The three Node images are the same code**: the main service, DRPY and the controlled egress only differ in their start command (`dist/server/index.js` / `dist/drpy/index.js` / `dist/drpy/egressProxy.js`). Build once and tag three times; layers are shared when pushing. Any change under `src/drpy/*` requires re-tagging all three, while changes limited to `src/server/*` or the frontend only need the main service rebuilt.

* **Use immutable date tags** (such as `20261208`) instead of relying on `:latest`. Deploy locally with `docker compose up -d --no-build --pull never`; on a remote server run `docker compose pull` and then `up -d`.

* **Self-hostable runtime base**: fast-release images (`Dockerfile.release`) reuse a prebuilt base containing architecture-specific production `node_modules` (native modules such as `better-sqlite3`), system packages and yt-dlp. The base digest and dependency fingerprint are pinned in `scripts/runtime-base.env`, which by default points at the project author's Tencent CCR. To remove that external dependency and host the base on your own Docker Hub, run `npm run docker:login` then `npm run runtime-base:push` (multi-arch `buildx`, pushing `bloodskyfirst/bao-tv-box-runtime-base`); the script writes the new digest and fingerprint back to `scripts/runtime-base.env` automatically. Subsequent releases with `USE_RUNTIME_BASE=1` (default) build from your own base; published images are always self-contained and never depend on the base registry being online. The `USE_RUNTIME_BASE=0` full build from `Dockerfile` remains available as a fallback.

* **Pre-download yt-dlp (optional speedup)**: fetching yt-dlp from GitHub during a base build often runs below 100KB/s in mainland China and hits the in-build 600s timeout. Run `npm run yt-dlp:fetch` locally first to place both architecture binaries in `vendor/yt-dlp/` (resume + multi-mirror rotation + sha256 check, safe to re-run). `npm run runtime-base:push` then prefers the local files and skips the network; it falls back to the original download only when the prebuilt file is missing or fails verification. `vendor/yt-dlp/` is not excluded by `.dockerignore` and enters the build context (~80MB).

* **Named volumes**: `tv-box-drpy-run` (DRPY socket runtime directory, regenerated on recreate) and `tv-box-android-app-data` (Android credentials and WebView data — deleting it or switching to a fresh volume loses login state).

* **Paths you must not rename**: on fnOS the host data directory `/var/apps/bao-tv-box/shares/bao-tv-box/data` and the log file `/var/log/apps/bao-tv-box.log` belong to the fnOS app contract (`appname=bao-tv-box`, validated by the uninstall script) and are unrelated to container/image renames. The log file must already exist as a regular file, otherwise Docker creates a directory with that name and the container fails to start. On a non-fnOS host, point them at your own paths.

Network layout: the main service and the egress sit on `default` (public egress allowed); DRPY sits only on `drpy_runtime` (`internal: true`, no outbound route); Android Spider sits on `android_runtime`. Except for the main service's host port, all ports are visible only inside the Docker networks and cannot be reached from the LAN.

## Feature areas

* **Subscriptions**: TVBox single-repo, multi-repo and live-list subscriptions. Multiple addresses, per-subscription enable/disable, connectivity test and sync, with counts and health per recognised source type (CMS / DRPY / Android Spider / live). A multi-repo expands at most 100 sub-repos, and unchanged addresses keep their previous enable state and health. Config parsing uses JSON5 for tolerance — comments, single quotes and trailing commas are accepted, but JavaScript expressions are not executed.

* **Source management**: browse all sources by subscription and group; enable, hide, set the search participation scope or change the resolution preference per source, plus bulk enable/disable and retry of failed sources. A source that fails testing keeps its config but pauses out of aggregation, and rejoins automatically after a successful retest or sync.

* **Browsing and search**: home categories and recommendation slots, second-level categories and filters, cross-source aggregated search (enabled sources only, rate-limited per runtime, results streamed continuously, and the job stops when the page disconnects), and pinyin-aware search input (the title index is built by a background sync).

* **Detail and episodes**: organised as source → play line → episode, with poster, year, region, cast, director and description, plus favourites and add-to-playlist.

* **Live TV**: multiple origins and lines merged per channel, EPG programme metadata preserved, with group browsing and keyword filtering.

* **Playback**: in-page HLS/MSE or direct proxy passthrough, with episode selection, line switching (switching lines keeps the current episode where possible), previous/next and automatic next-episode playback (never across lines), subtitles and a danmaku overlay. If in-page playback fails, the server falls back to FFmpeg transcoding according to policy.

* **Library state**: favourites, watch history, playback progress, play queue and playlist, plus intro/outro skip rules configured per title or per source.

* **Cloud drives**: recognises cloud-drive share URLs returned by sources and offers login, save-to-drive and playable-link resolution across eight providers — Aliyun Drive, Baidu, China Mobile Cloud Disk, 123 Pan, Quark, Tianyi, UC and Xunlei. Quark and UC use QR-code login; the rest use a cookie or credentials. Note that this refers to each drive's HTTP share links (save-to-drive and direct-link resolution) only — no P2P / BT / magnet / ed2k / Xunlei download protocol is involved. Non-HTTP addresses such as `magnet:`, `ed2k:`, `thunder:` and `p2p:` are detected and labelled as magnet / push / utility sources, but do not participate in on-demand browsing, and offline download or instant-transfer is not supported.

* **Outbound API**: besides its own pages, the gateway publishes subscriptions and endpoints using the TVBox `type=4` protocol, so any other TVBox-family client can subscribe to it as a single site — browsing, search, detail and playback all go through the same entry point. Addresses that need anti-hotlinking headers are forwarded by the stream reverse proxy with those headers added; direct sources are still fetched by the client straight from the origin.

* **Diagnostics and operations**: health check, device passthrough status, system info, unified log viewer, cache cleanup, audio device probing and test tone, and diagnostic archive export/share.

* **Update check**: manual or automatic check for new versions, showing only the changelog and download link.

## Outbound API (T4 / type=4)

The main service serves its own REST API and the TVBox `type=4` protocol on the same port, so a TV client (LG-TVbox and friends) can subscribe to it as a single site. Every T4 endpoint is a bare `GET`, no User-Agent check, always answers JSON and sets `cache-control: no-store`.

### Subscription entries

| Endpoint | What it returns |
| --- | --- |
| `GET /t4` | One aggregate site `main` (named "server聚合", `api` points at `/t4/main`) |
| `GET /t4/subscription` | Identical to `/t4`, kept for older clients |
| `GET /t4/sites` | The aggregate site plus one standalone site per internal source; `key` is `<sourceId>@<subscriptionId>` and `api` is `/t4/<URL-encoded key>` |
| `GET /t4/sites-socket` | Same sites as `/t4/sites`, plus a top-level `socket` marker: clients that understand it switch to the WebSocket subscription link (`api` stays HTTP as a fallback) |

Site fields are fixed: `type: 4`, `searchable: 1`, `quickSearch: 1`, `filterable: 1`, `ext: ""`.

#### WebSocket acceleration (optional, coexists with HTTP)

> **Purpose**: this is an **optional optimization path built for LG-TVbox clients**, not a required feature. The project's own web TV UI keeps using the original HTTP link; only external TVBox clients (currently LG-TVbox) that subscribe to `/t4/sites-socket` and recognize the `socket` marker switch to WebSocket. Both links coexist without interfering: clients that do not support it keep using HTTP with unchanged functionality and behaviour.

What it optimizes is the "stream results back source by source" experience: over HTTP, aggregate search and per-source home subscriptions wait until the server finishes every source before returning once; over WebSocket, each source's query is an independent subscription whose result is pushed to the client as soon as it arrives — first paint is faster, slow sources no longer block the rest, and many short-lived handshakes are avoided.

`/t4/sites-socket` returns a `socket` field like `{"url":"ws://<host>:<port>/socket","protocol":1}`, with `url` generated from the Host used to fetch the subscription. Only clients supporting this protocol (e.g. newer LG-TVbox) act on it: detect the marker → connect to `ws://<host>:<port>/socket` → send queries as subscriptions → render on arrival. Clients that ignore `socket` keep using the HTTP `api` unchanged — **fully backward compatible**.

`WS /socket` protocol (JSON text frames, one global connection, concurrent subscriptions routed by `requestId`):

| Direction | Message |
| --- | --- |
| client → server | `{requestId, token, action, siteKey, args}`; `action` ∈ `home`/`category`/`search`/`detail`/`play`, `args` are the corresponding query params |
| server → client | `{requestId, token, done:true, payload}`, one push per subscription as soon as it completes (first result clears loading, later ones append incrementally) |
| heartbeat | client `{type:"ping"}` → server `{type:"pong"}` |

Each subscription is restored to a standard `GET /t4/:siteKey?<args>` and executed via internal `app.inject`, so **home/category/search/detail/play, caching, timeout policy and the Android serialization gate all reuse the exact same implementation as HTTP** — no duplicated logic. For multi-source search the client sends one subscription per source; Android sources still queue through the executor's serialization gate (peak=1) and never hit the bridge concurrently. The client auto-reconnects with exponential backoff, surfaces a prompt on refusal/server shutdown, and falls back to HTTP on any subscription failure so loading never stalls.

* **Standalone sites must carry the subscription ID**: otherwise same-named sources from different subscriptions would produce identical `key` and `api`, the client would deduplicate them down to one, and requests would fall back to the primary subscription. A `siteKey` without `@` resolves against the default (primary) subscription.

* **Cross-subscription duplicate labels**: when the same source name appears more than once, the display name gets ` 单N` (single-repo) or ` 多N` (a sub-repo expanded from a multi-repo) appended, where `N` is the source's original 1-based position in its own subscription's source list; no label when the name is unique. Aggregate home categories read `源名·分类名 单3`. Live sources never enter T4, so there is no live label.

### Site endpoint `GET /t4/:siteKey`

`siteKey` is `main` (aggregate) or `<sourceId>@<subscriptionId>` (standalone); the query string selects one of five operations:

| Operation | Query | Notes |
| --- | --- | --- |
| Home | `filter=true` | Returns `class` (categories) plus `list` (first page of the first category as recommendations). The aggregate site merges at most the first 6 sources |
| Search | `wd=<keyword>&pg=<page>` | Never cached. Always searches with `quick=true` (AppleCMS/drpy sources only return results in quick mode); the aggregate site searches every searchable source (no truncation); each source has an independent 15 s timeout so a slow one never sinks the rest |
| Detail | `ac=detail&ids=<id[,id...]>` | Only the first id is used; `ids` takes precedence over `t` |
| Category list | `ac=detail\|videolist\|list&t=<category>&pg=<page>&extend=<JSON>` | When `extend` is an object containing `filters`, those are merged into the filter parameters |
| Play | `flag=<line>&play=<episode url>` | Always answers `parse: 0`; addresses that require Referer/Cookie/Origin are rewritten to the `/stream` proxy so the headers are added server-side |

* **Source locating on the aggregate site**: `type_id` / `vod_id` are composite ids `subscriptionId::sourceId::payload`, and episode urls in details carry a `baotvbox:` prefix. A play request that only sends `flag+play` can still be routed back to the exact subscription and source.

* **Play-string separators**: lines `$$$`, episodes `#`, episode name and url `$`. Episode values only drop protocols a TV can never play (`p2p:`, `thunder:`, `magnet:`, `ed2k:`, `ftp:`, `sftp:`, `file:`, `data:`); custom tokens used by third-party JARs (such as `hg1dm:` or `pgc@...`) are passed through untouched. Play results, on the other hand, only accept http/https.

* **Error contract**: unknown requests answer `{code:0,msg:"unsupported",list:[]}`; failures also answer HTTP 200 with `{code:-1,msg,list:[]}` so the client never mistakes an error page for a JSON parse failure.

* **Stream proxy**: `GET /stream?u=<upstream>&h[referer]=...&h[cookie]=...` (the `r=<referer>` shorthand is also accepted) is a pure byte-stream passthrough — no decoding, no transcoding, nothing written to disk. Segments and sub-playlists inside an HLS manifest are rewritten to keep going through `/stream` so the whole chain carries the headers.

### Time budgets and caching

LG-TVbox's `Http.get` timeout has been relaxed to 45 seconds (needed on slow networks). Server-side home/play paths still target "under 15 seconds" for a fast first frame; aggregate search is the only exception (see below):

| Item | Budget |
| --- | --- |
| A single Spider call (source list / categories / list / detail) | 10 s |
| One search source (aggregate and per-source sites) | 15 s — fails independently without sinking the whole search; search has no total deadline and answers only after every source finishes |
| One aggregate home item | 3.5 s |
| Aggregate home total | 8.5 s — returns whatever has finished, in-flight work keeps running for the next cache fill |
| Play resolution | 12 s |
| Aggregate concurrency | 4 for source list, 10 for search, 4 for home |

Home and category lists use a 15-minute in-memory cache (256 entries max); search results and play addresses are never cached (they usually carry dynamic tokens or timestamps). The T4 play path does not go through the resolve cache of `/api/player/resolve`.

## Settings

Five tabs. Changes take effect as soon as they are saved inside the app; toggling Android Spider or changing container environment and hardware parameters requires recreating the containers.

| Tab            | What you can configure                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subscriptions  | Add and remove subscription addresses, distinguish single-repo / multi-repo / live, enable and disable individually, connectivity test, sync, source-type counts and health |
| Sources        | Source list and groups, per-source enable and hide, search scope, resolution preference and retry-failed, bulk operations in source tools; home categories (custom shelves, which categories and sources to show, ordering); UI (poster size, columns, cover cropping, font and UI scaling, player-control sizing) |
| Playback       | Playback mode per content type (video / music / audiobook / live), automatic transcode fallback when in-page playback fails, default volume; audio settings (output device and driver, with a test tone) |
| Diagnostics    | Health check, device passthrough, system info, runtime logs, cache cleanup, audio diagnostics, diagnostic archive                                            |
| About          | Current version, update-check toggle and result, download link for a new version                                                                            |

## What is supported

**Supported**

* The TVBox and TVBox2 config protocols: single-repo, multi-repo and live subscriptions, common `sites`, `lives`, `spider`, `flags`, restricted `parses`, and `Vod.action`.

* On-demand capability: categories, filters, pagination, search, detail, episodes and playback, including legacy XML CMS.

* Play-response compatibility for the common `url` / `playUrl` / `play_url`, `parse`, header, subtitle, danmaku, format and resume fields. HLS, MP4, FLV and other direct links play first; extension-less addresses are probed for a media response; page URLs or indirect addresses go through the resolvers with yt-dlp as the last resort.

* Live input: TVBox TXT and extended M3U, with protocol coverage of HTTP(S), RTMP(S), RTSP, SRT, UDP and RTP.

* `searchable=0` removes a source from regular search; `quickSearch=0` removes it from cross-source quick search only.

* Architectures: `linux/amd64` and `linux/arm64`.

**Not supported or limited**

* Unknown scripts, unknown JARs, unknown binaries and undeclared execution protocols are never executed. There is no TVBox plugin UI or account system, and not every capability of the Android TVBox client is reproduced.

* Root-level `hosts`, `proxy`, `doh`, `headers`, `ads` and `rules` are only detected and reported; they do not take over the main container's network or global requests.

* A cloud-drive login entry does not guarantee that saving or direct-link resolution works for that drive — it comes down to whether a particular source can return a playable URL.

* Magnet, push and utility-type sources are detected and labelled but do not participate in on-demand browsing. P2P / BT / magnet / ed2k / Xunlei (`thunder:`) protocols are neither downloaded nor resolved, and there is no offline-download, instant-transfer or seeding capability.

* Android `csp_* + JAR` compatibility depends on the specific JAR, CPU architecture and real-device results; not every historical JAR or already-defunct endpoint is guaranteed to work. JARs relying on LAN interfaces, QUIC, UDP or custom sockets may fail.

* The server does not play video: no local display, remote-control integration or hardware decoding. Subtitles, multiple audio tracks and playback speed depend on the client device.

* Updates are announced, never installed automatically; the app is not restarted and data is not migrated on its own.

## Things to know

* **Containers and resources**: a normal install runs three containers (main service, DRPY runtime, controlled egress); enabling Android Spider adds a fourth. The Spider container runs privileged, its image is roughly 0.9 GB on x86\_64 and 0.6 GB on arm64, and at least 1.5 GB of free memory is recommended — leave it off unless you need it.

* **Security boundary of third-party code**: remote JARs, `ext` values and later updates are controlled by third-party providers and can execute code and reach the network. Network isolation, pinned digests and MD5 checks reduce some risk but cannot prove code safe. The DRPY and Android sides can reach the public internet only through the controlled egress; private, link-local and metadata addresses are blocked.

* **First run and slow sources**: a single-repo config is cached for 5 minutes, category and media lists for 24 hours with warm-up at startup and daily in the early hours. The first visit, a slow upstream, or an expired cache means longer loading times — that is expected.

* **Play URLs are never cached**: most sources issue URLs with a dynamic token or timestamp, so caching would break playback. Logs may contain search terms, channels, sources and play URLs; check for short-lived signatures and privacy details before sharing them.

* **Data and backups**: the data directory is `/var/apps/bao-tv-box/shares/bao-tv-box/data` (SQLite, audio settings, title index, temporary live HLS). Stop the app before migrating or backing the whole thing up, and note that "Clear cache" on the diagnostics page does not delete SQLite data. Android-side credentials and WebView data live in the named volume `tv-box-android-app-data`, so uninstall-with-data-deletion, removing that volume or switching to a fresh one loses login state.

* **Reinstalling the same version**: after pushing an image with an unchanged version tag, fnOS may keep the old cache, so use Docker → Projects → the matching project → Stop then Build. Build only re-reads the Compose file, pulls the image and recreates containers — it does not compile on the NAS. Do not delete the project or its application data. An FPK install keeps the fnOS project name `bao-tv-box`; a hand-written Compose deployment uses the project name `tv-box-server`.

* **Log location**: unified logging at `/var/log/apps/bao-tv-box.log`, with `[lifecycle:*]` and `[container:main|drpy|egress|android]` prefixes separating stage and container. When reporting issues, include the device architecture and redacted logs.

## Tech stack

TypeScript + Node.js 22, Fastify 5, React 19 + Vite 6, better-sqlite3, Vitest, esbuild, hls.js and mpegts.js. Deployment is Docker Compose plus an fnOS FPK, with FFmpeg and yt-dlp as server-side fallback tools.

## Acknowledgements

The protocol surface and runtime capabilities come from the public TVBox ecosystem. Thanks to these upstream projects and their maintainers:

* Upstream BaoTvBox project: [https://gitee.com/ostaer/bao-tv-box](https://gitee.com/ostaer/bao-tv-box) — this project is a fork based on that repository.

* TVBox and its config protocol: [https://github.com/o0HalfLife0o/TVBoxOSC](https://github.com/o0HalfLife0o/TVBoxOSC)

* FongMi TV and the CatVod spider interface family: [https://github.com/FongMi/TV](https://github.com/FongMi/TV), [https://github.com/FongMi/CatVodSpider](https://github.com/FongMi/CatVodSpider), [https://github.com/catvod/CatVodTVSpider](https://github.com/catvod/CatVodTVSpider)

* DRPY / drpy2 rule runtime: [https://github.com/hjdhnx/dr\_py](https://github.com/hjdhnx/dr_py), with build dependency [https://github.com/hjdhnx/drpy-webpack](https://github.com/hjdhnx/drpy-webpack)

* Reference implementation of the `type=4` protocol: [https://github.com/sec-an/TV\_Spider](https://github.com/sec-an/TV_Spider)
