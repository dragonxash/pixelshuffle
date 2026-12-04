# pixelshuffle · 像素置换

可逆的图片像素置换工具。把图片的像素按下标重新排布，让画面不可读；用同样的算法、种子和轮数即可**逐像素完整还原**。

纯前端实现，无后端、无第三方依赖。所有计算在设备本地完成，图片不会离开手机或电脑。

- 网页版：<https://dragonxash.github.io/pixelshuffle/>
- 安卓安装包：[`dist/pixelshuffle-1.4.apk`](dist/pixelshuffle-1.4.apk)
- 离线单文件：[`pixelshuffle-offline.html`](pixelshuffle-offline.html)

## 三种用法

### 1. 网页版

浏览器直接打开上面的地址。桌面与手机浏览器均可用，支持拖拽、粘贴、下载 PNG。

### 2. 装到手机桌面（PWA）

安卓 Chrome / Edge，或 iOS Safari 打开网页版后：

- 安卓：右上角菜单 →「安装应用」或「添加到主屏幕」
- iOS：分享按钮 →「添加到主屏幕」

安装后全屏运行、离线可用（Service Worker 预缓存全部资源），图标为蓝色四宫格。

### 3. 安卓 APK / 离线单文件

| 形态 | 说明 |
| --- | --- |
| `dist/pixelshuffle-1.4.apk` | WebView 壳 + 内联页面，约 49 KB，`minSdk 24`（Android 7.0+），不联网。仅 Android 9 及以下保存到相册时需要存储权限；Android 10+ 零权限 |
| `pixelshuffle-offline.html` | 单个 HTML 文件，内联全部 CSS/JS 与 Worker，任何设备双击/打开即用，无需联网 |

APK 通过 adb 安装：

```sh
adb install -r dist/pixelshuffle-1.4.apk
```

或将 APK 传到手机后点击安装，需在系统设置中允许「安装未知来源应用」。APK 使用 debug 证书签名，仅供自用与内部分发。

APP 内的两个行为与网页版不同：

- **选择图片**：先弹「从相册选择 / 从文件选择」，分别走系统相册（`ACTION_PICK`）与文档选择器（`ACTION_OPEN_DOCUMENT`）。WebView 默认不实现文件选择器，由 `PickerChromeClient.onShowFileChooser` 接管。
- **保存结果**：按钮显示为「保存到相册」，写入 `Pictures/pixelshuffle/`。WebView 不处理 `<a download>` 与 `blob:` 下载，因此走 `SaveBridge` 把 PNG 的 base64 分段传给原生侧，由 `MediaStore` 落盘。

## 批量处理

一次选择或拖入多张图片（最多 20 张）会进入队列模式：

- 同一组算法 / 种子 / 轮数套用到队列里每一张，串行处理，逐张显示状态与体积
- 批量模式下单张像素上限降为 400 万（单图是 900 万），避免多张同时驻留内存
- 导出方式按平台自动切换：
  - 网页版 → 打包成一个 ZIP 下载（store 模式，PNG 原样存放，不做二次压缩）
  - APP → 逐张写入相册 `Pictures/pixelshuffle/`

队列里的缩略图用 `URL.createObjectURL` 生成，清空队列时会一并释放。

## 算法

| 算法 | 置换来源 | 强度 | 适用 |
| --- | --- | --- | --- |
| Gilbert 曲线 | Hilbert 遍历 + 互质步长散布 | 中 | 通用，速度可控 |
| 蛇形扫描 | 反对角线交替扫描 | 中 | 规则斜纹，可读性中等 |
| Z-order 曲线 | Morton 位交错 + 互质步长散布 | 中 | 纹理细碎 |
| 分块打乱 | 32px 块级 Fisher–Yates | 中 | **抗有损压缩**，块内相邻性保留 |
| RGB 通道混淆 | 通道循环移位 | 弱 | 只改颜色，结构完整 |
| 密码像素打乱 | 种子驱动的全图置换 | 强 | 需要密码的场景 |
| 轻度混淆 | 逐行循环移位 | 弱 | 低干扰 |
| 强混合混淆 | 密码 → 曲线 → 分块三级复合 | 强 | 强度优先 |

## 可逆性怎么保证

所有位置类算法最终都产出一张双射表 `perm[0..n)`：

```
混淆:   out[i]      = src[perm[i]]
解混淆: out[perm[i]] = src[i]
```

同一个 `perm` 正写即混淆、反写即解混淆，因此不需要单独维护「逆向算法」。多轮把 `perm` 自乘：

```
perm^k[i] = perm[perm[...perm[i]]]
```

实现上按循环分解做幂运算，复杂度 O(n)，与轮数无关。

## 本地运行

页面用了 Web Worker，需要经由 HTTP 打开；直接双击 `index.html` 会因同源策略失败（`pixelshuffle-offline.html` 除外，它把 Worker 内联成了 Blob）。

```sh
python -m http.server 8787
# 打开 http://127.0.0.1:8787/
```

## 构建

```sh
# 1. 生成 PWA 图标（纯标准库，无需 Pillow）
python tools/make-icons.py

# 2. 打包单文件离线版
python tools/build-single.py

# 3. 构建 APK（需要 Android SDK build-tools 34 + platforms/android-34 + JDK 11+）
python tools/build-apk.py --sdk /path/to/android-sdk
```

APK 打包不依赖 Gradle：`aapt2 compile/link` → `javac` → `d8` → `zipalign` → `apksigner`。首次构建会在 `android/` 下生成 debug keystore（已加入 `.gitignore`，请勿提交）。

改动前端资源后，记得把 `sw.js` 里的 `VERSION` 加一，否则老用户会继续用缓存。

## 测试

```sh
node test/roundtrip.mjs
```

覆盖：8 种算法 × 10 种尺寸（含 1×1、单行、单列、非方形、奇数边）、多轮往返、双射性、种子敏感性、参数校验，并输出 314 万像素的性能抽样。

浏览器内另有三份手工验收工具（都在 `test/`）：

| 文件 | 用途 |
| --- | --- |
| `browser-selftest.html` | 真实 Worker 通路 + ImageData/Canvas 往返，21 项断言 |
| `effect-grid.html` | 八种算法的视觉效果并排比对 |
| `layout-probe.html` | 指定宽度下测量横向溢出元素，排查移动端适配 |
| `batch-probe.html` | 批量端到端：构造两张 PNG 触发 drop，验证队列计数与完成状态 |
| `single-probe.html` | 单图回归：确认批量分流没有破坏原有单图流程 |
| `click-probe.html` | 「选择图片」按钮的点击链路，断言 input 未被 `display:none` 隐藏 |
| `footer-probe.html` | 量测底部 GitHub 外链按钮的尺寸、链接与图标 |

ZIP 写入器另有独立测试，用 Python 的 `zipfile` 做外部校验：

```sh
node test/zip-test.mjs
```

```sh
python test/serve_selftest.py 8788
# 打开 http://127.0.0.1:8788/test/browser-selftest.html
```

`layout-probe.html` 与 `file-worker-probe.html` 需要以 `file://` 打开并加 `--allow-file-access-from-files`（前者用 iframe 测量时会读取子文档）。

## 部署

仓库为纯静态文件，Pages 用 `Deploy from a branch`（`main` / 根目录）即可，无需 Actions。

## 已知限制

- **不是加密。** 这是可逆混淆，用于阻挡肉眼与缩略图识别，不提供密码学强度。
- 通道模式只改颜色不改位置，单独使用无法隐藏结构。
- 图片一旦被有损压缩、缩放或截图，像素映射即被破坏，任何参数都无法还原。保存请用 PNG。
- 超过 900 万像素会先等比缩小，缩小后的图无法还原到原始尺寸。
- 曲线类算法在非 2 的幂尺寸上会裁掉方形网格外区域，属设计取舍，不影响可逆性。
- 极旧的内核若不支持 Blob Worker，会自动降级到主线程处理，此时大图会有短暂卡顿。

## License

MIT
