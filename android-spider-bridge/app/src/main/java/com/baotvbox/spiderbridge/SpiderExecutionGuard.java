package com.baotvbox.spiderbridge;

import android.os.Process;
import android.util.Log;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 限制第三方 Spider 的并发和最长执行时间。Java 无法安全终止一个忽略中断的线程，
 * 因此超时后终止桥接应用进程，由 Android 的 START_STICKY 服务机制拉起干净进程。
 */
final class SpiderExecutionGuard {
    private static final String TAG = "BaoTvBoxSpider";
    /**
     * 首页聚合会把多个源串行压进同一个 worker；单源 home 在 x86 兼容层上常见 20~40 秒，
     * 25 秒会在正常请求上误触发杀进程，因此放宽到 45 秒。
     */
    private static final long EXECUTION_TIMEOUT_SECONDS = 45;
    // 第三方 JAR 共享静态状态且原生崩溃会终止整个 APK；串行执行才能准确记录并隔离故障源。
    private static final int WORKER_COUNT = 1;
    private static final int QUEUE_CAPACITY = 8;

    private final AtomicBoolean restartScheduled = new AtomicBoolean(false);
    private final ThreadPoolExecutor executor = new ThreadPoolExecutor(
            WORKER_COUNT,
            WORKER_COUNT,
            0L,
            TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<Runnable>(QUEUE_CAPACITY),
            new SpiderThreadFactory(),
            new ThreadPoolExecutor.AbortPolicy());

    <T> T call(Callable<T> operation) throws Exception {
        return call(operation, "unknown");
    }

    <T> T call(Callable<T> operation, String label) throws Exception {
        // 看门狗已决定重启进程后，不再接收新任务：否则 kill 前的 200ms 窗口里
        // 队列中的下一个任务会开始执行并覆盖 ACTIVE_SOURCE_KEY，导致重启后误判归因。
        if (restartScheduled.get()) {
            throw new IllegalStateException("Android Spider 正在重启，请稍后重试（" + label + "）");
        }
        final Future<T> future;
        try {
            future = executor.submit(operation);
        } catch (RejectedExecutionException error) {
            throw new IllegalStateException("Android Spider 当前请求过多，请稍后重试（" + label + "）");
        }

        long startedAt = System.currentTimeMillis();
        try {
            return future.get(EXECUTION_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (TimeoutException error) {
            long elapsedSeconds = Math.max(1L, (System.currentTimeMillis() - startedAt) / 1000L);
            // 先抢占重启标志：一旦决定重启，后续 call 立即被拒，不再推进队列中的下一个任务。
            boolean firstRestart = restartScheduled.compareAndSet(false, true);
            // 记下"这次是看门狗自己杀的"，重启后据此跳过 24 小时隔离，避免一次超时废掉一个源。
            SpiderCrashCircuitBreaker.markWatchdogRestart();
            future.cancel(true);
            if (firstRestart) scheduleProcessRestart(label, elapsedSeconds);
            throw new IllegalStateException("Android Spider 执行超过 " + EXECUTION_TIMEOUT_SECONDS
                    + " 秒（源 " + label + "，耗时 " + elapsedSeconds + " 秒），桥接服务正在重启");
        } catch (InterruptedException error) {
            future.cancel(true);
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Android Spider 请求已取消");
        } catch (ExecutionException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            if (cause instanceof Error) throw (Error) cause;
            throw new IllegalStateException("Android Spider 执行失败", cause);
        }
    }

    void shutdown() {
        executor.shutdownNow();
    }

    private void scheduleProcessRestart(String label, long elapsedSeconds) {
        Log.e(TAG, "Spider watchdog timed out label=" + label + ", elapsed=" + elapsedSeconds + "s; restarting bridge process");
        Thread restart = new Thread(() -> {
            try {
                Thread.sleep(200L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            Process.killProcess(Process.myPid());
        }, "baotvbox-spider-restart");
        restart.setDaemon(true);
        restart.start();
    }

    private static final class SpiderThreadFactory implements ThreadFactory {
        private final AtomicInteger sequence = new AtomicInteger();

        @Override
        public Thread newThread(Runnable runnable) {
            Thread thread = new Thread(runnable, "baotvbox-spider-worker-" + sequence.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        }
    }
}
