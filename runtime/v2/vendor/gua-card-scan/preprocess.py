#!/usr/bin/env python3
"""题卡扫描端 · 预处理管线（M2）

把扫描/拍照得到的题卡图，还原成「可送给 AI 判分的标准件」：

  输入  扫描图 / 拍照图 / 多页 PDF
  输出  ① cells/<名>-<题>-<页>-<类型>.jpg   答区裁块（AI 判分的实际输入）
        ② manifest.json      题号、题库 ID、页、答区矩形、学号、质量指标
        ③ pages/<名>.png     归一化整页（可选，--keep-pages 才存，人工抽查用）

几何链路（全确定性，不含 AI）：
  四角定位块（3 方 1 圆）→ 四点单应 → 归一化到 210×297mm 画布
  → 在画布上解二维码（此时无透视，解码成功率最高）
  → 按二维码登记的答区矩形直接裁

二维码协议：KC1|题号|题库ID|页|Q或A|x0,y0,x1,y1|纸幅mm            （旧卡，学号 4 位）
            KC3|同上|自评1/0                                          （新卡：学号 9 位 + 5mm 自评方框）
            KC2|同上|自评1/0                                          （上一版：学号 9 位 + 扁自评条）
  x0,y0,x1,y1 是「卡坐标」：原点 = 左上定位块中心，x 过右上块，y 过左下块。

用法：
  python3 preprocess.py --in scan.pdf --out out/批次
  python3 preprocess.py --in photos/ --out out/批次          # 一整叠照片
  python3 preprocess.py --in p01.png --dpi 300 --debug
  python3 preprocess.py --in scan.pdf --out out/批次 --keep-pages   # 人工核对时才存整页
  python3 preprocess.py --in scan.pdf --out out/批次 --layout 出卡报告/report.json  # 查漏页
"""
import argparse
import json
import os
import re
import subprocess
import sys

import numpy as np
from scipy import ndimage
from PIL import Image

# ---------------- 版面常量（须与 guaCard.cls 一致）----------------
MARK_OFFSET_MM = 13.0          # 定位块中心距纸边（\CardMarkOffsetX/Y）
PAPER_W_MM, PAPER_H_MM = 210.0, 297.0
# 卡坐标下的四个块心：原点在 NW
MARK_LOCAL = {                 # name -> (x_mm, y_mm)
    "NW": (0.0, 0.0),
    "NE": (PAPER_W_MM - 2 * MARK_OFFSET_MM, 0.0),
    "SW": (0.0, PAPER_H_MM - 2 * MARK_OFFSET_MM),
    "SE": (PAPER_W_MM - 2 * MARK_OFFSET_MM, PAPER_H_MM - 2 * MARK_OFFSET_MM),
}
MARK_SIZE_MM = 7.0             # 块边长
CROP_PAD_MM = 2.5              # 答区裁块向外留白（吸收 1–2mm 坐标误差）
DARK = 120                     # 二值化阈值（扫描件对比度高，固定阈值足够；拍照再调）

# 增白（背景白化）参数
ENH_TRIGGER = 240.0            # 纸面中位灰度 < 此值 → 判为「偏灰」，auto 模式下自动增白
                               # （实测：平板扫描 254、手机自带增强 254、手机原片 203–213）
ENH_WIN_MM = 25.0              # 纸白场估计窗口（≈ 最大深色实体；二维码 26mm 内部一半是白模块，80 分位仍取到白）
ENH_PCT = 80                   # 窗口内的纸白分位

# 产物存储策略（2026-11-15 定：①③组合）
# ① 默认**不存**归一化整页：AI 只用裁块，整页只供人工抽查，用 --keep-pages 才存。
#    增白后整页 PNG 达 1.1–1.7MB/页（纸纹拉开、熵上升），50 人份约 1GB，没必要常留。
# ③ 裁块默认存 JPEG q90 + 4:4:4 无色度抽样：手写与虚线是高频细节，抽样会糊边。
#    实测体积约为 PNG 的 1/6，而判分用的是灰度笔画，肉眼无可辨差异。
CELL_FMT = "jpg"               # jpg | png
CELL_QUALITY = 90


# ---------------- 图像读写 ----------------
def load_pages(path):
    """读图 / PDF / 目录，返回 [(页标签, 灰度 ndarray, 源 dpi), ...]

    目录：按文件名自然序读入全部图片（手机连拍导出的 p1,p2,…,p10 不会排成 p1,p10,p2）。

    PDF 分两种：
      · 整页扫描件（一张图铺满整页）→ 抽原图，不重采样，保住墨迹细节；
      · 矢量排版页（题卡本身就是这样，页里还嵌着题目配图）→ 按 300dpi 渲染。

    判据必须是「图占页面面积的比例」，不能是「页面里有没有图」：
    题卡 Q 页嵌着 fig/q1.png，按「有图就抽」会把那张配图当成整页扫进来，
    于是定位块一个都找不到（实测 5 页里 3 页 Q 全挂）。
    """
    if os.path.isdir(path):
        exts = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp")
        files = [f for f in os.listdir(path) if f.lower().endswith(exts)]
        if not files:
            raise SystemExit(f"--in 目录里没有图片：{path}")

        def natkey(s):                       # p2 < p10
            return [int(t) if t.isdigit() else t.lower()
                    for t in re.split(r"(\d+)", s)]
        files.sort(key=natkey)
        out = []
        for f in files:
            out.extend(load_pages(os.path.join(path, f)))
        return out
    if path.lower().endswith(".pdf"):
        import pymupdf
        doc = pymupdf.open(path)
        out = []
        for i, page in enumerate(doc, 1):
            info = page.get_image_info(xrefs=True)
            best, cov = None, 0.0
            if info:
                pa = max(page.rect.width * page.rect.height, 1.0)
                for d in info:
                    x0, y0, x1, y1 = d["bbox"]
                    c = max((x1 - x0) * (y1 - y0), 0.0) / pa
                    if c > cov:
                        best, cov = d, c
            if best is not None and cov >= 0.85:       # 铺满整页：就是扫描件本体
                pix = pymupdf.Pixmap(doc, best["xref"])
                if pix.n > 1:
                    pix = pymupdf.Pixmap(pymupdf.csGRAY, pix)
                src_dpi = pix.width / page.rect.width * 72.0
            else:                                      # 矢量页（含题目配图）：整体渲染
                pix = page.get_pixmap(dpi=300, colorspace=pymupdf.csGRAY)
                src_dpi = 300.0
            arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, -1)
            out.append((f"{os.path.basename(path)[:-4]}-p{i:02d}", arr[:, :, 0].copy(), src_dpi))
        return out
    im = Image.open(path)
    arr = np.asarray(im.convert("L"), dtype=np.uint8)
    src_dpi = None
    try:                                               # 有 dpi 元数据就信它（决定增白窗口的实际尺寸）
        d0 = im.info.get("dpi")
        if d0 and d0[0] and 72 <= float(d0[0]) <= 1200:
            src_dpi = float(d0[0])
    except Exception:
        pass
    return [(os.path.splitext(os.path.basename(path))[0], arr, src_dpi)]


# ---------------- 增白（背景白化）----------------
def contrast_span(gray):
    """p99 - p1：衡量「纸白到墨黑」的跨度，用于记录，不作为触发判据。"""
    lo, hi = np.percentile(gray, (1, 99))
    return float(hi - lo)


def paper_level(gray):
    """纸面灰度水平（中位）。整页大半是白纸，中位数就是纸白。

    用它当触发判据比 contrast_span 稳：有配图的页 p1 很低、span 会被拉大，
    实测 card3 带图那页 span=185 反而超过 card2 的 186，判据会失效。
    实测三档分离清楚：平板扫描 254、手机自带增强 254、手机原片 203–213。
    """
    return float(np.percentile(gray, 50))


def flatten(gray, dpi, win_mm=ENH_WIN_MM, pct=ENH_PCT, ds=8):
    """背景白化：估一张局部「纸白场」，相除归一。

    为什么不直接做全局对比度拉伸：拉伸是**加**增益，纸纤维纹理会被同步放大成
    满屏噪点（实测纸面局部 std 6.0 → 22.1，Laplacian 方差 111 → 902），虚线也变粗变脏。
    除法只按局部纸白成比例压缩，纸纹起伏被同一个分母吸收，实测 std 6.0 → 6.5。

    只改灰度，不动几何，因此不影响定位块/二维码的相对位置。

    Args:
        gray: 灰度图（任意 dpi）
        dpi: 源分辨率，用于把 win_mm 换成像素
        win_mm: 纸白场估计窗口（窗口内必须有足够的纸面像素）
        pct: 窗口内取哪个分位当纸白（80 分位：压掉笔画/线条，取到纸面）
        ds: 降采样倍数（背景是低频场，1/8 足够，可把 percentile_filter 提速 64 倍）
    """
    ppm = dpi / 25.4
    small = gray[::ds, ::ds].astype(np.float32)
    k = max(3, int(win_mm * ppm / ds) | 1)
    bg = ndimage.percentile_filter(small, pct, size=k, mode="nearest")
    bg = ndimage.zoom(bg, (gray.shape[0] / bg.shape[0], gray.shape[1] / bg.shape[1]),
                      order=1)[:gray.shape[0], :gray.shape[1]]
    return np.clip(gray.astype(np.float32) * 255.0 / np.maximum(bg, 1.0),
                   0, 255).astype(np.uint8)


def enhance_page(gray, dpi, mode="auto"):
    """按 mode 决定是否增白。返回 (图, 记录)。

    auto：仅当纸面偏灰（中位 < ENH_TRIGGER）时增白 —— 手机直出、曝光不足的照片会触发；
          已经够白的（扫描件、手机自带增强）原样不动，避免二次处理引入伪影。
    on  ：强制增白；off：不动。
    """
    white, span = paper_level(gray), contrast_span(gray)
    info = dict(mode=mode, paper_in=round(white, 1), span_in=round(span, 1))
    if mode == "off" or (mode == "auto" and white >= ENH_TRIGGER):
        info["applied"] = False
        return gray, info
    out = flatten(gray, dpi)
    info.update(applied=True, paper_out=round(paper_level(out), 1),
                span_out=round(contrast_span(out), 1))
    return out, info


# ---------------- 定位块 ----------------
def detect_marks(gray):
    """角窗内按「形状 + 尺寸」找定位块。不取最大连通域——二维码面积比块大。

    三重过滤：宽高比 0.75–1.33、面积 0.35–2.6×期望、充盈度 ≥0.68
    （方 1.00 / 圆 0.785，二维码碎块远低于此）
    """
    H, W = gray.shape
    ppm = W / PAPER_W_MM
    exp_area = (MARK_SIZE_MM * ppm) ** 2
    mask = gray < DARK
    wins = {
        "NW": (0, int(H * .20), 0, int(W * .20)),
        "NE": (0, int(H * .20), int(W * .80), W),
        "SW": (int(H * .80), H, 0, int(W * .20)),
        "SE": (int(H * .80), H, int(W * .80), W),
    }
    corner = {"NW": "tl", "NE": "tr", "SW": "bl", "SE": "br"}
    out = {}
    for k, (y0, y1, x0, x1) in wins.items():
        lab, n = ndimage.label(mask[y0:y1, x0:x1])
        if n == 0:
            continue
        cands = []
        for i, sl in enumerate(ndimage.find_objects(lab), 1):
            if sl is None:
                continue
            h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
            if h < 8 or w < 8 or not (0.72 <= h / w <= 1.39):
                continue
            area = float((lab[sl] == i).sum())
            if not (0.30 * exp_area <= area <= 3.0 * exp_area):
                continue
            fill = area / (h * w)
            if fill < 0.66:
                continue
            # 块心用二值重心（亚像素），不用包围盒中心：墨粉扩散不均匀时盒心会偏 1–2px，
            # 4 个块心各偏 1px，整个画布就会被拉斜 0.3mm。重心实测稳定在 ±0.2px。
            m_sub = (lab[sl] == i)
            ys, xs = np.nonzero(m_sub)
            cy = sl[0].start + ys.mean() + y0
            cx = sl[1].start + xs.mean() + x0
            # 离该角越近越可能是块
            d = {"tl": np.hypot(cx, cy), "tr": np.hypot(W - cx, cy),
                 "bl": np.hypot(cx, H - cy), "br": np.hypot(W - cx, H - cy)}[corner[k]]
            cands.append((d, dict(cx=cx, cy=cy, w=w, h=h, area=area, fill=fill)))
        if cands:
            cands.sort(key=lambda t: t[0])
            out[k] = cands[0][1]
    return out


def orient_by_shape(marks):
    """用「3 方 1 圆」判读方向，返回 (正向块字典, 旋转度数) 或 (None, 原因)。

    设计：NW/NE/SW 方形、SE 圆形。圆在哪，右下就在哪。
    """
    if len(marks) != 4:
        return None, f"只找到 {len(marks)}/4 个定位块"
    round_at = [k for k, v in marks.items() if v["fill"] < 0.90]
    if len(round_at) != 1:
        return None, f"圆形块识别不唯一（充盈<0.90 的有 {round_at}）"
    r = round_at[0]
    # 圆在 SE 说明方向对；在 SW/NW/NE 说明图被转了
    rot = {"SE": 0, "SW": 90, "NW": 180, "NE": 270}[r]
    names_cw = ["NW", "NE", "SE", "SW"]           # 顺时针顺序
    if rot:
        # 图像顺时针转 rot 度后，圆才回到 SE
        idx = names_cw.index(r)
        shift = (names_cw.index("SE") - idx) % 4
        new = {}
        for k, v in marks.items():
            new[names_cw[(names_cw.index(k) + shift) % 4]] = v
        marks = new
    return marks, rot


# ---------------- 单应 ----------------
def homography(src, dst):
    """4 组对应点求单应（8 个未知数，h33=1）。src/dst: [(x,y)×4]"""
    A, b = [], []
    for (x, y), (u, v) in zip(src, dst):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.append(u)
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y]); b.append(v)
    h = np.linalg.lstsq(np.asarray(A, float), np.asarray(b, float), rcond=None)[0]
    return np.append(h, 1.0).reshape(3, 3)


def normalize_page(gray, marks, dpi):
    """四点单应 → 210×297mm 标准画布（纸坐标原点 = 纸左上角）。

    返回 (画布 uint8, 变换矩阵 H[卡mm→原px], 倾斜角deg, 块尺寸统计)
    """
    src = [(marks[k]["cx"], marks[k]["cy"]) for k in ("NW", "NE", "SW", "SE")]
    dst = [MARK_LOCAL[k] for k in ("NW", "NE", "SW", "SE")]
    H = homography(dst, src)                       # 卡坐标 mm → 原图像素

    W = int(round(PAPER_W_MM / 25.4 * dpi))
    Hh = int(round(PAPER_H_MM / 25.4 * dpi))
    u, v = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(Hh, dtype=np.float32))
    # 画布像素 → 纸坐标 mm → 卡坐标 mm（减 13）→ 原图像素
    xm = (u + 0.5) * 25.4 / dpi - MARK_OFFSET_MM
    ym = (v + 0.5) * 25.4 / dpi - MARK_OFFSET_MM
    den = H[2, 0] * xm + H[2, 1] * ym + H[2, 2]
    sx = (H[0, 0] * xm + H[0, 1] * ym + H[0, 2]) / den
    sy = (H[1, 0] * xm + H[1, 1] * ym + H[1, 2]) / den
    canvas = ndimage.map_coordinates(gray.astype(np.float32), [sy, sx], order=1,
                                     mode="constant", cval=255.0).astype(np.uint8)

    # 倾斜角：NW→NE 连线在原图上的倾角
    skew = float(np.degrees(np.arctan2(marks["NE"]["cy"] - marks["NW"]["cy"],
                                       marks["NE"]["cx"] - marks["NW"]["cx"])))
    # 校验：四块在画布上的实测位置 vs 理论
    px_per_mm = dpi / 25.4
    meas = {}
    for k in ("NW", "NE", "SW", "SE"):
        cx, cy, _ = map_pt(H, MARK_LOCAL[k][0], MARK_LOCAL[k][1])
        meas[k] = (cx, cy)
    return canvas, H, skew, meas


def map_pt(H, x, y):
    d = H[2, 0] * x + H[2, 1] * y + H[2, 2]
    return (H[0, 0] * x + H[0, 1] * y + H[0, 2]) / d, \
           (H[1, 0] * x + H[1, 1] * y + H[1, 2]) / d, d


# ---------------- 二维码 ----------------
_QR_BACKEND = None


def _qr_zxing(gray):
    """zxing-cpp：纯 pip wheel，不需要 opencv / 系统 zbar，跨平台。
    解码能力比 cv2.QRCodeDetector 强，实测 10/10 一次成功。"""
    import zxingcpp
    for scale in (1.0, 0.5, 2.0):
        img = gray if scale == 1.0 else np.asarray(
            Image.fromarray(gray).resize((int(gray.shape[1] * scale), int(gray.shape[0] * scale))))
        for r in zxingcpp.read_barcodes(img):
            if r.format.name.startswith("QRCode") and r.text:
                return r.text
    return ""


def _qr_cv2(gray):
    import cv2
    det = cv2.QRCodeDetector()
    for scale in (1.0, 2.0, 0.5):
        img = gray if scale == 1.0 else cv2.resize(gray, None, fx=scale, fy=scale,
                                                   interpolation=cv2.INTER_CUBIC)
        txt, _, _ = det.detectAndDecode(img)
        if txt:
            return txt
    return ""


def _qr_macvision(png_path):
    """macOS 兜底：用 Vision 解码（需先编译 tools/tests/qr_decode.swift）"""
    exe = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools", "tests", "qr_decode")
    if not os.path.exists(exe):
        return ""
    try:
        r = subprocess.run([exe, png_path], capture_output=True, text=True, timeout=30)
        line = r.stdout.strip().split("\n")[0]
        val = line.split("\t")[-1] if "\t" in line else ""
        return "" if val in ("NONE", "") or val.startswith("ERROR") else val
    except Exception:
        return ""


def decode_qr(gray, tmp_png=None, debug_tag=""):
    """解二维码。tmp_png 只是 macVision 兜底的落盘路径，可为 None（此时临时写一份即删）。"""
    global _QR_BACKEND
    order = [_QR_BACKEND] if _QR_BACKEND else ["zxing", "cv2", "macvision"]
    for be in order:
        try:
            if be == "zxing":
                t = _qr_zxing(gray)
            elif be == "cv2":
                t = _qr_cv2(gray)
            else:
                t = _qr_macvision(_tmp_png(gray, tmp_png))
        except ImportError:
            t = ""
        if t:
            _QR_BACKEND = be
            return t, be
    return "", "none"


def _tmp_png(gray, given=None):
    """给 macVision 用的落盘路径：优先用已存的整页，否则临时写一份并登记待删。"""
    if given and os.path.exists(given):
        return given
    import tempfile
    fd, path = tempfile.mkstemp(suffix=".png", prefix="kc-qr-")
    os.close(fd)
    Image.fromarray(gray).save(path)
    _TMP_FILES.append(path)
    return path


_TMP_FILES = []


def _cleanup_tmp():
    for p in _TMP_FILES:
        try:
            os.remove(p)
        except OSError:
            pass
    _TMP_FILES.clear()


def parse_qr(txt):
    """KC3|题号|题库ID|页|Q或A|x0,y0,x1,y1|纸幅WxH|自评1/0
    （KC1 为旧卡：无第 8 段，学号 4 位。两版都认，旧卡照读。）
    """
    p = txt.split("|")
    if len(p) < 7 or p[0] not in ID_COLS_BY_VER:
        return None
    rect = None
    if p[5] != "-":
        try:
            rect = [float(v) for v in p[5].split(",")]
            if len(rect) != 4:
                rect = None
        except ValueError:
            rect = None
    size = None
    if len(p) > 6 and "x" in p[6]:
        try:
            size = [float(v) for v in p[6].split("x")]
        except ValueError:
            pass
    self_bar = len(p) > 7 and p[7].strip() == "1"
    return dict(no=int(p[1]) if p[1].isdigit() else p[1], bank_id=p[2],
                page=int(p[3]) if p[3].isdigit() else p[3], kind=p[4],
                rect_mm=rect, paper_mm=size, version=p[0],
                id_cols=ID_COLS_BY_VER[p[0]], self_bar=self_bar)


# ---------------- 裁块 ----------------
def norm_page_measured(canvas, dpi):
    """在归一化画布上重新测四块的尺寸与方正度（质控：应≈7mm 见方）"""
    m = detect_marks(canvas)
    if len(m) < 4:
        return None
    s = []
    for k in ("NW", "NE", "SW", "SE"):
        v = m[k]
        s.append(v["w"] * 25.4 / dpi)
    return dict(sizes_mm=[round(x, 2) for x in s],
                fills=[round(m[k]["fill"], 3) for k in ("NW", "NE", "SW", "SE")])


def crop_answer(canvas, rect_mm, dpi, pad_mm=CROP_PAD_MM):
    """卡坐标矩形 → 裁剪像素（+pad 保证边缘线不被切掉）"""
    ppm = dpi / 25.4
    x0, y0, x1, y1 = rect_mm
    # 卡坐标 → 纸坐标
    X0, Y0 = (x0 + MARK_OFFSET_MM) * ppm, (y0 + MARK_OFFSET_MM) * ppm
    X1, Y1 = (x1 + MARK_OFFSET_MM) * ppm, (y1 + MARK_OFFSET_MM) * ppm
    p = pad_mm * ppm
    H, W = canvas.shape
    box = (max(0, int(X0 - p)), max(0, int(Y0 - p)),
           min(W, int(round(X1 + p))), min(H, int(round(Y1 + p))))
    return canvas[box[1]:box[3], box[0]:box[2]], box


def sharpness(img):
    return float(ndimage.laplace(img.astype(np.float32)).var())


def crop_id_line(canvas, dpi, outdir, tag, no, qr_page, head_y, cols=9, scale_to=300):
    """裁「手写学号」横线区，供识读（填涂格为空时才需要）。

    输入是**已归一化**的画布（四点单应 + 纠斜 + 增白都做过了），所以这里只是
    按纸坐标切块，不重复做几何，裁出来的位置与填涂格读数是同一套坐标系。
    canvas 默认 200dpi，字高 3.5mm 只有 28px；顺手 LANCZOS 上采样到 300dpi 等效，
    给识别器看更清楚，且不增加扫描端负担。

    右界随位数走：9 位卡填涂区在纸 113.65，4 位卡（旧 KC1）在 141.65 —— 旧卡横线
    更长，一刀切到 112 会把尾巴切掉。
    """
    idw = ID_LABEL_W + cols * (ID_COL_W + ID_COL_GAP) - ID_COL_GAP
    x1 = CARD_HEAD_X + CARD_HEAD_W - ID_RIGHT_PAD - idw - IDLINE_RIGHT_PAD
    ppm = dpi / 25.4
    H, W = canvas.shape
    box = (max(0, int(IDLINE_X0 * ppm)), max(0, int((head_y + IDLINE_DY0) * ppm)),
           min(W, int(round(x1 * ppm))), min(H, int(round((head_y + IDLINE_DY1) * ppm))))
    img = Image.fromarray(canvas[box[1]:box[3], box[0]:box[2]])
    if scale_to and scale_to > dpi:
        f = scale_to / dpi
        img = img.resize((int(img.width * f), int(img.height * f)), Image.LANCZOS)
    d = os.path.join(outdir, "idcrops")
    os.makedirs(d, exist_ok=True)
    name = f"{tag}-q{no}-p{qr_page}-id.png"
    img.save(os.path.join(d, name), optimize=True)
    return dict(img=os.path.relpath(os.path.join(d, name), outdir),
                rect_mm=[IDLINE_X0, round(head_y + IDLINE_DY0, 2),
                         round(x1, 2), round(head_y + IDLINE_DY1, 2)],
                px=list(img.size))


def ink_stats(cell, core_th=140, blob_area=40):
    """区分「印刷的虚线横格」与「学生笔迹」。

    旧口径只数 `cell < 200` 的像素，但答区里印着浅灰虚线横格，一张**完全空白**的
    续页也能有 0.25–0.60%，与"只抄了一行"重叠，于是"空白"判不出来（21 号 §2.1）。

    实测 14 页改为「深墨 <140 + 连通域面积 ≥40px（≈0.26mm²@200dpi）」后：
    空白页大块数全为 0，有字页 27–231，中间没有样本，分离度干净。

    ⚠ 这是「深墨判定」不是「有无痕迹」：铅笔（灰度 >140）会漏，浅笔迹仍需看图。
    """
    h, w = cell.shape
    tot = float(h * w)
    ink = cell < core_th
    core = float(ink.sum()) / tot
    lab, n = ndimage.label(ink, structure=np.ones((3, 3), bool))
    if n == 0:
        return dict(ratio=round(float((cell < 200).mean()) * 100, 2), core=round(core * 100, 2),
                    blobs=0, core_area=0.0, blank=True)
    sz = ndimage.sum(ink, lab, range(1, n + 1))
    big = sz[sz >= blob_area]
    area = float(big.sum()) / tot if big.size else 0.0
    return dict(ratio=round(float((cell < 200).mean()) * 100, 2),
                core=round(core * 100, 2), blobs=int(big.size),
                core_area=round(area * 100, 2),
                blank=bool(big.size == 0 and core < 0.0025))


def edge_residual(cell, dpi, pad_mm, pad_hint_mm=0.0):
    """答区四边实线的位置 vs 理论位置，返回四边偏移（mm）。

    这是坐标精度的**直接量度**：线在哪、QR 说在哪，差多少。
    答区边框用 djycyan!60（浅青），灰度下只有 150–220，所以用「行/列均值最小」
    找线（积分投影），不做二值化——点采样会踩到虚线间隙。
    """
    h, w = cell.shape
    ppm = dpi / 25.4
    pos = (pad_mm - pad_hint_mm) * ppm        # 线应出现的位置
    g = cell.astype(np.float32)

    def line_row(c):
        lo, hi = max(0, int(c - 12)), min(h, int(c + 13))
        if hi - lo < 3:
            return 0.0
        seg = g[lo:hi, int(w * .12):int(w * .88)].mean(axis=1)
        return (lo + int(np.argmin(seg)) - c) / ppm

    def line_col(c):
        lo, hi = max(0, int(c - 12)), min(w, int(c + 13))
        if hi - lo < 3:
            return 0.0
        seg = g[int(h * .12):int(h * .88), lo:hi].mean(axis=0)
        return (lo + int(np.argmin(seg)) - c) / ppm

    return dict(top=round(line_row(pos), 2), bottom=round(line_row(h - pos), 2),
                left=round(line_col(pos), 2), right=round(line_col(w - pos), 2))


# 卡头版面（纸坐标，单位 mm）—— 与 guaCard.cls 一一对应
CARD_HEAD_X = 11.0             # \CardLeftMargin
CARD_HEAD_Y = 20.45            # \CardTopMargin(20) + 0.45：fancyhdr 38mm 盒内 36mm 图的
                               # 垂直居中残差，实测标定（card2 九页主卡头 y 中位 20.45，范围 20.32–20.70）
CARD_HEAD_W = 187.65           # \headwidth = \textwidth(188) - 1pt
CARD_HEAD_H = 36.0             # \CardHeadHeight
# 续页条（答题页）与卡头**底对齐**（都收在 56.45mm），所以它矮 4mm、顶低 4mm。
# 质检基准必须按页型分开取，否则 A 页恒报 head_dev.y = +4mm，假的「打印偏移」。
CONT_HEAD_Y = 24.51            # 56.45 - \CardContHead(32)
CONT_HEAD_H = 32.0             # \CardContHead

# 卡头内填涂区几何（单位 mm，原点 = 卡头左上角）
ID_RIGHT_PAD = 32.0            # \CardIDRightPad
ID_LABEL_W = 3.6               # \CardIDLabelW
ID_COL_W = 4.6                 # \CardIDColW
ID_COL_GAP = 1.0               # \CardIDColGap
ID_DOT_Y = 6.0                 # \CardIDDotY
ID_ROW_H = 2.55                # \CardIDRowH
ID_DOT_H = 2.0                 # \CardIDDotH
ID_ROWS = 10                   # 行标 0–9

# 位数由二维码版本决定（2026-11-16）：KC3/KC2 = 9 位全号，KC1 = 旧卡末四位。
# 列宽/列距没动，区宽随列数变化（4 位 25.0mm，9 位 53.0mm），起点自动左移。
ID_COLS_BY_VER = {"KC3": 9, "KC2": 9, "KC1": 4}
# 自评框尺寸随卡版本：KC3 起改 5mm 见方（D30），KC2/KC1 是 4.6×2.0 扁框。
# 必须按版本区分，不能只看绝对尺寸 —— 扁框的上下边只离中心 1mm，
# 内窗/外环都会压到描边，会把空白卡判成「已涂」。
SELF_BOX_BY_VER = {"KC3": (5.0, 5.0), "KC2": (4.6, 2.0), "KC1": (4.6, 2.0)}

# 自评条（答区矩形正下方，与 guaCard.cls §7b 一一对应）
SELF_H = 12.0                  # \CardSelfHeight
SELF_GAP = 5.0                 # \CardSelfGap：与答题矩形的空隙，须 > CROP_PAD_MM + 残差
SELF_X0 = 16.0                 # 第一个勾选框左边（相对答区左边）
SELF_RIGHT = 3.0               # 右边留白
SELF_BOX_W = 5.0               # \CardSelfBoxW（2026-11-16 D30：4.6×2.0 扁框→5mm 见方）
SELF_BOX_H = 5.0               # \CardSelfBoxH
SELF_TEXT_GAP = 2.5            # \CardSelfTextGap：框右→文字，判读窗口靠它躲开印刷字
SELF_WIN = 8.0                 # 一级判读窗口边长：框 5mm + 外扩 1.5mm
                               #   外扩是必须的：实测学生把勾画在框右侧 1~2mm 的空白处，
                               #   只取框内会漏（Doc0158 p13 就是这样被判「未涂」的）
SELF_PAD_IN = 0.5              # 内窗从框边内缩多少（避开 0.5pt 描边）
SELF_PAD_SKIP = 0.3            # 外环从框边外扩多少才起算（避开描边外缘与抗锯齿）
                               #   ⚠ 必须屏蔽描边：5mm 框的周长在 8×8 窗口里占 5.5%，
                               #   正好等于 p5 分位——不屏蔽的话**空白卡也会被判出一档**
                               #   （矢量卡实测四档全报「顺利完成」，即此坑）
SELF_WIN2_W = 11.5             # 二级窗口宽（含首字），仅当一级四档全灭时启用
SELF_P5_THR = 0.15             # 窗口内 5% 分位暗度门限：抓「打勾」这类细笔画
SELF_NAMES = ("顺利完成", "计算错误", "思路卡壳", "完全没思路")

# 手写学号横线区（纸坐标 mm，原点纸左上）—— 只对题面页（Q）导出，供模型识读。
# 版面实测（Doc0158 p05，300dpi，卡头内偏移换算到纸坐标）：
#   「姓名」≈21mm 起 → 姓名手写右端≈54mm →「学号」标签≈58~64mm → 横线≈64.5mm 起，
#   且 Q 页的横线一直压到填涂区下方（填涂区左界 113.65mm），所以不能裁太宽。
# 取 58→112：含完整「学号」标签 + 横线主体，止于填涂区前 1.6mm，**不带 0-9 行标**
# （行标是印刷数字，混进来最容易让模型读串位）。
IDLINE_X0 = 58.0                      # 起于印刷「学号」标签，避开左侧姓名手写
IDLINE_RIGHT_PAD = 1.6                # 右界收到填涂区左界前 1.6mm，**不带 0–9 行标**
IDLINE_DY0, IDLINE_DY1 = 20.0, 31.0   # 相对**卡头顶**（20.45）→ 纸坐标 40.45~51.45，高 11mm
                                      # 横线实印位置 = 卡内 27.6mm（\rule[-1.6mm] 下沉），
                                      # 即纸 48.05；手写数字实测落在 43~48，上下各留 2mm 余量


def id_grid_origin(cols=9):
    """填涂区「第 1 列左边界」与「第 0 行块顶」的纸坐标（mm）。

    推导自 guaCard.cls：
      \\gcard@idw = \\CardIDLabelW + cols*(\\CardIDColW+\\CardIDColGap) - \\CardIDColGap
      \\CardIDX   = \\gcard@headW - \\CardIDRightPad - \\gcard@idw
      第 c 列左边 = \\CardIDX + \\CardIDLabelW + c*(\\CardIDColW+\\CardIDColGap)
      第 r 行块顶 = 卡头顶 + \\CardIDDotY + r*\\CardIDRowH
    """
    idw = ID_LABEL_W + cols * (ID_COL_W + ID_COL_GAP) - ID_COL_GAP
    return (CARD_HEAD_X + CARD_HEAD_W - ID_RIGHT_PAD - idw + ID_LABEL_W,
            CARD_HEAD_Y + ID_DOT_Y)


def _peak_near(occ, guess_mm, ppm, half_mm=3.0):
    """在 guess ±half_mm 内找占据率最高的位置（局部 argmax）。

    ⚠ 不能在全域找：二维码（y≈51mm）和题面首行（y≈64mm）的暗像素占比
    能压过卡头边框本身，实测把 36mm 的卡头量成 30mm 或 43mm。
    """
    lo, hi = int((guess_mm - half_mm) * ppm), int((guess_mm + half_mm) * ppm)
    lo, hi = max(0, lo), min(len(occ), hi)
    if hi - lo < 3:
        return None
    return lo + int(np.argmax(occ[lo:hi]))


def find_card_head(canvas, dpi):
    r"""在归一化画布上检测卡头矩形 —— **仅作版面校验**，不参与定位（2026-11-15）。

    早期版本拿它当锚点推算填涂区位置，实物样本证明不可靠：卡头框线是 0.5pt 青线，
    在偏灰的手机照片上只有十几灰阶差（纸 218 / 线 200），而这里用的是绝对阈值，
    占比曲线被纸面噪声压平，实测位置漂移 x±0.4mm、y −1.65mm、w −2.1~−3.25mm，
    足够把 2.55mm 行距的填涂格整块错开。
    现在卡头几何一律取模板常量（见 CARD_HEAD_*），这里只输出实测值供比对：
    manifest 里 head_dev_mm 明显偏离 0 就说明打印偏移或纸没放正。

    理论位置（\CardTopMargin=20、\CardHeadHeight=36、左边距 11、宽 187.65）只用于限定搜索窗。
    """
    ppm = dpi / 25.4
    g = canvas.astype(np.float32)
    occ = (g[:, int(20 * ppm):int(190 * ppm)] < 215).mean(axis=1)
    # 主卡头高 36mm（顶 20.9）、答题页续页条高 32mm（顶 24.9，与主卡头**底对齐**），
    # 两者下边都在 56.9mm。所以上边要在一个覆盖 20.9–24.9 的窗里找。
    y_top = _peak_near(occ, 22.9, ppm, half_mm=4.5)
    y_bot = _peak_near(occ, 56.9, ppm)
    if y_top is None or y_bot is None or y_bot - y_top < int(28 * ppm):
        return None
    occ2 = (g[y_top + 3:y_bot - 3, :] < 215).mean(axis=0)
    x_l = _peak_near(occ2, 11.2, ppm)
    x_r = _peak_near(occ2, 198.6, ppm)
    if x_l is None or x_r is None:
        return None
    head = dict(x=round(x_l / ppm, 2), y=round(y_top / ppm, 2),
                w=round((x_r - x_l) / ppm, 2), h=round((y_bot - y_top) / ppm, 2))
    # 34–39mm = 主卡头（有填涂区）；29–34mm = 答题页续页条（无填涂区）
    head["kind"] = "main" if 34 < head["h"] < 39 else ("cont" if 29 < head["h"] < 34 else "")
    if not head["kind"] or not (184 < head["w"] < 191):
        return None
    return head


def read_id_grid(canvas, dpi, cols=4, thr=0.10):
    """读学号填涂区（cols 列 × 0 –9 行），返回 {present, digits, marks, white}。

    cols：KC2 新卡 9（9 位全号），KC1 旧卡 4（末四位）。列宽不变，区宽随列数变。

    两条关键设计，都是被实物样本逼出来的：

    ① **位置不靠卡头框线检测**。低对比度照片上框线只有十几灰阶差（实测纸 218、
       线 200），检测出的卡头位置会漂 1–2mm，正好错开一个 2.55mm 的行距 ——
       card3 的格子全错位，1234 读成一片 None。改由模板常量 + 标定落点直接推算。

    ② **涂/未涂用相对暗度**。绝对阈值（patch<170 的占比）在偏灰的照片上整体失效：
       card2 纸白 254、涂格 64；card3 纸白 218、涂格 108，同一个绝对阈值不可能都成立。
       改为 rel = (white − v)/white，white 取全部 cols×10 格灰度的 90 分位（≈本页纸面亮度）。
       实测分离度：涂黑 rel≈0.30–0.75，未涂 rel≈0.01–0.03，取 0.10 作门限。
    """
    ppm = dpi / 25.4
    x0, y0 = id_grid_origin(cols)
    hw, hh = ID_COL_W * 0.28 * ppm, ID_DOT_H * 0.30 * ppm
    gray = np.empty((ID_ROWS, cols))
    for r in range(ID_ROWS):
        for c in range(cols):
            cx = x0 + c * (ID_COL_W + ID_COL_GAP) + ID_COL_W / 2
            cy = y0 + r * ID_ROW_H + ID_DOT_H / 2
            patch = canvas[int(cy * ppm - hh):int(cy * ppm + hh),
                           int(cx * ppm - hw):int(cx * ppm + hw)]
            gray[r, c] = patch.mean() if patch.size else 255.0
    white = max(float(np.percentile(gray, 90)), 1.0)
    rel = np.clip((white - gray) / white, 0.0, 1.0)

    digits, ambiguous = [], []
    for c in range(cols):
        order = np.argsort(rel[:, c])[::-1]
        best, second = float(rel[order[0], c]), float(rel[order[1], c])
        digits.append(int(order[0]) if best >= thr else None)
        if best >= thr and second >= 0.6 * best:      # 同一列两格都涂到 → 判不明确
            ambiguous.append(c)
    return dict(present=any(d is not None for d in digits), cols=cols,
                digits=digits, ambiguous=ambiguous, white=round(white, 1),
                marks={f"{c}-{r}": round(float(rel[r, c]), 3)
                       for r in range(ID_ROWS) for c in range(cols)})


# ---------------- 自评条 ----------------
def read_self_bar(canvas, dpi, rect_paper, thr=0.10, box_w=None, box_h=None):
    """读答区下方的自评条（4 档单选），返回 {level, rel, label, ambiguous}。

    rect_paper 是**答题矩形**（二维码里记的就是它，不含自评条）；矩形下沿空
    5mm（\\CardSelfGap）后是自评条，占 12mm 全宽。留空隙是因为判分裁块会沿
    矩形向外扩 2.5mm、四边残差还可到 1mm，空隙不足就会把自评条边框裁进答题块。
    四档等分：第一个框左边 = 答区左边 + 16mm，每段 (宽 − 19mm)/4，
    方框 5 × 5mm、垂直居中，框右 2.5mm 起排文字（\\CardSelfTextGap）。

    判读区 = 「内窗」+「外环」两块，各算平均暗度与 5% 分位，取更暗的一侧：
      内窗 4 × 4mm（框内缩 0.5mm，避开描边）——涂黑落这里；
      外环 5.6 → 8mm ——勾在框外时落这里。两处都**屏蔽框线描边**：
      5mm 框的周长占 8×8 窗口的 5.5%，恰是 p5 分位的量级，不屏蔽会把空白卡判成已涂。
    外环上界 8mm = 框右 +1.5mm，不会碰到 2.5mm 外的印刷文字。
    二级兜底：一级四档全灭时，才把窗口右扩到含首字（11.5mm），
    并要求「最暗者 ≥ 0.25 且显著高于次暗者」——印刷文字四组都在，涂痕只在一组。

    判读复用学号那套「相对暗度」：小框在低对比度照片上绝对灰度完全不可靠
    （纸 218 / 笔 168 都可能），但同一页内四个框互相比较是稳的。白场取整页
    纸面中位，而不是四个框的最大值 —— 万一学生四个都涂了，最大值法会把白场
    压到涂痕水平，四个都读不出来。
    """
    ppm = dpi / 25.4
    bw = float(box_w or SELF_BOX_W)
    bh = float(box_h or SELF_BOX_H)
    # 扁框（旧 KC1 卡 4.6×2.0）：上下边只离中心 1mm，环和内窗都会碰到描边，
    # 只能用「框中心一小块」，判读能力本来就弱（这是上版卡的已知缺陷）。
    legacy = bh < 3.0
    x0, y0, x1, y1 = rect_paper
    segw = (x1 - x0 - SELF_X0 - SELF_RIGHT) / 4.0
    cy = y1 + SELF_GAP + SELF_H / 2.0    # 答题矩形底 → 5mm 空隙 → 12mm 条
    half = SELF_WIN / 2.0

    def _patch(cx, w, h):
        return canvas[int((cy - h / 2.0) * ppm):int((cy + h / 2.0) * ppm),
                      int(cx * ppm):int((cx + w) * ppm)]

    half_in = (bw - 2 * SELF_PAD_IN) / 2.0                # 内窗半宽
    half_skip = (bw + 2 * SELF_PAD_SKIP) / 2.0            # 屏蔽半宽（含描边）

    def _inner(cx):
        """框内（内缩 0.5mm）：涂黑主要落在这里。"""
        return _patch(cx - half_in, 2 * half_in, 2 * half_in)

    def _ring(cx):
        """框外环（5.6→8mm）：学生勾在框外时落在这里，不含描边。"""
        sub = _patch(cx - half, SELF_WIN, SELF_WIN)
        if not sub.size:
            return sub
        yy, xx = np.mgrid[0:sub.shape[0], 0:sub.shape[1]]
        d = np.maximum(np.abs(yy - (sub.shape[0] - 1) / 2.0),
                       np.abs(xx - (sub.shape[1] - 1) / 2.0)) / ppm
        return sub[d >= half_skip]

    vals, p5v = [], []
    for i in range(4):
        cx = x0 + SELF_X0 + i * segw + bw / 2.0              # 框中心
        if legacy:                                            # 扁框：只取中心一小块
            part = _patch(cx - bw * 0.15, bw * 0.30, bh * 0.30)
            p5v.append(255.0)
            vals.append(float(part.mean()) if part.size else 255.0)
            continue
        stats = []
        for part in (_inner(cx), _ring(cx)):
            if part.size:
                stats.append((float(part.mean()), float(np.percentile(part, 5))))
        if not stats:
            stats = [(255.0, 255.0)]
        # 两块各算一次，取更暗的一侧：涂黑在内窗、勾在外环，谁黑算谁
        vals.append(min(t[0] for t in stats))
        p5v.append(min(t[1] for t in stats))
    white = max(float(paper_level(canvas)), max(vals), 1.0)
    rel = [round((white - v) / white, 3) for v in vals]
    # 打勾 vs 涂黑：勾只有一条几毫米的细笔画，在 8×8 窗口里平均只占 4~5%，
    # 平均暗度会被稀释（实测 p13 达 0.043，是别的档的 6 倍却仍够不着 0.10）。
    # 5% 分位灰度不受面积影响，只看「这一格里有没有深墨」。
    rel_p5 = [round((white - v) / white, 3) for v in p5v]
    score = [max(rel[i], rel_p5[i]) for i in range(4)]
    order = sorted(range(4), key=lambda i: -score[i])
    hit = [i for i in order if rel[i] >= thr or rel_p5[i] >= SELF_P5_THR]
    level = hit[0] if hit else None
    # 两档都亮且相当 → 学生涂了两项（或涂改），交人看，不静默取第一个
    ambiguous = len(hit) > 1 and score[hit[1]] >= 0.6 * score[hit[0]]

    # 二级兜底：一级全灭才启用，宁可漏也要防误报 —— 印刷文字本身就有墨，
    # 判据必须严格（≥0.25 且领先次暗者 1.5 倍），否则空白卡也会被判出一档。
    rel2 = None
    if level is None:
        vals2 = []
        for i in range(4):
            cx = x0 + SELF_X0 + i * segw
            p = _patch(cx, SELF_WIN2_W, SELF_BOX_H)
            vals2.append(float(p.mean()) if p.size else 255.0)
        white2 = max(float(paper_level(canvas)), max(vals2), 1.0)
        rel2 = [round((white2 - v) / white2, 3) for v in vals2]
        o2 = sorted(range(4), key=lambda i: -rel2[i])
        if rel2[o2[0]] >= 0.25 and (len(o2) < 2 or rel2[o2[0]] >= 1.5 * rel2[o2[1]]):
            level, hit, ambiguous = o2[0], [o2[0]], False

    # via：靠「涂黑」（平均暗度）还是靠「打勾」（5% 分位细笔画）判出来的。
    # 靠 p5 判出的那一档，理论上判分前应再看一眼原图 —— 它用的是极少量像素。
    via = None
    if level is not None:
        via = "mean" if rel[level] >= thr else "p5"
    return dict(present=level is not None, level=level,
                label=SELF_NAMES[level] if level is not None else None,
                rel=rel, rel_p5=rel_p5, rel_wide=rel2, via=via,
                ambiguous=bool(ambiguous), white=round(white, 1))


# ---------------- 主流程 ----------------
def process_page(tag, gray, outdir, dpi, debug=False, enhance="auto",
                 keep_pages=False, cell_fmt=CELL_FMT, cell_quality=CELL_QUALITY,
                 src_dpi=None, id_crops=False):
    rec = dict(page=tag, ok=False, reasons=[])
    # 字段固定：下游（含 skill 使用者）按固定 schema 读 manifest，不要靠 .get 猜有没有这一项。
    # 本页没有答区 / 没有自评条时保留 None，而不是把键删掉。
    rec["answer"] = None
    rec["self"] = dict(present=False, level=None, label=None, why="本页无自评条")
    # 增白窗口是「25mm」这种物理量，必须按**源图** dpi 换像素；
    # 而 dpi 是输出画布分辨率（--dpi，默认 200），两者不能混用。
    gray, enh = enhance_page(gray, src_dpi or dpi, enhance)
    rec["enhance"] = enh
    marks = detect_marks(gray)
    marks, rot = orient_by_shape(marks)
    if marks is None:
        rec["reasons"].append(rot)                  # rot 此时是错误说明
        return rec
    rec["rotation_fix_deg"] = rot
    if rot:
        gray = np.rot90(gray, k=-rot // 90)

    canvas, H, skew, meas = normalize_page(gray, marks, dpi)
    page_png = None
    if keep_pages:
        os.makedirs(os.path.join(outdir, "pages"), exist_ok=True)
        page_png = os.path.join(outdir, "pages", f"{tag}.png")
        Image.fromarray(canvas).save(page_png, optimize=True)

    rec.update(dpi=dpi, canvas_px=[canvas.shape[1], canvas.shape[0]],
               skew_deg=round(skew, 3), sharpness=round(sharpness(canvas), 1))
    if page_png:
        rec["page_png"] = os.path.relpath(page_png, outdir)

    # 卡头几何**直接用模板常量**，不再从图里"找"（2026-11-15 改）：
    # 低对比度照片上框线只有十几灰阶差，检测值会漂 1–2mm（card3 实测 w 少 2.7mm、y 少 2.1mm），
    # 把填涂区整块带偏、40 格全错位。检测结果只留作「版面是否错位」的校验，不参与判定。
    rec["head"] = dict(x=CARD_HEAD_X, y=CARD_HEAD_Y, w=CARD_HEAD_W, h=CARD_HEAD_H, kind="")
    det = find_card_head(canvas, dpi)

    qr_txt, backend = decode_qr(canvas, page_png)
    rec["qr_backend"] = backend
    if not qr_txt:
        rec["reasons"].append("二维码解不出")
        return rec
    rec["qr"] = qr_txt
    q = parse_qr(qr_txt)
    if q is None:
        rec["reasons"].append(f"二维码协议不符：{qr_txt}")
        return rec
    rec.update(no=q["no"], bank_id=q["bank_id"], qr_page=q["page"], kind=q["kind"])
    rec["qr_version"] = q["version"]
    rec["head"]["kind"] = "main" if q["kind"] == "Q" else "cont"
    rec["head_kind"] = rec["head"]["kind"]
    if q["kind"] == "Q":
        base = (CARD_HEAD_X, CARD_HEAD_Y, CARD_HEAD_W, CARD_HEAD_H)
    else:
        base = (CARD_HEAD_X, CONT_HEAD_Y, CARD_HEAD_W, CONT_HEAD_H)
        rec["head"].update(y=CONT_HEAD_Y, h=CONT_HEAD_H)
    if det:
        rec["head_detected"] = det
        rec["head_dev_mm"] = dict(x=round(det["x"] - base[0], 2),
                                  y=round(det["y"] - base[1], 2),
                                  w=round(det["w"] - base[2], 2),
                                  h=round(det["h"] - base[3], 2))

    # 学号填涂区：只在题面页（Q）读。答题页（A）是 32mm 续页条，那块位置印的是
    # 「第 N 题（续）」而不是填涂格，去读只会把文字当涂点。
    # 列数按二维码版本：KC2 = 9 位全号（新卡），KC1 = 末四位（旧卡）。
    if q["kind"] == "Q":
        rec["student"] = read_id_grid(canvas, dpi, cols=q["id_cols"])
        if rec["student"]["ambiguous"]:
            rec["reasons"].append(f"学号第 {rec['student']['ambiguous']} 列多涂/不明确")
        # 手写学号横线区：只对**填涂读不到**的 Q 页导出（填涂是权威，
        # 读到了就不必再花一次模型调用）。导出的图不进判分链路，见 --id-crops。
        st = rec["student"]
        if id_crops and not (st.get("present")
                             and all(d is not None for d in (st.get("digits") or []))):
            rec["id_crop"] = crop_id_line(canvas, dpi, outdir, tag, q["no"], q["page"],
                                          CARD_HEAD_Y, cols=q["id_cols"])

    # 质控：归一化后块尺寸应≈7mm，且方/圆可辨
    qm = norm_page_measured(canvas, dpi)
    if qm:
        rec["marks_after"] = qm
        dev = max(abs(s - MARK_SIZE_MM) for s in qm["sizes_mm"])
        if dev > 1.2:                               # 单应后块仍明显变形 → 透视/畸变过大
            rec["reasons"].append(f"定位块归一化后尺寸偏差 {dev:.1f}mm")

    rect = q["rect_mm"]
    if rect is None:
        rec["ok"] = True
        rec["answer"] = None
        return rec

    rec["answer"] = dict(rect_card_mm=rect,
                         rect_paper_mm=[round(rect[0] + MARK_OFFSET_MM, 1),
                                        round(rect[1] + MARK_OFFSET_MM, 1),
                                        round(rect[2] + MARK_OFFSET_MM, 1),
                                        round(rect[3] + MARK_OFFSET_MM, 1)],
                         size_mm=[round(rect[2] - rect[0], 1), round(rect[3] - rect[1], 1)])
    # 自评条：二维码末段为 1 才有。位置由答题矩形推出（紧贴下沿 12mm），
    # 单独判读、单独入 manifest，不混进答区裁块。
    if q["self_bar"]:
        bw, bh = SELF_BOX_BY_VER.get(q.get("version"), (SELF_BOX_W, SELF_BOX_H))
        rec["self"] = read_self_bar(canvas, dpi, rec["answer"]["rect_paper_mm"],
                                    box_w=bw, box_h=bh)
        if rec["self"]["ambiguous"]:
            rec["reasons"].append(f"自评多选（{rec['self']['rel']}）")
    cell, box = crop_answer(canvas, rect, dpi)
    os.makedirs(os.path.join(outdir, "cells"), exist_ok=True)
    name = f"{tag}-q{q['no']}-p{q['page']}-{q['kind']}"
    cell_path = os.path.join(outdir, "cells", f"{name}.{cell_fmt}")
    if cell_fmt == "jpg":
        Image.fromarray(cell).save(cell_path, quality=cell_quality,
                                   subsampling=0, optimize=True)
    else:
        Image.fromarray(cell).save(cell_path, optimize=True)
    res = edge_residual(cell, dpi, CROP_PAD_MM)
    ink = ink_stats(cell)
    rec["answer"].update(cell_img=os.path.relpath(cell_path, outdir),
                         cell_px=list(box), cell_shape=list(cell.shape[::-1]),
                         ink_ratio=round(float((cell < 200).mean()), 4),   # 旧口径，保留兼容
                         ink=ink,                                          # 新口径，见 ink_stats
                         edge_residual_mm=res)
    worst = max(abs(v) for v in res.values())
    if worst > 3.0:
        rec["reasons"].append(f"答区边框偏 {worst:.1f}mm，坐标可能不可靠")
    else:
        rec["ok"] = True
    return rec


# ---------------- 卡级切片与学号归属 ----------------
# 一张卡 = 1 张 Q 页 + 其后**连续**的 A 页（同 bank_id、同题号）。
# 扫描件里卡与卡可能挨着，A 页只靠"紧跟 Q 页"认；一旦顺序被打乱，
# 孤立 A 页标 orphan，不猜归属。
def slice_cards(recs):
    cards, cur, unbound = [], None, []
    for r in recs:
        if r.get("kind") not in ("Q", "A"):
            unbound.append(r)                 # 二维码没解出 / 版面太歪
            if cur is not None:
                cur["pages"].append(r)
            continue
        if r["kind"] == "Q":
            # 题面本身跨页（multipage）时，第 2 张 Q 页的二维码页号 >1，
            # 必须并回上一张卡；否则同一道题会被切成两张卡（实测 3496 变 2 张）。
            qp = r.get("qr_page") or 1
            if (qp > 1 and cur is not None and not cur.get("orphan")
                    and cur["bank_id"] == r.get("bank_id")
                    and cur["no"] == r.get("no")):
                cur["pages"].append(r)
                continue
            cur = dict(bank_id=r.get("bank_id"), no=r.get("no"), pages=[r])
            cards.append(cur)
        else:
            if cur is not None and cur["bank_id"] == r.get("bank_id") \
                    and cur["no"] == r.get("no"):
                cur["pages"].append(r)
            else:
                cur = dict(bank_id=r.get("bank_id"), no=r.get("no"),
                           pages=[r], orphan=True)
                cards.append(cur)
    for i, c in enumerate(cards, 1):
        c["idx"] = i
        c["q_page"] = next((p for p in c["pages"] if p.get("kind") == "Q"), None)
    return cards, unbound


def needs_handwriting(rec):
    """这张 Q 页要不要靠手写横线补学号（填涂为空 / 没涂满 / 有歧义）。"""
    if rec.get("kind") != "Q" or not rec.get("ok"):
        return False
    s = rec.get("student") or {}
    if s.get("present") is None:
        return False
    return not (s.get("present") and all(d is not None for d in (s.get("digits") or [])))


def apply_id_ocr(recs, path):
    """把手写学号的识读结果贴回页级记录。

    口径（用户 2026-11-16 定）：**填涂格是权威**，这里只填空缺，绝不覆盖读到的填涂值。
    接受的写法（都很紧凑，手填/模型回填都方便）：
        {"Doc0158-p01": "022510001", "Doc0158-p06": {"digits": "022510002", "conf": 0.8}}
    或 {"items": [{"page": "Doc0158-p01", "digits": "022510001"}]}
    位数必须等于二维码声明的列数，否则拒收（写错一位的手写号比空着更糟）。
    """
    if not path:
        return {}, []
    with open(path, encoding="utf-8") as fh:
        spec = json.load(fh)
    items = spec.get("items", spec) if isinstance(spec, dict) else spec
    if isinstance(items, list):
        items = {it.get("page"): it for it in items if it.get("page")}
    used, rejected = {}, []
    for r in recs:
        if not needs_handwriting(r):
            continue
        s = r["student"]
        v = items.get(r["page"])
        if v is None:
            continue
        conf = None
        if isinstance(v, dict):
            conf, v = v.get("conf"), v.get("digits") or v.get("id")
        if v is None or not str(v).strip():
            continue                                  # 没填 / 读不出 → 跳过，不算拒收
        digits = "".join(ch for ch in str(v or "") if ch.isdigit())
        want = len(s.get("digits") or []) or ID_COLS_BY_VER.get(r.get("qr_version"), 9)
        if len(digits) != want:
            rejected.append(dict(page=r["page"], got=str(v), want=want))
            r["id_ocr_rejected"] = f"位数 {len(digits)}≠{want}"
            continue
        s.update(present=True, digits=[int(c) for c in digits], ocr=True,
                 ocr_conf=conf, ambiguous=None)
        r["student_source_page"] = "handwritten"
        used[r["page"]] = digits
    return used, rejected


def write_id_todo(recs, outdir):
    """给「填涂读不到」的卡出一张待办：裁图清单 + 拼版总图 + 待填槽位。

    这一步**不调任何模型**，只把「要识读的东西」整理好。识读者可以是多模态模型，
    也可以是人（放大图逐个念）。结果按同样格式回传给 --id-ocr 即可。
    """
    items = []
    for r in recs:
        if not (needs_handwriting(r) and r.get("id_crop")):
            continue
        s = r["student"]
        dg = s.get("digits") or []
        # 只有「涂了一部分」时 fill_guess 才有用（能当校验位用）；全空就别写一串问号
        guess = ("".join(str(d) if d is not None else "?" for d in dg)
                 if any(d is not None for d in dg) else "")
        items.append(dict(page=r["page"], card=r.get("card_idx"), no=r.get("no"),
                          bank_id=r.get("bank_id"), img=r["id_crop"]["img"],
                          px=r["id_crop"]["px"], fill_guess=guess or None,
                          digits=None, conf=None))

    # 拼版总图：一次调用看全部，比逐张调便宜得多；左侧标「页/卡/题」，
    # 免得模型把行串了（同一批里常有多张同题卡）。
    # 标签只用 ASCII —— 不依赖本机有没有可用的中文字体。
    if items:
        from PIL import ImageDraw, ImageFont
        try:
            font = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", 22)
        except Exception:
            font = None
        rows, pad, lab = [], 12, 210
        for it in items:
            p = os.path.join(outdir, it["img"])
            if not os.path.exists(p):
                continue
            im = Image.open(p).convert("L")
            c = Image.new("L", (im.width + lab, im.height + pad), 255)
            c.paste(im, (lab, pad // 2))
            ImageDraw.Draw(c).text(
                (8, c.height // 2 - 12),
                f"{it['page'].split('-')[-1]}  c{it['card']}  q{it['no']}",
                fill=0, font=font)
            rows.append(c)
        if rows:
            w = max(c.width for c in rows)
            sheet = Image.new("L", (w, sum(c.height for c in rows)), 255)
            y = 0
            for c in rows:
                sheet.paste(c, (0, y))
                y += c.height
            sheet.save(os.path.join(outdir, "idcrops", "sheet.png"), optimize=True)

    cols = next((ID_COLS_BY_VER.get(r.get("qr_version"), 9) for r in recs
                 if r.get("kind") == "Q" and r.get("qr_version")), 9)
    doc = dict(
        howto=("看 idcrops/*.png（或 sheet.png 总图），把每项的 digits 填成横线上的手写学号，"
               "纯数字、位数必须等于 id_cols；看不清就留 null。填好原样回传："
               "preprocess.py --id-ocr todo.json"),
        id_cols=cols,
        n=len(items),
        items=items)
    path = os.path.join(outdir, "idcrops", "todo.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
    return path, len(items)


# 学号归属规则（2026-11-16 用户定）：
#   每张卡的卡头都有学号填涂区 → **本卡读到就用本卡的**；
#   没涂 → **沿用前一张卡的学号**（学生通常只在第一张卡上涂一次）。
# 不按"多数票"选，也不再强行把整批归给一个号：每人一叠、逐卡定人。
# 防张冠李戴：一个学生每题只有一张卡 —— 若沿用后会与**已有记录撞题**
# （同一学号 + 同一题库 ID），说明中间夹了别人的卡，就不沿用、判未知。
def resolve_students(cards):
    prev_id, prev_idx = None, None
    seen = {}                                     # (学号, 题库ID) → 卡号
    for c in cards:
        sid, src = None, "none"
        qp = c["q_page"]
        s = (qp or {}).get("student") or {}
        if s.get("present") and all(d is not None for d in (s.get("digits") or [])):
            sid = "".join(str(d) for d in s["digits"])
            src = "handwritten" if s.get("ocr") else "own"
        elif prev_id is not None:
            if (prev_id, c["bank_id"]) in seen:
                c["inherit_blocked"] = prev_idx     # 沿用会撞题 → 不沿用
            else:
                sid, src = prev_id, "inherited"
                c["inherit_from"] = prev_idx
        c["student_id"] = sid
        c["student_source"] = src
        for p in c["pages"]:
            p["student_id"] = sid
            p["student_source"] = src
            p["card_idx"] = c["idx"]
        if sid:
            if (sid, c["bank_id"]) in seen:
                c["duplicate"] = seen[(sid, c["bank_id"])]
            seen[(sid, c["bank_id"])] = c["idx"]
            prev_id, prev_idx = sid, c["idx"]
    return cards


# 用出卡报告做"卡页是否齐全"校验（可选）。report.json 里每题有 pages，
# 扫描件里某张卡少页（漏扫/夹带）时能当场报出来，而不是等到判分才发现。
def check_completeness(cards, layout):
    if not layout:
        return
    exp = {r["id"]: r.get("pages") for r in layout.get("results", []) if r.get("id")}
    for c in cards:
        n_exp = exp.get(c["bank_id"])
        if not n_exp:
            continue
        n_got = len([p for p in c["pages"] if p.get("kind") in ("Q", "A")])
        if n_got < n_exp:
            c["incomplete"] = f"{n_got}/{n_exp} 页"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", required=True,
                    help="图片 / PDF / 图片目录（目录按文件名自然序，p2 在 p10 前）")
    ap.add_argument("--out", dest="out", required=True, help="输出目录")
    ap.add_argument("--dpi", type=int, default=200, help="归一化画布 dpi，默认 200")
    ap.add_argument("--enhance", choices=("auto", "on", "off"), default="auto",
                    help="增白（背景白化）：auto=只处理纸面偏灰的页（默认），on=强制，off=不动")
    ap.add_argument("--keep-pages", action="store_true",
                    help="同时保存归一化整页 PNG（人工抽查用；默认不存，省 1–1.7MB/页）")
    ap.add_argument("--cell-format", choices=("jpg", "png"), default=CELL_FMT,
                    help=f"答区裁块格式，默认 {CELL_FMT}（q90 4:4:4，体积约 PNG 的 37%）")
    ap.add_argument("--cell-quality", type=int, default=CELL_QUALITY, help="JPEG 质量，默认 90")
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--layout", default="",
                    help="出卡报告 report.json（可选）：用来校验每张卡有没有漏页")
    ap.add_argument("--id-crops", action="store_true",
                    help="导出「手写学号」横线区小图到 <out>/idcrops/（只导填涂为空的 Q 页）"
                         "，并写 todo.json 供模型识读")
    ap.add_argument("--id-ocr", default="",
                    help="手写学号识读结果 JSON（--id-crops 的 todo.json 填好后回传）；"
                         "只补填涂读不到的卡，不覆盖填涂值")
    a = ap.parse_args()

    pages = load_pages(a.inp)
    os.makedirs(a.out, exist_ok=True)
    recs = []
    for tag, gray, sd in pages:
        r = process_page(tag, gray, a.out, a.dpi, a.debug, a.enhance, src_dpi=sd,
                         keep_pages=a.keep_pages, cell_fmt=a.cell_format,
                         cell_quality=a.cell_quality, id_crops=a.id_crops)
        recs.append(r)
        flag = "✓" if r["ok"] else "✗"
        extra = ""
        if r.get("no"):
            extra = f"第{r['no']}题 {r['bank_id']} p{r['qr_page']} {r['kind']}"
        enh = r.get("enhance") or {}
        etag = f"增白{enh['paper_in']}→{enh.get('paper_out','—')}" if enh.get("applied") else ""
        print(f"{flag} {tag:28} {extra:34} {etag:16} 倾斜{r.get('skew_deg','—')}° "
              f"清晰{r.get('sharpness','—'):>7} "
              f"{'' if r['ok'] else '← ' + '；'.join(r['reasons'])}")

    good = [r for r in recs if r["ok"]]

    # ---------------- 卡级切片 + 学号归属 ----------------
    layout = None
    if a.layout:
        with open(a.layout) as f:
            layout = json.load(f)
    # ---------------- 手写学号回填（只补缺口，不覆盖填涂） ----------------
    used_ocr, rejected_ocr = apply_id_ocr(recs, a.id_ocr)
    if a.id_ocr:
        print(f"\n手写学号回填：{len(used_ocr)} 页采用" +
              (f"，{len(rejected_ocr)} 页拒收（位数不符）" if rejected_ocr else ""))
        for x in rejected_ocr:
            print(f"  ✗ {x['page']} 读到「{x['got']}」不是 {x['want']} 位 → 未采用")

    cards, unbound = slice_cards(recs)
    resolve_students(cards)
    check_completeness(cards, layout)

    # 学号归属表白描一行一卡：谁、从哪来、几页
    src_txt = {"own": "本卡填写", "handwritten": "手写识读",
               "inherited": "承前一张", "none": "未知"}
    print("\n学号归属：")
    for c in cards:
        sid = c["student_id"] or "—"
        tag = src_txt[c["student_source"]]
        if c["student_source"] == "inherited":
            tag += f"（第{c['inherit_from']}张）"
        pages_txt = "+".join(p["page"].split("-")[-1] for p in c["pages"])
        warn = ""
        if c.get("orphan"):
            warn = "  ⚠ 孤立 A 页（前面没有对应题面页）"
        if c.get("incomplete"):
            warn += f"  ⚠ 缺页 {c['incomplete']}"
        if c.get("inherit_blocked"):
            warn += f"  ⚠ 若沿用卡{c['inherit_blocked']}会撞题（该生已有此题）→ 判未知"
        if c.get("duplicate"):
            warn += f"  ⚠ 与卡{c['duplicate']}同号同题（重扫或涂改？）"
        print(f"  卡{c['idx']}  第{c['no']}题 {c['bank_id']}  {sid:>11}  {tag:16}  {len(c['pages'])} 页 [{pages_txt}]{warn}")
    inherited = [c for c in cards if c["student_source"] == "inherited"]
    unknown = [c for c in cards if not c["student_id"]]
    if inherited:
        print(f"⚠ {len(inherited)} 张卡的学号是**沿用前一张卡**的："
              f"{', '.join('卡%d' % c['idx'] for c in inherited)} —— 若两叠卡混排会张冠李戴，请核。")
    if unknown:
        print(f"⚠ {len(unknown)} 张卡学号未知：{', '.join('卡%d' % c['idx'] for c in unknown)} —— 需要人工补。")
    if unbound:
        print(f"⚠ {len(unbound)} 页无法归卡（二维码/版面失败）："
              f"{', '.join(p['page'] for p in unbound)}")

    students = sorted({c["student_id"] for c in cards if c["student_id"]})

    # 自评汇总：一张卡可能跨多页（Q + 若干 A），每页底部都有自评条。学生若只在某一页勾，
    # 取**物理页最靠后**的非空值（那是他做完后的最终判断）；若多页勾了不同档，说明中途
    # 改主意或几页答的不是同一题 —— 报警，不静默取第一个。页级原始值保留不动。
    # 按**卡**归并（不是按题号），否则不同学生的同一道题会被并成一组。
    self_conflicts = []
    for c in cards:
        rs = [r for r in c["pages"] if r.get("ok")]
        rs.sort(key=lambda x: x.get("qr_page") or 0)
        vals = [(r["self"]["level"], r["qr_page"]) for r in rs
                if r.get("self") and r["self"]["present"]]
        picked = vals[-1][0] if vals else None
        conflict_s = len({v[0] for v in vals}) > 1
        for r in rs:
            r["self_level"] = picked          # 该卡归并后的档位（页级原始值仍在 self 里）
            r["self_conflict"] = bool(conflict_s)
        c["self_level"] = picked
        c["self_conflict"] = bool(conflict_s)
        if conflict_s:
            self_conflicts.append(dict(bank_id=c["bank_id"], no=c["no"],
                                       card=c["idx"], student=c["student_id"],
                                       values=vals, picked=picked))
    for c in self_conflicts:
        print(f"⚠ 卡{c['card']}（第 {c['no']} 题）自评跨页不一致：{c['values']} → 取末页 {c['picked']}，请人核")

    # 手写学号待办（导图 + 槽位），只导出不依赖模型
    id_todo = ""
    if a.id_crops:
        id_todo, n_todo = write_id_todo(recs, a.out)
        if n_todo:
            print(f"\n手写学号待办：{n_todo} 张卡的填涂读不到 → "
                  f"{os.path.relpath(id_todo, a.out)}（图在 idcrops/）")

    man = dict(source=os.path.abspath(a.inp), dpi=a.dpi, enhance=a.enhance,
               cell_format=a.cell_format, keep_pages=a.keep_pages,
               total=len(recs), ok=len(good),
               students=students,
               student_id=students[0] if len(students) == 1 else None,
               unbound=[p["page"] for p in unbound],
               self_conflict=self_conflicts,
               id_ocr=dict(path=os.path.abspath(a.id_ocr) if a.id_ocr else "",
                           used=used_ocr, rejected=rejected_ocr),
               cards=[dict(idx=c["idx"], no=c["no"], bank_id=c["bank_id"],
                           student_id=c["student_id"], student_source=c["student_source"],
                           inherit_from=c.get("inherit_from"),
                           orphan=bool(c.get("orphan")), incomplete=c.get("incomplete"),
                           self_level=c.get("self_level"),
                           pages=[p["page"] for p in c["pages"]])
                      for c in cards],
               pages=recs)
    with open(os.path.join(a.out, "manifest.json"), "w") as f:
        json.dump(man, f, ensure_ascii=False, indent=2)
    _cleanup_tmp()
    sel_pick = [(c["idx"], c["no"], c["self_level"]) for c in cards
                if c.get("self_level") is not None]
    sel_txt = ("　自评 " + " ".join(
        f"卡{i}(第{n}题)={'顺利完成/计算错误/思路卡壳/完全没思路'.split('/')[lv]}"
        for i, n, lv in sel_pick)) if sel_pick else ""
    st_txt = ("　学号 " + "、".join(students)) if students else "　学号未读到"
    print(f"\n{len(good)}/{len(recs)} 页通过　{len(cards)} 张卡　{len(students)} 名学生"
          + st_txt + sel_txt
          + f" → {os.path.abspath(a.out)}")
    return 0 if len(good) == len(recs) else 1


if __name__ == "__main__":
    sys.exit(main())
