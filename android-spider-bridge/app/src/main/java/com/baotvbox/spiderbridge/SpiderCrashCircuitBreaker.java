package com.baotvbox.spiderbridge;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.Callable;

/**
 * 记录当前正在执行的第三方 Spider。Java 异常会正常清除记录；如果原生库以 SIGILL、SIGSEGV
 * 等方式直接杀死进程，finally 不会执行，下次启动便能识别并隔离真正触发退出的源。
 */
final class SpiderCrashCircuitBreaker {
    private static final String TAG = "BaoTvBoxSpider";
    private static final String PREFERENCES_NAME = "spider-crash-circuit-breaker";
    private static final String COMPATIBILITY_REVISION = "android-spider-compat-v3";
    private static final Object UNCAUGHT_HANDLER_LOCK = new Object();
    private static volatile SpiderCrashCircuitBreaker activeRecorder;
    private static volatile boolean uncaughtHandlerInstalled;
    static final String ACTIVE_SOURCE_KEY = "active_source";
    private static final String ACTIVE_API_KEY = "active_api";
    static final String ACTIVE_JAR_FINGERPRINT_KEY = "active_jar_fingerprint";
    private static final String ACTIVE_OPERATION_KEY = "active_operation";
    private static final String ACTIVE_STARTED_AT_KEY = "active_started_at";
    private static final String ACTIVE_FAILURE_KEY = "active_failure";
    private static final String QUARANTINE_PREFIX = "quarantine.";
    // 看门狗主动杀进程前留下标记；重启后据此区分"我们自己的超时"和"第三方 JAR 真崩溃"。
    private static final String WATCHDOG_KILL_SOURCE_KEY = "watchdog_kill_source";
    // 超时标记不能只认单一 sourceKey：worker 在看门狗 kill 的 200ms 延迟窗口内可能推进到
    // 队列里的下一个任务，ACTIVE_SOURCE_KEY 已被覆盖。用时间戳标记"本次退出的确是看门狗发起的"，
    // 重启后据此豁免窗口内所有在途租约，避免把无辜的下一个源误隔离 24 小时。
    private static final String WATCHDOG_KILL_AT_KEY = "watchdog_kill_at";
    private static final long WATCHDOG_MARK_FRESH_MS = 30L * 1_000L;
    private static final String QUARANTINE_API_SUFFIX = ".api";
    private static final String QUARANTINE_FINGERPRINT_SUFFIX = ".jar_fingerprint";
    private static final String QUARANTINE_OPERATION_SUFFIX = ".operation";
    private static final String QUARANTINE_REASON_SUFFIX = ".reason";
    private static final String QUARANTINE_UNTIL_SUFFIX = ".until";
    private static final long QUARANTINE_DURATION_MS = 24L * 60L * 60L * 1000L;
    private static final long ACTIVE_LEASE_TIMEOUT_MS = 10L * 60L * 1_000L;
    // 加固 JAR 可能在 playerContent 返回后才由原生线程触发退出；稳定窗口内保持当前源标记且不放行下一请求。
    static final long PLAYER_STABILITY_GRACE_MS = 2_000L;

    private final SharedPreferences preferences;

    SpiderCrashCircuitBreaker(Context context) {
        Context storageContext = context.createDeviceProtectedStorageContext();
        preferences = storageContext.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE);
        recoverInterruptedExecution();
        installUncaughtExceptionRecorder();
    }

    <T> T call(String sourceKey, String api, String jar, String operation, Callable<T> callable) throws Exception {
        String normalizedSourceKey = safeValue(sourceKey, "unknown");
        String normalizedApi = safeValue(api, "csp_unknown");
        String normalizedOperation = safeValue(operation, "unknown");
        String jarFingerprint = fingerprint(jar);
        begin(normalizedSourceKey, normalizedApi, jarFingerprint, normalizedOperation);
        boolean retainActiveLease = false;
        try {
            T value = callable.call();
            awaitPlayerStability(normalizedOperation);
            retainActiveLease = retainsInteractionLease(normalizedOperation, value);
            return value;
        } finally {
            // 二维码/WebView 返回网页后异步回调仍在运行；会话未结束前保留故障归因，普通请求立即清理。
            if (!retainActiveLease) finish(normalizedSourceKey);
        }
    }

    private synchronized void begin(String sourceKey, String api, String jarFingerprint, String operation) {
        long now = System.currentTimeMillis();
        String untilKey = quarantineKey(sourceKey, QUARANTINE_UNTIL_SUFFIX);
        String fingerprintKey = quarantineKey(sourceKey, QUARANTINE_FINGERPRINT_SUFFIX);
        long quarantineUntil = preferences.getLong(untilKey, 0L);
        String quarantinedFingerprint = preferences.getString(fingerprintKey, "");
        if (quarantineUntil > now && jarFingerprint.equals(quarantinedFingerprint)) {
            String quarantinedApi = safeValue(preferences.getString(quarantineKey(sourceKey, QUARANTINE_API_SUFFIX), ""), api);
            String quarantinedOperation = safeValue(
                    preferences.getString(quarantineKey(sourceKey, QUARANTINE_OPERATION_SUFFIX), ""),
                    operation);
            String reason = safeValue(
                    preferences.getString(quarantineKey(sourceKey, QUARANTINE_REASON_SUFFIX), ""),
                    "Android 进程异常退出");
            throw new SourceQuarantinedException(quarantineMessage(quarantinedApi, quarantinedOperation, quarantineUntil - now, reason));
        }
        // 到期、JAR 地址/校验值变化或桥接兼容版本升级后允许重新试跑；其它源的隔离记录保持不变。
        if (quarantineUntil > 0L) clearQuarantine(sourceKey);

        boolean saved = preferences.edit()
                .putString(ACTIVE_SOURCE_KEY, sourceKey)
                .putString(ACTIVE_API_KEY, api)
                .putString(ACTIVE_JAR_FINGERPRINT_KEY, jarFingerprint)
                .putString(ACTIVE_OPERATION_KEY, operation)
                .putLong(ACTIVE_STARTED_AT_KEY, now)
                .remove(ACTIVE_FAILURE_KEY)
                .remove(WATCHDOG_KILL_SOURCE_KEY)
                .remove(WATCHDOG_KILL_AT_KEY)
                .commit();
        if (!saved) throw new IllegalStateException("无法记录 Android Spider 执行状态");
    }

    private synchronized void finish(String sourceKey) {
        if (!sourceKey.equals(preferences.getString(ACTIVE_SOURCE_KEY, ""))) return;
        preferences.edit()
                .remove(ACTIVE_SOURCE_KEY)
                .remove(ACTIVE_API_KEY)
                .remove(ACTIVE_JAR_FINGERPRINT_KEY)
                .remove(ACTIVE_OPERATION_KEY)
                .remove(ACTIVE_STARTED_AT_KEY)
                .remove(ACTIVE_FAILURE_KEY)
                .commit();
    }

    /**
     * 看门狗因单次执行超时而主动终止进程时调用：只记录"当时在跑的源"，
     * 重启后 {@link #recoverInterruptedExecution()} 会据此跳过隔离，因为这不是源把进程搞崩的。
     */
    static void markWatchdogRestart() {
        SpiderCrashCircuitBreaker recorder = activeRecorder;
        if (recorder != null) recorder.persistWatchdogKill();
    }

    private synchronized void persistWatchdogKill() {
        String sourceKey = preferences.getString(ACTIVE_SOURCE_KEY, "");
        long now = System.currentTimeMillis();
        // 时间戳是主标记：只要本次退出由看门狗发起，窗口内推进到的所有在途租约都要豁免。
        // sourceKey 保留仅用于日志诊断，不再作为唯一的归因依据。
        if (!preferences.edit()
                .putLong(WATCHDOG_KILL_AT_KEY, now)
                .putString(WATCHDOG_KILL_SOURCE_KEY, safeValue(sourceKey, ""))
                .commit()) {
            Log.e(TAG, "Failed to persist watchdog restart marker source=" + sourceKey);
        }
    }

    private synchronized void recoverInterruptedExecution() {
        String sourceKey = preferences.getString(ACTIVE_SOURCE_KEY, "");
        String watchdogSource = safeValue(preferences.getString(WATCHDOG_KILL_SOURCE_KEY, ""), "");
        long watchdogKillAt = preferences.getLong(WATCHDOG_KILL_AT_KEY, 0L);
        long now = System.currentTimeMillis();
        // 标记只对本次重启有效，读完立即清除，避免影响后续真实崩溃的归因。
        preferences.edit()
                .remove(WATCHDOG_KILL_SOURCE_KEY)
                .remove(WATCHDOG_KILL_AT_KEY)
                .commit();
        if (sourceKey == null || sourceKey.isEmpty()) return;

        String api = safeValue(preferences.getString(ACTIVE_API_KEY, ""), "csp_unknown");
        String jarFingerprint = safeValue(preferences.getString(ACTIVE_JAR_FINGERPRINT_KEY, ""), fingerprint(""));
        String operation = safeValue(preferences.getString(ACTIVE_OPERATION_KEY, ""), "unknown");
        String failure = safeValue(preferences.getString(ACTIVE_FAILURE_KEY, ""), "Android 进程在执行期间异常退出");
        long startedAt = preferences.getLong(ACTIVE_STARTED_AT_KEY, 0L);
        if (!isFreshActiveLease(startedAt, now)) {
            finish(sourceKey);
            Log.w(TAG, "Discarded expired Spider interaction lease source=" + sourceKey + ", startedAt=" + startedAt);
            return;
        }
        // 看门狗主动重启：只看时间戳标记是否新鲜，不再要求 sourceKey 精确相等。
        // 因为 kill 前有 200ms 延迟，worker 可能已推进到队列里的下一个任务并覆盖 ACTIVE_SOURCE_KEY；
        // 旧逻辑用 sourceKey.equals(watchdogSource) 判断，会把这个无辜的下一个源误隔离 24 小时。
        boolean watchdogInitiated = watchdogKillAt > 0L && now >= watchdogKillAt && now - watchdogKillAt < WATCHDOG_MARK_FRESH_MS;
        if (watchdogInitiated || sourceKey.equals(watchdogSource)) {
            // 这是桥自己因超时杀掉了进程：源没有把进程搞崩，只清租约，不写 24 小时隔离。
            finish(sourceKey);
            Log.w(TAG, "Spider watchdog restarted process during source=" + sourceKey
                    + ", api=" + api + ", operation=" + operation + ", markedSource=" + watchdogSource
                    + "; lease cleared without quarantine");
            return;
        }
        long quarantineUntil = System.currentTimeMillis() + QUARANTINE_DURATION_MS;
        boolean saved = preferences.edit()
                .putString(quarantineKey(sourceKey, QUARANTINE_API_SUFFIX), api)
                .putString(quarantineKey(sourceKey, QUARANTINE_FINGERPRINT_SUFFIX), jarFingerprint)
                .putString(quarantineKey(sourceKey, QUARANTINE_OPERATION_SUFFIX), operation)
                .putString(quarantineKey(sourceKey, QUARANTINE_REASON_SUFFIX), failure)
                .putLong(quarantineKey(sourceKey, QUARANTINE_UNTIL_SUFFIX), quarantineUntil)
                .remove(ACTIVE_SOURCE_KEY)
                .remove(ACTIVE_API_KEY)
                .remove(ACTIVE_JAR_FINGERPRINT_KEY)
                .remove(ACTIVE_OPERATION_KEY)
                .remove(ACTIVE_STARTED_AT_KEY)
                .remove(ACTIVE_FAILURE_KEY)
                .commit();
        if (!saved) Log.e(TAG, "Failed to persist Spider quarantine for source=" + sourceKey);
        Log.e(TAG, "Spider process previously exited during source=" + sourceKey
                + ", api=" + api + ", operation=" + operation + ", startedAt=" + startedAt
                + ", reason=" + failure + "; source quarantined independently for 24 hours");
    }

    private synchronized void clearQuarantine(String sourceKey) {
        preferences.edit()
                .remove(quarantineKey(sourceKey, QUARANTINE_API_SUFFIX))
                .remove(quarantineKey(sourceKey, QUARANTINE_FINGERPRINT_SUFFIX))
                .remove(quarantineKey(sourceKey, QUARANTINE_OPERATION_SUFFIX))
                .remove(quarantineKey(sourceKey, QUARANTINE_REASON_SUFFIX))
                .remove(quarantineKey(sourceKey, QUARANTINE_UNTIL_SUFFIX))
                .commit();
    }

    synchronized String describeFailure(String sourceKey, String api, String jar) {
        String normalizedSourceKey = safeValue(sourceKey, "unknown");
        long now = System.currentTimeMillis();
        long quarantineUntil = preferences.getLong(quarantineKey(normalizedSourceKey, QUARANTINE_UNTIL_SUFFIX), 0L);
        String expectedFingerprint = fingerprint(jar);
        String actualFingerprint = preferences.getString(quarantineKey(normalizedSourceKey, QUARANTINE_FINGERPRINT_SUFFIX), "");
        if (quarantineUntil <= now || !expectedFingerprint.equals(actualFingerprint)) return "";
        String quarantinedApi = safeValue(preferences.getString(quarantineKey(normalizedSourceKey, QUARANTINE_API_SUFFIX), ""), api);
        String operation = safeValue(preferences.getString(quarantineKey(normalizedSourceKey, QUARANTINE_OPERATION_SUFFIX), ""), "unknown");
        String reason = safeValue(
                preferences.getString(quarantineKey(normalizedSourceKey, QUARANTINE_REASON_SUFFIX), ""),
                "Android 进程在执行期间异常退出");
        return quarantineMessage(quarantinedApi, operation, quarantineUntil - now, reason);
    }

    private void installUncaughtExceptionRecorder() {
        synchronized (UNCAUGHT_HANDLER_LOCK) {
            activeRecorder = this;
            if (uncaughtHandlerInstalled) return;
            Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
                SpiderCrashCircuitBreaker recorder = activeRecorder;
                if (recorder != null) recorder.recordUncaughtFailure(thread, error);
                if (previous != null) {
                    previous.uncaughtException(thread, error);
                } else {
                    android.os.Process.killProcess(android.os.Process.myPid());
                }
            });
            // Service 在同一进程内重建时只替换记录实例，不能层层包裹默认异常处理器。
            uncaughtHandlerInstalled = true;
        }
    }

    private synchronized void recordUncaughtFailure(Thread thread, Throwable error) {
        String sourceKey = preferences.getString(ACTIVE_SOURCE_KEY, "");
        if (sourceKey == null || sourceKey.isEmpty()) return;
        long startedAt = preferences.getLong(ACTIVE_STARTED_AT_KEY, 0L);
        if (!isFreshActiveLease(startedAt, System.currentTimeMillis())) {
            finish(sourceKey);
            return;
        }
        String reason = safeThrowableMessage(thread, error);
        boolean saved = preferences.edit().putString(ACTIVE_FAILURE_KEY, reason).commit();
        if (!saved) Log.e(TAG, "Failed to persist uncaught Spider failure for source=" + sourceKey);
        Log.e(TAG, "Spider uncaught failure source=" + sourceKey + ", reason=" + reason, error);
    }

    private static String safeThrowableMessage(Thread thread, Throwable error) {
        String type = error == null ? "Throwable" : error.getClass().getSimpleName();
        String message = error == null || error.getMessage() == null ? "" : error.getMessage().replaceAll("[\\r\\n]+", " ").trim();
        String threadName = thread == null ? "unknown" : thread.getName().replaceAll("[\\r\\n]+", " ").trim();
        String result = type + (message.isEmpty() ? "" : ": " + message) + "（线程 " + threadName + "）";
        return result.length() <= 512 ? result : result.substring(0, 512);
    }

    private static boolean retainsInteractionLease(String operation, Object value) {
        if (!("action".equals(operation) || "interaction".equals(operation)) || !(value instanceof JsonObject)) return false;
        JsonElement action = ((JsonObject) value).get("baotvboxAction");
        if (action == null || !action.isJsonObject()) return false;
        JsonElement status = action.getAsJsonObject().get("status");
        return status != null && status.isJsonPrimitive() && "interaction".equals(status.getAsString());
    }

    private static boolean isFreshActiveLease(long startedAt, long now) {
        return startedAt > 0L && now >= startedAt && now - startedAt < ACTIVE_LEASE_TIMEOUT_MS;
    }

    private static String quarantineKey(String sourceKey, String suffix) {
        return QUARANTINE_PREFIX + sourceKey + suffix;
    }

    private static void awaitPlayerStability(String operation) {
        if (!"play".equals(operation) || !isX86Runtime()) return;
        try {
            Thread.sleep(PLAYER_STABILITY_GRACE_MS);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Android Spider 播放解析已取消");
        }
    }

    private static String safeValue(String value, String fallback) {
        String normalized = value == null ? "" : value.trim();
        return normalized.isEmpty() ? fallback : normalized;
    }

    private static String fingerprint(String jar) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            String value = COMPATIBILITY_REVISION + "\u0000" + safeValue(jar, "unknown");
            byte[] bytes = digest.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder(bytes.length * 2);
            for (byte item : bytes) result.append(String.format(Locale.US, "%02x", item & 0xff));
            return result.toString();
        } catch (Throwable error) {
            return COMPATIBILITY_REVISION + ":" + safeValue(jar, "unknown");
        }
    }

    /**
     * x86 ReDroid 依赖 Native Bridge 执行第三方 ARM64 原生库；实机已确认部分加固库读取 MIDR_EL1
     * 时会被转译层主动终止。原生 ARM 环境没有该转换层，因此两种架构分别给出准确提示。
     */
    private static String quarantineMessage(String api, String operation, long remainingMs, String detail) {
        String reason = isX86Runtime()
                ? "当前源疑似与 x86 Android Spider 兼容层不兼容"
                : "当前源导致 Android Spider 原生进程异常退出，可能是第三方 JAR 或源本身异常";
        long remainingMinutes = Math.max(1L, (remainingMs + 59_999L) / 60_000L);
        String retry = remainingMinutes >= 120L
                ? String.format(Locale.US, "约 %d 小时后", Math.max(1L, (remainingMinutes + 59L) / 60L))
                : String.format(Locale.US, "约 %d 分钟后", remainingMinutes);
        return String.format(
                Locale.US,
                "%s（%s，%s；%s），已单独停用；第三方 JAR 或兼容层更新后会自动重新检测，%s也可重试",
                reason,
                api,
                operation,
                safeValue(detail, "Android 进程异常退出"),
                retry);
    }

    private static boolean isX86Runtime() {
        if (Build.SUPPORTED_ABIS == null || Build.SUPPORTED_ABIS.length == 0) return false;
        String primaryAbi = safeValue(Build.SUPPORTED_ABIS[0], "").toLowerCase(Locale.US);
        return "x86".equals(primaryAbi) || "x86_64".equals(primaryAbi);
    }

    static final class SourceQuarantinedException extends IllegalStateException {
        SourceQuarantinedException(String message) {
            super(message);
        }
    }
}
