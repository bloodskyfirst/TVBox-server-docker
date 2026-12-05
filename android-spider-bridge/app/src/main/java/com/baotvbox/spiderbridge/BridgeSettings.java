package com.baotvbox.spiderbridge;

import java.lang.reflect.Method;

public final class BridgeSettings {
    public static final int PORT = 9979;
    // FongMi/TVBox 的 CatVod Proxy 默认通过 9978 探测宿主播放器提供的本地代理。
    public static final int COMPATIBILITY_PROXY_PORT = 9978;
    public static final String PROXY_BASE_URL = "http://" + readEgressHost() + ":" + readBridgeGatewayPort();
    private static final String DEFAULT_TOKEN = "baotvbox-android-local";
    private static final String DEFAULT_EGRESS_HOST = "baotvbox-drpy-egress";
    private static final String DEFAULT_DOCKER_DNS_SERVER = "127.0.0.11";
    private static final int DEFAULT_EGRESS_PORT = 5760;
    private static final int DEFAULT_BRIDGE_GATEWAY_PORT = 5761;

    private BridgeSettings() {
    }

    private static String readBootProperty(String name, String fallback) {
        // ReDroid 会把 androidboot.* 参数导出为 ro.boot.*；反射读取可避免依赖 Android 隐藏 API 编译桩。
        try {
            Class<?> systemProperties = Class.forName("android.os.SystemProperties");
            Method get = systemProperties.getMethod("get", String.class, String.class);
            Object value = get.invoke(null, name, fallback);
            if (value instanceof String && !((String) value).trim().isEmpty()) {
                return ((String) value).trim();
            }
        } catch (Throwable ignored) {
        }
        return fallback;
    }

    private static int readPort(String name, int fallback) {
        try {
            int value = Integer.parseInt(readBootProperty(name, String.valueOf(fallback)));
            return value >= 1 && value <= 65535 ? value : fallback;
        } catch (Throwable ignored) {
            return fallback;
        }
    }

    static String readToken() {
        // 读取失败时使用仅容器网络可见的默认令牌；主服务仍会在每个执行请求中携带该令牌。
        return readBootProperty("ro.boot.baotvbox_spider_token", DEFAULT_TOKEN);
    }

    static String readEgressHost() {
        String host = readBootProperty("ro.boot.baotvbox_egress_host", DEFAULT_EGRESS_HOST);
        return host.matches("[A-Za-z0-9._-]{1,253}") ? host : DEFAULT_EGRESS_HOST;
    }

    static int readEgressPort() {
        return readPort("ro.boot.baotvbox_egress_port", DEFAULT_EGRESS_PORT);
    }

    static String readDockerDnsServer() {
        String value = readBootProperty("ro.boot.baotvbox_docker_dns", DEFAULT_DOCKER_DNS_SERVER);
        return value.matches("[0-9.]{7,15}") ? value : DEFAULT_DOCKER_DNS_SERVER;
    }

    static int readBridgeGatewayPort() {
        return readPort("ro.boot.baotvbox_bridge_gateway_port", DEFAULT_BRIDGE_GATEWAY_PORT);
    }
}
