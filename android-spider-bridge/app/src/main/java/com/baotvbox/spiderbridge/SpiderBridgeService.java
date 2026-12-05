package com.baotvbox.spiderbridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

public final class SpiderBridgeService extends Service {
    private static final String CHANNEL_ID = "baotvbox-spider-bridge";
    private static final int NOTIFICATION_ID = 9979;
    private static final String TAG = "BaoTvBoxSpider";

    private final Object lifecycleLock = new Object();
    private final SpiderExecutionGuard executionGuard = new SpiderExecutionGuard();
    private BridgeHttpServer server;
    private BridgeHttpServer compatibilityServer;
    private Thread initializationThread;
    private boolean destroyed;

    @Override
    public void onCreate() {
        super.onCreate();
        startForeground(NOTIFICATION_ID, createNotification());
        initializationThread = new Thread(this::initializeBridge, "BaoTvBoxSpiderInit");
        initializationThread.start();
    }

    /** 网络探测和第三方 JAR 初始化都可能阻塞，必须离开 Android Service 主线程。 */
    private void initializeBridge() {
        BridgeHttpServer startedServer = null;
        BridgeHttpServer startedCompatibilityServer = null;
        try {
            // 必须在加载任何第三方 JAR 和创建 OkHttpClient 前安装代理策略，避免客户端缓存未受控的直连路由。
            BridgeNetworkPolicy.install(getApplicationContext());
            SpiderRuntime runtime = new SpiderRuntime(getApplicationContext());
            SpiderCrashCircuitBreaker crashCircuitBreaker = new SpiderCrashCircuitBreaker(getApplicationContext());
            startedCompatibilityServer = new BridgeHttpServer(
                    runtime,
                    executionGuard,
                    crashCircuitBreaker,
                    BridgeSettings.readToken(),
                    BridgeSettings.COMPATIBILITY_PROXY_PORT);
            startedCompatibilityServer.start();
            startedServer = new BridgeHttpServer(runtime, executionGuard, crashCircuitBreaker, BridgeSettings.readToken(), BridgeSettings.PORT);
            startedServer.start();

            boolean keepRunning;
            synchronized (lifecycleLock) {
                keepRunning = !destroyed && !Thread.currentThread().isInterrupted();
                if (keepRunning) {
                    server = startedServer;
                    compatibilityServer = startedCompatibilityServer;
                }
            }
            if (keepRunning) {
                startedServer = null;
                startedCompatibilityServer = null;
                Log.i(TAG, "Android Spider bridge listening on ports " + BridgeSettings.PORT
                        + " and " + BridgeSettings.COMPATIBILITY_PROXY_PORT);
            }
        } catch (Throwable error) {
            boolean reportFailure;
            synchronized (lifecycleLock) {
                reportFailure = !destroyed;
            }
            if (reportFailure) {
                Log.e(TAG, "Android Spider bridge failed to start", error);
                stopSelf();
            }
        } finally {
            if (startedServer != null) startedServer.shutdown();
            if (startedCompatibilityServer != null) startedCompatibilityServer.shutdown();
            synchronized (lifecycleLock) {
                if (initializationThread == Thread.currentThread()) initializationThread = null;
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        BridgeHttpServer runningServer;
        BridgeHttpServer runningCompatibilityServer;
        synchronized (lifecycleLock) {
            destroyed = true;
            if (initializationThread != null) initializationThread.interrupt();
            runningServer = server;
            runningCompatibilityServer = compatibilityServer;
            server = null;
            compatibilityServer = null;
        }
        if (runningServer != null) runningServer.shutdown();
        if (runningCompatibilityServer != null) runningCompatibilityServer.shutdown();
        executionGuard.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification createNotification() {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager != null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "BaoTvBox Spider Bridge", NotificationManager.IMPORTANCE_MIN);
            channel.setDescription("仅在后台解析用户配置的 Android CatVod Spider");
            manager.createNotificationChannel(channel);
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setContentTitle("BaoTvBox Spider Bridge")
                .setContentText("Android Spider 解析服务正在运行")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setOngoing(true)
                .build();
    }
}
