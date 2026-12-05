package com.baotvbox.spiderbridge;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;

/**
 * 为依赖原生 AlertDialog/WebView 的第三方 Spider 提供真实 Activity Context。
 * Activity 只存在于隔离的 ReDroid 虚拟屏幕；BaoTvBox 通过受限截图和输入桥接展示它，不映射宿主显示设备。
 * 清单允许 Android root 控制进程显式启动本 Activity，但没有 Intent Filter，也不接收任何外部参数。
 */
public final class SpiderInteractionActivity extends Activity {
    private static final String TAG = "BaoTvBoxSpider";
    private static final Object CURRENT_LOCK = new Object();
    private static volatile SpiderInteractionActivity current;
    private static long generationSequence;
    private long instanceGeneration;
    private long windowFocusSequence;
    private long lastWindowFocusLostSequence;
    private boolean windowFocused;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD
                        | WindowManager.LayoutParams.FLAG_FULLSCREEN
                        | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);

        TextView waiting = new TextView(this);
        waiting.setBackgroundColor(Color.rgb(8, 17, 31));
        waiting.setGravity(Gravity.CENTER);
        waiting.setText("BaoTvBox\n正在等待第三方登录界面");
        waiting.setTextColor(Color.rgb(190, 213, 230));
        waiting.setTextSize(18f);
        setContentView(waiting);

        synchronized (CURRENT_LOCK) {
            instanceGeneration = ++generationSequence;
            current = this;
            CURRENT_LOCK.notifyAll();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        synchronized (CURRENT_LOCK) {
            current = this;
            CURRENT_LOCK.notifyAll();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        synchronized (CURRENT_LOCK) {
            windowFocused = hasFocus;
            windowFocusSequence++;
            if (!hasFocus) lastWindowFocusLostSequence = windowFocusSequence;
            CURRENT_LOCK.notifyAll();
        }
        // 第三方 Spider 的登录框通常是原生 Dialog。Dialog 出现时主 Activity 会失去焦点，
        // 记录状态变化既可作为截图像素未变化时的补充判据，也方便真机日志排查。
        Log.i(TAG, "Interaction Activity window focus=" + hasFocus + ", generation=" + instanceGeneration);
    }

    @Override
    protected void onDestroy() {
        synchronized (CURRENT_LOCK) {
            if (current == this) current = null;
            CURRENT_LOCK.notifyAll();
        }
        super.onDestroy();
    }

    static long currentGeneration() {
        synchronized (CURRENT_LOCK) {
            return generationSequence;
        }
    }

    static boolean hasCurrent() {
        synchronized (CURRENT_LOCK) {
            return current != null && !current.isFinishing() && !current.isDestroyed();
        }
    }

    static SpiderInteractionActivity awaitCurrentAfter(long previousGeneration, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + Math.max(0L, timeoutMs);
        synchronized (CURRENT_LOCK) {
            while ((current == null || current.instanceGeneration <= previousGeneration) && System.currentTimeMillis() < deadline) {
                CURRENT_LOCK.wait(Math.max(1L, deadline - System.currentTimeMillis()));
            }
            return current != null && current.instanceGeneration > previousGeneration ? current : null;
        }
    }

    static boolean awaitWindowFocused(SpiderInteractionActivity expected, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + Math.max(0L, timeoutMs);
        synchronized (CURRENT_LOCK) {
            while (current == expected && !expected.windowFocused && System.currentTimeMillis() < deadline) {
                CURRENT_LOCK.wait(Math.max(1L, deadline - System.currentTimeMillis()));
            }
            return current == expected && expected.windowFocused;
        }
    }

    static long currentWindowFocusSequence(SpiderInteractionActivity expected) {
        synchronized (CURRENT_LOCK) {
            return current == expected ? expected.windowFocusSequence : -1L;
        }
    }

    static boolean lostWindowFocusSince(SpiderInteractionActivity expected, long baselineSequence) {
        synchronized (CURRENT_LOCK) {
            return current == expected && expected.lastWindowFocusLostSequence > baselineSequence;
        }
    }

    static boolean isWindowFocused(SpiderInteractionActivity expected) {
        synchronized (CURRENT_LOCK) {
            return current == expected && expected.windowFocused;
        }
    }

    static void finishCurrent() {
        SpiderInteractionActivity activity = current;
        if (activity == null) return;
        activity.runOnUiThread(activity::finish);
    }

    static void finish(SpiderInteractionActivity expected) {
        if (expected == null) return;
        synchronized (CURRENT_LOCK) {
            // 播放与登录请求可能并发到达，只允许租约持有者关闭自己启动的界面，不能误关后续登录会话。
            if (current != expected) return;
        }
        expected.runOnUiThread(expected::finish);
    }

    static boolean finishCurrentAndAwait(long timeoutMs) throws InterruptedException {
        SpiderInteractionActivity activity = current;
        if (activity == null) return true;
        activity.runOnUiThread(activity::finish);
        long deadline = System.currentTimeMillis() + Math.max(0L, timeoutMs);
        synchronized (CURRENT_LOCK) {
            while (current == activity && System.currentTimeMillis() < deadline) {
                CURRENT_LOCK.wait(Math.max(1L, deadline - System.currentTimeMillis()));
            }
            return current != activity;
        }
    }
}
