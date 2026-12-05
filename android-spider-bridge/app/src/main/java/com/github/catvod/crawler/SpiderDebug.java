package com.github.catvod.crawler;

import android.util.Log;

/** FongMi/CatVod Spider JAR 的日志兼容入口，统一写入 Android 容器日志。 */
public final class SpiderDebug {
    private static final String TAG = "BaoTvBoxSpider";

    private SpiderDebug() {
    }

    public static void log(Throwable error) {
        if (error == null) return;
        Log.d(TAG, error.getMessage(), error);
    }

    public static void log(String message) {
        Log.d(TAG, message == null ? "" : message);
    }
}
