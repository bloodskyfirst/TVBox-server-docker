#!/bin/bash
set -euo pipefail

prefix_log_stream() {
  local prefix="$1"
  local log_path="$2"
  local line=""

  # 每个容器以 O_APPEND 独立打开同一文件，并按整行写入，降低并发日志互相穿插的概率。
  exec 3>> "$log_path"
  while IFS= read -r line || [ -n "$line" ]; do
    printf '[container:%s] %s\n' "$prefix" "$line"
    printf '[container:%s] %s\n' "$prefix" "$line" >&3
  done
}

configure_app_logging() {
  local prefix="$1"
  local log_path="${BAOTVBOX_APP_LOG:-}"

  if [ -z "$log_path" ]; then
    return 0
  fi
  if ! touch "$log_path" 2>/dev/null; then
    printf '[container:%s] 无法写入统一日志：%s\n' "$prefix" "$log_path" >&2
    return 0
  fi
  exec > >(prefix_log_stream "$prefix" "$log_path") 2>&1
}

service_name="${1:-}"
if [ -z "$service_name" ]; then
  printf 'usage: %s <service-name> <command> [args...]\n' "$0" >&2
  exit 64
fi
shift
if [ "$#" -eq 0 ]; then
  printf 'usage: %s <service-name> <command> [args...]\n' "$0" >&2
  exit 64
fi
case "$service_name" in
  *[!a-zA-Z0-9._-]*) service_name="unknown" ;;
esac

configure_app_logging "$service_name"
container_arch="$(uname -m 2>/dev/null || printf 'unknown')"
printf '[baotvbox-runtime] 服务=%s; 容器架构=%s; 命令=%s\n' "$service_name" "$container_arch" "$*"

child_pid=""
forward_signal() {
  local signal="$1"

  printf '[baotvbox-runtime] 服务=%s; 收到信号=%s; 转发到 pid=%s\n' "$service_name" "$signal" "${child_pid:-<未启动>}"
  if [ -n "$child_pid" ] && kill -0 "$child_pid" >/dev/null 2>&1; then
    kill -s "$signal" "$child_pid" >/dev/null 2>&1 || true
  fi
}

# 包装器作为容器 PID 1，负责记录退出码、转发停止信号并回收 Node 子进程。
trap 'forward_signal TERM' TERM
trap 'forward_signal INT' INT

"$@" &
child_pid="$!"
printf '[baotvbox-runtime] 服务=%s; 进程已启动; pid=%s\n' "$service_name" "$child_pid"

set +e
while true; do
  wait "$child_pid"
  child_status="$?"
  if ! kill -0 "$child_pid" >/dev/null 2>&1; then
    break
  fi
done
set -e

printf '[baotvbox-runtime] 服务=%s; 进程退出; 状态码=%s\n' "$service_name" "$child_status"
exit "$child_status"
