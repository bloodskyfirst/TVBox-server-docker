package com.baotvbox.spiderbridge;

import android.util.Log;

import com.github.catvod.net.OkHttp;
import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import fi.iki.elonen.NanoHTTPD;
import okhttp3.Headers;
import okhttp3.Request;
import okhttp3.ResponseBody;

/** Android Spider 的容器内 HTTP 入口，只接受主服务携带内部令牌的调用。 */
final class BridgeHttpServer extends NanoHTTPD {
    private static final String TAG = "BaoTvBoxSpider";
    private static final String MIME_JSON_UTF8 = "application/json; charset=utf-8";
    private static final int MAX_REQUEST_BYTES = 1024 * 1024;
    private static final int MAX_RELAY_MANIFEST_BYTES = 4 * 1024 * 1024;
    private static final Pattern HLS_URI_ATTRIBUTE = Pattern.compile("URI=\"([^\"]+)\"");

    private final SpiderRuntime runtime;
    private final SpiderExecutionGuard executionGuard;
    private final SpiderCrashCircuitBreaker crashCircuitBreaker;
    private final String token;
    private final Gson gson = new Gson();

    BridgeHttpServer(
            SpiderRuntime runtime,
            SpiderExecutionGuard executionGuard,
            SpiderCrashCircuitBreaker crashCircuitBreaker,
            String token,
            int port) {
        super(port);
        this.runtime = runtime;
        this.executionGuard = executionGuard;
        this.crashCircuitBreaker = crashCircuitBreaker;
        this.token = token == null ? "" : token;
    }

    @Override
    public Response serve(IHTTPSession session) {
        String path = session.getUri();
        if (Method.GET.equals(session.getMethod()) && "/health".equals(path)) {
            JsonObject result = new JsonObject();
            try {
                BridgeNetworkPolicy.assertEgressReachable();
                result.addProperty("status", "ok");
                return json(Response.Status.OK, result);
            } catch (Throwable error) {
                // 主服务据此显示“启动中/不可用”，避免 APK 存活但 DNS 或受控出口失效时误报已就绪。
                String reason = safeMessage(error);
                Log.w(TAG, "Bridge health check failed: " + reason);
                result.addProperty("status", "unavailable");
                result.addProperty("reason", reason);
                return json(Response.Status.SERVICE_UNAVAILABLE, result);
            }
        }
        if ((Method.GET.equals(session.getMethod()) || Method.HEAD.equals(session.getMethod())) && path.startsWith("/relay/")) {
            return relayGet(session);
        }
        if (isCompatibilityProbe(session)) {
            // CatVodSpider 初始化时会遍历本机端口并请求 do=ck；该探针必须在任何具体源加载前即可响应。
            return NanoHTTPD.newFixedLengthResponse(Response.Status.OK, "text/plain; charset=utf-8", "ok");
        }
        if (Method.GET.equals(session.getMethod()) && ("/proxy".equals(path) || "/".equals(path))) {
            return proxyGet(session);
        }
        if (!authorized(session)) return error(Response.Status.UNAUTHORIZED, "Android Spider 鉴权失败");
        if (!Method.POST.equals(session.getMethod())) return error(Response.Status.METHOD_NOT_ALLOWED, "只支持 POST 请求");

        try {
            JsonObject request = readRequest(session);
            if ("/v1/spider/execute".equals(path)) return execute(request);
            if ("/v1/spider/failure".equals(path)) return failure(request);
            if ("/v1/spider/interaction".equals(path)) return interact(request);
            if ("/v1/spider/proxy".equals(path)) return proxy(request);
            return error(Response.Status.NOT_FOUND, "接口不存在");
        } catch (IllegalArgumentException error) {
            Log.w(TAG, "Bridge request rejected path=" + path + ", reason=" + safeMessage(error));
            return error(Response.Status.BAD_REQUEST, safeMessage(error));
        } catch (SpiderCrashCircuitBreaker.SourceQuarantinedException error) {
            Log.w(TAG, "Bridge source quarantined path=" + path + ", reason=" + safeMessage(error));
            return error(Response.Status.SERVICE_UNAVAILABLE, safeMessage(error));
        } catch (Throwable error) {
            Log.e(TAG, "Bridge request failed path=" + path, error);
            return error(Response.Status.INTERNAL_ERROR, safeMessage(error));
        }
    }

    private Response execute(JsonObject request) throws Exception {
        SpiderRuntime.SourceDescriptor source = SpiderRuntime.SourceDescriptor.from(object(request, "source"));
        String operation = string(request, "operation");
        JsonArray args = request.has("args") && request.get("args").isJsonArray()
                ? request.getAsJsonArray("args")
                : new JsonArray();

        Object value = executionGuard.call(() -> crashCircuitBreaker.call(source.sourceKey, source.api, source.jar, operation,
                () -> runtime.execute(source, operation, args)), source.api + "/" + operation);
        JsonObject payload = new JsonObject();
        payload.add("result", resultElement(value));
        Log.i(TAG, "Spider execute source=" + source.sourceKey + ", operation=" + operation);
        return json(Response.Status.OK, payload);
    }

    private Response interact(JsonObject request) throws Exception {
        SpiderRuntime.SourceDescriptor source = SpiderRuntime.SourceDescriptor.from(object(request, "source"));
        String sessionId = string(request, "sessionId");
        JsonObject command = object(request, "command");
        Object value = executionGuard.call(() -> crashCircuitBreaker.call(source.sourceKey, source.api, source.jar, "interaction",
                () -> runtime.interact(source, sessionId, command)), source.api + "/interaction");
        JsonObject payload = new JsonObject();
        payload.add("result", resultElement(value));
        Log.i(TAG, "Spider interaction source=" + source.sourceKey + ", command=" + string(command, "type"));
        return json(Response.Status.OK, payload);
    }

    private Response failure(JsonObject request) {
        SpiderRuntime.SourceDescriptor source = SpiderRuntime.SourceDescriptor.from(object(request, "source"));
        source.validate();
        JsonObject result = new JsonObject();
        result.addProperty("failure", crashCircuitBreaker.describeFailure(source.sourceKey, source.api, source.jar));
        JsonObject payload = new JsonObject();
        payload.add("result", result);
        return json(Response.Status.OK, payload);
    }

    private Response proxy(JsonObject request) throws Exception {
        SpiderRuntime.SourceDescriptor source = SpiderRuntime.SourceDescriptor.from(object(request, "source"));
        Map<String, String> params = stringMap(object(request, "params"));
        return proxyResponse(executionGuard.call(() -> crashCircuitBreaker.call(source.sourceKey, source.api, source.jar, "proxy",
                () -> runtime.proxy(source, params)), source.api + "/proxy"), source.sourceKey);
    }

    private Response proxyGet(IHTTPSession session) {
        try {
            HashMap<String, String> params = new HashMap<>(session.getParms());
            String sourceKey = params.get("siteKey");
            // Spider 代理有时会根据 Referer、Range 或 Cookie 生成分片响应，与 TVBoxOS 一样合并请求头。
            params.putAll(session.getHeaders());
            String guardedSourceKey = sourceKey == null ? "recent" : sourceKey;
            return proxyResponse(executionGuard.call(() -> crashCircuitBreaker.call(guardedSourceKey, "csp_unknown", guardedSourceKey, "proxy",
                    () -> runtime.proxy(sourceKey, params)), guardedSourceKey + "/proxy"), guardedSourceKey);
        } catch (Throwable error) {
            Log.e(TAG, "Spider GET proxy failed", error);
            return error(Response.Status.INTERNAL_ERROR, safeMessage(error));
        }
    }

    /**
     * 将 Android 内其它 loopback 端口流式转发到主容器。目标主机被固定为 127.0.0.1，
     * 外部请求不能借此访问任意地址；Range、Cookie、Referer 等播放请求头会继续透传。
     */
    private Response relayGet(IHTTPSession session) {
        okhttp3.Response upstream = null;
        try {
            RelayTarget target = RelayTarget.parse(session.getUri(), session.getQueryParameterString());
            if (!runtime.hasSourceKey(target.sourceKey)) {
                throw new IllegalStateException("Spider 中继源尚未加载");
            }

            Request.Builder request = new Request.Builder().url(target.url);
            if (Method.HEAD.equals(session.getMethod())) request.head();
            else request.get();
            for (Map.Entry<String, String> header : session.getHeaders().entrySet()) {
                String lower = header.getKey().toLowerCase(Locale.US);
                if ("host".equals(lower)
                        || "connection".equals(lower)
                        || "content-length".equals(lower)
                        || "transfer-encoding".equals(lower)
                        || "accept-encoding".equals(lower)) continue;
                request.header(header.getKey(), header.getValue());
            }

            upstream = OkHttp.client().newCall(request.build()).execute();
            int code = upstream.code();
            Response.Status status = Response.Status.lookup(code);
            if (status == null) status = Response.Status.INTERNAL_ERROR;
            ResponseBody body = upstream.body();
            Headers relayHeaders = upstream.headers();
            String mime = upstream.header("Content-Type", "application/octet-stream");
            Response response;
            if (body == null || Method.HEAD.equals(session.getMethod())) {
                upstream.close();
                upstream = null;
                response = NanoHTTPD.newFixedLengthResponse(status, mime, new ByteArrayInputStream(new byte[0]), 0);
            } else if (isHlsManifest(mime, target.url)) {
                byte[] source = readLimitedManifest(body.byteStream());
                byte[] rewritten = rewriteHlsManifest(new String(source, StandardCharsets.UTF_8), target).getBytes(StandardCharsets.UTF_8);
                upstream.close();
                upstream = null;
                response = NanoHTTPD.newFixedLengthResponse(status, mime, new ByteArrayInputStream(rewritten), rewritten.length);
            } else {
                InputStream stream = new ClosingResponseInputStream(body.byteStream(), upstream);
                long length = body.contentLength();
                upstream = null;
                response = length >= 0
                        ? NanoHTTPD.newFixedLengthResponse(status, mime, stream, length)
                        : NanoHTTPD.newChunkedResponse(status, mime, stream);
            }
            addRelayHeaders(response, relayHeaders);
            Log.i(TAG, "Spider relay source=" + target.sourceKey + ", port=" + target.port + ", status=" + code);
            return response;
        } catch (Throwable error) {
            if (upstream != null) upstream.close();
            Log.e(TAG, "Spider loopback relay failed", error);
            return error(Response.Status.INTERNAL_ERROR, safeMessage(error));
        }
    }

    private Response proxyResponse(Object[] result, String sourceKey) {
        if (result == null || result.length < 3) {
            throw new IllegalStateException("Spider 未返回有效代理响应");
        }
        if (result[0] instanceof Response) return (Response) result[0];

        if (!(result[0] instanceof Number)) throw new IllegalStateException("Spider 代理状态码无效");
        int code = ((Number) result[0]).intValue();
        Response.Status status = Response.Status.lookup(code);
        if (status == null) status = Response.Status.INTERNAL_ERROR;
        String mime = result[1] instanceof String && !((String) result[1]).isEmpty()
                ? (String) result[1]
                : "application/octet-stream";
        InputStream stream = bodyStream(result[2]);
        Response response = NanoHTTPD.newChunkedResponse(status, mime, stream);
        if (result.length >= 4 && result[3] instanceof Map) addProxyHeaders(response, (Map<?, ?>) result[3]);
        Log.i(TAG, "Spider proxy source=" + sourceKey + ", status=" + code);
        return response;
    }

    void shutdown() {
        stop();
    }

    private static boolean isCompatibilityProbe(IHTTPSession session) {
        if (!Method.GET.equals(session.getMethod())) return false;
        String path = session.getUri();
        if (!("/proxy".equals(path) || "/".equals(path))) return false;
        return "ck".equals(session.getParms().get("do"));
    }

    private JsonObject readRequest(IHTTPSession session) throws IOException, ResponseException {
        String rawLength = session.getHeaders().get("content-length");
        if (rawLength != null && !rawLength.isEmpty()) {
            try {
                long length = Long.parseLong(rawLength);
                if (length < 0 || length > MAX_REQUEST_BYTES) throw new IllegalArgumentException("请求体超过 1 MiB 限制");
            } catch (NumberFormatException error) {
                throw new IllegalArgumentException("Content-Length 无效");
            }
        }

        HashMap<String, String> files = new HashMap<>();
        session.parseBody(files);
        String body = files.get("postData");
        if (body == null) body = "";
        if (body.getBytes(StandardCharsets.UTF_8).length > MAX_REQUEST_BYTES) {
            throw new IllegalArgumentException("请求体超过 1 MiB 限制");
        }
        try {
            JsonElement parsed = JsonParser.parseString(body);
            if (!parsed.isJsonObject()) throw new IllegalArgumentException("请求体必须是 JSON 对象");
            return parsed.getAsJsonObject();
        } catch (IllegalArgumentException error) {
            throw error;
        } catch (Throwable error) {
            throw new IllegalArgumentException("请求体不是有效 JSON");
        }
    }

    private boolean authorized(IHTTPSession session) {
        String authorization = session.getHeaders().get("authorization");
        String expected = "Bearer " + token;
        byte[] actualBytes = (authorization == null ? "" : authorization).getBytes(StandardCharsets.UTF_8);
        byte[] expectedBytes = expected.getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(actualBytes, expectedBytes);
    }

    private Response json(Response.Status status, JsonObject payload) {
        return NanoHTTPD.newFixedLengthResponse(status, MIME_JSON_UTF8, gson.toJson(payload));
    }

    private Response error(Response.Status status, String message) {
        JsonObject payload = new JsonObject();
        payload.addProperty("error", message == null || message.isEmpty() ? "Android Spider 执行失败" : message);
        return json(status, payload);
    }

    private static JsonElement resultElement(Object value) {
        if (value == null) return JsonNull.INSTANCE;
        if (value instanceof String) {
            String text = ((String) value).trim();
            if (text.startsWith("{") || text.startsWith("[")) {
                try {
                    return JsonParser.parseString(text);
                } catch (Throwable ignored) {
                }
            }
            return new JsonPrimitive((String) value);
        }
        return new Gson().toJsonTree(value);
    }

    private static InputStream bodyStream(Object body) {
        if (body instanceof InputStream) return (InputStream) body;
        if (body instanceof byte[]) return new ByteArrayInputStream((byte[]) body);
        if (body == null) return new ByteArrayInputStream(new byte[0]);
        return new ByteArrayInputStream(String.valueOf(body).getBytes(StandardCharsets.UTF_8));
    }

    private static void addProxyHeaders(Response response, Map<?, ?> headers) {
        for (Map.Entry<?, ?> entry : headers.entrySet()) {
            String key = String.valueOf(entry.getKey());
            String value = String.valueOf(entry.getValue());
            String lower = key.toLowerCase(Locale.US);
            // NanoHTTPD 自己负责连接和分块长度，避免第三方响应头产生冲突。
            if ("connection".equals(lower) || "content-length".equals(lower) || "transfer-encoding".equals(lower)) continue;
            response.addHeader(key, value);
        }
    }

    private static void addRelayHeaders(Response response, Headers headers) {
        for (String key : headers.names()) {
            String lower = key.toLowerCase(Locale.US);
            // 响应体长度和连接方式由 NanoHTTPD 按实际中继流重新生成，其它媒体头（尤其 Content-Range）保留。
            if ("connection".equals(lower) || "content-length".equals(lower) || "content-type".equals(lower) || "transfer-encoding".equals(lower)) continue;
            for (String value : headers.values(key)) response.addHeader(key, value);
        }
    }

    private static boolean isHlsManifest(String mime, String url) {
        String normalizedMime = mime == null ? "" : mime.toLowerCase(Locale.US);
        if (normalizedMime.contains("mpegurl")) return true;
        try {
            String path = new URI(url).getPath();
            return path != null && path.toLowerCase(Locale.US).endsWith(".m3u8");
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static byte[] readLimitedManifest(InputStream input) throws IOException {
        try (InputStream stream = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16 * 1024];
            int length;
            while ((length = stream.read(buffer)) != -1) {
                if (output.size() + length > MAX_RELAY_MANIFEST_BYTES) {
                    throw new IllegalStateException("Android Spider HLS 清单超过 4 MiB 限制");
                }
                output.write(buffer, 0, length);
            }
            return output.toByteArray();
        }
    }

    /** 重写清单正文和 URI="..." 属性，保证根路径、绝对 loopback 和相对分片都继续经过同一中继端口。 */
    private static String rewriteHlsManifest(String manifest, RelayTarget target) {
        String[] lines = manifest.split("\\r?\\n", -1);
        StringBuilder output = new StringBuilder(manifest.length() + 128);
        for (int index = 0; index < lines.length; index++) {
            String line = lines[index];
            String trimmed = line.trim();
            if (!trimmed.isEmpty() && !trimmed.startsWith("#")) {
                int offset = line.indexOf(trimmed);
                line = line.substring(0, offset) + rewriteHlsUri(trimmed, target) + line.substring(offset + trimmed.length());
            } else if (trimmed.startsWith("#") && line.contains("URI=\"")) {
                Matcher matcher = HLS_URI_ATTRIBUTE.matcher(line);
                StringBuffer rewritten = new StringBuffer();
                while (matcher.find()) {
                    String value = "URI=\"" + rewriteHlsUri(matcher.group(1), target) + "\"";
                    matcher.appendReplacement(rewritten, Matcher.quoteReplacement(value));
                }
                matcher.appendTail(rewritten);
                line = rewritten.toString();
            }
            if (index > 0) output.append('\n');
            output.append(line);
        }
        return output.toString();
    }

    private static String rewriteHlsUri(String value, RelayTarget target) {
        try {
            URI resolved = new URI(target.url).resolve(value);
            String scheme = resolved.getScheme();
            String host = resolved.getHost();
            if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) || !isLoopbackHost(host)) return value;

            int port = resolved.getPort();
            if (port < 0) port = "https".equalsIgnoreCase(scheme) ? 443 : 80;
            String path = resolved.getRawPath();
            if (path == null || path.isEmpty()) path = "/";
            String query = resolved.getRawQuery();
            String fragment = resolved.getRawFragment();
            StringBuilder rewritten;
            if (port == BridgeSettings.PORT) {
                rewritten = new StringBuilder(path);
                rewritten.append(query == null || query.isEmpty() ? "?" : "?" + query + "&").append("siteKey=").append(target.sourceKey);
            } else {
                rewritten = new StringBuilder("/relay/")
                        .append(target.sourceKey)
                        .append('/')
                        .append(scheme.toLowerCase(Locale.US))
                        .append('/')
                        .append(port)
                        .append(path);
                if (query != null && !query.isEmpty()) rewritten.append('?').append(query);
            }
            if (fragment != null && !fragment.isEmpty()) rewritten.append('#').append(fragment);
            return rewritten.toString();
        } catch (Throwable ignored) {
            return value;
        }
    }

    private static boolean isLoopbackHost(String host) {
        return "127.0.0.1".equalsIgnoreCase(host) || "localhost".equalsIgnoreCase(host) || "::1".equals(host) || "[::1]".equals(host);
    }

    private static JsonObject object(JsonObject parent, String key) {
        JsonElement value = parent.get(key);
        if (value == null || !value.isJsonObject()) throw new IllegalArgumentException("缺少 JSON 对象：" + key);
        return value.getAsJsonObject();
    }

    private static String string(JsonObject parent, String key) {
        JsonElement value = parent.get(key);
        return value == null || value.isJsonNull() ? "" : value.getAsString();
    }

    private static Map<String, String> stringMap(JsonObject object) {
        HashMap<String, String> result = new HashMap<>();
        for (Map.Entry<String, JsonElement> entry : object.entrySet()) {
            JsonElement value = entry.getValue();
            if (value != null && !value.isJsonNull()) {
                result.put(entry.getKey(), value.isJsonPrimitive() ? value.getAsString() : value.toString());
            }
        }
        return result;
    }

    private static String safeMessage(Throwable error) {
        Throwable current = error;
        while (current instanceof InvocationTargetException && ((InvocationTargetException) current).getTargetException() != null) {
            current = ((InvocationTargetException) current).getTargetException();
        }
        String message = current.getMessage();
        if (message == null || message.trim().isEmpty()) message = current.getClass().getSimpleName();
        if (message.length() > 300) message = message.substring(0, 300);
        return message;
    }

    private static final class ClosingResponseInputStream extends FilterInputStream {
        private final okhttp3.Response response;

        ClosingResponseInputStream(InputStream input, okhttp3.Response response) {
            super(input);
            this.response = response;
        }

        @Override
        public void close() throws IOException {
            try {
                super.close();
            } finally {
                response.close();
            }
        }
    }

    private static final class RelayTarget {
        final int port;
        final String sourceKey;
        final String url;

        RelayTarget(int port, String sourceKey, String url) {
            this.port = port;
            this.sourceKey = sourceKey;
            this.url = url;
        }

        static RelayTarget parse(String path, String rawQuery) throws Exception {
            String[] parts = path == null ? new String[0] : path.split("/", 6);
            if (parts.length < 5 || !"relay".equals(parts[1])) throw new IllegalArgumentException("Spider 中继地址无效");
            String sourceKey = parts[2];
            String scheme = parts[3];
            if (!sourceKey.matches("^[A-Za-z0-9._:-]{1,128}$")) throw new IllegalArgumentException("Spider 中继源无效");
            if (!("http".equals(scheme) || "https".equals(scheme))) throw new IllegalArgumentException("Spider 中继协议无效");

            int port;
            try {
                port = Integer.parseInt(parts[4]);
            } catch (NumberFormatException error) {
                throw new IllegalArgumentException("Spider 中继端口无效");
            }
            if (port < 1 || port > 65535 || port == BridgeSettings.PORT) throw new IllegalArgumentException("Spider 中继端口无效");

            String decodedPath = parts.length >= 6 && !parts[5].isEmpty() ? "/" + parts[5] : "/";
            String encodedPath = new URI(null, null, decodedPath, null).toASCIIString();
            StringBuilder url = new StringBuilder(scheme)
                    .append("://127.0.0.1:")
                    .append(port)
                    .append(encodedPath);
            if (rawQuery != null && !rawQuery.isEmpty()) url.append('?').append(rawQuery);
            return new RelayTarget(port, sourceKey, url.toString());
        }
    }
}
