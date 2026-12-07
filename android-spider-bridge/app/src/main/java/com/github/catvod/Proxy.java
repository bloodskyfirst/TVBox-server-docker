package com.github.catvod;

import com.baotvbox.spiderbridge.BridgeSettings;

public final class Proxy {
    private static int port = BridgeSettings.COMPATIBILITY_PROXY_PORT;

    private Proxy() {
    }

    public static void set(int value) {
        port = value;
    }

    public static int getPort() {
        return port;
    }

    public static String getUrl(boolean local) {
        // 与 TVBox 原接口保持一致：Android JAR 内部访问走 loopback；返回给主应用的地址走固定受控网关。
        return local
                ? "http://127.0.0.1:" + BridgeSettings.COMPATIBILITY_PROXY_PORT + "/proxy"
                : BridgeSettings.PROXY_BASE_URL + "/proxy";
    }
}
