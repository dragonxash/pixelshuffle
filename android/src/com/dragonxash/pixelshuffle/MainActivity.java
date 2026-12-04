package com.dragonxash.pixelshuffle;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.OutputStream;

/**
 * 极薄的 WebView 壳：页面资源全部内联在 assets/index.html 中。
 *
 * 两个必须自己接管的点（WebView 不像浏览器那样自带）：
 *   1. 文件选择：onShowFileChooser；
 *   2. 下载：<a download>/blob 无效，改由 SaveBridge 写相册。
 *
 * 代码里刻意不出现匿名内部类：build-tools 34 的 d8 处理匿名类元数据会 NPE。
 */
public class MainActivity extends Activity {

    private static final int REQ_PICK_IMAGE = 1001;
    private static final int REQ_WRITE_PERM = 1002;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private boolean allowMultiple;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        // 单文件版用 Blob Worker；这里放开 file:// 内部访问，兼容较旧的内核
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setTextZoom(100);

        webView.setBackgroundColor(Color.parseColor("#F5F6F8"));
        webView.setWebViewClient(new NoopWebViewClient());
        webView.setWebChromeClient(new PickerChromeClient(this));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.addJavascriptInterface(new SaveBridge(this), SaveBridge.jsName());

        setContentView(webView);
        webView.loadUrl("file:///android_asset/index.html");
    }

    /* ---------- 选择图片 ---------- */

    /** 由 PickerChromeClient 调用：先让用户选「相册」还是「文件」 */
    boolean startFilePicker(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        fileCallback = callback;
        allowMultiple = params != null
                && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;

        final String[] options = new String[] { "从相册选择", "从文件选择" };
        AlertDialog.Builder builder = new AlertDialog.Builder(this);
        builder.setTitle("选择图片来源");
        // lambda 而不是匿名类：javac 会编成 invokedynamic，不产生 $1.class，
        // 从而避开 d8 处理匿名类元数据时的 NPE
        builder.setItems(options, (dialog, which) -> {
            if (which == 0) {
                launchGallery();
            } else {
                launchDocuments();
            }
        });
        builder.setOnCancelListener(dialog -> cancelPicker());
        builder.show();
        return true;
    }

    private void launchGallery() {
        Intent intent = new Intent(Intent.ACTION_PICK);
        intent.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startPicker(intent);
    }

    private void launchDocuments() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (allowMultiple) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        startPicker(intent);
    }

    private void startPicker(Intent intent) {
        try {
            startActivityForResult(intent, REQ_PICK_IMAGE);
        } catch (Exception e) {
            // 设备上没有对应的选择器，退回通用文件选择
            try {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.setType("image/*");
                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivityForResult(fallback, REQ_PICK_IMAGE);
            } catch (Exception e2) {
                cancelPicker();
                showToast("没有可用的图片选择器");
            }
        }
    }

    private void cancelPicker() {
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_PICK_IMAGE) {
            if (fileCallback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }

            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    result = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        result[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    result = new Uri[] { data.getData() };
                }
            }

            fileCallback.onReceiveValue(result);
            fileCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /* ---------- 保存到相册 ---------- */

    /** 由 SaveBridge 调用，返回 "ok:uri" / "need_permission" / "error:xxx" */
    String savePngToGallery(String name, byte[] data) {
        if (data == null || data.length == 0) {
            return "error:empty";
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            // 本方法由 WebView 的 JavaBridge 线程调用，而 requestPermissions
            // 必须在主线程执行，否则会抛异常
            runOnUiThread(() -> requestPermissions(
                    new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE }, REQ_WRITE_PERM));
            return "need_permission";
        }

        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/pixelshuffle");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
            }

            Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                return "error:insert-failed";
            }

            OutputStream stream = getContentResolver().openOutputStream(uri);
            if (stream == null) {
                return "error:open-failed";
            }
            stream.write(data);
            stream.close();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                getContentResolver().update(uri, done, null, null);
            }

            showToast("已保存到相册");
            return "ok:" + uri.toString();
        } catch (SecurityException e) {
            return "need_permission";
        } catch (Exception e) {
            return "error:" + e.getClass().getSimpleName();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_WRITE_PERM) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            showToast(granted ? "已获得存储权限，请再点一次下载" : "未授予存储权限，无法保存到相册");
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    void showToast(final String message) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
    }

    /** 由 SaveBridge 调用：用系统浏览器打开外链（WebView 内不放行外部导航） */
    void openExternal(final String url) {
        if (url == null) {
            return;
        }
        String lower = url.toLowerCase();
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
            return;
        }
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception e) {
                showToast("没有可用的浏览器");
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface(SaveBridge.jsName());
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
