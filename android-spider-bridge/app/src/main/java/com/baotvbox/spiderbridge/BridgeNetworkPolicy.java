package com.baotvbox.spiderbridge;

import android.content.Context;
import android.provider.Settings;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.URI;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * 为第三方 Spider 安装进程级 HTTP/HTTPS 代理。标准网络客户端继续优先走受控出口，由出口服务执行
 * DNS 重绑定和私网地址校验；忽略代理的第三方 JAR 可使用 Android 公网路由，但容器启动脚本会为
 * RFC1918、链路本地、CGNAT 和保留地址安装黑洞路由，避免直接访问飞牛及局域网设备。
 */
public final class BridgeNetworkPolicy {
    private static final String TAG = "BaoTvBoxSpider";
    private static final String CONTROL_DIRECTORY_NAME = "bridge-control";
    private static final String CONTROLLED_PROXY_FILE_NAME = "controlled-proxy";
    private static final int EGRESS_CONNECT_TIMEOUT_MS = 2_000;
    private static final long EGRESS_DNS_CACHE_MS = 30_000L;
    private static final Object EGRESS_RESOLVE_LOCK = new Object();
    private static volatile InetSocketAddress resolvedEgressAddress;
    private static volatile long resolvedEgressAtMs;
    private static volatile Context applicationContext;

    private BridgeNetworkPolicy() {
    }

    public static void install(Context context) throws IOException {
        if (context == null) throw new IOException("Android Context 不可用，无法安装受控公网出口");
        applicationContext = context.getApplicationContext();
        InetSocketAddress initialAddress = resolveEgressAddress(true);

        ProxySelector.setDefault(new ProxySelector() {
            @Override
            public List<Proxy> select(URI uri) {
                if (uri == null || isLoopbackHost(uri.getHost())) {
                    return Collections.singletonList(Proxy.NO_PROXY);
                }
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
                if ("http".equals(scheme) || "https".equals(scheme) || "ws".equals(scheme) || "wss".equals(scheme)) {
                    return Collections.singletonList(controlledProxy());
                }
                // 非 HTTP 协议没有通用转发能力；返回直连后仍受 Android 私网黑洞路由限制。
                return Collections.singletonList(Proxy.NO_PROXY);
            }

            @Override
            public void connectFailed(URI uri, SocketAddress address, IOException error) {
                // 下次请求立即重新解析，兼容 Docker 项目重建后出口容器地址变化。
                resolvedEgressAtMs = 0;
                Log.w(TAG, "Controlled egress failed uri=" + safeUri(uri) + ", proxy=" + address, error);
            }
        });

        Log.i(TAG, "Controlled Android egress enabled service=" + BridgeSettings.readEgressHost()
                + ", resolved=" + initialAddress.getAddress().getHostAddress() + ":" + initialAddress.getPort()
                + ", direct public fallback enabled, private networks blocked");
    }

    /**
     * 验证 Android 进程能够解析并连接唯一允许的出口服务。这里只建立 TCP 连接，不访问任意公网地址；
     * 因而可以同时发现 ReDroid DNS 未生效、出口容器未监听等问题，又不会放宽内网隔离策略。
     */
    public static void assertEgressReachable() throws IOException {
        try (Socket socket = new Socket()) {
            socket.connect(resolveEgressAddress(true), EGRESS_CONNECT_TIMEOUT_MS);
        }
        assertSystemProxyApplied();
    }

    private static Proxy controlledProxy() {
        InetSocketAddress address = resolvedEgressAddress;
        try {
            address = resolveEgressAddress(false);
        } catch (IOException error) {
            // install() 已确保至少成功解析一次；短暂 DNS 故障时沿用旧地址，连接失败后会再次刷新。
            Log.w(TAG, "Docker DNS refresh failed, using last controlled egress", error);
        }
        if (address == null) {
            address = InetSocketAddress.createUnresolved(BridgeSettings.readEgressHost(), BridgeSettings.readEgressPort());
        }
        return new Proxy(Proxy.Type.HTTP, address);
    }

    private static InetSocketAddress resolveEgressAddress(boolean force) throws IOException {
        long now = System.currentTimeMillis();
        InetSocketAddress current = resolvedEgressAddress;
        if (!force && current != null && now - resolvedEgressAtMs < EGRESS_DNS_CACHE_MS) return current;

        synchronized (EGRESS_RESOLVE_LOCK) {
            now = System.currentTimeMillis();
            current = resolvedEgressAddress;
            if (!force && current != null && now - resolvedEgressAtMs < EGRESS_DNS_CACHE_MS) return current;

            InetSocketAddress resolved = new InetSocketAddress(
                    DockerDnsResolver.resolveIpv4(BridgeSettings.readEgressHost(), BridgeSettings.readDockerDnsServer()),
                    BridgeSettings.readEgressPort()
            );
            resolvedEgressAddress = resolved;
            resolvedEgressAtMs = now;
            applyLegacyProxyProperties(resolved);
            publishSystemProxy(resolved);
            return resolved;
        }
    }

    /**
     * 把数字出口地址写给 Android init 下的 root 控制进程。应用本身不申请 WRITE_SECURE_SETTINGS，
     * 避免把修改系统设置的高权限暴露给同进程内的第三方 JAR；控制进程只接受严格的 IPv4:port。
     */
    private static void publishSystemProxy(InetSocketAddress address) throws IOException {
        Context context = applicationContext;
        if (context == null || address == null || address.getAddress() == null) {
            throw new IOException("Android 受控出口尚未初始化");
        }
        File directory = new File(context.getFilesDir(), CONTROL_DIRECTORY_NAME);
        if ((!directory.exists() && !directory.mkdirs()) || !directory.isDirectory()) {
            throw new IOException("无法创建 Android 受控出口控制目录");
        }
        String value = address.getAddress().getHostAddress() + ":" + address.getPort();
        File temporary = new File(directory, CONTROLLED_PROXY_FILE_NAME + ".tmp");
        File destination = new File(directory, CONTROLLED_PROXY_FILE_NAME);
        String appliedProxy = Settings.Global.getString(context.getContentResolver(), Settings.Global.HTTP_PROXY);
        if (value.equals(readExistingProxy(destination)) && value.equals(appliedProxy)) {
            // 健康检查会强制刷新 Docker DNS；出口地址没有变化时不重复写文件，避免唤醒 root 监听进程。
            return;
        }
        try (FileOutputStream output = new FileOutputStream(temporary, false)) {
            output.write(value.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            output.flush();
            output.getFD().sync();
        }
        temporary.setReadable(true, true);
        temporary.setWritable(true, true);
        if (destination.exists() && !destination.delete()) {
            throw new IOException("无法更新 Android 系统代理控制文件");
        }
        if (!temporary.renameTo(destination)) {
            throw new IOException("无法发布 Android 系统代理控制文件");
        }
    }

    private static String readExistingProxy(File file) {
        if (!file.isFile() || file.length() <= 0 || file.length() > 64) return "";
        byte[] bytes = new byte[(int) file.length()];
        try (FileInputStream input = new FileInputStream(file)) {
            int offset = 0;
            while (offset < bytes.length) {
                int length = input.read(bytes, offset, bytes.length - offset);
                if (length < 0) return "";
                offset += length;
            }
            return new String(bytes, java.nio.charset.StandardCharsets.US_ASCII).trim();
        } catch (IOException ignored) {
            // 控制文件不可读时直接覆盖；最终是否生效仍由健康检查读取 Settings.Global 验证。
            return "";
        }
    }

    private static void assertSystemProxyApplied() throws IOException {
        Context context = applicationContext;
        InetSocketAddress address = resolvedEgressAddress;
        if (context == null || address == null || address.getAddress() == null) {
            throw new IOException("Android 系统代理尚未初始化");
        }
        String expected = address.getAddress().getHostAddress() + ":" + address.getPort();
        String actual = Settings.Global.getString(context.getContentResolver(), Settings.Global.HTTP_PROXY);
        if (!expected.equals(actual)) {
            throw new IOException("Android 系统代理尚未生效");
        }
    }

    private static void applyLegacyProxyProperties(InetSocketAddress address) {
        // 部分旧 JAR 只读取标准 Java 属性，不查询 ProxySelector；使用已解析的数字地址可绕开 Android 系统 DNS。
        String host = address.getAddress().getHostAddress();
        String port = String.valueOf(address.getPort());
        System.setProperty("http.proxyHost", host);
        System.setProperty("http.proxyPort", port);
        System.setProperty("https.proxyHost", host);
        System.setProperty("https.proxyPort", port);
        System.setProperty("http.nonProxyHosts", "localhost|127.*|[::1]");
    }

    private static boolean isLoopbackHost(String host) {
        if (host == null) return false;
        return "localhost".equalsIgnoreCase(host)
                || "localhost.".equalsIgnoreCase(host)
                || "127.0.0.1".equals(host)
                || "::1".equals(host)
                || "[::1]".equals(host)
                || "0:0:0:0:0:0:0:1".equals(host);
    }

    private static String safeUri(URI uri) {
        if (uri == null) return "unknown";
        String scheme = uri.getScheme() == null ? "unknown" : uri.getScheme();
        String host = uri.getHost() == null ? "unknown" : uri.getHost();
        return scheme + "://" + host;
    }
}
