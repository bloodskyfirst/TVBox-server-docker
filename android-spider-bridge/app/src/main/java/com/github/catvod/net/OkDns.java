package com.github.catvod.net;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import okhttp3.Dns;

/** 与 TVBoxOS 保持方法签名兼容的 DNS 实现，并允许 Spider 配置临时域名映射。 */
public class OkDns implements Dns {
    private final ConcurrentHashMap<String, String> hosts = new ConcurrentHashMap<>();

    public void addAll(List<String> values) {
        if (values == null) return;
        for (String value : values) {
            if (value == null) continue;
            String[] parts = value.split("=", 2);
            if (parts.length == 2) hosts.put(parts[0].trim(), parts[1].trim());
        }
    }

    public void clear() {
        hosts.clear();
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        return Dns.SYSTEM.lookup(resolve(hostname));
    }

    private String resolve(String hostname) {
        String exact = hosts.get(hostname);
        if (exact != null) return exact;
        for (Map.Entry<String, String> entry : hosts.entrySet()) {
            if (hostname.contains(entry.getKey())) return entry.getValue();
        }
        return hostname;
    }
}
