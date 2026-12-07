#!/system/bin/sh

# 该进程由 Android init 以 root 启动，只在 ReDroid 容器内部同步系统代理和转发虚拟屏幕操作。
# 第三方 JAR 仍以普通应用 UID 运行，不能直接获得 WRITE_SECURE_SETTINGS、截图或输入注入权限。
CONTROL_DIR="/data/user/0/com.baotvbox.spiderbridge/files/bridge-control"
# 运行锁只用于串行处理瞬时控制事件，不能放进被 inotifyd 监听或登录数据持久化的目录。
# 否则创建锁本身会再次触发处理脚本，形成持续派生短进程的自激循环。
LOCK_DIR="/data/local/tmp/baotvbox-control-bridge.lock"
APP_DATA_ROOT="/data/user/0/com.baotvbox.spiderbridge"
PERSIST_ROOT="/baotvbox-persist"
TRANSIENT_CONTROL_ROOT="/data/local/tmp/baotvbox-bridge-control"
PERSISTENCE_READY_PROPERTY="sys.baotvbox.spider.persistence_ready"
NETWORK_POLICY_READY_PROPERTY="sys.baotvbox.spider.network_policy_ready"
NETWORK_ROUTE_TABLE="eth0"
NETWORK_POLICY_MAX_ATTEMPTS="30"
NETWORK_POLICY_RETRY_SECONDS="2"
PROXY_SYNC_MAX_ATTEMPTS="30"
PROXY_SYNC_RETRY_SECONDS="2"

log_info() {
    /system/bin/log -t BaoTvBoxSpider "$1"
}

package_uid() {
    # Android 为系统应用动态分配 UID，镜像升级后数值可能变化，不能把测试机上的 UID 写死到 Compose。
    /system/bin/cmd package list packages -U com.baotvbox.spiderbridge 2>/dev/null | \
        /system/bin/sed -n 's/.* uid:\([0-9][0-9]*\).*/\1/p' | \
        /system/bin/head -n 1
}

prepare_persistent_app_dirs() {
    /system/bin/setprop "${PERSISTENCE_READY_PROPERTY}" 0
    attempts=0
    resolved_uid=""
    while [ "${attempts}" -lt 60 ]; do
        resolved_uid="$(package_uid)"
        if [ -n "${resolved_uid}" ]; then break; fi
        attempts=$((attempts + 1))
        /system/bin/sleep 1
    done
    if [ -z "${resolved_uid}" ]; then
        log_info "Persistent Spider data preparation failed: package UID unavailable"
        return 1
    fi

    # Docker 直接挂到 /data 下的子卷会被 ReDroid 后续的数据分区挂载遮住，因此持久卷先挂到系统盘外，
    # 再由 Android init 逐目录 bind mount。应用启动前统一交还给实际 UID，不依赖固定的 u0_aNN 编号。
    for directory in shared_prefs app_webview databases files; do
        persistent="${PERSIST_ROOT}/${directory}"
        target="${APP_DATA_ROOT}/${directory}"
        if ! /system/bin/mkdir -p "${persistent}" "${target}" || \
            ! /system/bin/chown -R "${resolved_uid}:${resolved_uid}" "${persistent}" || \
            ! /system/bin/chmod 0700 "${persistent}"; then
            log_info "Persistent Spider data preparation failed: ${directory}"
            return 1
        fi
        if ! /system/bin/grep -Fq " ${target} " /proc/mounts && \
            ! /system/bin/mount --bind "${persistent}" "${target}"; then
            log_info "Persistent Spider data bind mount failed: ${directory}"
            return 1
        fi
    done

    # 登录截图、点击命令和临时结果不属于凭证。把控制目录覆盖到非持久路径，避免把二维码残留进卷。
    /system/bin/rm -rf "${PERSIST_ROOT}/files/bridge-control"
    if ! /system/bin/mkdir -p "${CONTROL_DIR}" "${TRANSIENT_CONTROL_ROOT}" || \
        ! /system/bin/chown -R "${resolved_uid}:${resolved_uid}" "${TRANSIENT_CONTROL_ROOT}" || \
        ! /system/bin/chmod 0700 "${TRANSIENT_CONTROL_ROOT}"; then
        log_info "Transient Spider control directory preparation failed"
        return 1
    fi
    if ! /system/bin/grep -Fq " ${CONTROL_DIR} " /proc/mounts && \
        ! /system/bin/mount --bind "${TRANSIENT_CONTROL_ROOT}" "${CONTROL_DIR}"; then
        log_info "Transient Spider control directory bind mount failed"
        return 1
    fi

}

prepare_public_network_policy() {
    /system/bin/setprop "${NETWORK_POLICY_READY_PROPERTY}" 0
    attempt=1
    while [ "${attempt}" -le "${NETWORK_POLICY_MAX_ATTEMPTS}" ]; do
        # Android 12 把应用流量路由到按接口命名的表，而不是 Linux main 表。只有默认路由和
        # Docker 直连网段均已出现后才安装规则；直连网段前缀更具体，因此 Spider 仍可访问同网段出口服务。
        if /system/bin/ip route show table "${NETWORK_ROUTE_TABLE}" 2>/dev/null | /system/bin/grep -q '^default '; then
            policy_ok=1
            for subnet in \
                0.0.0.0/8 \
                10.0.0.0/8 \
                100.64.0.0/10 \
                127.0.0.0/8 \
                169.254.0.0/16 \
                172.16.0.0/12 \
                192.0.0.0/24 \
                192.0.2.0/24 \
                192.168.0.0/16 \
                198.18.0.0/15 \
                198.51.100.0/24 \
                203.0.113.0/24 \
                224.0.0.0/4 \
                240.0.0.0/4; do
                if ! /system/bin/ip route replace blackhole "${subnet}" table "${NETWORK_ROUTE_TABLE}" >/dev/null 2>&1; then
                    policy_ok=0
                    break
                fi
            done
            if [ "${policy_ok}" -eq 1 ] && \
                /system/bin/ip route show table "${NETWORK_ROUTE_TABLE}" | /system/bin/grep -q '^blackhole 10.0.0.0/8' && \
                /system/bin/ip route show table "${NETWORK_ROUTE_TABLE}" | /system/bin/grep -q '^blackhole 172.16.0.0/12' && \
                /system/bin/ip route show table "${NETWORK_ROUTE_TABLE}" | /system/bin/grep -q '^blackhole 192.168.0.0/16'; then
                /system/bin/setprop "${NETWORK_POLICY_READY_PROPERTY}" 1
                log_info "Android public network ready: Docker DNS enabled; private and reserved routes blocked"
                return 0
            fi
        fi

        if [ "${attempt}" -eq 1 ]; then
            log_info "Android public network is not ready; waiting for Ethernet route and private network policy"
        fi
        attempt=$((attempt + 1))
        /system/bin/sleep "${NETWORK_POLICY_RETRY_SECONDS}"
    done

    log_info "Android public network policy failed; Spider service will remain unavailable"
    return 1
}

supervise_spider() {
    until [ "$(/system/bin/getprop "${PERSISTENCE_READY_PROPERTY}")" = "1" ]; do /system/bin/sleep 1; done
    while true; do
        if ! /system/bin/pidof com.baotvbox.spiderbridge >/dev/null 2>&1; then
            /system/bin/am start-foreground-service -n com.baotvbox.spiderbridge/.SpiderBridgeService >/dev/null 2>&1
        fi
        /system/bin/sleep 5
    done
}

owner_of_control_dir() {
    /system/bin/stat -c '%u:%g' "${CONTROL_DIR}" 2>/dev/null
}

publish_result() {
    request_id="$1"
    result="$2"
    owner="$(owner_of_control_dir)"
    temporary="${CONTROL_DIR}/result-${request_id}.tmp"
    destination="${CONTROL_DIR}/result-${request_id}"
    /system/bin/printf '%s' "${result}" > "${temporary}"
    if [ -n "${owner}" ]; then /system/bin/chown "${owner}" "${temporary}"; fi
    /system/bin/chmod 0600 "${temporary}"
    /system/bin/mv "${temporary}" "${destination}"
}

valid_proxy() {
    value="$1"
    host="${value%:*}"
    port="${value##*:}"
    case "${host}" in ''|*[!0-9.]*) return 1 ;; esac
    case "${port}" in ''|*[!0-9]*) return 1 ;; esac
    if [ "${port}" -lt 1 ] 2>/dev/null || [ "${port}" -gt 65535 ] 2>/dev/null; then return 1; fi
    old_ifs="${IFS}"
    IFS='.'
    set -- ${host}
    IFS="${old_ifs}"
    if [ "$#" -ne 4 ]; then return 1; fi
    for octet in "$@"; do
        case "${octet}" in ''|*[!0-9]*) return 1 ;; esac
        if [ "${octet}" -gt 255 ] 2>/dev/null; then return 1; fi
    done
    return 0
}

sync_system_proxy() {
    proxy_file="${CONTROL_DIR}/controlled-proxy"
    # 返回 2 表示当前没有可同步的有效配置，不需要启动重试。
    if [ ! -r "${proxy_file}" ]; then return 2; fi
    proxy="$(/system/bin/cat "${proxy_file}" | /system/bin/tr -d '\r\n')"
    if ! valid_proxy "${proxy}"; then
        log_info "Controlled Android system proxy rejected: invalid address"
        return 2
    fi
    # WebView 与 Android 标准网络栈使用全局代理；本机桥接地址必须保持直连，不能被公网出口拦截。
    exclusion="localhost,127.0.0.1,::1"
    current_exclusion="$(/system/bin/settings get global global_http_proxy_exclusion_list 2>/dev/null)"
    current="$(/system/bin/settings get global http_proxy 2>/dev/null)"
    if [ "${current}" = "${proxy}" ] && [ "${current_exclusion}" = "${exclusion}" ]; then return 0; fi

    /system/bin/settings put global global_http_proxy_exclusion_list "${exclusion}" >/dev/null 2>&1
    /system/bin/settings put global http_proxy "${proxy}" >/dev/null 2>&1

    # Settings Provider 在 Android 启动早期可能尚未就绪。写入后必须反读确认，不能只相信命令退出码。
    verified_proxy="$(/system/bin/settings get global http_proxy 2>/dev/null)"
    verified_exclusion="$(/system/bin/settings get global global_http_proxy_exclusion_list 2>/dev/null)"
    if [ "${verified_proxy}" = "${proxy}" ] && [ "${verified_exclusion}" = "${exclusion}" ]; then
        log_info "Controlled Android system proxy applied: ${proxy}; public traffic only"
        return 0
    fi
    return 1
}

retry_system_proxy() {
    wait_for_configuration="${1:-0}"
    attempt=1
    announced=0
    while [ "${attempt}" -le "${PROXY_SYNC_MAX_ATTEMPTS}" ]; do
        sync_system_proxy
        sync_status=$?
        case "${sync_status}" in
            0)
                if [ "${announced}" -eq 1 ]; then
                    log_info "Controlled Android system proxy recovered after ${attempt} attempts"
                fi
                return 0
                ;;
            2)
                # 事件处理时缺少配置直接返回，等待后续文件事件；首次启动则短暂等待 APK 发布出口地址，
                # 避免应用与 root 控制进程并发启动时错过唯一一次原子重命名事件。
                if [ "${wait_for_configuration}" -eq 0 ]; then return 0; fi
                ;;
        esac

        if [ "${announced}" -eq 0 ]; then
            log_info "Controlled Android system proxy is not ready; retrying for up to $((PROXY_SYNC_MAX_ATTEMPTS * PROXY_SYNC_RETRY_SECONDS)) seconds"
            announced=1
        fi
        if [ "${attempt}" -ge "${PROXY_SYNC_MAX_ATTEMPTS}" ]; then break; fi
        attempt=$((attempt + 1))
        /system/bin/sleep "${PROXY_SYNC_RETRY_SECONDS}"
    done
    log_info "Controlled Android system proxy failed after ${PROXY_SYNC_MAX_ATTEMPTS} attempts; waiting for the next configuration event"
    return 1
}

confirm_immersive_mode() {
    current="$(/system/bin/settings get secure immersive_mode_confirmations 2>/dev/null)"
    if [ "${current}" = "confirmed" ]; then return; fi
    # ReDroid 首次进入全屏会覆盖第三方登录弹窗显示系统教学层。容器没有真人 Android 桌面，
    # 统一标记已确认后，所有 Spider 都能直接把自己的二维码或登录表单返回网页。
    /system/bin/settings put secure immersive_mode_confirmations "confirmed" >/dev/null 2>&1 || \
        log_info "Android immersive mode confirmation could not be disabled"
}

process_command() {
    command_file="${CONTROL_DIR}/command"
    working_file="${CONTROL_DIR}/command.work"
    if [ ! -f "${command_file}" ] || ! /system/bin/mv "${command_file}" "${working_file}" 2>/dev/null; then return; fi

    IFS='|' read -r operation request_id argument_a argument_b < "${working_file}"
    case "${request_id}" in ''|*[!A-Za-z0-9_-]*)
        /system/bin/rm -f "${working_file}"
        return
        ;;
    esac

    result="ok"
    case "${operation}" in
        start)
            # 应用进程被低内存回收后 am start 会直接失败。先补拉前台服务再启动交互窗口，
            # 否则调用方拿到的是「执行失败」，连重试的机会都没有。
            if ! /system/bin/pidof com.baotvbox.spiderbridge >/dev/null 2>&1; then
                /system/bin/am start-foreground-service -n com.baotvbox.spiderbridge/.SpiderBridgeService >/dev/null 2>&1
                /system/bin/sleep 1
            fi
            /system/bin/am start --activity-single-top -n com.baotvbox.spiderbridge/.SpiderInteractionActivity >/dev/null 2>&1 || \
                /system/bin/am start -n com.baotvbox.spiderbridge/.SpiderInteractionActivity >/dev/null 2>&1 || \
                result="error:无法启动 Android 登录界面"
            ;;
        capture)
            owner="$(owner_of_control_dir)"
            screenshot_tmp="${CONTROL_DIR}/screen-${request_id}.tmp"
            screenshot="${CONTROL_DIR}/screen-${request_id}.png"
            if /system/bin/screencap -p > "${screenshot_tmp}" && [ -s "${screenshot_tmp}" ]; then
                if [ -n "${owner}" ]; then /system/bin/chown "${owner}" "${screenshot_tmp}"; fi
                /system/bin/chmod 0600 "${screenshot_tmp}"
                /system/bin/mv "${screenshot_tmp}" "${screenshot}"
            else
                result="error:无法读取 Android 登录画面"
                /system/bin/rm -f "${screenshot_tmp}"
            fi
            ;;
        tap)
            case "${argument_a}:${argument_b}" in *[!0-9:]*) result="error:点击坐标无效" ;; *)
                /system/bin/input tap "${argument_a}" "${argument_b}" >/dev/null 2>&1 || result="error:无法点击 Android 登录界面"
                ;;
            esac
            ;;
        text)
            payload="${CONTROL_DIR}/payload-${request_id}"
            bytes="$(/system/bin/wc -c < "${payload}" 2>/dev/null)"
            if [ -z "${bytes}" ] || [ "${bytes}" -gt 16384 ] 2>/dev/null; then
                result="error:输入内容无效"
            else
                /system/bin/input text "$(/system/bin/cat "${payload}")" >/dev/null 2>&1 || result="error:无法输入到 Android 登录界面"
            fi
            /system/bin/rm -f "${payload}"
            ;;
        key)
            case "${argument_a}" in
                KEYCODE_BACK|KEYCODE_ENTER|KEYCODE_DPAD_UP|KEYCODE_DPAD_DOWN|KEYCODE_DPAD_LEFT|KEYCODE_DPAD_RIGHT)
                    /system/bin/input keyevent "${argument_a}" >/dev/null 2>&1 || result="error:无法发送 Android 按键"
                    ;;
                *) result="error:不支持的 Android 按键" ;;
            esac
            ;;
        *) result="error:不支持的 Android 登录操作" ;;
    esac
    /system/bin/rm -f "${working_file}"
    publish_result "${request_id}" "${result}"
}

# 一次事件处理不应长期持有锁。进程被信号杀死时 mkdir 留下的锁不会自动释放，
# 之后每个登录/播放命令都会被静默丢弃，调用方表现成固定的「登录控制器响应超时」。
LOCK_MAX_HOLD_SECONDS=20
LOCK_WAIT_ATTEMPTS=10
LOCK_WAIT_SECONDS=0.2

acquire_lock() {
    attempt=1
    while [ "${attempt}" -le "${LOCK_WAIT_ATTEMPTS}" ]; do
        if /system/bin/mkdir "${LOCK_DIR}" 2>/dev/null; then
            /system/bin/date +%s > "${LOCK_DIR}/created" 2>/dev/null
            return 0
        fi
        created="$(/system/bin/cat "${LOCK_DIR}/created" 2>/dev/null)"
        case "${created}" in ''|*[!0-9]*) created=0 ;; esac
        now="$(/system/bin/date +%s)"
        # 没有时间戳（旧版本留下的锁）或已超时，一律视为残留并清理。
        if [ "${created}" -eq 0 ] || [ "$((now - created))" -gt "${LOCK_MAX_HOLD_SECONDS}" ]; then
            log_info "Stale control lock removed after $((now - created))s"
            /system/bin/rm -rf "${LOCK_DIR}"
            continue
        fi
        attempt=$((attempt + 1))
        /system/bin/sleep "${LOCK_WAIT_SECONDS}"
    done
    return 1
}

handle_events() {
    retry_proxy="${1:-0}"
    lock_acquired=0
    if acquire_lock; then lock_acquired=1; fi
    if [ "${retry_proxy}" -eq 1 ]; then
        if [ "${lock_acquired}" -eq 1 ]; then retry_system_proxy || true; fi
    elif [ "${lock_acquired}" -eq 1 ]; then
        sync_system_proxy
        sync_status=$?
        if [ "${sync_status}" -ne 0 ] && [ "${sync_status}" -ne 2 ]; then
            log_info "Controlled Android system proxy event sync failed"
        fi
    fi
    # 拿不到锁也必须处理命令：command 文件靠 mv 到 command.work 抢占，本身幂等。
    # 直接丢弃事件只会让调用方等满 6 秒后报超时，等于把控制器做成死的。
    process_command
    if [ "${lock_acquired}" -eq 1 ]; then /system/bin/rm -rf "${LOCK_DIR}" 2>/dev/null; fi
}

should_handle_event() {
    # inotifyd 依次传入事件、监听目录和文件名。这里只响应外部写入的两个入口文件；
    # result、screen、payload、command.work 及旧版残留锁均由桥接器自身生成，必须忽略。
    event_name="${3:-}"
    case "${event_name}" in
        command|controlled-proxy) return 0 ;;
        .handler-lock|result-*|screen-*|payload-*|command.work) return 1 ;;
        *) return 1 ;;
    esac
}

# Android init 用同一个脚本的 supervise 子命令守护 APK，避免把复杂 shell 表达式塞进 rc 服务定义。
if [ "${1:-}" = "supervise" ]; then
    supervise_spider
    exit 0
fi

# inotifyd 会在控制文件原子移动进目录时再次调用本脚本；相比高频轮询不会制造常驻 CPU 唤醒。
if [ "$#" -gt 0 ]; then
    should_handle_event "$@" || exit 0
    case "${3:-}" in
        controlled-proxy) handle_events 1 ;;
        command) handle_events 0 ;;
    esac
    exit 0
fi

if ! prepare_persistent_app_dirs; then exit 1; fi
if ! prepare_public_network_policy; then exit 1; fi
/system/bin/setprop "${PERSISTENCE_READY_PROPERTY}" 1
log_info "Persistent Spider login data ready: shared preferences, WebView, databases and files"
while [ ! -d "${CONTROL_DIR}" ]; do /system/bin/sleep 1; done
# 上一次进程被杀死时可能同时留下锁和半条命令，先清掉，否则首个请求会被判「控制器正忙」。
/system/bin/rm -rf "${LOCK_DIR}" 2>/dev/null
/system/bin/rm -f "${CONTROL_DIR}/command" "${CONTROL_DIR}/command.work" 2>/dev/null
confirm_immersive_mode
# 代理同步失败不允许阻塞监听：启动只同步一次，后续交给轮询循环按间隔重试。
# 旧实现用 retry_system_proxy 1 最多重试 60 秒，这期间没有任何监听，容器重启后第一分钟
# 所有播放与登录请求都会固定报「Android 登录控制器响应超时」。
sync_system_proxy || true
process_command

# ReDroid 自带的 inotifyd 不支持 m（moved_to）事件：实测掩码 mncw 只会投递 n/c/w，
# 进程命令行里的掩码也被改写成 ncw。而 APK 提交命令用的是「写临时文件再重命名」，
# 只产生 m 事件，因此 inotifyd 永远看不到 command，播放与登录固定 6 秒后超时。
# 改为 200ms 轮询：command 靠 mv 到 command.work 抢占，本身幂等，不会重复处理。
proxy_poll_counter=0
while [ -d "${CONTROL_DIR}" ]; do
    if [ -f "${CONTROL_DIR}/command" ]; then
        handle_events 0
        proxy_poll_counter=0
    else
        proxy_poll_counter=$((proxy_poll_counter + 1))
        if [ "${proxy_poll_counter}" -ge 10 ]; then
            proxy_poll_counter=0
            sync_system_proxy || true
        fi
    fi
    /system/bin/sleep 0.2
done
log_info "Spider control directory disappeared; control bridge exiting"
exit 1
