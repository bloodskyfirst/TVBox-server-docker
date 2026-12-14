#!/bin/bash
set -euo pipefail

# 在本机预下载 yt-dlp 的两个架构二进制到 vendor/yt-dlp/，供 Dockerfile.runtime-base 直接 COPY。
# 这样构建基座时完全跳过 GitHub 慢下载（国内链路常低于 100KB/s，易触发 600s 超时）。
# 支持断点续传与多节点轮换；每个文件下载后按固定 sha256 校验，校验失败会删除并重试。
# 已存在且校验通过的文件会跳过，可安全重复运行。

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST_DIR="${ROOT_DIR}/vendor/yt-dlp"

VERSION="2026.07.04"
SHA_AMD64="6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae"
SHA_ARM64="b6ce97646773070d7a7ffd6bbbdcaecb47c48483909c54c915bf08a7a9b5e0b1"

# 依次尝试这些前缀；留空表示直连 GitHub。首个字节可用即持续用该节点。
PROXIES=(
  "https://ghfast.top/"
  "https://gh-proxy.com/"
  "https://gh.llkk.cc/"
  ""
)

MAX_ATTEMPTS="${YT_DLP_FETCH_ATTEMPTS:-12}"
CONNECT_TIMEOUT=15
MAX_TIME=300
# 速度低于 25KB/s 持续 30s 就放弃当前节点并轮换，避免卡在慢链路上耗满 MAX_TIME。
SPEED_LIMIT=25600
SPEED_TIME=30

log() { printf '%s\n' "$*"; }

verify() {
  local file="$1" expected="$2"
  [ -s "$file" ] || return 1
  local actual
  actual="$(sha256sum "$file" | awk '{print $1}')"
  [ "$actual" = "$expected" ]
}

size_of() {
  local file="$1"
  if [ -f "$file" ]; then wc -c < "$file" | tr -d ' '; else echo 0; fi
}

fetch_asset() {
  local asset="$1" expected="$2"
  local target="${DEST_DIR}/${asset}"
  local url="https://github.com/yt-dlp/yt-dlp/releases/download/${VERSION}/${asset}"

  if verify "$target" "$expected"; then
    log "[skip] $asset 已存在且 sha256 校验通过 ($(size_of "$target") bytes)"
    return 0
  fi

  log "[fetch] $asset -> $target"
  local attempt=1
  while [ "$attempt" -le "$MAX_ATTEMPTS" ]; do
    local proxy="${PROXIES[$(( (attempt - 1) % ${#PROXIES[@]} ))]}"
    local full="${proxy}${url}"
    log "  尝试 ${attempt}/${MAX_ATTEMPTS}: ${proxy:-直连}  (已下载 $(size_of "$target") bytes)"

    # -C - 断点续传：若目标已存在且服务器支持 Range，则从断点继续；否则从头。
    if curl -L --fail --retry 0 --http1.1 \
      --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
      --speed-limit "$SPEED_LIMIT" --speed-time "$SPEED_TIME" \
      -C - "$full" --output "$target"; then
      if verify "$target" "$expected"; then
        log "[ok] $asset 校验通过 ($(size_of "$target") bytes)"
        return 0
      fi
      log "  sha256 不匹配，删除重下"
      rm -f "$target"
    else
      log "  本次下载未成功，保留已下载部分用于下次续传"
    fi
    attempt=$((attempt + 1))
  done

  log "[fail] $asset 在 ${MAX_ATTEMPTS} 次尝试后仍未通过校验" >&2
  return 1
}

mkdir -p "$DEST_DIR"
log "yt-dlp 版本: $VERSION"
log "输出目录: $DEST_DIR"
log ""
fetch_asset "yt-dlp_linux" "$SHA_AMD64"
fetch_asset "yt-dlp_linux_aarch64" "$SHA_ARM64"
log ""
log "全部就绪。现在可运行: npm run runtime-base:push"
