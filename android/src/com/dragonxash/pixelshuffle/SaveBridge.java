package com.dragonxash.pixelshuffle;

import android.util.Base64;
import android.webkit.JavascriptInterface;

import java.io.ByteArrayOutputStream;

/**
 * 供页面调用的保存桥。
 *
 * WebView 不像浏览器那样处理 <a download> 与 blob: URL，点「下载」不会有任何反应，
 * 所以改由页面把 PNG 的 base64 分段传进来，这里写入系统相册。
 *
 * 分段而不是一次传完：900 万像素的 PNG 转 base64 可达十几 MB，
 * 单次跨语言传递容易卡顿甚至 OOM。
 */
class SaveBridge {

    private static final String JS_NAME = "PSAndroid";

    private final MainActivity host;
    private ByteArrayOutputStream buffer;
    private String pendingName;

    SaveBridge(MainActivity host) {
        this.host = host;
    }

    static String jsName() {
        return JS_NAME;
    }

    @JavascriptInterface
    public void beginSave(String fileName) {
        pendingName = (fileName == null || fileName.isEmpty()) ? "pixelshuffle.png" : fileName;
        buffer = new ByteArrayOutputStream(1 << 20);
    }

    @JavascriptInterface
    public void appendChunk(String base64Chunk) {
        if (buffer == null || base64Chunk == null || base64Chunk.isEmpty()) {
            return;
        }
        try {
            byte[] bytes = Base64.decode(base64Chunk, Base64.DEFAULT);
            // 用三参数重载：write(byte[]) 声明抛 IOException，而 ByteArrayOutputStream 实际不会
            buffer.write(bytes, 0, bytes.length);
        } catch (IllegalArgumentException ignored) {
            // 分片边界必须是 4 的倍数，页面侧按 256KB 切分即满足
        }
    }

    @JavascriptInterface
    public String endSave() {
        if (buffer == null) {
            return "error:no-buffer";
        }
        byte[] data = buffer.toByteArray();
        buffer = null;
        return host.savePngToGallery(pendingName, data);
    }

    @JavascriptInterface
    public void showToast(String message) {
        host.showToast(message);
    }

    /** 页面里的外链在 WebView 内会被拦截，交给系统浏览器打开 */
    @JavascriptInterface
    public void openExternal(String url) {
        host.openExternal(url);
    }
}
