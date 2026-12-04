"""不依赖 Gradle 直接打包 WebView APK。

用法：
    python tools/build-apk.py
    python tools/build-apk.py --sdk M:/android-sdk

产物：dist/pixelshuffle-<version>.apk
依赖：Android SDK（build-tools 34.0.0 + platforms/android-34）、JDK 11+
"""
import argparse
import glob
import hashlib
import importlib.util
import os
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID = os.path.join(ROOT, "android")
BUILD = os.path.join(ANDROID, "build")
DIST = os.path.join(ROOT, "dist")
VERSION = "1.4"
DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}


def log(msg):
    print(msg, flush=True)


def run(cmd, cwd=None):
    shown = " ".join(str(c) for c in cmd[:4])
    log(f"  $ {shown}{' …' if len(cmd) > 4 else ''}")
    proc = subprocess.run(
        cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace"
    )
    if proc.returncode != 0:
        if proc.stdout.strip():
            print(proc.stdout[-3000:])
        if proc.stderr.strip():
            print(proc.stderr[-3000:], file=sys.stderr)
        raise SystemExit(f"命令失败（exit {proc.returncode}）：{cmd[0]}")
    return proc


def load_icon_module():
    path = os.path.join(ROOT, "tools", "make-icons.py")
    spec = importlib.util.spec_from_file_location("make_icons", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def prepare_assets():
    log("[1/9] 生成单文件页面并放入 assets")
    run([sys.executable, os.path.join(ROOT, "tools", "build-single.py")])
    src = os.path.join(ROOT, "pixelshuffle-offline.html")
    dst_dir = os.path.join(ANDROID, "assets")
    os.makedirs(dst_dir, exist_ok=True)
    shutil.copyfile(src, os.path.join(dst_dir, "index.html"))
    log(f"      assets/index.html ← {os.path.getsize(src) / 1024:.1f} KB")


def prepare_icons():
    log("[2/9] 生成各密度启动图标")
    mod = load_icon_module()
    for density, size in DENSITIES.items():
        out_dir = os.path.join(ANDROID, "res", f"mipmap-{density}")
        os.makedirs(out_dir, exist_ok=True)
        mod.write_png(os.path.join(out_dir, "ic_launcher.png"), size, mod.build(size))


def compile_resources(sdk_bt, platform):
    log("[3/9] 编译资源 (aapt2 compile)")
    res_dir = os.path.join(ANDROID, "res")
    res_zip = os.path.join(BUILD, "res.zip")
    run([os.path.join(sdk_bt, "aapt2.exe"), "compile", "--dir", res_dir, "-o", res_zip])

    log("[4/9] 链接资源与清单 (aapt2 link)")
    unsigned = os.path.join(BUILD, "base-unsigned.apk")
    gen_dir = os.path.join(BUILD, "gen")
    os.makedirs(gen_dir, exist_ok=True)
    run(
        [
            os.path.join(sdk_bt, "aapt2.exe"),
            "link",
            "-o", unsigned,
            "-I", platform,
            "--manifest", os.path.join(ANDROID, "AndroidManifest.xml"),
            "-R", res_zip,
            "-A", os.path.join(ANDROID, "assets"),
            "--java", gen_dir,
            "--min-sdk-version", "24",
            "--target-sdk-version", "34",
            "--auto-add-overlay",
        ],
        cwd=ANDROID,
    )
    return unsigned


def compile_java(sdk_bt, platform):
    log("[5/9] 编译 Java (javac)")
    sources = glob.glob(os.path.join(BUILD, "gen", "**", "*.java"), recursive=True)
    sources += glob.glob(os.path.join(ANDROID, "src", "**", "*.java"), recursive=True)
    if not sources:
        raise SystemExit("没有找到 Java 源码")
    classes = os.path.join(BUILD, "classes")
    os.makedirs(classes, exist_ok=True)
    run(
        [
            "javac",
            "-encoding", "UTF-8",
            # 必须用 Java 8 字节码：-target 11 会生成 NestHost 属性，
            # build-tools 34 自带的 d8 8.2.2 处理「匿名类 + NestHost」会 NPE。
            # 不能加 -bootclasspath android.jar：那样 javac 找不到
            # java.lang.invoke.LambdaMetafactory，源码里的 lambda 无法编译。
            "-source", "8",
            "-target", "8",
            "-classpath", platform,
            "-nowarn",
            "-d", classes,
        ]
        + sources
    )
    return classes


def dex(sdk_bt, platform, classes):
    log("[6/9] 转换成 dex (d8)")
    out_dir = os.path.join(BUILD, "dex")
    os.makedirs(out_dir, exist_ok=True)
    class_files = glob.glob(os.path.join(classes, "**", "*.class"), recursive=True)
    run(
        [
            "java",
            "-cp", os.path.join(sdk_bt, "lib", "d8.jar"),
            "com.android.tools.r8.D8",
            "--lib", platform,
            "--min-api", "24",
            "--output", out_dir,
        ]
        + class_files
    )
    return os.path.join(out_dir, "classes.dex")


def add_dex(unsigned_apk, dex_path):
    log("[7/9] 把 classes.dex 写入 APK")
    with zipfile.ZipFile(unsigned_apk, "a", zipfile.ZIP_DEFLATED) as apk:
        apk.write(dex_path, "classes.dex")


def align_and_sign(sdk_bt, unsigned_apk):
    log("[8/9] 对齐与签名")
    aligned = os.path.join(BUILD, "aligned.apk")
    run([os.path.join(sdk_bt, "zipalign.exe"), "-f", "4", unsigned_apk, aligned])

    keystore = os.path.join(ANDROID, "debug.keystore")
    if not os.path.exists(keystore):
        log("      生成 debug keystore")
        run(
            [
                "keytool",
                "-genkeypair",
                "-keystore", keystore,
                "-storepass", "android",
                "-keypass", "android",
                "-alias", "androiddebugkey",
                "-keyalg", "RSA",
                "-keysize", "2048",
                "-validity", "10000",
                "-dname", "CN=Android Debug,O=Android,C=US",
            ]
        )

    os.makedirs(DIST, exist_ok=True)
    out_apk = os.path.join(DIST, f"pixelshuffle-{VERSION}.apk")
    run(
        [
            "java", "-jar", os.path.join(sdk_bt, "lib", "apksigner.jar"),
            "sign",
            "--ks", keystore,
            "--ks-pass", "pass:android",
            "--key-pass", "pass:android",
            "--ks-key-alias", "androiddebugkey",
            "--min-sdk-version", "24",
            "--out", out_apk,
            aligned,
        ]
    )
    return out_apk


def verify(sdk_bt, apk_path):
    log("[9/9] 校验签名与产物")
    proc = run(
        [
            "java", "-jar", os.path.join(sdk_bt, "lib", "apksigner.jar"),
            "verify", "--print-certs", apk_path,
        ]
    )
    for line in proc.stdout.splitlines():
        if "Signer #1 certificate DN" in line or "Verified" in line:
            log("      " + line.strip())

    with open(apk_path, "rb") as fh:
        digest = hashlib.sha256(fh.read()).hexdigest()
    size = os.path.getsize(apk_path) / 1024
    log(f"\n完成：{apk_path}")
    log(f"  体积 {size:.1f} KB")
    log(f"  SHA-256 {digest}")


def check_env(sdk_root):
    sdk_bt = os.path.join(sdk_root, "build-tools", "34.0.0")
    platform = os.path.join(sdk_root, "platforms", "android-34", "android.jar")
    missing = []
    if not os.path.isfile(os.path.join(sdk_bt, "aapt2.exe")):
        missing.append(os.path.join(sdk_bt, "aapt2.exe"))
    if not os.path.isfile(os.path.join(sdk_bt, "lib", "d8.jar")):
        missing.append(os.path.join(sdk_bt, "lib", "d8.jar"))
    if not os.path.isfile(os.path.join(sdk_bt, "lib", "apksigner.jar")):
        missing.append(os.path.join(sdk_bt, "lib", "apksigner.jar"))
    if not os.path.isfile(platform):
        missing.append(platform)
    if missing:
        raise SystemExit("缺少 SDK 组件：\n  " + "\n  ".join(missing))
    return sdk_bt, platform


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sdk", default=os.environ.get("ANDROID_SDK_ROOT")
                        or os.environ.get("ANDROID_HOME") or "M:/android-sdk")
    args = parser.parse_args()

    sdk_bt, platform = check_env(args.sdk)
    if os.path.isdir(BUILD):
        shutil.rmtree(BUILD)
    os.makedirs(BUILD, exist_ok=True)

    prepare_assets()
    prepare_icons()
    unsigned = compile_resources(sdk_bt, platform)
    classes = compile_java(sdk_bt, platform)
    dex_path = dex(sdk_bt, platform, classes)
    add_dex(unsigned, dex_path)
    apk = align_and_sign(sdk_bt, unsigned)
    verify(sdk_bt, apk)


if __name__ == "__main__":
    main()
