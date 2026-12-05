#!/bin/bash
set -uo pipefail

log() {
  printf '[baotvbox-kiosk] %s\n' "$*" >&2
}

require_command() {
  local name="$1"
  if ! command -v "$name" >/dev/null 2>&1; then
    log "$name not found, skip display kiosk"
    exit 0
  fi
}

wait_for_server() {
  local health_url="http://127.0.0.1:${BAOTVBOX_PORT:-8088}/api/health"

  # 服务端先起来，浏览器再进入 kiosk，避免本机显示器首屏停在错误页。
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "$health_url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done

  log "server health check timed out: $health_url"
  exit 0
}

wayland_socket_accepts_connections() {
  local socket_path="$1"

  # 只看到 socket 文件还不够，Weston 可能尚未完成初始化；这里用 Node 真正连一次，避免 Chromium 抢跑后报 Connection refused。
  node -e '
const net = require("node:net");
const socketPath = process.argv[1];
const socket = net.createConnection(socketPath);
const timeout = setTimeout(() => {
  socket.destroy();
  process.exit(1);
}, 500);

socket.once("connect", () => {
  clearTimeout(timeout);
  socket.end();
  process.exit(0);
});

socket.once("error", () => {
  clearTimeout(timeout);
  process.exit(1);
});
' "$socket_path" >/dev/null 2>&1
}

wait_for_wayland() {
  local socket_path="${XDG_RUNTIME_DIR}/${wayland_socket}"

  for _ in $(seq 1 20); do
    if [ -S "$socket_path" ] && wayland_socket_accepts_connections "$socket_path"; then
      return 0
    fi
    if ! kill -0 "$weston_pid" >/dev/null 2>&1; then
      log "weston exited before Wayland socket was ready"
      [ -f "$weston_log" ] && tail -n 80 "$weston_log" >&2
      exit 0
    fi
    sleep 0.5
  done

  log "Wayland socket not ready: $socket_path"
  ls -la "$XDG_RUNTIME_DIR" >&2 2>/dev/null || true
  [ -f "$weston_log" ] && tail -n 80 "$weston_log" >&2
  exit 0
}

clear_stale_wayland_socket() {
  local socket_path="${XDG_RUNTIME_DIR}/${wayland_socket}"

  if [ -S "$socket_path" ] || [ -e "${socket_path}.lock" ]; then
    log "removing stale Wayland socket ${socket_path}"
    rm -f "$socket_path" "${socket_path}.lock"
  fi
}

is_safe_display_mode() {
  local value="$1"
  [ "$value" = "preferred" ] || [ "$value" = "current" ] || printf '%s' "$value" | grep -Eq '^[0-9]{3,5}x[0-9]{3,5}(@[0-9]{1,3}(\.[0-9]{1,3})?)?$'
}

is_safe_display_output() {
  local value="$1"
  [ -z "$value" ] || printf '%s' "$value" | grep -Eq '^[A-Za-z0-9_.:-]+$'
}

refresh_display_output_from_runtime() {
  local runtime_file="${BAOTVBOX_RUNTIME_SETTINGS_FILE:-/data/runtime-settings.env}"
  local persisted=""

  # 主服务会在监听端口前保存唯一已连接的 DRM 接口；Kiosk 等服务就绪后再读取一次，
  # 使首次安装也能直接使用自动探测结果，同时不覆盖安装向导或用户已有的显式选择。
  if [ -n "${BAOTVBOX_DISPLAY_OUTPUT:-}" ] || [ ! -f "$runtime_file" ]; then
    return
  fi
  persisted="$(awk -F= '$1 == "BAOTVBOX_DISPLAY_OUTPUT" { print substr($0, index($0, "=") + 1); exit }' "$runtime_file" 2>/dev/null || true)"
  if [ -n "$persisted" ] && is_safe_display_output "$persisted"; then
    export BAOTVBOX_DISPLAY_OUTPUT="$persisted"
    log "using persisted automatic display output ${persisted}"
  fi
}

detect_display_output() {
  local configured="${BAOTVBOX_DISPLAY_OUTPUT:-}"
  if is_safe_display_output "$configured" && [ -n "$configured" ]; then
    printf '%s' "$configured"
    return
  fi

  local status_path status output_name
  for status_path in /sys/class/drm/card*-*/status; do
    [ -f "$status_path" ] || continue
    status="$(cat "$status_path" 2>/dev/null || true)"
    if [ "$status" = "connected" ]; then
      output_name="$(basename "$(dirname "$status_path")")"
      printf '%s' "${output_name#card*-}"
      return
    fi
  done
}

write_weston_config() {
  local mode="${BAOTVBOX_DISPLAY_MODE:-preferred}"
  local output

  if ! is_safe_display_mode "$mode"; then
    log "invalid BAOTVBOX_DISPLAY_MODE=${mode}, fallback to preferred"
    mode="preferred"
  fi

  output="$(detect_display_output)"
  weston_config="${BAOTVBOX_WESTON_CONFIG:-/tmp/baotvbox-weston.ini}"
  {
    printf '[core]\n'
    printf 'idle-time=0\n'
    if [ -n "$output" ]; then
      printf '\n[output]\n'
      printf 'name=%s\n' "$output"
      printf 'mode=%s\n' "$mode"
    fi
  } > "$weston_config"

  if [ -n "$output" ]; then
    log "weston output ${output} mode ${mode}"
  else
    log "no connected DRM output detected, weston will use default output mode"
  fi
}

require_command curl
require_command node
require_command weston
require_command chromium
wait_for_server
refresh_display_output_from_runtime

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/baotvbox-runtime}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
wayland_socket="${WAYLAND_DISPLAY}"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
clear_stale_wayland_socket

kiosk_url="${BAOTVBOX_KIOSK_URL:-http://127.0.0.1:${BAOTVBOX_PORT:-8088}/?surface=display}"
chromium_user_data_dir="${BAOTVBOX_CHROMIUM_USER_DATA_DIR:-/data/chromium-kiosk}"
weston_log="${BAOTVBOX_WESTON_LOG:-/tmp/baotvbox-weston.log}"
weston_shell="${BAOTVBOX_WESTON_SHELL:-kiosk-shell.so}"
weston_tty="${BAOTVBOX_KIOSK_TTY:-1}"
weston_pid=""
chromium_pid=""
weston_config=""

wait_for_first_child() {
  local pid

  while true; do
    for pid in "$@"; do
      if ! kill -0 "$pid" >/dev/null 2>&1; then
        wait "$pid"
        return "$?"
      fi
    done
    sleep 0.1
  done
}

terminate_child() {
  local pid="$1"
  local name="$2"
  local attempts="${BAOTVBOX_STOP_WAIT_ATTEMPTS:-100}"
  local attempt=0

  case "$attempts" in
    '' | *[!0-9]*) attempts=100 ;;
  esac
  if [ "$attempts" -lt 1 ]; then
    attempts=1
  fi
  if [ -z "$pid" ]; then
    return
  fi
  if kill -0 "$pid" >/dev/null 2>&1; then
    log "正在停止 ${name}; pid=${pid}"
    kill "$pid" >/dev/null 2>&1 || true
    while [ "$attempt" -lt "$attempts" ]; do
      if ! kill -0 "$pid" >/dev/null 2>&1; then
        break
      fi
      attempt=$((attempt + 1))
      sleep 0.1
    done
  fi
  if kill -0 "$pid" >/dev/null 2>&1; then
    log "$name did not exit after SIGTERM, sending SIGKILL"
    kill -KILL "$pid" >/dev/null 2>&1 || true
  fi
  wait "$pid" >/dev/null 2>&1 || true
  log "${name} 已停止; pid=${pid}"
}

cleanup() {
  trap - INT TERM EXIT
  terminate_child "$chromium_pid" "chromium"
  terminate_child "$weston_pid" "weston"
}

trap cleanup INT TERM EXIT

weston_args=(
  "--backend=drm-backend.so"
  "--shell=${weston_shell}"
  "--log=${weston_log}"
  "--socket=${wayland_socket}"
  "--idle-time=0"
  "--continue-without-input"
)

write_weston_config
if [ -n "$weston_config" ] && [ "${BAOTVBOX_DISPLAY_MODE:-preferred}" != "current" ]; then
  weston_args+=("--config=${weston_config}")
elif [ "${BAOTVBOX_DISPLAY_MODE:-preferred}" = "current" ]; then
  weston_args+=("--current-mode")
fi

if [ -n "$weston_tty" ] && [ -e "/dev/tty${weston_tty}" ]; then
  weston_args+=("--tty=${weston_tty}")
fi

log "starting weston for display kiosk"
weston "${weston_args[@]}" &
weston_pid="$!"
log "Weston 已启动; pid=${weston_pid}"

wait_for_wayland

# Chromium 异常退出或重装迁移后会留下单实例锁；清掉锁文件，避免本机显示器 kiosk 被旧 profile 拦住。
rm -f \
  "${chromium_user_data_dir}/SingletonLock" \
  "${chromium_user_data_dir}/SingletonCookie" \
  "${chromium_user_data_dir}/SingletonSocket"

mkdir -p "${chromium_user_data_dir}/Default"
cat > "${chromium_user_data_dir}/Default/Preferences" <<'JSON'
{"translate":{"enabled":false},"intl":{"accept_languages":"zh-CN,zh"},"browser":{"enable_spellchecking":false}}
JSON

log "opening ${kiosk_url}"
chromium \
  --enable-features=UseOzonePlatform \
  --ozone-platform=wayland \
  --kiosk \
  --app="$kiosk_url" \
  --no-sandbox \
  --no-first-run \
  --noerrdialogs \
  --accept-lang=zh-CN,zh \
  --autoplay-policy=no-user-gesture-required \
  --disable-background-networking \
  --disable-component-update \
  --disable-default-apps \
  --disable-features=Translate,AutofillServerCommunication,MediaRouter,OptimizationHints,PasswordManagerOnboarding,PrivacySandboxSettings4 \
  --disable-infobars \
  --disable-search-engine-choice-screen \
  --disable-session-crashed-bubble \
  --disable-dev-shm-usage \
  --disable-sync \
  --disable-translate \
  --lang=zh-CN \
  --overscroll-history-navigation=0 \
  --password-store=basic \
  --user-data-dir="${chromium_user_data_dir}" &
chromium_pid="$!"
log "Chromium 已启动; pid=${chromium_pid}"

wait_for_first_child "$weston_pid" "$chromium_pid"
kiosk_status="$?"
if ! kill -0 "$weston_pid" >/dev/null 2>&1; then
  log "weston exited unexpectedly after kiosk startup"
else
  log "chromium exited unexpectedly"
fi

# 正常退出同样代表本机界面已不可用，返回非零交给显示监督器按连接状态恢复，不影响主服务。
if [ "$kiosk_status" -eq 0 ]; then
  exit 1
fi
exit "$kiosk_status"
