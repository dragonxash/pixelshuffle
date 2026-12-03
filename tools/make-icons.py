"""生成 PWA 图标（纯标准库手写 PNG，不依赖 Pillow）。

用法：python tools/make-icons.py
输出：assets/icon-192.png、assets/icon-512.png、assets/icon-maskable-512.png
"""
import os
import struct
import zlib

BLUE = (37, 99, 235)
WHITE = (255, 255, 255)


def rounded_rect_contains(x, y, size, radius):
    """点 (x, y) 是否落在边长为 size 的圆角矩形内（坐标已归一化到 0..size）。"""
    if x < 0 or y < 0 or x > size or y > size:
        return False
    rx = min(max(x, radius), size - radius)
    ry = min(max(y, radius), size - radius)
    dx = x - rx
    dy = y - ry
    return dx * dx + dy * dy <= radius * radius


def sample(size, px, py, ss):
    """超采样：返回该像素的覆盖率相关量。"""
    hits = 0
    for sy in range(ss):
        for sx in range(ss):
            x = px + (sx + 0.5) / ss
            y = py + (sy + 0.5) / ss
            if rounded_rect_contains(x, y, size, size * 0.22):
                hits += 1
    return hits / (ss * ss)


def block_alpha(x, y, size, maskable):
    """四宫格方块：对角两块半透明，形成层次感。"""
    pad = size * (0.26 if maskable else 0.17)
    gap = size * 0.07
    unit = (size - 2 * pad - gap) / 2
    half = unit / 2

    for by in range(2):
        for bx in range(2):
            x0 = pad + bx * (unit + gap)
            y0 = pad + by * (unit + gap)
            if x0 <= x <= x0 + unit and y0 <= y <= y0 + unit:
                # 左上、右下为实心，右上、左下为半透明
                solid = (bx == 0 and by == 0) or (bx == 1 and by == 1)
                return 1.0 if solid else 0.62
    return 0.0


def build(size, maskable=False):
    ss = 4
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            bg_cov = sample(size, px, py, ss)
            if bg_cov <= 0:
                row += b"\x00\x00\x00\x00"
                continue
            fg_cov = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    x = px + (sx + 0.5) / ss
                    y = py + (sy + 0.5) / ss
                    fg_cov += block_alpha(x, y, size, maskable)
            fg_cov /= ss * ss

            # 白色方块叠在蓝色底上，再整体乘背景覆盖率做边缘抗锯齿
            r = BLUE[0] * (1 - fg_cov) + WHITE[0] * fg_cov
            g = BLUE[1] * (1 - fg_cov) + WHITE[1] * fg_cov
            b = BLUE[2] * (1 - fg_cov) + WHITE[2] * fg_cov
            a = 255 * bg_cov
            row += bytes((int(r), int(g), int(b), int(a)))
        rows.append(bytes(row))
    return b"".join(b"\x00" + r for r in rows)


def write_png(path, size, raw):
    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)
    print(f"wrote {path} ({len(png)} bytes)")


if __name__ == "__main__":
    out_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets")
    os.makedirs(out_dir, exist_ok=True)

    for size, name in ((192, "icon-192.png"), (512, "icon-512.png")):
        write_png(os.path.join(out_dir, name), size, build(size))

    # maskable 版本留出安全边距，避免被系统裁掉
    write_png(os.path.join(out_dir, "icon-maskable-512.png"), 512, build(512, maskable=True))
