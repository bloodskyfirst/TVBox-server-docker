#!/bin/bash
set -euo pipefail

log() {
  printf '[lifecycle:hardware] %s\n' "$*" >&2
}

write_lifecycle_report() {
  local message="$1"

  log "$message"
  if [ -n "${TRIM_TEMP_LOGFILE:-}" ]; then
    printf '[lifecycle:hardware] %s\n' "$message" >> "$TRIM_TEMP_LOGFILE"
  fi
}

fail() {
  local message="$1"

  log "$message"
  if [ -n "${TRIM_TEMP_LOGFILE:-}" ]; then
    printf '[lifecycle:hardware] %s\n' "$message" >> "$TRIM_TEMP_LOGFILE"
  fi
  exit 1
}

android_spider_requested() {
  [ "${android_spider_enabled:-0}" = "1" ]
}

normalize_android_spider_setting() {
  case "$1" in
    1 | true | TRUE | yes | YES | on | ON)
      printf '1'
      ;;
    *)
      printf '0'
      ;;
  esac
}

persist_android_spider_setting() {
  local output_file

  # 飞牛应用配置回调能拿到向导变量，但 Docker 项目管理后续单独“构建”时不会继承该变量。
  # 仅在 fnOS 明确传入开关时写入 Compose 标准 .env；普通启动或硬件重扫没有变量时保留上次选择。
  if [ "${wizard_android_spider_enabled+x}" != "x" ]; then
    return 0
  fi

  output_file="$(mktemp "${compose_env_file}.android.XXXXXX")"
  trap 'rm -f "$output_file"' RETURN
  if [ -f "$compose_env_file" ]; then
    awk '$0 !~ /^[[:space:]]*wizard_android_spider_enabled=/' "$compose_env_file" > "$output_file"
  fi
  printf 'wizard_android_spider_enabled=%s\n' "$android_spider_enabled" >> "$output_file"

  if [ -f "$compose_env_file" ]; then
    # 覆写已有文件可保留 fnOS 或 Docker 项目设置的权限与属主。
    cp "$output_file" "$compose_env_file"
  else
    cp "$output_file" "$compose_env_file"
    chmod 0644 "$compose_env_file"
  fi
  rm -f "$output_file"
  trap - RETURN
}

is_private_ipv4() {
  local address="$1"
  local second_octet

  case "$address" in
    10.* | 192.168.*)
      return 0
      ;;
    172.*)
      second_octet="${address#172.}"
      second_octet="${second_octet%%.*}"
      [ "$second_octet" -ge 16 ] 2>/dev/null && [ "$second_octet" -le 31 ] 2>/dev/null
      return
      ;;
    *)
      return 1
      ;;
  esac
}

is_virtual_network_interface() {
  case "$1" in
    br-* | cni* | docker* | flannel* | kube* | podman* | tap* | tailscale* | tun* | veth* | virbr* | wg* | zt*)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

detect_host_lan_address() {
  local ip_binary="${BAOTVBOX_IP_BINARY:-ip}"
  local route_line
  local interface_name
  local address
  local cidr

  if [[ "$ip_binary" == */* ]]; then
    [ -x "$ip_binary" ] || return 0
  elif ! command -v "$ip_binary" >/dev/null 2>&1; then
    return 0
  fi

  # 优先读取默认路由实际使用的源地址，避免把 Docker bridge、Android 网络或 VPN 地址展示给手机。
  route_line="$("$ip_binary" -4 route get 1.1.1.1 2>/dev/null | head -n 1 || true)"
  interface_name="$(awk '{ for (field_index = 1; field_index <= NF; field_index += 1) if ($field_index == "dev") { print $(field_index + 1); exit } }' <<< "$route_line")"
  address="$(awk '{ for (field_index = 1; field_index <= NF; field_index += 1) if ($field_index == "src") { print $(field_index + 1); exit } }' <<< "$route_line")"
  interface_name="${interface_name%%@*}"
  if [ -n "$address" ] && is_private_ipv4 "$address" && ! is_virtual_network_interface "$interface_name"; then
    printf '%s' "$address"
    return 0
  fi

  # 少数系统的 route get 不返回 src；退回全局 IPv4 列表，但仍按接口名排除容器和隧道网络。
  while read -r interface_name cidr; do
    interface_name="${interface_name%%@*}"
    address="${cidr%%/*}"
    if [ -n "$address" ] && is_private_ipv4 "$address" && ! is_virtual_network_interface "$interface_name"; then
      printf '%s' "$address"
      return 0
    fi
  done < <("$ip_binary" -o -4 addr show scope global 2>/dev/null | awk '{ print $2, $4 }' || true)
}

persist_host_lan_address() {
  local address="$1"
  local output_file

  # 网络尚未就绪时保留上一次成功探测值；下次生命周期执行会用新的默认路由地址覆盖。
  [ -n "$address" ] || return 0

  output_file="$(mktemp "${compose_env_file}.remote.XXXXXX")"
  trap 'rm -f "$output_file"' RETURN
  if [ -f "$compose_env_file" ]; then
    awk '$0 !~ /^[[:space:]]*baotvbox_host_lan_address=/' "$compose_env_file" > "$output_file"
  fi
  printf 'baotvbox_host_lan_address=%s\n' "$address" >> "$output_file"

  if [ -f "$compose_env_file" ]; then
    # 覆写已有文件时保留 fnOS 设置的权限与属主。
    cp "$output_file" "$compose_env_file"
  else
    cp "$output_file" "$compose_env_file"
    chmod 0644 "$compose_env_file"
  fi
  rm -f "$output_file"
  trap - RETURN
}

device_exists() {
  local relative_path="$1"
  [ -e "${device_root}/${relative_path}" ]
}

has_android_binder_support() {
  # ReDroid 使用宿主机 binder/binderfs。设备节点已存在、binderfs 已挂载，或内核声明可挂载 binderfs，
  # 任一条件成立即可；memfd 模式已在 Compose 中启用，因此不再要求旧 ashmem 模块。
  if device_exists binderfs/binder-control; then
    return 0
  fi
  # 传统 binder_linux 设备模式必须三类节点齐全；只出现一个残留节点不足以启动 Android framework。
  if device_exists binder && device_exists hwbinder && device_exists vndbinder; then
    return 0
  fi
  [ -f "${proc_root}/filesystems" ] && awk '$NF == "binder" { found = 1 } END { exit(found ? 0 : 1) }' "${proc_root}/filesystems"
}

availability() {
  if "$@"; then
    printf '有'
  else
    printf '无'
  fi
}

rewrite_dynamic_asound_mount() {
  local begin_marker="      # BAOTVBOX_DYNAMIC_ASOUND_BEGIN"
  local end_marker="      # BAOTVBOX_DYNAMIC_ASOUND_END"
  local block_file
  local output_file

  grep -Fqx "$begin_marker" "$compose_file" || fail "Docker Compose 缺少 ALSA 状态挂载起始标记"
  grep -Fqx "$end_marker" "$compose_file" || fail "Docker Compose 缺少 ALSA 状态挂载结束标记"

  block_file="$(mktemp "${compose_file}.asound.XXXXXX")"
  output_file="$(mktemp "${compose_file}.output.XXXXXX")"
  trap 'rm -f "$block_file" "$output_file"' RETURN

  printf '%s\n' "$begin_marker" > "$block_file"
  if [ -d "${proc_root}/asound" ]; then
    # 只暴露 ALSA 的只读状态，不挂载整个宿主机 /proc；实际声音读写仍通过 /dev/snd。
    printf '      - %s/asound:/host/proc/asound:ro\n' "$proc_root" >> "$block_file"
  fi
  printf '%s\n' "$end_marker" >> "$block_file"

  awk -v begin_marker="$begin_marker" -v end_marker="$end_marker" -v block_file="$block_file" '
    $0 == begin_marker {
      while ((getline block_line < block_file) > 0) {
        print block_line
      }
      close(block_file)
      replacing = 1
      next
    }
    replacing && $0 == end_marker {
      replacing = 0
      next
    }
    !replacing { print }
  ' "$compose_file" > "$output_file"

  if cmp -s "$compose_file" "$output_file"; then
    rm -f "$output_file"
  else
    # 覆写原文件，保留 fnOS 设置的权限和属主。
    cp "$output_file" "$compose_file"
    rm -f "$output_file"
  fi
  rm -f "$block_file"
  trap - RETURN
}

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_dest="${TRIM_APPDEST:-$(cd "${script_dir}/.." && pwd)}"
compose_file="${app_dest}/docker/docker-compose.yaml"
compose_env_file="${app_dest}/docker/.env"
device_root="${BAOTVBOX_DEVICE_ROOT:-/dev}"
proc_root="${BAOTVBOX_PROC_ROOT:-/proc}"
run_root="${BAOTVBOX_RUN_ROOT:-/run}"
profile="web-only"
profile_reason="纯 API 网关模式：视频解码由客户端完成，本机显示会话已退役"
host_arch="$(uname -m 2>/dev/null || printf 'unknown')"
lifecycle_action="${BAOTVBOX_LIFECYCLE_ACTION:-detect}"

if [ "${wizard_android_spider_enabled+x}" = "x" ]; then
  android_spider_enabled="$(normalize_android_spider_setting "$wizard_android_spider_enabled")"
  android_spider_setting_source="应用设置"
elif [ -f "$compose_env_file" ]; then
  persisted_android_spider_enabled="$(awk -F= '$1 == "wizard_android_spider_enabled" { value = $2 } END { print value }' "$compose_env_file")"
  android_spider_enabled="$(normalize_android_spider_setting "$persisted_android_spider_enabled")"
  android_spider_setting_source="Docker项目持久值"
else
  android_spider_enabled="0"
  android_spider_setting_source="默认值"
fi

[ -f "$compose_file" ] || fail "未找到 Docker Compose 文件：${compose_file}"
grep -Fq "BAOTVBOX_HARDWARE_PROFILE=auto" "$compose_file" || fail "Docker Compose 未启用容器内自动硬件探测"
grep -Fq -- "- /dev:/host/dev" "$compose_file" || fail "Docker Compose 缺少宿主机设备树入口"
grep -Fq -- "- /run:/host/run:ro" "$compose_file" || fail "Docker Compose 缺少宿主机运行目录入口"
grep -Fq "BAOTVBOX_HOST_ASOUND_ROOT=/host/proc/asound" "$compose_file" || fail "Docker Compose 缺少宿主机 ALSA 状态路径"
grep -Fq 'BAOTVBOX_REMOTE_HOST=${baotvbox_host_lan_address:-}' "$compose_file" || fail "Docker Compose 缺少宿主机局域网地址入口"
grep -Fq "device_cgroup_rules:" "$compose_file" || fail "Docker Compose 缺少硬件设备访问规则"
grep -Fq 'docker-compose.android-${wizard_android_spider_enabled:-0}.yaml' "$compose_file" || fail "Docker Compose 缺少安装阶段 Android Spider 选择入口"
grep -Fq 'BAOTVBOX_ANDROID_SPIDER_ENABLED=${wizard_android_spider_enabled:-0}' "$compose_file" || fail "Docker Compose 缺少 Android Spider 启用状态"

if android_spider_requested && ! has_android_binder_support; then
  fail "已启用 Android Spider，但宿主机未检测到 binder/binderfs；请确认内核支持 binderfs 或已加载 binder_linux"
fi

persist_android_spider_setting
host_lan_address="$(detect_host_lan_address)"
persist_host_lan_address "$host_lan_address"
rewrite_dynamic_asound_mount
if android_spider_requested; then
  android_spider_state="启用"
else
  android_spider_state="关闭"
fi

# 纯 API 网关：无论宿主是否有 DRM/fbdev 都不再启用本机显示会话；CEC 遥控监听也已退役。
report="阶段=${lifecycle_action}; 宿主架构=${host_arch}; 探测结果=${profile}; ${profile_reason}; 宿主局域网=${host_lan_address:-未检测}; AndroidSpider=${android_spider_state}; Android设置来源=${android_spider_setting_source}; AndroidBinder=$(availability has_android_binder_support); udev=$(availability test -d "${run_root}/udev"); 声音=$(availability device_exists snd); ALSA状态=$(availability test -d "${proc_root}/asound"); 输入=$(availability device_exists input); 容器启动时将再次校验实际生效状态"
write_lifecycle_report "$report"
