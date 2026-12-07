package com.baotvbox.spiderbridge;

import android.content.Context;
import android.util.Log;

import com.github.catvod.Proxy;
import com.github.catvod.crawler.Spider;
import com.github.catvod.crawler.SpiderApi;
import com.github.catvod.net.OkHttp;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.FutureTask;

import dalvik.system.DexClassLoader;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * 下载并加载 CatVod Android Spider。所有第三方代码都只在 Android 侧车容器内运行，
 * 主应用只通过受鉴权的 HTTP 接口调用标准 Spider 方法。
 */
final class SpiderRuntime {
    private static final String TAG = "BaoTvBoxSpider";
    private static final long MAX_JAR_BYTES = 128L * 1024L * 1024L;

    private final Context context;
    private final File jarDirectory;
    private final File dexDirectory;
    private final SpiderInteractionManager interactionManager;
    private final ConcurrentHashMap<String, LoadedJar> jars = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Object> jarLocks = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, LoadedSpider> spiders = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, LoadedSpider> spidersBySourceKey = new ConcurrentHashMap<>();
    private volatile LoadedSpider recentSpider;

    SpiderRuntime(Context context) {
        this.context = context.getApplicationContext();
        this.jarDirectory = requireDirectory(new File(this.context.getFilesDir(), "spider-jars"));
        this.dexDirectory = requireDirectory(new File(this.context.getCodeCacheDir(), "spider-dex"));
        this.interactionManager = new SpiderInteractionManager(this.context, this::restoreApplicationContext);
        Proxy.set(BridgeSettings.COMPATIBILITY_PROXY_PORT);
    }

    Object execute(SourceDescriptor source, String operation, JsonArray args) throws Exception {
        LoadedSpider loaded = getSpider(source);
        recentSpider = loaded;
        Spider spider = loaded.spider;
        if ("action".equals(operation)) {
            // TVBox 原生 action 在 Activity 主线程执行；AlertDialog、WebView 和 Handler 都依赖主线程 Looper。
            SpiderInteractionManager.PreparedAction prepared = interactionManager.prepare(source.sourceKey);
            try {
                // 第三方登录 action 通常会在主线程弹出模态 Dialog，并一直阻塞到用户扫码或关闭。
                // 因此只负责投递任务，交互管理器同时等待 action 返回和登录界面出现，不能先同步等待 action。
                FutureTask<Object> actionTask = startActionOnMainThread(loaded, prepared.activity, stringArg(args, 0));
                return interactionManager.awaitInteraction(prepared, actionTask);
            } catch (Exception error) {
                interactionManager.finish(prepared);
                throw error;
            } catch (Error error) {
                interactionManager.finish(prepared);
                throw error;
            }
        }
        if ("play".equals(operation)) {
            SpiderInteractionManager.PreparedPlayback prepared = interactionManager.preparePlayback(source.sourceKey);
            try {
                synchronized (spider) {
                    return executePlayerWithActivity(loaded, prepared.activity, args);
                }
            } finally {
                interactionManager.finish(prepared);
            }
        }
        synchronized (spider) {
            switch (operation) {
                case "home":
                    return spider.homeContent(booleanArg(args, 0, true));
                case "homeVideo":
                    return spider.homeVideoContent();
                case "category":
                    return spider.categoryContent(
                            stringArg(args, 0),
                            stringArg(args, 1),
                            booleanArg(args, 2, false),
                            stringMapArg(args, 3));
                case "detail":
                    return spider.detailContent(stringListArg(args, 0));
                case "search":
                    if (args != null && args.size() >= 3) {
                        return spider.searchContent(stringArg(args, 0), booleanArg(args, 1, false), stringArg(args, 2));
                    }
                    return spider.searchContent(stringArg(args, 0), booleanArg(args, 1, false));
                case "live":
                    return spider.liveContent(stringArg(args, 0));
                default:
                    throw new IllegalArgumentException("不支持的 Spider 操作：" + operation);
            }
        }
    }

    Object[] proxy(SourceDescriptor source, Map<String, String> params) throws Exception {
        LoadedSpider loaded = getSpider(source);
        recentSpider = loaded;
        HashMap<String, String> normalized = new HashMap<>();
        if (params != null) normalized.putAll(params);
        normalized.put("siteKey", source.sourceKey);

        return proxyLoaded(loaded, normalized);
    }

    Object[] proxy(String sourceKey, Map<String, String> params) throws Exception {
        LoadedSpider loaded = sourceKey == null || sourceKey.isEmpty() ? recentSpider : spidersBySourceKey.get(sourceKey);
        if (loaded == null) throw new IllegalStateException("Spider 代理源尚未加载");
        recentSpider = loaded;
        HashMap<String, String> normalized = new HashMap<>();
        if (params != null) normalized.putAll(params);
        if (sourceKey != null && !sourceKey.isEmpty()) normalized.put("siteKey", sourceKey);
        return proxyLoaded(loaded, normalized);
    }

    boolean hasSourceKey(String sourceKey) {
        return sourceKey != null && spidersBySourceKey.containsKey(sourceKey);
    }

    Object interact(SourceDescriptor source, String sessionId, JsonObject command) throws Exception {
        source.validate();
        if (sessionId == null || !sessionId.matches("^[A-Za-z0-9_-]{8,128}$")) {
            throw new IllegalArgumentException("Android 登录会话标识无效");
        }
        return interactionManager.interact(source.sourceKey, sessionId, command);
    }

    private Object[] proxyLoaded(LoadedSpider loaded, HashMap<String, String> normalized) throws Exception {
        synchronized (loaded.spider) {
            Object[] result = loaded.spider.proxy(normalized);
            if (result != null) return result;
        }
        if (loaded.jar.proxyMethod != null) {
            Object value = loaded.jar.proxyMethod.invoke(null, normalized);
            if (value instanceof Object[]) return (Object[]) value;
        }
        return null;
    }

    private LoadedSpider getSpider(SourceDescriptor source) throws Exception {
        source.validate();
        String cacheKey = sha256(source.jar + "\u0000" + source.api + "\u0000" + source.ext + "\u0000" + source.sourceKey);
        LoadedSpider cached = spiders.get(cacheKey);
        if (cached != null) return cached;

        synchronized (lockFor("spider-" + cacheKey)) {
            cached = spiders.get(cacheKey);
            if (cached != null) return cached;

            LoadedJar jar = loadJar(source.jar);
            String className = "com.github.catvod.spider." + source.api.substring("csp_".length());
            Class<?> spiderClass;
            try {
                spiderClass = jar.loader.loadClass(className);
            } catch (ClassNotFoundException error) {
                // 仓库配置和 JAR 版本可能不同步。这里保留具体 API 名称，避免用户把配置缺失误判成网络或架构问题。
                throw new IllegalStateException(
                        "当前仓库引用的 Spider 类未包含在 JAR 中（" + source.api + "），请更新仓库地址或 Spider JAR。",
                        error);
            }
            Object value = spiderClass.newInstance();
            if (!(value instanceof Spider)) {
                throw new IllegalStateException("Spider 类未继承 CatVod Spider：" + className);
            }

            Spider spider = (Spider) value;
            spider.siteKey = source.sourceKey;
            spider.initApi(new SpiderApi());
            spider.init(context, source.ext);
            LoadedSpider created = new LoadedSpider(jar, spider, source.ext);
            spiders.put(cacheKey, created);
            spidersBySourceKey.put(source.sourceKey, created);
            recentSpider = created;
            Log.i(TAG, "Spider loaded source=" + source.sourceKey + ", api=" + source.api);
            return created;
        }
    }

    private LoadedJar loadJar(String jarSpec) throws Exception {
        JarLocation location = JarLocation.parse(jarSpec);
        String jarKey = sha256(jarSpec);
        LoadedJar cached = jars.get(jarKey);
        if (cached != null) return cached;

        synchronized (lockFor("jar-" + jarKey)) {
            cached = jars.get(jarKey);
            if (cached != null) return cached;

            File jarFile = new File(jarDirectory, jarKey + ".jar");
            String expectedMd5 = resolveExpectedMd5(location);
            if (!isUsableCachedJar(jarFile, expectedMd5)) {
                downloadJar(location, expectedMd5, jarFile);
            }
            if (!expectedMd5.isEmpty() && !expectedMd5.equalsIgnoreCase(digest(jarFile, "MD5"))) {
                throw new IllegalStateException("JAR MD5 校验失败");
            }

            File optimizedDirectory = requireDirectory(new File(dexDirectory, jarKey));
            DexClassLoader loader = new DexClassLoader(
                    jarFile.getAbsolutePath(),
                    optimizedDirectory.getAbsolutePath(),
                    optimizedDirectory.getAbsolutePath(),
                    context.getClassLoader());
            invokeInit(loader);
            injectProxyPort(loader);
            Method proxyMethod = findProxyMethod(loader);
            LoadedJar created = new LoadedJar(loader, proxyMethod);
            jars.put(jarKey, created);
            Log.i(TAG, "Spider JAR loaded key=" + jarKey + ", bytes=" + jarFile.length());
            return created;
        }
    }

    private String resolveExpectedMd5(JarLocation location) throws Exception {
        if (!location.md5.isEmpty()) return location.md5;
        if (location.md5Url.isEmpty()) return "";

        Request request = new Request.Builder().url(location.md5Url).get().build();
        try (Response response = OkHttp.client().newCall(request).execute()) {
            if (!response.isSuccessful()) {
                throw new IllegalStateException("下载 Spider JAR MD5 失败，HTTP " + response.code());
            }
            ResponseBody body = response.body();
            if (body == null) throw new IllegalStateException("Spider JAR MD5 响应为空");
            if (body.contentLength() > 4096) throw new IllegalStateException("Spider JAR MD5 响应过大");
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            try (InputStream input = body.byteStream()) {
                byte[] buffer = new byte[1024];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    if (output.size() + length > 4096) throw new IllegalStateException("Spider JAR MD5 响应过大");
                    output.write(buffer, 0, length);
                }
            }
            String value = output.toString("UTF-8").trim();
            if (!value.matches("(?i)^[a-f0-9]{32}$")) throw new IllegalStateException("Spider JAR MD5 响应格式无效");
            return value.toLowerCase(Locale.US);
        }
    }

    private void downloadJar(JarLocation location, String expectedMd5, File destination) throws Exception {
        File temporary = new File(jarDirectory, destination.getName() + ".part");
        if (temporary.exists() && !temporary.delete()) {
            throw new IllegalStateException("无法清理未完成的 JAR 下载");
        }

        Request request = new Request.Builder().url(location.url).get().build();
        try (Response response = OkHttp.client().newCall(request).execute()) {
            if (!response.isSuccessful()) {
                throw new IllegalStateException("下载 Spider JAR 失败，HTTP " + response.code());
            }
            ResponseBody body = response.body();
            if (body == null) throw new IllegalStateException("Spider JAR 响应为空");
            if (body.contentLength() > MAX_JAR_BYTES) throw new IllegalStateException("Spider JAR 超过 128 MiB 限制");

            long total = 0;
            try (InputStream input = body.byteStream(); FileOutputStream output = new FileOutputStream(temporary)) {
                byte[] buffer = new byte[32 * 1024];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    total += length;
                    if (total > MAX_JAR_BYTES) throw new IllegalStateException("Spider JAR 超过 128 MiB 限制");
                    output.write(buffer, 0, length);
                }
                output.flush();
                output.getFD().sync();
            } catch (Exception error) {
                temporary.delete();
                throw error;
            }
        }

        if (!expectedMd5.isEmpty() && !expectedMd5.equalsIgnoreCase(digest(temporary, "MD5"))) {
            temporary.delete();
            throw new IllegalStateException("JAR MD5 校验失败");
        }
        if (destination.exists() && !destination.delete()) {
            temporary.delete();
            throw new IllegalStateException("无法替换旧的 Spider JAR");
        }
        if (!temporary.renameTo(destination)) {
            temporary.delete();
            throw new IllegalStateException("无法保存 Spider JAR");
        }
        destination.setReadOnly();
    }

    private void invokeInit(DexClassLoader loader) throws Exception {
        Class<?> initClass;
        try {
            initClass = loader.loadClass("com.github.catvod.spider.Init");
        } catch (ClassNotFoundException ignored) {
            return;
        }

        // 部分加固 JAR 的普通 init 会在包名不匹配时主动结束进程。该结构与 TVBoxOS 的兼容入口一致，
        // 有 get()/c 字段时直接注入 Context，再调用其可选初始化方法；普通 JAR 仍调用标准 init(Context)。
        if (tryProtectedInit(initClass, context, true)) return;
        Method method = initClass.getMethod("init", Context.class);
        method.invoke(null, context);
    }

    private boolean tryProtectedInit(Class<?> initClass, Context targetContext, boolean startup) {
        try {
            Method get = initClass.getMethod("get");
            Field contextField = initClass.getDeclaredField("c");
            Object init = get.invoke(null);
            contextField.setAccessible(true);
            contextField.set(init, targetContext);
            if (startup) {
                invokeOptional(initClass, "replaceCloudDiskNames");
                invokeOptional(initClass, "startGoProxy", Context.class, targetContext);
                Log.i(TAG, "Protected Spider JAR initialized through compatibility entrypoint");
            }
            return true;
        } catch (NoSuchMethodException | NoSuchFieldException ignored) {
            return false;
        } catch (Throwable error) {
            Log.w(TAG, "Protected Spider initialization failed", error);
            return false;
        }
    }

    private void bindGlobalInitContext(LoadedSpider loaded, Context applicationContext) {
        try {
            Class<?> initClass = loaded.jar.loader.loadClass("com.github.catvod.spider.Init");
            // 普通 Init.init(Context) 已在 JAR 首次加载时用 Application 调用。重复初始化可能重置登录态，
            // 因此这里只修正加固 JAR 暴露的 Context 字段，不再次执行第三方全局初始化代码。
            tryProtectedInit(initClass, applicationContext, false);
        } catch (ClassNotFoundException ignored) {
            // 普通 JAR 没有全局 Init，只使用 Spider.mContext。
        }
    }

    private void bindSpiderContext(LoadedSpider loaded, Context targetContext) throws Exception {
        // Spider 实例可以临时使用真实 Activity 兼容弹窗和播放器窗口；第三方全局 Init 往往会把传入值
        // 强转为 Application，因此始终保持 Application Context，不能跟随 Activity 一起切换。
        loaded.spider.init(targetContext, loaded.ext);
        bindGlobalInitContext(loaded, context);
    }

    private void restoreApplicationContext(String sourceKey) {
        LoadedSpider loaded = spidersBySourceKey.get(sourceKey);
        if (loaded == null) return;
        synchronized (loaded.spider) {
            try {
                // 登录 Activity 关闭后必须解除第三方静态字段对它的引用，避免后续播放拿到已销毁窗口 Context。
                bindSpiderContext(loaded, context);
            } catch (Throwable error) {
                Log.w(TAG, "Failed to restore Spider application context source=" + sourceKey, error);
            }
        }
    }

    private FutureTask<Object> startActionOnMainThread(LoadedSpider loaded, SpiderInteractionActivity activity, String action) {
        FutureTask<Object> task = new FutureTask<>(() -> {
            bindSpiderContext(loaded, activity);
            return loaded.spider.action(action);
        });
        activity.runOnUiThread(task);
        return task;
    }

    private Object executePlayerWithActivity(LoadedSpider loaded, SpiderInteractionActivity activity, JsonArray args) throws Exception {
        // TVBox 的 playerContent 本身在工作线程执行，Activity 只用于兼容 getWindow() 等上下文访问。
        // 不把网络解析放到 Android 主线程，避免慢源触发 ANR 或卡住登录界面。
        bindSpiderContext(loaded, activity);
        return loaded.spider.playerContent(stringArg(args, 0), stringArg(args, 1), stringListArg(args, 2));
    }

    static boolean hasActionResult(Object value) {
        if (value == null) return false;
        if (value instanceof String) return !((String) value).trim().isEmpty();
        if (value instanceof JsonElement) {
            JsonElement element = (JsonElement) value;
            if (element.isJsonNull()) return false;
            if (element.isJsonPrimitive() && element.getAsJsonPrimitive().isString()) {
                return !element.getAsString().trim().isEmpty();
            }
            if (element.isJsonObject()) return element.getAsJsonObject().size() > 0;
            if (element.isJsonArray()) return element.getAsJsonArray().size() > 0;
        }
        if (value instanceof Map) return !((Map<?, ?>) value).isEmpty();
        if (value instanceof List) return !((List<?>) value).isEmpty();
        return true;
    }

    private static void invokeOptional(Class<?> owner, String name, Class<?> argumentType, Object argument) {
        try {
            owner.getMethod(name, argumentType).invoke(null, argument);
        } catch (Throwable ignored) {
        }
    }

    private static void invokeOptional(Class<?> owner, String name) {
        try {
            owner.getMethod(name).invoke(null);
        } catch (Throwable ignored) {
        }
    }

    private static void injectProxyPort(DexClassLoader loader) {
        Proxy.set(BridgeSettings.COMPATIBILITY_PROXY_PORT);
        try {
            Class<?> proxy = loader.loadClass("com.github.catvod.Proxy");
            proxy.getMethod("set", int.class).invoke(null, BridgeSettings.COMPATIBILITY_PROXY_PORT);
        } catch (Throwable ignored) {
        }
    }

    private static Method findProxyMethod(DexClassLoader loader) {
        try {
            return loader.loadClass("com.github.catvod.spider.Proxy").getMethod("proxy", Map.class);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private boolean isUsableCachedJar(File file, String expectedMd5) {
        if (!file.isFile() || file.length() <= 0 || file.length() > MAX_JAR_BYTES) return false;
        if (expectedMd5.isEmpty()) return true;
        try {
            return expectedMd5.equalsIgnoreCase(digest(file, "MD5"));
        } catch (Throwable error) {
            return false;
        }
    }

    private Object lockFor(String key) {
        Object created = new Object();
        Object existing = jarLocks.putIfAbsent(key, created);
        return existing == null ? created : existing;
    }

    private static File requireDirectory(File directory) {
        if ((!directory.exists() && !directory.mkdirs()) || !directory.isDirectory()) {
            throw new IllegalStateException("无法创建 Spider 缓存目录：" + directory.getAbsolutePath());
        }
        return directory;
    }

    private static String digest(File file, String algorithm) throws Exception {
        MessageDigest digest = MessageDigest.getInstance(algorithm);
        try (InputStream input = new java.io.FileInputStream(file)) {
            byte[] buffer = new byte[32 * 1024];
            int length;
            while ((length = input.read(buffer)) != -1) digest.update(buffer, 0, length);
        }
        return hex(digest.digest());
    }

    private static String sha256(String value) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return hex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(String.format(Locale.US, "%02x", value & 0xff));
        return result.toString();
    }

    private static String stringArg(JsonArray args, int index) {
        if (args == null || index < 0 || index >= args.size()) return "";
        JsonElement value = args.get(index);
        if (value == null || value.isJsonNull()) return "";
        return value.isJsonPrimitive() ? value.getAsString() : value.toString();
    }

    private static boolean booleanArg(JsonArray args, int index, boolean fallback) {
        if (args == null || index < 0 || index >= args.size()) return fallback;
        try {
            return args.get(index).getAsBoolean();
        } catch (Throwable ignored) {
            return fallback;
        }
    }

    private static HashMap<String, String> stringMapArg(JsonArray args, int index) {
        HashMap<String, String> result = new HashMap<>();
        if (args == null || index < 0 || index >= args.size() || !args.get(index).isJsonObject()) return result;
        for (Map.Entry<String, JsonElement> entry : args.get(index).getAsJsonObject().entrySet()) {
            JsonElement value = entry.getValue();
            if (value != null && !value.isJsonNull()) {
                result.put(entry.getKey(), value.isJsonPrimitive() ? value.getAsString() : value.toString());
            }
        }
        return result;
    }

    private static List<String> stringListArg(JsonArray args, int index) {
        ArrayList<String> result = new ArrayList<>();
        if (args == null || index < 0 || index >= args.size()) return result;
        JsonElement value = args.get(index);
        if (value.isJsonArray()) {
            for (JsonElement item : value.getAsJsonArray()) {
                if (item != null && !item.isJsonNull()) result.add(item.getAsString());
            }
        } else if (!value.isJsonNull()) {
            result.add(value.getAsString());
        }
        return result;
    }

    static final class SourceDescriptor {
        final String api;
        final String ext;
        final String jar;
        final String sourceKey;

        SourceDescriptor(String api, String ext, String jar, String sourceKey) {
            this.api = api == null ? "" : api.trim();
            this.ext = ext == null ? "" : ext;
            this.jar = jar == null ? "" : jar.trim();
            this.sourceKey = sourceKey == null ? "" : sourceKey.trim();
        }

        static SourceDescriptor from(JsonObject object) {
            if (object == null) throw new IllegalArgumentException("缺少 Spider source");
            return new SourceDescriptor(
                    string(object, "api"),
                    string(object, "ext"),
                    string(object, "jar"),
                    string(object, "sourceKey"));
        }

        void validate() {
            if (!api.matches("^csp_[A-Za-z0-9_$]+$")) throw new IllegalArgumentException("无效的 csp_* API");
            if (sourceKey.isEmpty() || sourceKey.length() > 128 || !sourceKey.matches("^[A-Za-z0-9._:-]+$")) {
                throw new IllegalArgumentException("无效的 Spider sourceKey");
            }
            JarLocation.parse(jar);
        }
    }

    private static final class JarLocation {
        final String url;
        final String md5;
        final String md5Url;

        JarLocation(String url, String md5, String md5Url) {
            this.url = url;
            this.md5 = md5;
            this.md5Url = md5Url;
        }

        static JarLocation parse(String value) {
            String source = value == null ? "" : value.trim();
            String md5 = "";
            String md5Url = "";
            int marker = source.lastIndexOf(";md5;");
            if (marker >= 0) {
                String checksum = source.substring(marker + ";md5;".length()).trim();
                source = source.substring(0, marker).trim();
                if (checksum.matches("(?i)^[a-f0-9]{32}$")) {
                    md5 = checksum.toLowerCase(Locale.US);
                } else {
                    md5Url = httpUrl(checksum, "Spider JAR MD5 地址无效");
                }
            }
            source = httpUrl(source, "Spider JAR 地址无效");
            return new JarLocation(source, md5, md5Url);
        }

        private static String httpUrl(String value, String errorMessage) {
            try {
                URI uri = new URI(value);
                String scheme = uri.getScheme();
                if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) || uri.getHost() == null) {
                    throw new IllegalArgumentException(errorMessage);
                }
            } catch (IllegalArgumentException error) {
                throw error;
            } catch (Throwable error) {
                throw new IllegalArgumentException(errorMessage);
            }
            return value;
        }
    }

    private static String string(JsonObject object, String key) {
        JsonElement value = object.get(key);
        return value == null || value.isJsonNull() ? "" : value.getAsString();
    }

    private static final class LoadedJar {
        final DexClassLoader loader;
        final Method proxyMethod;

        LoadedJar(DexClassLoader loader, Method proxyMethod) {
            this.loader = loader;
            this.proxyMethod = proxyMethod;
        }
    }

    private static final class LoadedSpider {
        final LoadedJar jar;
        final Spider spider;
        final String ext;

        LoadedSpider(LoadedJar jar, Spider spider, String ext) {
            this.jar = jar;
            this.spider = spider;
            this.ext = ext;
        }
    }
}
