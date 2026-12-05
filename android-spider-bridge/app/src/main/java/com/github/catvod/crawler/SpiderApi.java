package com.github.catvod.crawler;

import android.content.pm.ActivityInfo;
import android.util.Base64;
import android.util.Log;

import com.baotvbox.spiderbridge.BridgeSettings;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import okhttp3.FormBody;
import okhttp3.Headers;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * 新版 Spider 可选使用的宿主能力。桥接进程没有 Activity，UI 相关能力返回稳定的无界面值。
 */
public class SpiderApi {
    public String getAddress(boolean local) {
        return BridgeSettings.PROXY_BASE_URL + "/";
    }

    public String getPort() {
        return String.valueOf(BridgeSettings.PORT);
    }

    public void log(String message) {
        Log.i("BaoTvBoxSpider", message == null ? "" : message);
    }

    public int getScreenOrientation() {
        return ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
    }

    public String multiReq(JsonArray requests) {
        if (requests == null || requests.size() == 0) {
            return "";
        }
        ExecutorService executor = Executors.newFixedThreadPool(Math.min(requests.size(), 6));
        try {
            List<Future<String>> futures = new ArrayList<>();
            for (JsonElement element : requests) {
                if (element.isJsonObject()) {
                    futures.add(executor.submit(() -> request(element.getAsJsonObject())));
                }
            }
            JsonArray result = new JsonArray();
            for (Future<String> future : futures) {
                result.add(toJsonResult(future.get()));
            }
            return result.toString();
        } catch (Throwable error) {
            Log.e("BaoTvBoxSpider", "multiReq failed", error);
            return "";
        } finally {
            executor.shutdownNow();
        }
    }

    public String webParse(String url, String flag) {
        if (url == null || url.isEmpty()) {
            return "";
        }
        String encoded = Base64.encodeToString(url.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP);
        return "proxy://go=SuperParse&flag=" + (flag == null ? "" : flag) + "&url=" + encoded;
    }

    private static String request(JsonObject input) {
        String url = string(input, "url");
        if (url.isEmpty()) {
            return "";
        }
        try {
            Request.Builder builder = new Request.Builder().url(url).headers(headers(input.get("headers")));
            if ("POST".equalsIgnoreCase(string(input, "method"))) {
                builder.post(body(input));
            }
            try (Response response = com.github.catvod.net.OkHttp.client().newCall(builder.build()).execute()) {
                return response.body() == null ? "" : response.body().string();
            }
        } catch (Throwable error) {
            return "";
        }
    }

    private static RequestBody body(JsonObject input) {
        JsonElement data = input.get("data");
        if (data == null || data.isJsonNull()) {
            return RequestBody.create(null, "");
        }
        if ("form".equalsIgnoreCase(string(input, "postType")) && data.isJsonObject()) {
            FormBody.Builder builder = new FormBody.Builder();
            for (Map.Entry<String, JsonElement> entry : data.getAsJsonObject().entrySet()) {
                builder.add(entry.getKey(), entry.getValue().getAsString());
            }
            return builder.build();
        }
        return RequestBody.create(null, data.isJsonPrimitive() ? data.getAsString() : data.toString());
    }

    private static Headers headers(JsonElement value) {
        Headers.Builder builder = new Headers.Builder();
        if (value != null && value.isJsonObject()) {
            for (Map.Entry<String, JsonElement> entry : value.getAsJsonObject().entrySet()) {
                builder.add(entry.getKey(), entry.getValue().getAsString());
            }
        }
        return builder.build();
    }

    private static JsonElement toJsonResult(String value) {
        if (value == null) {
            return new JsonPrimitive("");
        }
        try {
            String trimmed = value.trim();
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
                return JsonParser.parseString(trimmed);
            }
        } catch (Throwable ignored) {
        }
        return new JsonPrimitive(value);
    }

    private static String string(JsonObject object, String key) {
        JsonElement value = object.get(key);
        return value == null || value.isJsonNull() ? "" : value.getAsString();
    }
}
