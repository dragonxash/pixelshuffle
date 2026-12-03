package com.dragonxash.pixelshuffle;

import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebViewClient;

/**
 * 只允许应用内部导航，任何外部链接都不跳浏览器。
 * 单独成类而不用匿名类：build-tools 34 的 d8 8.2.2 处理匿名内部类元数据会崩溃。
 */
class NoopWebViewClient extends WebViewClient {

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        String url = request != null && request.getUrl() != null
                ? request.getUrl().toString()
                : null;
        return url == null || !url.startsWith("file://");
    }

    @Override
    @SuppressWarnings("deprecation")
    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return url == null || !url.startsWith("file://");
    }
}
