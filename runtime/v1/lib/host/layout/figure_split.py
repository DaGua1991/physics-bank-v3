#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图框拆分器：把多联图 / 相邻独立图拆成独立图框（只依赖 Pillow）。

输入：整页图像 + 一组候选图框 + 正文行高 text_h。
输出：拆分后的图框列表，字段与 layout_probe 的 figures 完全一致
      （x0, y0, x1, y1, w, h, w_ratio_of_image, w_ratio_of_text）。

只做“拆分”，不做检测：不新增字段、不改其它结果字段。纯单图框原样返回。

拆分流程（对应 2026-12-28 讨论的约束膨胀/腐蚀的离线版）：
  1) 图框内按“偏离纸白”取墨（能收住浅灰虚线、浅黄填充、彩色细线）；
  2) 列投影前忽略“横跨整幅且浅色”的装饰边框线，保留深色坐标轴；
  3) 空列走廊宽度 ≥ min_gap_r×text_h 才作为候选切口；
  4) 递归按走廊从宽到窄切，要求两侧都是“面板样”（足够宽，且够高或足够宽扁）；
  5) 窄碎片/过渡箭头（如“→”）并入最近邻面板，不单独成框；
  6) 边界重平衡：贴着切口的窄墨簇若与邻框的纵向墨分布更相似，挪回邻框，
     避免把邻图的一列符号粘过来（边界粘连）。
"""

from __future__ import annotations

import argparse
import json
import sys
from PIL import Image, ImageChops

DEFAULTS = {
    # 墨判定：任一通道比纸白低超过此值算墨
    "ink_delta": 26,
    # 列投影空白阈值（列墨像素占比 ≤ 此值 → 空白列）
    "eps_col": 0.003,
    # 横跨整幅（> rule_frac × 图框宽）且平均最大通道 ≥ rule_light_min 的浅色行 → 装饰边框线
    "rule_frac": 0.80,
    "rule_light_min": 185,
    # 空列走廊最小宽度（× text_h，且至少 3 px）
    "min_gap_r": 0.45,
    # 子面板最小宽度（× text_h，且至少 48 px）
    "min_panel_w_r": 4.0,
    "min_panel_w_px": 48,
    # 子面板最小纵向覆盖（占图框墨高比例）；宽扁面板可用宽高比豁免
    "min_panel_h_frac": 0.55,
    "wide_aspect": 1.8,
    # 边界重平衡时，跨框距离最多比本框内距离多这么多（× text_h）
    "rebalance_tol_r": 0.60,
}


# ---------------------------------------------------------------- 基础工具
def _bg_level(channel: Image.Image) -> int:
    """该通道的纸白水平：从 255 往下累计到 4% 像素时的值（≈96 分位）。"""
    hist = channel.histogram()
    total = sum(hist)
    if total <= 0:
        return 255
    acc = 0
    need = 0.04 * total
    for v in range(255, -1, -1):
        acc += hist[v]
        if acc >= need:
            return v
    return 0


def _build_in_ink(crop: Image.Image, delta: int):
    """返回 (ink_bytes, bright_bytes, W, H)。

    ink_bytes: 每像素 0/1（任一通道比纸白低 > delta）
    bright_bytes: 每像素 max(R,G,B)，用于识别浅色装饰边框线
    """
    crop = crop.convert("RGB")
    W, H = crop.size
    r, g, b = crop.split()
    chans = []
    for ch, bg in ((r, _bg_level(r)), (g, _bg_level(g)), (b, _bg_level(b))):
        # 用查找表实现，避免逐像素 Python 循环
        chans.append(ch.point([1 if (bg - v) > delta else 0 for v in range(256)]))
    ink_img = ImageChops.lighter(ImageChops.lighter(chans[0], chans[1]), chans[2])
    bright_img = ImageChops.lighter(ImageChops.lighter(r, g), b)
    return ink_img.tobytes(), bright_img.tobytes(), W, H


def _seg_has_ink(ink: bytes, W: int, y: int, xa: int, xb: int) -> bool:
    return 1 in ink[y * W + xa: y * W + xb + 1]


def _bbox_ink(ink: bytes, W: int, H: int, xa: int, xb: int):
    """指定 x 区间内的墨迹外接框 (x0,y0,x1,y1)；无墨返回 None。"""
    if xa > xb:
        return None
    xa = max(0, xa); xb = min(W - 1, xb)
    minx = W; maxx = -1; miny = -1; maxy = -1
    for y in range(H):
        row = ink[y * W + xa: y * W + xb + 1]
        if 1 not in row:
            continue
        lo = row.find(1); hi = row.rfind(1)
        if xa + lo < minx: minx = xa + lo
        if xa + hi > maxx: maxx = xa + hi
        if miny < 0: miny = y
        maxy = y
    if maxx < 0:
        return None
    return (minx, miny, maxx, maxy)


def _row_profile(ink: bytes, W: int, H: int, xa: int, xb: int):
    out = []
    for y in range(H):
        seg = ink[y * W + xa: y * W + xb + 1]
        out.append(seg.count(1))
    return out


def _cos(u, v) -> float:
    nu = sum(x * x for x in u)
    nv = sum(x * x for x in v)
    if nu <= 0 or nv <= 0:
        return 0.0
    return sum(x * y for x, y in zip(u, v)) / (nu * nv) ** 0.5


# ---------------------------------------------------------------- 拆分核心
def _panel_like(box, fh: int, wmin: float, par: dict) -> bool:
    if box is None:
        return False
    w = box[2] - box[0] + 1
    h = box[3] - box[1] + 1
    if w < wmin:
        return False
    if (h / max(1, fh)) >= par["min_panel_h_frac"]:
        return True
    # 宽扁面板（如一根水平线）高度天然小：以宽高比豁免
    return (w / max(1, h)) >= par["wide_aspect"]


def _x_clusters(ink: bytes, W: int, H: int, xa: int, xb: int, gmin: int):
    """段内按空列切墨簇（间隙 < gmin 的先并起来）。"""
    cols = []
    for x in range(xa, xb + 1):
        hit = False
        for y in range(H):
            if ink[y * W + x]:
                hit = True
                break
        cols.append(hit)
    clusters = []
    start = None
    for i, v in enumerate(cols + [False]):
        if v and start is None:
            start = i
        if not v and start is not None:
            clusters.append((xa + start, xa + i - 1))
            start = None
    merged = []
    for a, b in clusters:
        if merged and a - merged[-1][1] - 1 < gmin:
            merged[-1] = (merged[-1][0], b)
        else:
            merged.append((a, b))
    return merged


def _rebalance_edges(ink: bytes, W: int, H: int, boxes, gmin: int, wmin: float, tol: float):
    """边界重平衡：把贴在切口上的窄墨簇挪给更像它的邻框。"""
    for _ in range(3):
        moved = False
        clusters = [_x_clusters(ink, W, H, b[0], b[2], gmin) for b in boxes]

        # 右框的最左窄簇 → 左框？
        for i in range(len(boxes) - 1):
            if len(clusters[i + 1]) < 2 or not clusters[i]:
                continue
            first, second = clusters[i + 1][0], clusters[i + 1][1]
            if first[1] - first[0] + 1 >= wmin:
                continue
            gap_own = second[0] - first[1] - 1
            last_a = clusters[i][-1]
            gap_cross = first[0] - last_a[1] - 1
            if gap_cross > gap_own + tol:
                continue
            prof = _row_profile(ink, W, H, first[0], first[1])
            sim_a = _cos(prof, _row_profile(ink, W, H, last_a[0], last_a[1]))
            sim_b = _cos(prof, _row_profile(ink, W, H, second[0], second[1]))
            if sim_a > sim_b * 1.15 or (sim_a > sim_b and gap_cross < gap_own):
                new_a = _bbox_ink(ink, W, H, boxes[i][0], first[1])
                new_b = _bbox_ink(ink, W, H, second[0], boxes[i + 1][2])
                if new_a and new_b:
                    boxes[i] = list(new_a); boxes[i + 1] = list(new_b)
                    moved = True
                    break
        if moved:
            continue

        # 左框的最右窄簇 → 右框？
        for i in range(len(boxes) - 1):
            if len(clusters[i]) < 2 or not clusters[i + 1]:
                continue
            last, prev = clusters[i][-1], clusters[i][-2]
            if last[1] - last[0] + 1 >= wmin:
                continue
            gap_own = last[0] - prev[1] - 1
            first_b = clusters[i + 1][0]
            gap_cross = first_b[0] - last[1] - 1
            if gap_cross > gap_own + tol:
                continue
            prof = _row_profile(ink, W, H, last[0], last[1])
            sim_b = _cos(prof, _row_profile(ink, W, H, first_b[0], first_b[1]))
            sim_a = _cos(prof, _row_profile(ink, W, H, prev[0], prev[1]))
            if sim_b > sim_a * 1.15 or (sim_b > sim_a and gap_cross < gap_own):
                new_a = _bbox_ink(ink, W, H, boxes[i][0], prev[1])
                new_b = _bbox_ink(ink, W, H, last[0], boxes[i + 1][2])
                if new_a and new_b:
                    boxes[i] = list(new_a); boxes[i + 1] = list(new_b)
                    moved = True
                    break
        if not moved:
            break
    return boxes


def split_box_crop(crop: Image.Image, text_h: float, params: dict | None = None):
    """拆分单个图框内的裁切图。返回 local 坐标 [(x0,y0,x1,y1), ...]（≥1 个）。"""
    par = dict(DEFAULTS)
    if params:
        par.update({k: v for k, v in params.items() if v is not None})
    W, H = crop.size
    if W < 8 or H < 8:
        return [(0, 0, max(0, W - 1), max(0, H - 1))]
    ink, bright, W, H = _build_in_ink(crop, int(par["ink_delta"]))
    full = _bbox_ink(ink, W, H, 0, W - 1)
    if full is None:
        return [(0, 0, W - 1, H - 1)]
    fx0, fy0, fx1, fy1 = full
    fw = fx1 - fx0 + 1
    fh = fy1 - fy0 + 1

    # 1) 找出浅色、横跨整幅的装饰边框线行（列投影时忽略，但 bbox 仍保留）
    rule_rows = set()
    for y in range(fy0, fy1 + 1):
        seg = ink[y * W + fx0: y * W + fx1 + 1]
        cnt = seg.count(1)
        if cnt > par["rule_frac"] * fw:
            s = 0
            for x in range(fx0, fx1 + 1):
                if ink[y * W + x]:
                    s += bright[y * W + x]
            if cnt and (s / cnt) >= par["rule_light_min"]:
                rule_rows.add(y)

    # 2) 列墨投影（排除装饰边框行）
    den = max(1, fh - len(rule_rows))
    colfrac = []
    for x in range(fx0, fx1 + 1):
        c = 0
        for y in range(fy0, fy1 + 1):
            if y not in rule_rows and ink[y * W + x]:
                c += 1
        colfrac.append(c / den)

    # 3) 候选空列走廊
    th = max(1.0, float(text_h))
    gmin = max(3, int(round(par["min_gap_r"] * th)))
    wmin = max(float(par["min_panel_w_px"]), par["min_panel_w_r"] * th)
    gaps = []
    start = None
    for i, v in enumerate(colfrac + [1.0]):
        if v <= par["eps_col"] and start is None:
            start = i
        if v > par["eps_col"] and start is not None:
            if i - start >= gmin:
                gaps.append((fx0 + start, fx0 + i - 1, i - start))
            start = None

    # 4) 递归按走廊宽度从大到小切，要求两侧都“像面板”
    segs = [(fx0, fx1)]
    for ga, gb, _gw in sorted(gaps, key=lambda g: (-g[2], g[0])):
        for si, (sa, sb) in enumerate(segs):
            if not (ga > sa and gb < sb):
                continue
            if (ga - sa) < wmin or (sb - gb) < wmin:
                continue
            lb = _bbox_ink(ink, W, H, sa, ga - 1)
            rb = _bbox_ink(ink, W, H, gb + 1, sb)
            if _panel_like(lb, fh, wmin, par) and _panel_like(rb, fh, wmin, par):
                segs[si:si + 1] = [(sa, ga - 1), (gb + 1, sb)]
                break

    # 5) 吸收非面板小段（过渡箭头、细碎符号）到最近邻
    changed = True
    while changed and len(segs) > 1:
        changed = False
        boxes = [_bbox_ink(ink, W, H, sa, sb) for sa, sb in segs]
        for i, b in enumerate(boxes):
            if _panel_like(b, fh, wmin, par):
                continue
            cands = []
            if i > 0 and boxes[i - 1] is not None:
                cands.append((segs[i][0] - boxes[i - 1][2], i - 1))
            if i + 1 < len(segs) and boxes[i + 1] is not None:
                cands.append((boxes[i + 1][0] - segs[i][1], i + 1))
            if not cands:
                continue
            cands.sort()
            j = cands[0][1]
            if j < i:
                segs[j] = (segs[j][0], segs[i][1])
            else:
                segs[j] = (segs[i][0], segs[j][1])
            segs.pop(i)
            changed = True
            break

    out = []
    for sa, sb in segs:
        b = _bbox_ink(ink, W, H, sa, sb)
        if b:
            out.append(list(b))
    if len(out) > 1:
        out = _rebalance_edges(ink, W, H, out, gmin, wmin, par["rebalance_tol_r"] * th)
    # 保证按 x 排序
    out.sort(key=lambda b: (b[0], b[1]))
    return [tuple(b) for b in out]


def split_rects(image: Image.Image, rects, text_h: float, params: dict | None = None, pad: int = 2):
    """把一个整页图像上的一组 (x0,y0,x1,y1) 拆分为更多矩形（页面坐标）。

    只处理候选框内部，不重新检测；无墨/太小的框原样保留。
    """
    img = image.convert("RGB")
    W, H = img.size
    out = []
    for r in rects:
        x0, y0, x1, y1 = [int(round(v)) for v in r]
        x0 = max(0, x0); y0 = max(0, y0); x1 = min(W - 1, x1); y1 = min(H - 1, y1)
        if x1 - x0 < 8 or y1 - y0 < 8:
            out.append((x0, y0, x1, y1))
            continue
        # 比一行文字还矮的框不拆（避免把探测失败留下的文字条拆成碎框）
        if (y1 - y0 + 1) < 2.0 * max(1.0, float(text_h)):
            out.append((x0, y0, x1, y1))
            continue
        crop = img.crop((x0, y0, x1 + 1, y1 + 1))
        subs = split_box_crop(crop, text_h, params)
        if len(subs) <= 1:
            # 没有真正拆出多块时，原框原样保留（坐标不因墨阈值抖动）
            out.append((x0, y0, x1, y1))
            continue
        subs = sorted(subs, key=lambda b: (b[0], b[1]))
        for sx0, sy0, sx1, sy1 in subs:
            bx0 = min(max(x0 + sx0, x0), x1)
            by0 = min(max(y0 + sy0, y0), y1)
            bx1 = min(max(x0 + sx1, x0), x1)
            by1 = min(max(y0 + sy1, y0), y1)
            if bx1 >= bx0 and by1 >= by0:
                out.append((bx0, by0, bx1, by1))
    # 去重（保持顺序：原框顺序不变，框内拆分结果按从左到右、从上到下）
    uniq = []
    seen = set()
    for b in out:
        if b in seen:
            continue
        seen.add(b); uniq.append(b)
    return uniq


def split_figures(figures, image: Image.Image, text_h: float,
                  text_w: int, img_w: int, img_h: int,
                  params: dict | None = None):
    """拆分 layout_probe 返回的 figures（dict 列表），保持每项字段与类型不变。"""
    rects = [(f["x0"], f["y0"], f["x1"], f["y1"]) for f in figures]
    if not rects:
        return []
    # text_h 异常偏小（行高估塌）时用页面高度的 1% 兜底，避免拆碎文字条
    eff_th = max(float(text_h or 0.0), 0.01 * float(img_h))
    new_rects = split_rects(image, rects, eff_th, params)
    out = []
    for (a, b, c, d) in new_rects:
        out.append({
            "x0": int(a), "y0": int(b), "x1": int(c), "y1": int(d),
            "w": int(c - a + 1), "h": int(d - b + 1),
            "w_ratio_of_image": round((c - a + 1) / max(1, img_w), 4),
            "w_ratio_of_text": round((c - a + 1) / max(1, text_w), 4),
        })
    return out


def _main(argv=None):
    ap = argparse.ArgumentParser(description="图框拆分器：多联图 / 相邻独立图 → 独立图框")
    ap.add_argument("image", help="整页图像")
    ap.add_argument("--boxes-json", required=True,
                    help='JSON 文件：图框列表（与 figures 字段相同）或 {"figures":[...],"text_h":..,"text_width":..}')
    ap.add_argument("--text-h", type=float, default=0, help="正文行高（px）；缺省时取 boxes-json 内 text_h")
    ap.add_argument("--text-width", type=int, default=0, help="正文宽（px）；缺省取 boxes-json 内 text_width 或最长框宽")
    ap.add_argument("--json", action="store_true", help="打印 JSON（figures 数组）")
    a = ap.parse_args(argv)
    img = Image.open(a.image)
    raw = json.load(open(a.boxes_json, encoding="utf-8"))
    meta = raw if isinstance(raw, dict) else {}
    figs = raw.get("figures") if isinstance(raw, dict) else raw
    th = a.text_h or float(meta.get("text_h") or 0) or 27.0
    tw = a.text_width or int(meta.get("text_width") or 0)
    if tw <= 0:
        tw = max([int(f.get("w", 0)) for f in figs] or [img.width])
    out = split_figures(figs, img, th, tw, img.width, img.height)
    if a.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        print(f"{len(figs)} → {len(out)} 个图框")
        for i, f in enumerate(out, 1):
            print(f"  #{i} x {f['x0']}–{f['x1']} y {f['y0']}–{f['y1']}  {f['w']}×{f['h']}")


if __name__ == "__main__":
    _main()
