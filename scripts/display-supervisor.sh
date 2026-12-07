#!/bin/bash
set -uo pipefail

log() {
  printf '[baotvbox-display] %s\n' "$*" >&2
}

is_safe_output() {
  local value="$1"
  [ -z "$value" ] || printf '%s' "$value" | grep -Eq '^[A-Za-z0-9_.:-]+$'
}

is_trusted_automatic_output() {
  local value="$1"

  is_safe_output "$value" || return 1
  # simpledrm/固件帧缓冲常创建 Unknown-1、Virtual 或 Writeback，占位接口不能代表电视真实在线。
  ! printf '%s' "$value" | grep -Eiq '(^|[-_])(Unknown|Virtual|Writeback|None)([-_]|$)'
}

normalize_positive_number() {
  local value="$1"
  local fallback="$2"

  if printf '%s' "$value" | grep -Eq '^[0-9]+([.][0-9]+)?$' && ! printf '%s' "$value" | grep -Eq '^0+([.]0+)?$'; then
    printf '%s' "$value"
    return
  fi
  printf '%s' "$fallback"
}

normalize_positive_integer() {
  local value="$1"
  local fallback="$2"

  case "$value" in
    '' | *[!0-9]*) printf '%s' "$fallback" ;;
    0) printf '%s' "$fallback" ;;
    *) printf '%s' "$value" ;;
  esac
}

read_runtime_setting() {
  local key="$1"
  local fallback="$2"
  local file="${BAOTVBOX_RUNTIME_SETTINGS_FILE:-/data/runtime-settings.env}"
  local value=""

  if [ -f "$file" ]; then
    value="$(awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1); exit }' "$file" 2>/dev/null || true)"
  fi
  if [ -n "$value" ]; then
    printf '%s' "$value"
    return
  fi
  printf '%s' "$fallback"
}

connector_name() {
  local status_path="$1"
  local directory_name

  directory_name="$(basename "$(dirname "$status_path")")"
  printf '%s' "${directory_name#card*-}"
}

connector_has_display_data() {
  local connector_dir="$1"

  # modes 通常在握手后最先出现；部分驱动只提供 EDID，任一证据存在即可进入自动候选。
  [ -s "${connector_dir}/modes" ] || [ -s "${connector_dir}/edid" ]
}

output_priority() {
  local output="$1"

  if printf '%s' "$output" | grep -Eiq '(^|[-_])(HDMI|DP|DisplayPort|DVI)([-_]|$)'; then
    printf '1'
  elif printf '%s' "$output" | grep -Eiq '(^|[-_])(eDP|DSI|LVDS)([-_]|$)'; then
    printf '2'
  else
    printf '3'
  fi
}

detect_automatic_output() {
  local sysfs_root="${BAOTVBOX_DRM_SYS_CLASS_ROOT:-/sys/class/drm}"
  local status_path status output connector_dir priority
  local candidates=""

  for status_path in "${sysfs_root}"/card*-*/status; do
    [ -f "$status_path" ] || continue
    status="$(cat "$status_path" 2>/dev/null || true)"
    [ "$status" = "connected" ] || continue
    connector_dir="$(dirname "$status_path")"
    output="$(connector_name "$status_path")"
    is_trusted_automatic_output "$output" || continue
    connector_has_display_data "$connector_dir" || continue
    priority="$(output_priority "$output")"
    candidates="${candidates}${priority}|${output}\n"
  done

  [ -n "$candidates" ] || return 1
  printf '%b' "$candidates" | sort -t '|' -k1,1n -k2,2V | awk -F '|' 'NF == 2 { print $2; exit }'
}

automatic_output_is_connected() {
  local expected="$1"
  local status_path status output connector_dir
  local sysfs_root="${BAOTVBOX_DRM_SYS_CLASS_ROOT:-/sys/class/drm}"

  for status_path in "${sysfs_root}"/card*-*/status; do
    [ -f "$status_path" ] || continue
    status="$(cat "$status_path" 2>/dev/null || true)"
    [ "$status" = "connected" ] || continue
    connector_dir="$(dirname "$status_path")"
    output="$(connector_name "$status_path")"
    [ "$output" = "$expected" ] || continue
    is_trusted_automatic_output "$output" || continue
    connector_has_display_data "$connector_dir" || continue
    return 0
  done
  return 1
}

read_desired_output() {
  local configured_output configured_source automatic_output

  configured_output="$(read_runtime_setting BAOTVBOX_DISPLAY_OUTPUT "${BAOTVBOX_DISPLAY_OUTPUT:-}")"
  configured_source="$(read_runtime_setting BAOTVBOX_DISPLAY_OUTPUT_SOURCE "${BAOTVBOX_DISPLAY_OUTPUT_SOURCE:-auto}")"
  if ! is_safe_output "$configured_output"; then
    configured_output=""
    configured_source="auto"
  fi

  if [ -n "$configured_output" ] && [ "$configured_source" = "user" ]; then
    printf '%s|1' "$configured_output"
    return
  fi

  if [ -n "$configured_output" ] && automatic_output_is_connected "$configured_output"; then
    printf '%s|0' "$configured_output"
    return
  fi

  automatic_output="$(detect_automatic_output 2>/dev/null || true)"
  if [ -n "$automatic_output" ]; then
    printf '%s|0' "$automatic_output"
  fi
}

terminate_child() {
  local pid="$1"
  local name="$2"
  local attempts
  local attempt=0

  attempts="$(normalize_positive_integer "${BAOTVBOX_STOP_WAIT_ATTEMPTS:-100}" "100")"
  if [ -z "$pid" ]; then
    return
  fi
  if kill -0 "$pid" >/dev/null 2>&1; then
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
    log "${name} 未在 SIGTERM 后退出，发送 SIGKILL"
    kill -KILL "$pid" >/dev/null 2>&1 || true
  fi
  wait "$pid" >/dev/null 2>&1 || true
}

kiosk_script="${BAOTVBOX_KIOSK_SCRIPT:-./scripts/start-hdmi-kiosk.sh}"
poll_seconds="$(normalize_positive_number "${BAOTVBOX_DISPLAY_POLL_SECONDS:-2}" "2")"
retry_seconds="$(normalize_positive_number "${BAOTVBOX_KIOSK_RETRY_SECONDS:-5}" "5")"
disconnect_polls="$(normalize_positive_integer "${BAOTVBOX_DISPLAY_DISCONNECT_POLLS:-2}" "2")"
kiosk_pid=""
active_output=""
active_force="0"
disconnect_count=0
waiting_logged=0

cleanup() {
  trap - INT TERM EXIT
  terminate_child "$kiosk_pid" "Kiosk"
}

handle_shutdown_signal() {
  cleanup
  exit 0
}

trap handle_shutdown_signal INT TERM
trap cleanup EXIT

if [ ! -x "$kiosk_script" ]; then
  log "Kiosk 启动脚本不存在或不可执行：${kiosk_script}"
  exit 1
fi

while true; do
  if [ -n "$kiosk_pid" ] && ! kill -0 "$kiosk_pid" >/dev/null 2>&1; then
    wait "$kiosk_pid"
    kiosk_status="$?"
    log "显示进程退出; 状态码=${kiosk_status}; 主服务保持运行; ${retry_seconds} 秒后按连接状态重试"
    kiosk_pid=""
    active_output=""
    active_force="0"
    disconnect_count=0
    sleep "$retry_seconds"
    continue
  fi

  desired="$(read_desired_output)"
  desired_output="${desired%%|*}"
  desired_force="0"
  if [ -n "$desired" ] && [ "$desired" != "$desired_output" ]; then
    desired_force="${desired##*|}"
  fi

  if [ -n "$kiosk_pid" ] && [ -z "$desired_output" ]; then
    disconnect_count=$((disconnect_count + 1))
    if [ "$disconnect_count" -ge "$disconnect_polls" ]; then
      log "显示输出 ${active_output} 已稳定断开，停止本机显示进程；Web 后端继续运行"
      terminate_child "$kiosk_pid" "Kiosk"
      kiosk_pid=""
      active_output=""
      active_force="0"
      disconnect_count=0
      waiting_logged=0
    fi
  elif [ -n "$kiosk_pid" ] && { [ "$desired_output" != "$active_output" ] || [ "$desired_force" != "$active_force" ]; }; then
    log "显示输出由 ${active_output} 切换为 ${desired_output}，重启本机显示进程"
    terminate_child "$kiosk_pid" "Kiosk"
    kiosk_pid=""
    active_output=""
    active_force="0"
    disconnect_count=0
  elif [ -n "$kiosk_pid" ]; then
    disconnect_count=0
  fi

  if [ -z "$kiosk_pid" ] && [ -n "$desired_output" ]; then
    if [ "$desired_force" = "1" ]; then
      log "用户显式指定显示输出 ${desired_output}，即使当前未握手也尝试启动"
    else
      log "检测到可信显示输出 ${desired_output}，启动本机显示进程"
    fi
    BAOTVBOX_DISPLAY_OUTPUT="$desired_output" BAOTVBOX_DISPLAY_FORCE="$desired_force" "$kiosk_script" &
    kiosk_pid="$!"
    active_output="$desired_output"
    active_force="$desired_force"
    waiting_logged=0
  elif [ -z "$kiosk_pid" ] && [ "$waiting_logged" -eq 0 ]; then
    log "等待可信显示器连接；当前仅运行 Web 后端"
    waiting_logged=1
  fi

  sleep "$poll_seconds"
done
