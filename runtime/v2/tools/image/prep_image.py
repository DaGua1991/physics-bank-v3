#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gua-image-prep —— 截图图片预处理（裁空白边框 / 去背景），并给出 LaTeX 可直接引用的宽度。

这是 word2LaTex.html 里两个浏览器端图片后处理按钮的**离线命令行等价实现**：

    「裁剪空白」  ->  --trim      （默认开启）
    「去除背景」  ->  --remove-bg （默认关闭，需显式开启）

产出：处理后的 PNG（+ 可选的预览页 HTML），并把每张图的像素尺寸、按 DPI 换算的厘米宽度、
可直接粘进 .tex 的 \\includegraphics 片段一起写进 JSON 清单，供下游流程消费。

设计约束：
* PNG 编解码走**纯标准库**（zlib + struct），不装任何东西也能跑；
  若环境里有 Pillow，自动解锁 JPEG / BMP / TIFF / WebP / GIF 等格式。
* 全程在内存里处理，**不产生任何中间临时文件**；落盘用「临时名 → 原子改名」，
  失败时回滚本次已写出的文件，不留残渣。

退出码：`0` 成功（含 0 张图）；`1` 输入 / 参数错误（含 argparse 用法错误）；`2` 未预期的内部错误。
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import struct
import sys
import zlib
from pathlib import Path

TOOL = "gua-image-prep"
VERSION = "1.0.0"

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------

CM_PER_INCH = 2.54

#: 原工具 word2LaTex.html 里硬编码的 0.0211666667 cm/px。
#: 反推 = 47.2441 px/cm = 120 px/inch —— 即「源图按 120 DPI 排版」这个隐含假设。
#: 截图本身没有物理尺寸，所以这个值**只是基准**，可用 --dpi / --width-cm 覆盖。
DEFAULT_DPI = 120.0

DEFAULT_TRIM_TOLERANCE = 30      # 裁边：曼哈顿距离 |Δr|+|Δg|+|Δb|
DEFAULT_BG_TOLERANCE = 50.0      # 去背：欧氏距离
DEFAULT_ALPHA_MIN = 1            # alpha 低于此值即视为背景
DEFAULT_BAND = 10                # 边缘取样带宽度（px）
TRIM_BAND_RATIO = 0.1            # 带宽同时不超过 min(w,h) * 0.1
TRIM_STEP = 10                   # 裁边取样步长
BG_STEP = 5                      # 去背取样步长
OPAQUE_SAMPLE_MIN = 1            # 边框不透明样本少于此数 → 判定为「已透明」模式

EXIT_OK, EXIT_INPUT, EXIT_INTERNAL = 0, 1, 2

PNG_SIG = b"\x89PNG\r\n\x1a\n"
PNG_EXT = ".png"
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp", ".gif")

_COLOR_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
_ALLOWED_DEPTHS = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}

_SIG_SNIFF = (
    (PNG_SIG, "PNG"),
    (b"\xff\xd8\xff", "JPEG"),
    (b"GIF87a", "GIF"), (b"GIF89a", "GIF"),
    (b"BM", "BMP"),
    (b"II*\x00", "TIFF"), (b"MM\x00*", "TIFF"),
    (b"RIFF", "WebP/RIFF"),
    (b"%PDF", "PDF"),
    (b"PK\x03\x04", "ZIP/OOXML"),
    (b"{\\rtf", "RTF"),
)


class PrepError(Exception):
    """输入 / 参数错误 —— 对应退出码 1，信息面向用户，不抛堆栈。"""


class UnsupportedImage(Exception):
    """标准库解码器不认识，可回落到 Pillow。"""


# ---------------------------------------------------------------------------
# 位图容器
# ---------------------------------------------------------------------------

class Raster:
    """统一的内存位图：RGBA8，逐像素交错存放。"""

    __slots__ = ("width", "height", "pixels", "src_depth", "src_colortype")

    def __init__(self, width: int, height: int, pixels: bytearray,
                 src_depth: int = 8, src_colortype: int = 6) -> None:
        self.width = width
        self.height = height
        self.pixels = pixels
        self.src_depth = src_depth
        self.src_colortype = src_colortype

    def sub(self, x0: int, y0: int, x1: int, y1: int) -> "Raster":
        """按闭区间 [x0,y0]-[x1,y1] 裁出一块新位图。"""
        w = x1 - x0 + 1
        h = y1 - y0 + 1
        out = bytearray(w * h * 4)
        src = self.pixels
        for y in range(h):
            s = ((y0 + y) * self.width + x0) * 4
            out[y * w * 4:(y + 1) * w * 4] = src[s:s + w * 4]
        return Raster(w, h, out, self.src_depth, self.src_colortype)


# ---------------------------------------------------------------------------
# PNG 解码（纯标准库）
# ---------------------------------------------------------------------------

def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _samples(row: bytes, count: int, depth: int, scale: bool = True) -> list:
    """把一行原始字节解成 count 个 8 位样本。

    depth=16 取高字节（等价于 >>8）；depth<8 按位深展开并按比例拉伸到 0-255。
    palette（scale=False）时索引**不能**拉伸，否则会取错调色板项。
    """
    if depth == 8:
        return list(row[:count])
    if depth == 16:
        return list(row[0:2 * count:2])
    per = 8 // depth
    mask = (1 << depth) - 1
    factor = (255 // mask) if scale else 1
    out = []
    for i in range(count):
        v = (row[i // per] >> (8 - depth * (i % per + 1))) & mask
        out.append(v * factor)
    return out


def decode_png(raw: bytes) -> Raster:
    """解析 PNG 字节流为 RGBA8 位图。仅用 zlib + struct。"""
    if not raw.startswith(PNG_SIG):
        raise UnsupportedImage("不是 PNG 文件（缺少 PNG 签名）")

    pos = 8
    end_of_file = len(raw)
    ihdr = None
    palette = None
    trns = None
    idat = bytearray()

    while pos < end_of_file:
        if pos + 8 > end_of_file:
            raise PrepError("PNG 结构损坏：块头被截断")
        (length,) = struct.unpack(">I", raw[pos:pos + 4])
        ctype = raw[pos + 4:pos + 8]
        data_start = pos + 8
        data_end = data_start + length
        if data_end + 4 > end_of_file:
            raise PrepError("PNG 结构损坏：块数据被截断")
        data = raw[data_start:data_end]
        pos = data_end + 4  # 跳过 4 字节 CRC

        if ctype == b"IHDR":
            ihdr = data
        elif ctype == b"PLTE":
            palette = data
        elif ctype == b"tRNS":
            trns = data
        elif ctype == b"IDAT":
            idat += data
        elif ctype == b"IEND":
            break

    if ihdr is None or len(ihdr) != 13:
        raise PrepError("PNG 缺少合法的 IHDR 块")
    width, height, depth, color_type, comp, filt, interlace = struct.unpack(">IIBBBBB", ihdr)

    if width == 0 or height == 0 or width > 200000 or height > 200000:
        raise PrepError(f"PNG 尺寸非法：{width}×{height}")
    if comp != 0 or filt != 0:
        raise UnsupportedImage(f"PNG 使用了不支持的压缩/滤波方法（comp={comp}, filt={filt}）")
    if interlace != 0:
        raise UnsupportedImage("PNG 使用了 Adam7 交错，标准库解码器不支持")
    if color_type not in _COLOR_CHANNELS:
        raise UnsupportedImage(f"PNG 颜色类型 {color_type} 不支持")
    if depth not in _ALLOWED_DEPTHS[color_type]:
        raise UnsupportedImage(f"PNG 位深 {depth} 与颜色类型 {color_type} 组合不支持")
    if color_type == 3 and not palette:
        raise PrepError("调色板 PNG 缺少 PLTE 块")
    if not idat:
        raise PrepError("PNG 没有像素数据（IDAT 缺失）")

    channels = _COLOR_CHANNELS[color_type]
    bits_per_pixel = channels * depth
    bytes_per_pixel = max(1, bits_per_pixel // 8)
    stride = (width * bits_per_pixel + 7) // 8

    try:
        scan = zlib.decompress(bytes(idat))
    except zlib.error as exc:
        raise PrepError(f"PNG 像素数据解压失败（文件可能损坏）：{exc}")

    need = height * (stride + 1)
    if len(scan) < need:
        raise PrepError(f"PNG 像素数据不足（需要 {need} 字节，实得 {len(scan)}）")

    # --- 逐行反滤波 ---
    rows = []
    offset = 0
    prev = bytearray(stride)
    for _ in range(height):
        ftype = scan[offset]
        offset += 1
        line = bytearray(scan[offset:offset + stride])
        offset += stride
        if ftype == 0:
            pass
        elif ftype == 1:
            for i in range(bytes_per_pixel, stride):
                line[i] = (line[i] + line[i - bytes_per_pixel]) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(bytes_per_pixel):
                line[i] = (line[i] + (prev[i] >> 1)) & 0xFF
            for i in range(bytes_per_pixel, stride):
                line[i] = (line[i] + ((line[i - bytes_per_pixel] + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(bytes_per_pixel):
                line[i] = (line[i] + prev[i]) & 0xFF
            for i in range(bytes_per_pixel, stride):
                line[i] = (line[i] + _paeth(line[i - bytes_per_pixel],
                                            prev[i], prev[i - bytes_per_pixel])) & 0xFF
        else:
            raise UnsupportedImage(f"PNG 使用了未知的行滤波器 {ftype}")
        rows.append(bytes(line))
        prev = line

    if color_type == 6 and depth == 8:
        return Raster(width, height, bytearray(b"".join(rows)), depth, color_type)

    # --- 统一转 RGBA8 ---
    pixels = bytearray(width * height * 4)
    is_palette = color_type == 3
    for y in range(height):
        s = _samples(rows[y], width * channels, depth, scale=not is_palette)
        base = y * width * 4
        if color_type == 0:
            for x in range(width):
                g = s[x]
                k = base + x * 4
                pixels[k] = pixels[k + 1] = pixels[k + 2] = g
                pixels[k + 3] = 255
        elif color_type == 2:
            for x in range(width):
                j = x * 3
                k = base + x * 4
                pixels[k] = s[j]
                pixels[k + 1] = s[j + 1]
                pixels[k + 2] = s[j + 2]
                pixels[k + 3] = 255
        elif color_type == 3:
            for x in range(width):
                idx = s[x]
                j = idx * 3
                k = base + x * 4
                if j + 2 < len(palette):
                    pixels[k] = palette[j]
                    pixels[k + 1] = palette[j + 1]
                    pixels[k + 2] = palette[j + 2]
                if trns is not None and idx < len(trns):
                    pixels[k + 3] = trns[idx]
                else:
                    pixels[k + 3] = 255
        elif color_type == 4:
            for x in range(width):
                j = x * 2
                k = base + x * 4
                g = s[j]
                pixels[k] = pixels[k + 1] = pixels[k + 2] = g
                pixels[k + 3] = s[j + 1]
        else:  # color_type == 6
            for x in range(width):
                j = x * 4
                k = base + x * 4
                pixels[k] = s[j]
                pixels[k + 1] = s[j + 1]
                pixels[k + 2] = s[j + 2]
                pixels[k + 3] = s[j + 3]

    return Raster(width, height, pixels, depth, color_type)


# ---------------------------------------------------------------------------
# PNG 编码（纯标准库）
# ---------------------------------------------------------------------------

def encode_png(raster: Raster, level: int = 9) -> bytes:
    """RGBA8 → PNG。

    刻意**不做行滤波**（所有行都用 filter 0）。
    实测：截图/线稿这类大面积纯色内容，原始 RGBA 里同色字节本来就长串重复，
    zlib 已经压得很好 —— 1600×1200 样本上 filter 0 出 24 KB，
    Pillow 自适应滤波反而 26 KB。省掉逐字节滤波后编码只要 0.07s。
    """
    width = raster.width
    height = raster.height
    stride = width * 4
    pixels = raster.pixels

    raw = bytearray()
    for y in range(height):
        raw.append(0)
        raw += pixels[y * stride:(y + 1) * stride]
    compressed = zlib.compress(bytes(raw), level)

    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (struct.pack(">I", len(payload)) + tag + payload
                + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return PNG_SIG + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")


# ---------------------------------------------------------------------------
# 载入：PNG 走标准库，其余格式走 Pillow（若可用）
# ---------------------------------------------------------------------------

def pillow_module():
    try:
        from PIL import Image  # noqa: F401
    except Exception:
        return None
    import PIL.Image as Image
    return Image


def _sniff(raw: bytes) -> str:
    for sig, name in _SIG_SNIFF:
        if raw.startswith(sig):
            return name
    return "未知格式"


def _load_with_pillow(Image, path: Path) -> Raster:
    with Image.open(path) as im:
        converted = im.convert("RGBA")
        try:
            data = converted.tobytes()
        finally:
            converted.close()
        return Raster(converted.width, converted.height, bytearray(data), 8, 6)


def load_raster(path: Path) -> Raster:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise PrepError(f"{path.name}：无法读取（{exc.strerror or exc}）")
    if not raw:
        raise PrepError(f"{path.name}：文件内容为空（0 字节）")

    png_problem = None
    if raw.startswith(PNG_SIG):
        try:
            return decode_png(raw)
        except UnsupportedImage as exc:
            png_problem = str(exc)

    Image = pillow_module()
    if Image is None:
        if png_problem:
            raise PrepError(
                f"{path.name}：{png_problem}。本机没装 Pillow，无法回落处理 —— "
                f"请用「预览 → 导出为 PNG」或 `sips -s format png` 重存后再试。")
        raise PrepError(
            f"{path.name}：这是 {_sniff(raw)}，标准库解码器只认 PNG，"
            f"本机又没装 Pillow。可先 `sips -s format png` 转成 PNG 再试。")

    try:
        return _load_with_pillow(Image, path)
    except Exception as exc:
        detail = png_problem or f"识别为 {_sniff(raw)}"
        raise PrepError(f"{path.name}：Pillow 也无法解码（{detail}；{exc}）")


# ---------------------------------------------------------------------------
# 背景色检测 / 裁边 / 去背景
# ---------------------------------------------------------------------------

def _trim_band(raster: Raster) -> int:
    """**裁边**取样带宽度。

    对齐原工具 cropImage() 的 `borderWidth = min(10, floor(min(w,h) * 0.1))`。
    唯一改动：原实现小图上会算出 0，此时它静默退回「背景 = 纯白」（会算错），
    这里改成至少取一圈真实像素。
    """
    return max(1, min(DEFAULT_BAND, int(min(raster.width, raster.height) * TRIM_BAND_RATIO)))


def _bg_band(raster: Raster) -> int:
    """**去背**取样带宽度。

    原工具 remove-background 用的是固定 `edgeWidth = 10`（没有那个 0.1 比例），
    与裁边**规则不同**，这里保持这个差异不变，只做尺寸安全夹取。
    """
    return max(1, min(DEFAULT_BAND, max(1, raster.width // 2), max(1, raster.height // 2)))


def _border_samples(raster: Raster, band: int, step: int):
    """迭代边缘取样带上的像素 (r,g,b,a)。"""
    w, h = raster.width, raster.height
    band = max(1, min(band, max(1, h // 2), max(1, w // 2)))
    px = raster.pixels

    top_bottom = list(range(0, band)) + list(range(h - band, h))
    left_right = list(range(0, band)) + list(range(w - band, w))

    for y in top_bottom:
        row = y * w * 4
        for x in range(0, w, step):
            i = row + x * 4
            yield px[i], px[i + 1], px[i + 2], px[i + 3]
    for y in range(band, h - band, step):
        row = y * w * 4
        for x in left_right:
            i = row + x * 4
            yield px[i], px[i + 1], px[i + 2], px[i + 3]


def background_mean(raster: Raster, band: int = None, step: int = TRIM_STEP):
    """裁边用：边缘带内**不透明**像素的平均色。

    全部透明（例如图已经去过背）时返回 None —— 调用方据此改走「只看 alpha」的路径。
    """
    if band is None:
        band = _trim_band(raster)
    total = [0, 0, 0]
    count = 0
    for r, g, b, a in _border_samples(raster, band, step):
        if a > 0:
            total[0] += r
            total[1] += g
            total[2] += b
            count += 1
    if count < OPAQUE_SAMPLE_MIN:
        return None
    return (round(total[0] / count), round(total[1] / count), round(total[2] / count))


def background_mode(raster: Raster, band: int = None, step: int = BG_STEP):
    """去背用：边缘带内**众数**颜色（只统计 alpha>128 的像素）。"""
    if band is None:
        band = _bg_band(raster)
    counts = {}
    for r, g, b, a in _border_samples(raster, band, step):
        if a > 128:
            key = (r, g, b)
            counts[key] = counts.get(key, 0) + 1
    if not counts:
        return None
    return max(counts.items(), key=lambda kv: kv[1])[0]


def compute_content_box(raster: Raster, bg_color, tolerance: int, alpha_min: int = DEFAULT_ALPHA_MIN):
    """扫描全图，返回内容包围盒 (x0, y0, x1, y1)，闭区间；全图皆背景时返回 None。"""
    w, h = raster.width, raster.height
    px = raster.pixels

    if bg_color is None:
        def is_background(i: int) -> bool:
            return px[i + 3] < alpha_min
    else:
        br, bg, bb = bg_color
        tol = tolerance
        amin = alpha_min

        def is_background(i: int) -> bool:
            return (px[i + 3] < amin
                    or abs(px[i] - br) + abs(px[i + 1] - bg) + abs(px[i + 2] - bb) <= tol)

    min_x, min_y, max_x, max_y = w, h, -1, -1
    for y in range(h):
        base = y * w * 4
        first = -1
        last = -1
        for x in range(w):
            if is_background(base + x * 4):
                continue
            if first < 0:
                first = x
            last = x
        if first < 0:
            continue
        if first < min_x:
            min_x = first
        if last > max_x:
            max_x = last
        if y < min_y:
            min_y = y
        max_y = y

    if max_x < 0:
        return None
    return (min_x, min_y, max_x, max_y)


def remove_background(raster: Raster, bg_color, tolerance: float, flood: bool = False) -> int:
    """把接近背景色的像素置为全透明，返回被镂空的像素数。

    flood=False（默认，与原工具一致）：**全局**镂空 —— 只要颜色接近背景就透明。
    flood=True：只镂空**与图像边界连通**的背景区域 —— 被线条围起来的内部白区会保留，
               能修掉原算法「浅色线稿/纸面噪点被整片吃掉」的毛病。
    """
    w, h = raster.width, raster.height
    px = raster.pixels
    br, bg, bb = bg_color
    tol2 = tolerance * tolerance

    def is_bg(i: int) -> bool:
        dr = px[i] - br
        dg = px[i + 1] - bg
        db = px[i + 2] - bb
        return dr * dr + dg * dg + db * db < tol2

    if not flood:
        cleared = 0
        for i in range(0, len(px), 4):
            if is_bg(i):
                px[i + 3] = 0
                cleared += 1
        return cleared

    visited = bytearray(w * h)
    stack = []

    def seed(p: int) -> None:
        if not visited[p] and is_bg(p * 4):
            visited[p] = 1
            stack.append(p)

    for x in range(w):
        seed(x)
        seed((h - 1) * w + x)
    for y in range(h):
        seed(y * w)
        seed(y * w + w - 1)

    cleared = 0
    while stack:
        p = stack.pop()
        px[p * 4 + 3] = 0
        cleared += 1
        x = p % w
        y = p // w
        if x > 0:
            seed(p - 1)
        if x < w - 1:
            seed(p + 1)
        if y > 0:
            seed(p - w)
        if y < h - 1:
            seed(p + w)
    return cleared


# ---------------------------------------------------------------------------
# LaTeX 片段 / 尺寸换算
# ---------------------------------------------------------------------------

def px_to_cm(px: float, dpi: float) -> float:
    return px / dpi * CM_PER_INCH


def parse_crop(text: str):
    """解析 --crop 的 'X0,Y0,X1,Y1'（闭区间，源图像素坐标）。"""
    parts = [p for p in re.split(r"[,\s]+", str(text).strip()) if p]
    if len(parts) != 4:
        raise PrepError(f"--crop 需要 4 个整数 X0,Y0,X1,Y1（闭区间），收到 {text!r}")
    try:
        vals = [int(p) for p in parts]
    except ValueError:
        raise PrepError(f"--crop 必须是整数，收到 {text!r}")
    x0, y0, x1, y1 = vals
    if x0 < 0 or y0 < 0:
        raise PrepError(f"--crop 的起点不能为负，收到 {text!r}")
    if x1 < x0 or y1 < y0:
        raise PrepError(f"--crop 要求 x1≥x0 且 y1≥y0（闭区间），收到 {text!r}")
    return (x0, y0, x1, y1)


def latex_snippet(filename: str, width_cm: float, align: str = "center") -> str:
    """生成 includegraphics 片段。

    只写**文件名**、不写路径 —— 与 gua 学案模板约定一致（`\\graphicspath` 已含 fig/）。
    align: center=居中（选择题/实验题配图） / right=flushright（解答题配图） / none=纯命令
    """
    cmd = f"\\includegraphics[width={width_cm:.2f}cm]{{{filename}}}"
    if align == "none":
        return cmd
    env = "flushright" if align == "right" else "center"
    return f"\\begin{{{env}}}\n{cmd}\n\\end{{{env}}}"


# ---------------------------------------------------------------------------
# 输入收集
# ---------------------------------------------------------------------------

_NUM_RE = re.compile(r"(\d+)")


def _natural_key(text: str):
    return tuple((1, int(t)) if t.isdigit() else (0, t.lower()) for t in _NUM_RE.split(text))


def collect_inputs(raw_inputs, recursive: bool, pillow_available: bool):
    """把「文件 / 目录」混合的输入整理成有序图片列表，并统计被跳过的文件。"""
    files = []
    skipped = {}
    for item in raw_inputs:
        path = Path(item).expanduser()
        if not path.exists():
            raise PrepError(f"输入不存在：{item}")
        if path.is_dir():
            pattern = "**/*" if recursive else "*"
            for child in path.glob(pattern):
                if not child.is_file():
                    continue
                ext = child.suffix.lower()
                if ext not in IMAGE_EXTS:
                    continue
                if not pillow_available and ext != PNG_EXT:
                    skipped[ext] = skipped.get(ext, 0) + 1
                    continue
                files.append(child)
        elif path.is_file():
            if not pillow_available and path.suffix.lower() != PNG_EXT:
                raise PrepError(
                    f"{path.name}：不是 PNG，且本机没装 Pillow，无法处理。"
                    f"可先 `sips -s format png` 转成 PNG 再试。")
            files.append(path)
        else:
            raise PrepError(f"输入既不是普通文件也不是目录：{item}")

    unique = {}
    for f in files:
        try:
            key = str(f.resolve())
        except OSError:
            key = str(f)
        unique.setdefault(key, f)
    return sorted(unique.values(), key=lambda p: _natural_key(str(p))), skipped


# ---------------------------------------------------------------------------
# 主处理
# ---------------------------------------------------------------------------

def process_one(path: Path, args) -> dict:
    """处理单张图，返回结果记录（含 warnings）。"""
    raster = load_raster(path)
    src_w, src_h = raster.width, raster.height
    warnings = []

    remove_bg_done = False
    bg_color = None
    cleared = 0
    if args.remove_bg:
        bg_color = background_mode(raster)
        if bg_color is None:
            warnings.append("边缘带没有可用的不透明像素，去背景已跳过")
        else:
            cleared = remove_background(raster, bg_color, args.bg_tolerance, flood=args.bg_flood)
            remove_bg_done = True
            ratio = cleared / (src_w * src_h)
            if ratio > 0.98:
                warnings.append(f"去背景镂空了 {ratio * 100:.1f}% 的像素，几乎整张图 —— "
                                f"阈值可能偏高，建议调低 --bg-tolerance")

    # 顺序：先去背、后裁剪。
    # 理由：裁剪先把图切到内容包围盒后，边缘带就压在内容上了，
    # 再去背会把内容色当背景统计（众数取错）→ 误镂空。反过来则很干净：
    # 去背后边界像素已透明，自动裁边退化成精确的 alpha 包围盒，更紧也更稳。
    crop_box = None
    crop_mode = None
    if args.crop is not None:
        # 显式裁剪（原工具那个可拖拽裁剪框的命令行等价物），优先级高于自动裁边
        x0, y0, x1, y1 = args.crop
        cx1 = min(x1, raster.width - 1)
        cy1 = min(y1, raster.height - 1)
        if (cx1, cy1) != (x1, y1):
            warnings.append(f"--crop 超出图像范围，右下角已夹到 ({cx1},{cy1})")
        if x0 > cx1 or y0 > cy1:
            warnings.append(f"--crop ({x0},{y0},{x1},{y1}) 完全落在 "
                            f"{raster.width}×{raster.height} 之外，本次未裁剪")
        else:
            crop_box = (x0, y0, cx1, cy1)
            if crop_box != (0, 0, raster.width - 1, raster.height - 1):
                raster = raster.sub(*crop_box)
                crop_mode = "manual"
    elif args.trim:
        trim_bg = None if remove_bg_done else background_mean(raster)
        box = compute_content_box(raster, trim_bg, args.trim_tolerance, args.alpha_min)
        if box is None:
            warnings.append("整张图都是背景色，没有可裁的边框（保持原尺寸）")
        else:
            x0, y0, x1, y1 = box
            pad = args.padding
            x0 = max(0, x0 - pad)
            y0 = max(0, y0 - pad)
            x1 = min(raster.width - 1, x1 + pad)
            y1 = min(raster.height - 1, y1 + pad)
            crop_box = (x0, y0, x1, y1)
            if (x0, y0, x1, y1) != (0, 0, src_w - 1, src_h - 1):
                raster = raster.sub(x0, y0, x1, y1)
                crop_mode = "auto"

    trim_done = crop_mode is not None

    width_px, height_px = raster.width, raster.height
    effective_dpi = None
    if args.width_cm is not None:
        # 指定宽度即确定了缩放比例，高度按宽高比推出（否则 LaTeX 里高度会失控）
        width_cm = args.width_cm
        height_cm = height_px * (args.width_cm / width_px)
        dpi_used = None
        dpi_assumed = False
        effective_dpi = round(width_px / args.width_cm * CM_PER_INCH, 2)
    else:
        dpi_used = args.dpi
        dpi_assumed = True
        width_cm = px_to_cm(width_px, args.dpi)
        height_cm = px_to_cm(height_px, args.dpi)

    if dpi_assumed and width_cm > 40:
        warnings.append(f"按 {args.dpi:g} DPI 换算得宽度 {width_cm:.2f}cm，超过常见版心宽度，"
                        f"请确认 --dpi 是否符合截图的缩放比例，或直接用 --width-cm 指定")

    data = encode_png(raster) if not args.dry_run else None

    return {
        "seq": 0,                       # 稍后统一编号
        "src": str(path),
        "file": "",                     # 稍后按最终文件名回填
        "src_width_px": src_w,
        "src_height_px": src_h,
        "width_px": width_px,
        "height_px": height_px,
        "width_cm": round(width_cm, 2),
        "height_cm": round(height_cm, 2),
        "dpi": dpi_used,
        "dpi_assumed": dpi_assumed,
        "effective_dpi": effective_dpi,
        "trimmed": trim_done,
        "crop_mode": crop_mode,
        "crop_box_inclusive": list(crop_box) if crop_box else None,
        "padding": args.padding if crop_mode == "auto" else 0,
        "bg_removed": remove_bg_done,
        "bg_color": list(bg_color) if bg_color else None,
        "bg_flood": bool(args.bg_flood and remove_bg_done),
        "cleared_px": cleared,
        "cleared_ratio": round(cleared / (src_w * src_h), 4) if remove_bg_done else 0.0,
        "bytes": len(data) if data else None,
        "warnings": warnings,
        "_raster": raster,
        "_data": data,
    }


def _unique_name(stem: str, used: set) -> str:
    candidate = f"{stem}{PNG_EXT}"
    n = 2
    while candidate.lower() in used:
        candidate = f"{stem}_{n}{PNG_EXT}"
        n += 1
    used.add(candidate.lower())
    return candidate


def run(args) -> int:
    try:
        args.dpi = float(args.dpi)
    except (TypeError, ValueError):
        raise PrepError(f"--dpi 必须是正数，收到 {args.dpi!r}")
    if args.dpi <= 0:
        raise PrepError(f"--dpi 必须大于 0，收到 {args.dpi}")
    if args.padding < 0:
        raise PrepError(f"--padding 不能为负，收到 {args.padding}")
    if args.trim_tolerance < 0 or args.bg_tolerance < 0:
        raise PrepError("容差不能为负")
    if args.width_cm is not None and args.width_cm <= 0:
        raise PrepError(f"--width-cm 必须大于 0，收到 {args.width_cm}")
    if args.bg_flood and not args.remove_bg:
        raise PrepError("--bg-flood 需要与 --remove-bg 一起使用")
    if args.crop is not None:
        args.crop = parse_crop(args.crop)

    pillow = pillow_module()
    files, skipped = collect_inputs(args.inputs, args.recursive, pillow is not None)
    if not files:
        detail = "，".join(f"{k}×{v}" for k, v in sorted(skipped.items()))
        extra = f"（非 PNG 被跳过：{detail}，因为本机没装 Pillow）" if detail else ""
        raise PrepError(f"没有找到可处理的图片{extra}")

    # 单图专属参数：统一按「解析后的图片数」判定（而不是原始输入个数），
    # 否则「同一张图传两次」会被去重成 1 张，却仍被当成批量而报错。
    if len(files) != 1:
        if args.name:
            raise PrepError(f"--name 只在单个输入时可用（当前解析出 {len(files)} 张图）")
        if args.width_cm is not None:
            raise PrepError(f"--width-cm 只在单个输入时可用（当前解析出 {len(files)} 张图；"
                            f"各图尺寸不同，统一宽度会失真）")

    # 输出基准目录：目录输入 → 放进该目录下的 prep/；文件输入 → 放进同级 prep/
    first_raw = Path(args.inputs[0]).expanduser()
    base = first_raw if first_raw.is_dir() else first_raw.parent
    out_dir = Path(args.out_dir).expanduser() if args.out_dir else base / "prep"

    # ---- 全部处理完再落盘：任何一张失败都不会留下半套产物 ----
    records = []
    for path in files:
        records.append(process_one(path, args))

    used_names = set()
    for idx, rec in enumerate(records, start=1):
        rec["seq"] = idx
        stem = args.name if args.name else f"{Path(rec['src']).stem}_prep"
        rec["file"] = _unique_name(stem, used_names)
        rec["latex"] = latex_snippet(rec["file"], rec["width_cm"], args.align)
        rec["out_path"] = str(out_dir / rec["file"])

    written = []
    preview_path = None
    if not args.dry_run:
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise PrepError(f"无法创建输出目录 {out_dir}：{exc.strerror or exc}")

        try:
            for rec in records:
                target = out_dir / rec["file"]
                if target.is_dir():
                    raise PrepError(f"输出路径被同名目录占用：{target}")
                if args.skip_existing and target.exists():
                    rec["skipped_existing"] = True
                    continue
                tmp = target.with_name(target.name + ".part")
                try:
                    tmp.write_bytes(rec["_data"])
                    os.replace(tmp, target)
                except OSError as exc:
                    tmp.unlink(missing_ok=True)
                    raise PrepError(f"写入失败 {target}：{exc.strerror or exc}")
                written.append(target)
                rec["skipped_existing"] = False

            if args.preview:
                preview_path = out_dir / "prep_图片预览.html"
                tmp = preview_path.with_name(preview_path.name + ".part")
                tmp.write_text(build_preview(records, args), encoding="utf-8")
                os.replace(tmp, preview_path)
                written.append(preview_path)
        except Exception:
            for p in written:                       # 回滚本次已写出的产物，不留残渣
                try:
                    p.unlink()
                except OSError:
                    pass
            raise

    counts = {
        "total": len(records),
        "trimmed": sum(1 for r in records if r["trimmed"]),
        "bg_removed": sum(1 for r in records if r["bg_removed"]),
        "unchanged": sum(1 for r in records if not r["trimmed"] and not r["bg_removed"]),
        "warned": sum(1 for r in records if r["warnings"]),
        "skipped_non_png": sum(skipped.values()),
    }

    payload = {
        "ok": True,
        "tool": TOOL,
        "version": VERSION,
        "out_dir": str(out_dir),
        "preview_html": str(preview_path) if preview_path else None,
        "dry_run": bool(args.dry_run),
        "options": {
            "trim": args.trim,
            "crop": list(args.crop) if args.crop else None,
            "remove_bg": args.remove_bg,
            "bg_flood": bool(args.bg_flood),
            "padding": args.padding,
            "trim_tolerance": args.trim_tolerance,
            "bg_tolerance": args.bg_tolerance,
            "alpha_min": args.alpha_min,
            "dpi": args.dpi,
            "width_cm": args.width_cm,
            "align": args.align,
        },
        "counts": counts,
        "images": [{k: v for k, v in r.items() if not k.startswith("_")} for r in records],
        "note": ("宽度由像素按 DPI 换算而来，DPR 假设见 dpi/dpi_assumed 字段；"
                 "要精确物理宽度请用 --width-cm 指定。"),
    }

    if args.json:
        json.dump(payload, sys.stdout, ensure_ascii=False, indent=2)
        sys.stdout.write("\n")
    elif not args.quiet:
        print_report(payload, records, skipped)
    return EXIT_OK


def print_report(payload, records, skipped) -> None:
    counts = payload["counts"]
    print(f"{TOOL} v{VERSION}")
    opts = payload["options"]
    if opts["crop"]:
        mode = [f"手动裁剪 {'(' + ','.join(str(v) for v in opts['crop']) + ')'}"]
    elif opts["trim"]:
        mode = ["自动裁边"]
    else:
        mode = ["不裁边"]
    if opts["remove_bg"]:
        mode.append("去背景" + ("(连通域)" if opts["bg_flood"] else ""))
    print(f"模式：{' + '.join(mode)}    对齐：{opts['align']}")
    print(f"输入 {counts['total']} 张 → 裁边 {counts['trimmed']} / 去背 {counts['bg_removed']}"
          f" / 原样 {counts['unchanged']}"
          + (f" / 跳过非 PNG {counts['skipped_non_png']} 张" if counts["skipped_non_png"] else ""))
    print(f"输出目录：{payload['out_dir']}"
          + ("    [dry-run，未落盘]" if payload["dry_run"] else ""))
    if skipped:
        detail = "、".join(f"{k} {v} 张" for k, v in sorted(skipped.items()))
        print(f"  （已跳过非 PNG：{detail}；装 Pillow 后可处理）")
    print()

    for rec in records:
        flag = "✔" if (rec["trimmed"] or rec["bg_removed"]) else "·"
        size = f"{rec['src_width_px']}×{rec['src_height_px']}"
        if rec["trimmed"]:
            size += f" → {rec['width_px']}×{rec['height_px']}"
        note = " [保留原文件]" if rec.get("skipped_existing") else ""
        print(f"  {flag} {rec['file']}{note}")
        print(f"      {size}px   {rec['width_cm']:.2f}cm × {rec['height_cm']:.2f}cm"
              f"   {'(宽度为 DPI 换算值)' if rec['dpi_assumed'] else '(指定宽度)'}")
        if rec["crop_box_inclusive"]:
            x0, y0, x1, y1 = rec["crop_box_inclusive"]
            if rec["crop_mode"] == "manual":
                print(f"      手动裁剪到 (x0,y0,x1,y1) = ({x0},{y0},{x1},{y1}) 闭区间")
            elif rec["crop_mode"] == "auto":
                print(f"      自动裁掉边框，保留 (x0,y0,x1,y1) = ({x0},{y0},{x1},{y1}) 闭区间")
            else:
                print(f"      无需裁边（内容已贴边，{x1 - x0 + 1}×{y1 - y0 + 1}）")
        if rec["bg_removed"]:
            print(f"      背景色 RGB{tuple(rec['bg_color'])}  镂空 {rec['cleared_ratio'] * 100:.1f}%")
        for warn in rec["warnings"]:
            print(f"      ⚠ {warn}")
        print(f"      {rec['latex'].replace(chr(10), ' ')}")

    if payload["preview_html"]:
        print(f"\n预览页：{payload['preview_html']}")


# ---------------------------------------------------------------------------
# 预览页
# ---------------------------------------------------------------------------

_PREVIEW_CSS = """
*{box-sizing:border-box}
body{margin:0;padding:24px;background:#f8fafc;color:#0f172a;
 font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
h1{margin:0 0 4px;font-size:20px;color:#1E3A5F}
.sub{color:#64748b;font-size:13px;margin-bottom:18px}
.bar{position:sticky;top:0;z-index:9;display:flex;flex-wrap:wrap;gap:8px;align-items:center;
 padding:12px 14px;margin-bottom:18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;
 box-shadow:0 1px 3px rgba(15,23,42,.06)}
.bar b{color:#1E3A5F;margin-right:4px}
button{font:inherit;padding:5px 12px;border:1px solid #cbd5e1;background:#fff;border-radius:6px;
 cursor:pointer;color:#334155;transition:.15s}
button:hover{border-color:#1E3A5F;color:#1E3A5F}
button.on{background:#1E3A5F;border-color:#1E3A5F;color:#fff}
button.primary{background:#C9A961;border-color:#C9A961;color:#3b2f10;font-weight:600}
button.primary:hover{background:#bd9b4e;color:#3b2f10}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(340px,1fr))}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;
 display:flex;flex-direction:column;box-shadow:0 1px 3px rgba(15,23,42,.05)}
.thumb{height:190px;display:flex;align-items:center;justify-content:center;padding:10px;
 background:repeating-conic-gradient(#eef2f7 0 25%,#fff 0 50%) 0 0/18px 18px}
.thumb img{max-width:100%;max-height:100%;object-fit:contain;
 border:1px solid #e2e8f0;background:#fff}
.meta{padding:10px 12px 0;font-size:12px;color:#475569}
.meta .name{font:600 13px/1.4 ui-monospace,Menlo,monospace;color:#0f172a;
 word-break:break-all;margin-bottom:2px}
.meta .row{color:#64748b}
.tag{display:inline-block;padding:0 6px;margin-right:4px;border-radius:4px;
 background:#eef2f7;color:#334155;font-size:11px}
pre{margin:10px 12px;padding:9px 10px;background:#f1f5f9;border:1px solid #e2e8f0;
 border-radius:6px;font:12px/1.5 ui-monospace,Menlo,monospace;color:#1E3A5F;
 white-space:pre-wrap;word-break:break-all}
.acts{display:flex;gap:6px;padding:0 12px 12px;flex-wrap:wrap}
.acts button{font-size:12px;padding:3px 9px}
.warn{margin:0 12px 10px;padding:7px 10px;border-radius:6px;background:#fff7ed;
 border:1px solid #fed7aa;color:#9a3412;font-size:12px}
.toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);padding:9px 18px;
 border-radius:20px;background:#0f172a;color:#fff;font-size:13px;opacity:0;
 transition:.25s;pointer-events:none;z-index:99}
.toast.show{opacity:1}
"""

_PREVIEW_JS = """
function flash(msg){var t=document.getElementById('toast');t.textContent=msg;
 t.classList.add('show');clearTimeout(window._tt);window._tt=setTimeout(function(){
 t.classList.remove('show');},1400);}
function copyText(text){
 if(navigator.clipboard&&window.isSecureContext){
   navigator.clipboard.writeText(text).then(function(){flash('已复制');},function(){fallback(text);});
 }else{fallback(text);}
}
function fallback(text){
 var ta=document.createElement('textarea');ta.value=text;
 ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);
 ta.select();var ok=false;
 try{ok=document.execCommand('copy');}catch(e){ok=false;}
 document.body.removeChild(ta);
 if(ok){flash('已复制');}else{flash('复制失败，请手动选中后 Cmd+C');}
}
function snippetFor(i,align){
 var el=document.getElementById('raw-'+i);
 var cmd=el.textContent.trim();
 if(align==='none'){return cmd;}
 var env=(align==='right')?'flushright':'center';
 return '\\\\begin{'+env+'}\\n'+cmd+'\\n\\\\end{'+env+'}';
}
function refresh(i){
 var align=(document.querySelector('.align-btn.on')||{dataset:{align:'center'}}).dataset.align;
 document.getElementById('code-'+i).textContent=snippetFor(i,align);
}
function setAlign(align){
 document.querySelectorAll('.align-btn').forEach(function(b){
   b.classList.toggle('on',b.dataset.align===align);});
 document.querySelectorAll('.card').forEach(function(c){refresh(c.dataset.i);});
}
function copyOne(i){
 copyText(document.getElementById('code-'+i).textContent);
}
function copyAll(){
 var align=(document.querySelector('.align-btn.on')||{dataset:{align:'center'}}).dataset.align;
 var out=[];
 document.querySelectorAll('.card').forEach(function(c){
   var i=c.dataset.i;
   out.push('% '+document.getElementById('name-'+i).textContent);
   out.push(snippetFor(i,align));out.push('');});
 copyText(out.join('\\n'));
}
"""


def build_preview(records, args) -> str:
    cards = []
    for rec in records:
        i = rec["seq"]
        info = [
            f"{rec['width_px']}×{rec['height_px']} px",
            f"{rec['width_cm']:.2f} × {rec['height_cm']:.2f} cm"
            + ("" if rec["dpi_assumed"] else "（指定）"),
        ]
        if rec["dpi_assumed"]:
            info.append(f"按 {rec['dpi']:g} DPI 换算")
        tags = []
        if rec["crop_mode"] == "auto":
            x0, y0, x1, y1 = rec["crop_box_inclusive"]
            tags.append(f"<span class=\"tag\">自动裁边 {x1 - x0 + 1}×{y1 - y0 + 1}</span>")
        elif rec["crop_mode"] == "manual":
            x0, y0, x1, y1 = rec["crop_box_inclusive"]
            tags.append(f"<span class=\"tag\">手动裁剪 {x1 - x0 + 1}×{y1 - y0 + 1}</span>")
        if rec["bg_removed"]:
            tags.append("<span class=\"tag\">已去背</span>"
                        + ("<span class=\"tag\">连通域</span>" if rec["bg_flood"] else ""))
        if rec["padding"]:
            tags.append(f"<span class=\"tag\">留边 {rec['padding']}px</span>")
        if not tags:
            tags.append("<span class=\"tag\">未改动</span>")

        warns = "".join(f"<div class=\"warn\">⚠ {html.escape(w)}</div>" for w in rec["warnings"])
        raw_cmd = f"\\includegraphics[width={rec['width_cm']:.2f}cm]{{{rec['file']}}}"

        cards.append(f"""
  <div class="card" data-i="{i}">
    <div class="thumb"><img src="{html.escape(rec['file'])}" alt="" loading="lazy"></div>
    <div class="meta">
      <div class="name" id="name-{i}">{html.escape(rec['file'])}</div>
      <div class="row">{' · '.join(info)}</div>
      <div class="row" style="margin-top:4px">{''.join(tags)}</div>
    </div>
    {warns}
    <pre id="code-{i}">\\begin{{center}}
{html.escape(raw_cmd)}
\\end{{center}}</pre>
    <span style="display:none" id="raw-{i}">{html.escape(raw_cmd)}</span>
    <div class="acts">
      <button onclick="setAlign(this.dataset.align)" data-align="center" class="align-btn on">居中</button>
      <button onclick="setAlign(this.dataset.align)" data-align="right" class="align-btn">右对齐</button>
      <button onclick="setAlign(this.dataset.align)" data-align="none" class="align-btn">纯命令</button>
      <button class="primary" style="margin-left:auto" onclick="copyOne({i})">复制</button>
    </div>
  </div>""")

    counts = {
        "total": len(records),
        "trimmed": sum(1 for r in records if r["trimmed"]),
        "bg_removed": sum(1 for r in records if r["bg_removed"]),
    }
    align_default = args.align

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>gua-image-prep 预览</title>
<style>{_PREVIEW_CSS}</style>
</head>
<body>
<h1>图片预处理结果</h1>
<div class="sub">
  {TOOL} v{VERSION} · 共 {counts['total']} 张 · 裁边 {counts['trimmed']} · 去背景 {counts['bg_removed']}
  <br>宽度由像素按 DPI 换算，仅供排版起点参考；要精确物理宽度请重新跑一次并加 <code>--width-cm</code>。
</div>
<div class="bar">
  <b>片段对齐</b>
  <button class="align-btn{" on" if align_default == "center" else ""}" data-align="center" onclick="setAlign('center')">居中（选择题/实验题）</button>
  <button class="align-btn{" on" if align_default == "right" else ""}" data-align="right" onclick="setAlign('right')">右对齐（解答题）</button>
  <button class="align-btn{" on" if align_default == "none" else ""}" data-align="none" onclick="setAlign('none')">纯命令</button>
  <button class="primary" style="margin-left:auto" onclick="copyAll()">复制全部片段</button>
</div>
<div class="grid">{''.join(cards)}
</div>
<div class="toast" id="toast"></div>
<script>{_PREVIEW_JS}</script>
</body>
</html>
"""


def probe_report() -> int:
    Image = pillow_module()
    print(f"{TOOL} v{VERSION} 环境自检")
    print(f"  Python        : {sys.version.split()[0]}  ({sys.executable})")
    if Image is None:
        print("  Pillow        : 未安装 → 只能处理 PNG")
    else:
        print(f"  Pillow        : {getattr(Image, '__version__', '?')} → 额外支持 JPEG/BMP/TIFF/WebP/GIF")
    print(f"  标准库编码    : PNG（RGBA8，zlib level 9，不做行滤波）")
    print(f"  PNG 解码能力  : 颜色类型 0/2/3/4/6，位深 1/2/4/8/16，全部 5 种行滤波")
    print(f"  不支持        : Adam7 交错 PNG（回落 Pillow）、矢量图（EMF/WMF/SVG）")
    return EXIT_OK


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

class _Parser(argparse.ArgumentParser):
    """把 argparse 自己的用法错误也归到退出码 1，免得出现「2 有歧义」。"""

    def error(self, message):
        self.print_usage(sys.stderr)
        print(f"{TOOL}: 错误：{message}", file=sys.stderr)
        raise SystemExit(EXIT_INPUT)


def build_parser() -> argparse.ArgumentParser:
    p = _Parser(
        prog=TOOL,
        description="截图图片预处理：裁空白边框（默认开）、去背景（可选），"
                    "并给出 LaTeX 可直接引用的厘米宽度与 includegraphics 片段。",
        epilog="示例：\n"
               "  %(prog)s 截图1.png 截图2.png\n"
               "  %(prog)s ./shots -r -o ./fig\n"
               "  %(prog)s 图.png --remove-bg --bg-flood --align right\n"
               "  %(prog)s 图.png --json > _prep.json\n",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("inputs", nargs="*", help="图片文件或目录（可多个）")
    p.add_argument("-o", "--out-dir", help="输出目录（默认：<输入所在目录>/prep）")
    p.add_argument("-n", "--name", help="输出主名（仅单个输入时可用，自动加 .png）")
    p.add_argument("-r", "--recursive", action="store_true", help="目录输入时递归查找")

    g = p.add_argument_group("处理动作")
    g.add_argument("--trim", action=argparse.BooleanOptionalAction, default=True,
                   help="裁掉空白边框（默认开；用 --no-trim 关闭）")
    g.add_argument("--remove-bg", action="store_true", help="去除背景（转透明，默认关）")
    g.add_argument("--bg-flood", action="store_true",
                   help="去背景时只镂空与边界连通的部分（保护被线条围住的内部白区）")
    g.add_argument("--padding", type=int, default=0,
                   help="裁边后四边各留 N 像素呼吸位（默认 0，与原工具一致）")
    g.add_argument("--crop", metavar="X0,Y0,X1,Y1", default=None,
                   help="显式裁剪区域（源图像素坐标，闭区间，如 10,8,29,27）。"
                        "给了它就**跳过自动裁边** —— 相当于原工具那个可拖拽的手动裁剪框")
    g.add_argument("--trim-tolerance", type=int, default=DEFAULT_TRIM_TOLERANCE,
                   help=f"裁边判背景的曼哈顿距离阈值（默认 {DEFAULT_TRIM_TOLERANCE}）")
    g.add_argument("--bg-tolerance", type=float, default=DEFAULT_BG_TOLERANCE,
                   help=f"去背判背景的欧氏距离阈值（默认 {DEFAULT_BG_TOLERANCE:g}）")
    g.add_argument("--alpha-min", type=int, default=DEFAULT_ALPHA_MIN,
                   help=f"alpha 低于此值即视为背景（默认 {DEFAULT_ALPHA_MIN}）")

    s = p.add_argument_group("尺寸与片段")
    s.add_argument("--dpi", default=DEFAULT_DPI, type=float,
                   help=f"像素→厘米的换算基准 DPI（默认 {DEFAULT_DPI:g}，即原工具的隐含假设）")
    s.add_argument("--width-cm", type=float, default=None,
                   help="直接指定 LaTeX 宽度(cm)，覆盖 --dpi（仅单个输入时可用）")
    s.add_argument("--align", choices=("center", "right", "none"), default="center",
                   help="片段对齐方式：center 居中 / right 右对齐 / none 纯命令（默认 center）")

    o = p.add_argument_group("输出")
    o.add_argument("--preview", action=argparse.BooleanOptionalAction, default=True,
                   help="生成预览页 HTML（默认开）")
    o.add_argument("--skip-existing", action="store_true", help="输出文件已存在则跳过")
    o.add_argument("--dry-run", action="store_true", help="只算不写，报告将产生什么")
    o.add_argument("-j", "--json", action="store_true",
                   help="输出机器可读 JSON 到 stdout（优先级高于 --quiet）")
    o.add_argument("--quiet", action="store_true", help="静默，只保留错误信息")
    o.add_argument("--probe", action="store_true", help="打印环境自检后退出")

    p.add_argument("--version", action="version", version=f"{TOOL} {VERSION}")
    return p


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.probe:
        return probe_report()
    if not args.inputs:
        parser.print_help()
        return EXIT_INPUT
    try:
        return run(args)
    except PrepError as exc:
        print(f"{TOOL}: 错误：{exc}", file=sys.stderr)
        return EXIT_INPUT
    except KeyboardInterrupt:
        print(f"{TOOL}: 已中断", file=sys.stderr)
        return EXIT_INTERNAL
    except Exception as exc:  # noqa: BLE001 —— 兜底，不把堆栈糊到用户脸上
        print(f"{TOOL}: 内部错误：{type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_INTERNAL


if __name__ == "__main__":
    sys.exit(main())
