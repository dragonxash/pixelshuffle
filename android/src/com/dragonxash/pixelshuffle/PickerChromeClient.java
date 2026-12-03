package com.dragonxash.pixelshuffle;

import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

/**
 * 接管 WebView 的文件选择请求。
 * WebView 默认不实现文件选择器，不接管的话页面里点「选择图片」不会有任何反应。
 * 单独成类而不用匿名类：d8 8.2.2 处理匿名内部类会抛 NPE。
 */
class PickerChromeClient extends WebChromeClient {

    private final MainActivity host;

    PickerChromeClient(MainActivity host) {
        this.host = host;
    }

    @Override
    public boolean onShowFileChooser(
            WebView view,
            ValueCallback<Uri[]> callback,
            FileChooserParams params) {
        return host.startFilePicker(callback, params);
    }
}
