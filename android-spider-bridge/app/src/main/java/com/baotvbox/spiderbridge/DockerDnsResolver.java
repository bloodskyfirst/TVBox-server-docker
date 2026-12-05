package com.baotvbox.spiderbridge;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 直接查询容器运行时的内置 DNS，用于把 Compose 服务名解析成当前容器地址。
 * ReDroid 的 Android 根文件系统不会读取 Docker 生成的 /etc/resolv.conf，因此 Compose 同时通过
 * redroid_net_dns 启动参数配置 Android 公网解析；这里保留最小 DNS 客户端，避免 Bridge 初始化依赖
 * Android 网络服务的启动时序。
 */
final class DockerDnsResolver {
    private static final int DNS_PORT = 53;
    private static final int DNS_TIMEOUT_MS = 1_500;
    private static final int MAX_PACKET_BYTES = 1_500;
    private static final int TYPE_A = 1;
    private static final int CLASS_IN = 1;
    private static final AtomicInteger NEXT_QUERY_ID = new AtomicInteger(1);

    private DockerDnsResolver() {
    }

    static InetAddress resolveIpv4(String hostname, String dnsServer) throws IOException {
        byte[] query = buildQuery(hostname, nextQueryId());
        int queryId = readUnsignedShort(query, 0);
        InetAddress dnsAddress = parseIpv4Literal(dnsServer);
        byte[] responseBytes = new byte[MAX_PACKET_BYTES];
        DatagramPacket response = new DatagramPacket(responseBytes, responseBytes.length);

        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setSoTimeout(DNS_TIMEOUT_MS);
            socket.connect(dnsAddress, DNS_PORT);
            socket.send(new DatagramPacket(query, query.length, dnsAddress, DNS_PORT));
            socket.receive(response);
        } catch (SocketTimeoutException error) {
            throw new IOException("Docker DNS 查询超时", error);
        }

        return parseIpv4Response(response.getData(), response.getLength(), queryId, hostname);
    }

    private static int nextQueryId() {
        return NEXT_QUERY_ID.getAndUpdate(current -> current >= 0xffff ? 1 : current + 1);
    }

    private static byte[] buildQuery(String hostname, int queryId) throws IOException {
        if (hostname == null || hostname.isEmpty() || hostname.length() > 253) {
            throw new IOException("Docker 服务名无效");
        }

        ByteArrayOutputStream output = new ByteArrayOutputStream(64);
        writeUnsignedShort(output, queryId);
        writeUnsignedShort(output, 0x0100); // RD=1，请 Docker DNS 递归处理服务别名。
        writeUnsignedShort(output, 1);
        writeUnsignedShort(output, 0);
        writeUnsignedShort(output, 0);
        writeUnsignedShort(output, 0);
        for (String label : hostname.split("\\.", -1)) {
            byte[] bytes = label.getBytes(StandardCharsets.US_ASCII);
            if (bytes.length < 1 || bytes.length > 63) throw new IOException("Docker 服务名标签无效");
            output.write(bytes.length);
            output.write(bytes, 0, bytes.length);
        }
        output.write(0);
        writeUnsignedShort(output, TYPE_A);
        writeUnsignedShort(output, CLASS_IN);
        return output.toByteArray();
    }

    private static InetAddress parseIpv4Response(byte[] packet, int length, int queryId, String hostname) throws IOException {
        requireRange(length, 0, 12);
        if (readUnsignedShort(packet, 0) != queryId) throw new IOException("Docker DNS 响应编号不匹配");
        int flags = readUnsignedShort(packet, 2);
        if ((flags & 0x8000) == 0) throw new IOException("Docker DNS 未返回响应报文");
        int responseCode = flags & 0x000f;
        if (responseCode != 0) throw new UnknownHostException("Docker DNS 无法解析服务名，rcode=" + responseCode);

        int questionCount = readUnsignedShort(packet, 4);
        int answerCount = readUnsignedShort(packet, 6);
        int offset = 12;
        for (int index = 0; index < questionCount; index++) {
            offset = skipName(packet, length, offset);
            requireRange(length, offset, 4);
            offset += 4;
        }
        for (int index = 0; index < answerCount; index++) {
            offset = skipName(packet, length, offset);
            requireRange(length, offset, 10);
            int type = readUnsignedShort(packet, offset);
            int recordClass = readUnsignedShort(packet, offset + 2);
            int dataLength = readUnsignedShort(packet, offset + 8);
            offset += 10;
            requireRange(length, offset, dataLength);
            if (type == TYPE_A && recordClass == CLASS_IN && dataLength == 4) {
                byte[] address = new byte[4];
                System.arraycopy(packet, offset, address, 0, address.length);
                return InetAddress.getByAddress(hostname, address);
            }
            offset += dataLength;
        }
        throw new UnknownHostException("Docker DNS 未返回 IPv4 地址：" + hostname);
    }

    private static int skipName(byte[] packet, int length, int offset) throws IOException {
        while (true) {
            requireRange(length, offset, 1);
            int labelLength = packet[offset] & 0xff;
            if (labelLength == 0) return offset + 1;
            if ((labelLength & 0xc0) == 0xc0) {
                requireRange(length, offset, 2);
                return offset + 2;
            }
            if ((labelLength & 0xc0) != 0 || labelLength > 63) throw new IOException("Docker DNS 名称编码无效");
            requireRange(length, offset + 1, labelLength);
            offset += labelLength + 1;
        }
    }

    private static InetAddress parseIpv4Literal(String input) throws IOException {
        String[] parts = input == null ? new String[0] : input.split("\\.", -1);
        if (parts.length != 4) throw new IOException("Docker DNS 地址必须是 IPv4 字面量");
        byte[] address = new byte[4];
        for (int index = 0; index < parts.length; index++) {
            try {
                int value = Integer.parseInt(parts[index]);
                if (value < 0 || value > 255) throw new NumberFormatException();
                address[index] = (byte) value;
            } catch (NumberFormatException error) {
                throw new IOException("Docker DNS 地址无效", error);
            }
        }
        return InetAddress.getByAddress(address);
    }

    private static void writeUnsignedShort(ByteArrayOutputStream output, int value) {
        output.write((value >>> 8) & 0xff);
        output.write(value & 0xff);
    }

    private static int readUnsignedShort(byte[] input, int offset) {
        return ((input[offset] & 0xff) << 8) | (input[offset + 1] & 0xff);
    }

    private static void requireRange(int length, int offset, int requestedLength) throws IOException {
        if (offset < 0 || requestedLength < 0 || offset > length - requestedLength) {
            throw new IOException("Docker DNS 响应不完整");
        }
    }
}
