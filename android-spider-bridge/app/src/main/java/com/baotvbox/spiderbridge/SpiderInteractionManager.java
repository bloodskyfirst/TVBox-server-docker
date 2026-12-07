package com.baotvbox.spiderbridge;

import android.content.Context;
import android.graphics.BitmapFactory;
import android.util.Base64;

import com.google.gson.JsonObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.FutureTask;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * 管理单个第三方登录会话，并通过 root 控制脚本读取虚拟 Android 屏幕、注入受限输入。
 * 控制协议只允许截图、坐标点击、文本和少量按键，不接受 shell、Intent、URL 或任意命令。
 */
final class SpiderInteractionManager {
    private static final Object ACTION_PENDING = new Object();
    private static final int MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
    private static final int MAX_TEXT_LENGTH = 4_096;
    private static final long COMMAND_TIMEOUT_MS = 20_000L;
    private static final long INTERACTION_ACTIVITY_TIMEOUT_MS = 4_000L;
    private static final long SESSION_IDLE_TIMEOUT_MS = 10L * 60L * 1_000L;
    private static final int INTERACTION_SCREEN_ATTEMPTS = 40;

    private final File controlDirectory;
    private final ScheduledExecutorService expirationExecutor = Executors.newSingleThreadScheduledExecutor(runnable -> {
        Thread thread = new Thread(runnable, "baotvbox-spider-session-expiry");
        thread.setDaemon(true);
        return thread;
    });
    private final SessionClosedListener sessionClosedListener;
    private volatile Session currentSession;

    SpiderInteractionManager(Context context, SessionClosedListener sessionClosedListener) {
        controlDirectory = new File(context.getFilesDir(), "bridge-control");
        this.sessionClosedListener = sessionClosedListener;
        if ((!controlDirectory.exists() && !controlDirectory.mkdirs()) || !controlDirectory.isDirectory()) {
            throw new IllegalStateException("无法创建 Android 登录交互控制目录");
        }
    }

    PreparedAction prepare(String sourceKey) throws Exception {
        SpiderInteractionActivity activity = openFreshActivity();
        try {
            if (!SpiderInteractionActivity.awaitWindowFocused(activity, 2_000L)) {
                throw new IllegalStateException("Android 登录界面未取得窗口焦点");
            }
            byte[] baseline = captureStableBaseline();
            long baselineFocusSequence = SpiderInteractionActivity.currentWindowFocusSequence(activity);
            Session session = new Session(activity, sourceKey, randomId(), digest(baseline), baselineFocusSequence, System.currentTimeMillis());
            activateSession(session);
            return new PreparedAction(activity, session);
        } catch (Exception error) {
            SpiderInteractionActivity.finish(activity);
            throw error;
        } catch (Error error) {
            SpiderInteractionActivity.finish(activity);
            throw error;
        }
    }

    PreparedPlayback preparePlayback(String sourceKey) throws Exception {
        // 部分网盘 Spider 的 playerContent 会读取 Activity.getWindow()。播放只借用真实窗口上下文，
        // 不创建可交互登录会话，也不采集屏幕；返回后立即释放，避免每次播放额外等待截图稳定。
        return new PreparedPlayback(openFreshActivity(), sourceKey);
    }

    void finish(PreparedPlayback prepared) {
        if (prepared == null) return;
        SpiderInteractionActivity.finish(prepared.activity);
        if (sessionClosedListener != null) sessionClosedListener.onClosed(prepared.sourceKey);
    }

    private SpiderInteractionActivity openFreshActivity() throws Exception {
        // 网页刷新、播放或上一次会话被放弃后，应显式替换旧虚拟界面，不能把旧二维码误归给新源。
        Session previousSession = detachSession(null);
        long previousGeneration = SpiderInteractionActivity.currentGeneration();
        if (!SpiderInteractionActivity.finishCurrentAndAwait(2_000L)) {
            notifySessionClosed(previousSession);
            throw new IllegalStateException("无法关闭上一次 Android 登录界面，请稍后重试");
        }
        notifySessionClosed(previousSession);
        try {
            sendCommand("start", randomId(), "", "", null);
            SpiderInteractionActivity activity = SpiderInteractionActivity.awaitCurrentAfter(previousGeneration, INTERACTION_ACTIVITY_TIMEOUT_MS);
            if (activity == null) throw new IllegalStateException("Android 登录界面启动超时");
            return activity;
        } catch (Exception error) {
            SpiderInteractionActivity.finishCurrent();
            throw error;
        } catch (Error error) {
            SpiderInteractionActivity.finishCurrent();
            throw error;
        }
    }

    Object awaitInteraction(PreparedAction prepared, FutureTask<Object> actionTask) throws Exception {
        prepared.session.actionTask = actionTask;
        byte[] latest = null;
        for (int attempt = 0; attempt < INTERACTION_SCREEN_ATTEMPTS; attempt++) {
            Object actionResult = completedActionResult(actionTask);
            if (actionResult != ACTION_PENDING && SpiderRuntime.hasActionResult(actionResult)) {
                closeSession(prepared.session);
                return actionResult;
            }
            // 登录二维码常由第三方网络请求异步生成，给 WebView/弹窗最多约 20 秒完成首次渲染。
            Thread.sleep(500L);
            latest = capture();
            boolean dialogOpened = SpiderInteractionActivity.lostWindowFocusSince(
                    prepared.activity,
                    prepared.session.baselineFocusSequence);
            if (!prepared.session.baselineDigest.equals(digest(latest)) || dialogOpened) {
                return interactionPayload(prepared.session, latest, "请在 BaoTvBox 页面完成扫码或登录");
            }
        }
        closeSession(prepared.session);
        throw new IllegalStateException("Android Spider 动作没有返回结果，也没有打开可用的登录界面");
    }

    void finish(PreparedAction prepared) {
        if (prepared != null) closeSession(prepared.session);
    }

    Object interact(String sourceKey, String sessionId, JsonObject command) throws Exception {
        Session session = requireSession(sourceKey, sessionId);
        Object actionResult = completedActionResult(session.actionTask);
        if (actionResult != ACTION_PENDING && SpiderRuntime.hasActionResult(actionResult)) {
            closeSession(session);
            return actionResult;
        }
        String type = string(command, "type");
        switch (type) {
            case "refresh":
                break;
            case "tap": {
                int x = integer(command, "x", 0, 4096);
                int y = integer(command, "y", 0, 4096);
                sendCommand("tap", randomId(), String.valueOf(x), String.valueOf(y), null);
                Thread.sleep(250L);
                break;
            }
            case "text": {
                String text = string(command, "text");
                if (text.isEmpty() || text.length() > MAX_TEXT_LENGTH) {
                    throw new IllegalArgumentException("Android 登录输入必须为 1-4096 个字符");
                }
                sendCommand("text", randomId(), "", "", text.getBytes(StandardCharsets.UTF_8));
                Thread.sleep(250L);
                break;
            }
            case "key": {
                String key = string(command, "key").toLowerCase(Locale.US);
                String keyCode;
                switch (key) {
                    case "back": keyCode = "KEYCODE_BACK"; break;
                    case "enter": keyCode = "KEYCODE_ENTER"; break;
                    case "up": keyCode = "KEYCODE_DPAD_UP"; break;
                    case "down": keyCode = "KEYCODE_DPAD_DOWN"; break;
                    case "left": keyCode = "KEYCODE_DPAD_LEFT"; break;
                    case "right": keyCode = "KEYCODE_DPAD_RIGHT"; break;
                    default: throw new IllegalArgumentException("不支持的 Android 登录按键");
                }
                sendCommand("key", randomId(), keyCode, "", null);
                Thread.sleep(250L);
                break;
            }
            default:
                throw new IllegalArgumentException("不支持的 Android 登录交互操作");
        }

        if (!SpiderInteractionActivity.hasCurrent()) {
            closeSession(session);
            return completedPayload();
        }
        actionResult = completedActionResult(session.actionTask);
        if (actionResult != ACTION_PENDING && SpiderRuntime.hasActionResult(actionResult)) {
            closeSession(session);
            return actionResult;
        }
        byte[] screen = capture();
        boolean dialogStillOpen = !SpiderInteractionActivity.isWindowFocused(session.activity);
        if (session.baselineDigest.equals(digest(screen)) && !dialogStillOpen) {
            closeSession(session);
            return completedPayload();
        }
        touchSession(session);
        return interactionPayload(session, screen, "Android 登录画面已刷新");
    }

    private JsonObject completedPayload() {
        JsonObject completed = new JsonObject();
        JsonObject action = new JsonObject();
        action.addProperty("status", "complete");
        action.addProperty("message", "Android 登录界面已关闭，请刷新源状态确认结果");
        completed.add("baotvboxAction", action);
        return completed;
    }

    private Object completedActionResult(FutureTask<Object> actionTask) throws Exception {
        if (actionTask == null || !actionTask.isDone()) return ACTION_PENDING;
        try {
            return actionTask.get();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Android Spider 登录动作状态读取已取消", error);
        } catch (ExecutionException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            if (cause instanceof Error) throw (Error) cause;
            throw new IllegalStateException("Android Spider 登录动作执行失败", cause);
        }
    }

    private void activateSession(Session session) {
        synchronized (this) {
            currentSession = session;
        }
        expirationExecutor.schedule(() -> expireSession(session), SESSION_IDLE_TIMEOUT_MS, TimeUnit.MILLISECONDS);
    }

    private Session requireSession(String sourceKey, String sessionId) {
        Session expired = null;
        Session session;
        synchronized (this) {
            session = currentSession;
            long now = System.currentTimeMillis();
            if (session != null && now - session.lastActivityAtMs >= SESSION_IDLE_TIMEOUT_MS) {
                currentSession = null;
                expired = session;
                session = null;
            }
            if (session != null && session.sessionId.equals(sessionId) && session.sourceKey.equals(sourceKey)) {
                session.lastActivityAtMs = now;
                return session;
            }
        }
        if (expired != null) {
            SpiderInteractionActivity.finishCurrent();
            notifySessionClosed(expired);
        }
        throw new IllegalArgumentException("Android 登录会话已过期，请重新执行登录动作");
    }

    private void touchSession(Session session) {
        synchronized (this) {
            if (currentSession == session) session.lastActivityAtMs = System.currentTimeMillis();
        }
    }

    private void expireSession(Session session) {
        long remainingMs;
        synchronized (this) {
            if (currentSession != session) return;
            remainingMs = SESSION_IDLE_TIMEOUT_MS - (System.currentTimeMillis() - session.lastActivityAtMs);
            if (remainingMs <= 0L) currentSession = null;
        }
        if (remainingMs > 0L) {
            expirationExecutor.schedule(() -> expireSession(session), remainingMs, TimeUnit.MILLISECONDS);
            return;
        }
        SpiderInteractionActivity.finishCurrent();
        notifySessionClosed(session);
    }

    private void closeSession(Session expected) {
        Session detached = detachSession(expected);
        if (detached == null) return;
        SpiderInteractionActivity.finishCurrent();
        notifySessionClosed(detached);
    }

    private Session detachSession(Session expected) {
        synchronized (this) {
            if (currentSession == null || (expected != null && currentSession != expected)) return null;
            Session detached = currentSession;
            currentSession = null;
            return detached;
        }
    }

    private void notifySessionClosed(Session session) {
        if (session == null || sessionClosedListener == null) return;
        sessionClosedListener.onClosed(session.sourceKey);
    }

    private byte[] capture() throws Exception {
        String requestId = randomId();
        sendCommand("capture", requestId, "", "", null);
        File screenshot = new File(controlDirectory, "screen-" + requestId + ".png");
        try {
            if (!screenshot.isFile()) throw new IllegalStateException("Android 登录截图没有生成");
            if (screenshot.length() <= 0 || screenshot.length() > MAX_SCREENSHOT_BYTES) {
                throw new IllegalStateException("Android 登录截图大小无效");
            }
            try (FileInputStream input = new FileInputStream(screenshot); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[16 * 1024];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    if (output.size() + length > MAX_SCREENSHOT_BYTES) throw new IllegalStateException("Android 登录截图过大");
                    output.write(buffer, 0, length);
                }
                return output.toByteArray();
            }
        } finally {
            screenshot.delete();
        }
    }

    private byte[] captureStableBaseline() throws Exception {
        byte[] previous = capture();
        String previousDigest = digest(previous);
        for (int attempt = 0; attempt < 6; attempt++) {
            Thread.sleep(200L);
            byte[] latest = capture();
            String latestDigest = digest(latest);
            if (previousDigest.equals(latestDigest)) return latest;
            previous = latest;
            previousDigest = latestDigest;
        }
        // 系统动画未完全停止时使用最后一帧；后续仍需第三方画面持续变化才会返回交互结果。
        return previous;
    }

    private JsonObject interactionPayload(Session session, byte[] screenshot, String message) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(screenshot, 0, screenshot.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IllegalStateException("Android 登录截图格式无效");

        JsonObject action = new JsonObject();
        action.addProperty("status", "interaction");
        action.addProperty("sessionId", session.sessionId);
        action.addProperty("message", message);
        action.addProperty("imageDataUrl", "data:image/png;base64," + Base64.encodeToString(screenshot, Base64.NO_WRAP));
        action.addProperty("viewportWidth", bounds.outWidth);
        action.addProperty("viewportHeight", bounds.outHeight);
        JsonObject result = new JsonObject();
        result.add("baotvboxAction", action);
        return result;
    }

    private void sendCommand(String operation, String requestId, String argumentA, String argumentB, byte[] payload) throws Exception {
        if (!operation.matches("^[a-z]+$") || !requestId.matches("^[A-Za-z0-9_-]+$")) {
            throw new IllegalArgumentException("Android 登录控制命令无效");
        }
        File payloadFile = new File(controlDirectory, "payload-" + requestId);
        if (payload != null) writeAtomic(payloadFile, payload);
        File command = new File(controlDirectory, "command");
        if (command.exists()) throw new IllegalStateException("Android 登录控制器正忙");
        String line = operation + "|" + requestId + "|" + argumentA + "|" + argumentB;
        writeAtomic(command, line.getBytes(StandardCharsets.UTF_8));

        File result = new File(controlDirectory, "result-" + requestId);
        long startedAt = System.currentTimeMillis();
        long deadline = startedAt + COMMAND_TIMEOUT_MS;
        while (!result.isFile() && System.currentTimeMillis() < deadline) Thread.sleep(50L);
        try {
            if (!result.isFile()) {
                throw new IllegalStateException("Android 登录控制器响应超时（操作=" + operation
                        + "，已等待 " + (System.currentTimeMillis() - startedAt) + " 毫秒）");
            }
            byte[] bytes = readSmallFile(result, 512);
            String value = new String(bytes, StandardCharsets.UTF_8).trim();
            if (!"ok".equals(value)) {
                throw new IllegalStateException(value.startsWith("error:") ? value.substring("error:".length()) : "Android 登录控制器执行失败");
            }
        } finally {
            result.delete();
            payloadFile.delete();
            // root 控制进程退出或尚未就绪时命令可能仍在目录中；清理后允许用户重试，而不是永久显示“控制器正忙”。
            command.delete();
        }
    }

    private void writeAtomic(File destination, byte[] bytes) throws Exception {
        File temporary = new File(controlDirectory, destination.getName() + ".tmp-" + randomId());
        try (FileOutputStream output = new FileOutputStream(temporary, false)) {
            output.write(bytes);
            output.flush();
            output.getFD().sync();
        }
        if (!temporary.renameTo(destination)) {
            temporary.delete();
            throw new IllegalStateException("无法提交 Android 登录控制命令");
        }
    }

    private static byte[] readSmallFile(File file, int maxBytes) throws Exception {
        if (file.length() < 0 || file.length() > maxBytes) throw new IllegalStateException("Android 登录控制器响应无效");
        try (FileInputStream input = new FileInputStream(file); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[256];
            int length;
            while ((length = input.read(buffer)) != -1) {
                if (output.size() + length > maxBytes) throw new IllegalStateException("Android 登录控制器响应过大");
                output.write(buffer, 0, length);
            }
            return output.toByteArray();
        }
    }

    private static String digest(byte[] value) throws Exception {
        byte[] bytes = MessageDigest.getInstance("SHA-256").digest(value);
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte item : bytes) result.append(String.format(Locale.US, "%02x", item & 0xff));
        return result.toString();
    }

    private static String randomId() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    private static String string(JsonObject object, String key) {
        if (object == null || !object.has(key) || object.get(key).isJsonNull() || !object.get(key).isJsonPrimitive()) return "";
        try {
            return object.get(key).getAsString().trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static int integer(JsonObject object, String key, int minimum, int maximum) {
        try {
            int value = object.get(key).getAsInt();
            if (value < minimum || value > maximum) throw new IllegalArgumentException("Android 登录坐标超出范围");
            return value;
        } catch (IllegalArgumentException error) {
            throw error;
        } catch (Throwable error) {
            throw new IllegalArgumentException("Android 登录坐标无效");
        }
    }

    static final class PreparedAction {
        final SpiderInteractionActivity activity;
        final Session session;

        PreparedAction(SpiderInteractionActivity activity, Session session) {
            this.activity = activity;
            this.session = session;
        }
    }

    static final class PreparedPlayback {
        final SpiderInteractionActivity activity;
        final String sourceKey;

        PreparedPlayback(SpiderInteractionActivity activity, String sourceKey) {
            this.activity = activity;
            this.sourceKey = sourceKey;
        }
    }

    interface SessionClosedListener {
        void onClosed(String sourceKey);
    }

    private static final class Session {
        final SpiderInteractionActivity activity;
        final String sourceKey;
        final String sessionId;
        final String baselineDigest;
        final long baselineFocusSequence;
        volatile FutureTask<Object> actionTask;
        long lastActivityAtMs;

        Session(SpiderInteractionActivity activity, String sourceKey, String sessionId, String baselineDigest, long baselineFocusSequence, long lastActivityAtMs) {
            this.activity = activity;
            this.sourceKey = sourceKey;
            this.sessionId = sessionId;
            this.baselineDigest = baselineDigest;
            this.baselineFocusSequence = baselineFocusSequence;
            this.lastActivityAtMs = lastActivityAtMs;
        }
    }
}
