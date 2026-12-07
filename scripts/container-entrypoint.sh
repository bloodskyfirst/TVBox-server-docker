#!/bin/bash
set -euo pipefail

prefix_log_stream() {
  local prefix="$1"
  local log_path="$2"
  local line=""

  # 同时保留 Docker 标准输出和 fnOS 应用日志；统一容器前缀便于三项服务混合写入后筛选。
  exec 3>> "$log_path"
  while IFS= read -r line || [ -n "$line" ]; do
    printf '[container:%s] %s\n' "$prefix" "$line"
    printf '[container:%s] %s\n' "$prefix" "$line" >&3
  done
}

configure_app_logging() {
  local log_path="${BAOTVBOX_APP_LOG:-}"
  local prefix="${BAOTVBOX_LOG_PREFIX:-main}"

  case "$prefix" in
    *[!a-zA-Z0-9._-]*) prefix="main" ;;
  esac
  if [ -z "$log_path" ]; then
    return 0
  fi
  if ! touch "$log_path" 2>/dev/null; then
    printf '[container:%s] 无法写入统一日志：%s\n' "$prefix" "$log_path" >&2
    return 0
  fi
  exec > >(prefix_log_stream "$prefix" "$log_path") 2>&1
}

runtime_log() {
  printf '[baotvbox-runtime] %s\n' "$*"
}

configure_app_logging

hardware_log() {
  printf '[baotvbox-hardware] %s\n' "$*" >&2
}

link_host_resource() {
  local source_path="$1"
  local target_path="$2"

  if [ ! -e "$source_path" ]; then
    return 1
  fi
  if [ -e "$target_path" ] || [ -L "$target_path" ]; then
    return 0
  fi

  mkdir -p "$(dirname "$target_path")"
  ln -s "$source_path" "$target_path"
}

prepare_host_hardware() {
  local host_device_root="${BAOTVBOX_HOST_DEVICE_ROOT:-/host/dev}"
  local host_run_root="${BAOTVBOX_HOST_RUN_ROOT:-/host/run}"
  local container_device_root="${BAOTVBOX_CONTAINER_DEVICE_ROOT:-/dev}"
  local container_run_root="${BAOTVBOX_CONTAINER_RUN_ROOT:-/run}"

  # 纯 API 网关：不再链接 DRM 显示、TTY 与 CEC 设备（本机显示会话和遥控监听均已退役）。
  # 保留 ALSA 声卡（音频诊断/测试音）和 evdev（HDMI PCM 插孔检测依赖 /dev/input 与 evtest）。
  # Compose 固定提供宿主机设备树；这里只链接应用需要的类别，避免覆盖容器自己的 /dev。
  link_host_resource "${host_device_root}/snd" "${container_device_root}/snd" || true
  link_host_resource "${host_device_root}/input" "${container_device_root}/input" || true

  # libudev 固定读取 /run/udev；链接只读宿主机数据即可，不覆盖容器其余运行目录。
  link_host_resource "${host_run_root}/udev" "${container_run_root}/udev" || true
}

has_udev_runtime() {
  local host_run_root="${BAOTVBOX_HOST_RUN_ROOT:-/host/run}"
  local container_run_root="${BAOTVBOX_CONTAINER_RUN_ROOT:-/run}"

  [ -d "${container_run_root}/udev" ] || return 1
  # 通用 Compose 挂载了 /host/run 时必须同时确认宿主机来源，避免镜像内空目录造成误判。
  if [ -d "$host_run_root" ]; then
    [ -d "${host_run_root}/udev" ]
    return
  fi
  return 0
}

resolve_hardware_profile() {
  local requested_profile="${BAOTVBOX_HARDWARE_PROFILE:-auto}"
  local container_device_root="${BAOTVBOX_CONTAINER_DEVICE_ROOT:-/dev}"
  local resolved_profile="web-only"
  local reason="纯 API 网关模式：视频解码由客户端完成，本机显示会话已退役"
  local udev_state="不可用"

  if has_udev_runtime; then
    udev_state="已映射"
  fi

  # 历史配置 drm-kiosk 仍接受但统一降级为 web-only：镜像已不含 Weston/Chromium，
  # 保留判定与日志便于旧部署平滑升级；udev 状态只用于诊断。
  case "$requested_profile" in
    auto | web-only) ;;
    drm-kiosk)
      reason="历史 drm-kiosk 配置已降级：本机显示会话已退役，视频解码由客户端完成"
      ;;
    *)
      reason="未知硬件模式 ${requested_profile}，已降级 Web 模式"
      ;;
  esac

  hardware_log "最终生效结果=${resolved_profile}; ${reason}; udev=${udev_state}; 设备根目录=${container_device_root}"
  printf '%s' "$resolved_profile"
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

# 纯 API 网关：本机显示会话、mpv 本地播放与遥控监听均已退役。
# 仅保留音频设备/驱动配置（供音频设备诊断与测试音使用）。

server_pid=""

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
    printf '[baotvbox-entrypoint] %s did not exit after SIGTERM, sending SIGKILL\n' "$name" >&2
    kill -KILL "$pid" >/dev/null 2>&1 || true
  fi
  wait "$pid" >/dev/null 2>&1 || true
}

cleanup() {
  trap - INT TERM EXIT
  # 让 Node 进入 Fastify onClose，依次释放音频转码进程和 SQLite。
  terminate_child "$server_pid" "server"
}

handle_shutdown_signal() {
  runtime_log "收到容器停止信号，开始关闭主服务"
  cleanup
  exit 0
}

trap handle_shutdown_signal INT TERM
trap cleanup EXIT

prepare_host_hardware
resolved_hardware_profile="$(resolve_hardware_profile)"
export BAOTVBOX_HARDWARE_PROFILE="$resolved_hardware_profile"
container_arch="$(uname -m 2>/dev/null || printf 'unknown')"
runtime_log "容器架构=${container_arch}; 硬件模式=${resolved_hardware_profile}; 监听端口=${BAOTVBOX_PORT:-8088}; 数据目录=${BAOTVBOX_DATA_DIR:-/data}"
runtime_uid="$(id -u 2>/dev/null || printf 'unknown')"
runtime_gid="$(id -g 2>/dev/null || printf 'unknown')"
kernel_version="$(uname -r 2>/dev/null || printf 'unknown')"
data_dir="${BAOTVBOX_DATA_DIR:-/data}"
if [ -d "$data_dir" ] && [ -w "$data_dir" ]; then
  data_dir_state="存在且可写"
elif [ -d "$data_dir" ]; then
  data_dir_state="存在但不可写"
else
  data_dir_state="尚不存在，将由主服务创建"
fi
runtime_log "运行用户=${runtime_uid}:${runtime_gid}; 内核=${kernel_version}; Node=${NODE_VERSION:-unknown}; 工作目录=${PWD}; 数据目录状态=${data_dir_state}; 统一日志=${BAOTVBOX_APP_LOG:-仅 Docker 标准输出}"

export BAOTVBOX_MPV_AUDIO_DEVICE="$(read_runtime_setting BAOTVBOX_MPV_AUDIO_DEVICE "${BAOTVBOX_MPV_AUDIO_DEVICE:-auto}")"
export BAOTVBOX_MPV_AUDIO_DRIVER="$(read_runtime_setting BAOTVBOX_MPV_AUDIO_DRIVER "${BAOTVBOX_MPV_AUDIO_DRIVER:-alsa}")"
runtime_log "音频配置; 设备=${BAOTVBOX_MPV_AUDIO_DEVICE}; 驱动=${BAOTVBOX_MPV_AUDIO_DRIVER}"

node dist/server/index.js &
server_pid="$!"
runtime_log "主服务启动; pid=${server_pid}; 入口=dist/server/index.js; 模式=纯 API 网关（客户端解码）"

set +e
wait "$server_pid"
server_status="$?"
set -e

runtime_log "主服务退出; 状态码=${server_status}; pid=${server_pid}"
exit "$server_status"
