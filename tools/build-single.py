"""把站点打包成单文件 HTML，便于直接发到手机离线打开。

用法：python tools/build-single.py
输出：pixelshuffle-offline.html（根目录）
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_NAME = "pixelshuffle-offline.html"


def read(rel):
    with open(os.path.join(ROOT, rel), "r", encoding="utf-8") as fh:
        return fh.read()


def main():
    html = read("index.html")
    css = read("assets/styles.css")
    algo = read("assets/algorithms.js")
    zipjs = read("assets/zip.js")
    app = read("assets/app.js")
    worker = read("assets/worker.js")

    if (
        "</script" in algo
        or "</script" in zipjs
        or "</script" in app
        or "</style" in css
    ):
        raise SystemExit("资源里出现了会截断内联块的字符串，需要转义后再打包")

    # Worker 源码 = 算法 + Worker 本体（去掉 importScripts）
    worker_src = algo + "\n" + worker.replace("importScripts('algorithms.js');", "")

    html = html.replace(
        '<link rel="stylesheet" href="assets/styles.css">',
        "<style>\n" + css + "\n</style>",
    )
    html = re.sub(r"\s*<link rel=\"manifest\"[^>]*>", "", html)
    html = re.sub(r"\s*<link rel=\"apple-touch-icon\"[^>]*>", "", html)

    bootstrap = (
        "<script>\n"
        "window.__PS_NO_SW__ = true;\n"
        "window.__PS_WORKER_URL__ = URL.createObjectURL(new Blob(["
        + json.dumps(worker_src)
        + '], { type: "text/javascript" }));\n'
        "</script>"
    )

    html = html.replace(
        '<script src="assets/algorithms.js"></script>',
        "<script>\n" + algo + "\n</script>\n" + bootstrap,
    )
    html = html.replace(
        '<script src="assets/zip.js"></script>',
        "<script>\n" + zipjs + "\n</script>",
    )
    html = html.replace(
        '<script src="assets/app.js"></script>',
        "<script>\n" + app + "\n</script>",
    )

    if 'src="assets/' in html:
        leftovers = re.findall(r'src="assets/[^"]+"', html)
        raise SystemExit(f"仍有外部资源未内联：{leftovers}")

    out_path = os.path.join(ROOT, OUT_NAME)
    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(html)

    size = os.path.getsize(out_path)
    print(f"wrote {out_path} ({size} bytes, {size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
