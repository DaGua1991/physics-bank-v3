#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# ──────────────────────────────────────────────────────────────────────────
# 【继承自用户的 `图片版面分析/layout_probe.py`——逐字照搬，未改一行算法】
#
# 上游：使用者提供的「图片版面分析 / layout_probe.py」（逐字照搬）
# 说明：同目录的 layout_probe-说明.md（未随包分发）
#
# 为什么原样搬 Python 而不是用 JS 重写：这套算法全靠 Pillow 的像素级操作
# （Otsu、行列投影、细网格连通域、缩略图上搜倾角），重写一遍只会引入难以发现的偏差。
# 宿主侧用带 Pillow 的 Python 直接跑它，唯一新增的是调用方（见 src/host/layout.cjs）。
#
# 本插件对它的**唯一改动**：加了这个说明头。下面的代码与上游逐字相同。
# 2026-12-26 用户确认允许局部优化：新增「侧边字形标签」识别（P.glyph_* /
# _side_glyph_label / _trim_side_glyph / tighten_seed_box），修复图框右/左缘
# 偶发并入相邻选项字母（A./B./C./D.）的问题；其余算法与参数未动。
#
# ──────────────────────────────────────────────────────────────────────────

"""
layout_probe.py —— 用「行列墨水投影 + 细网格连通域」分析题目截图的版面

做两件事（坐标一律为【相对图片左上角的像素位置】）：
  1) 正文文本宽度：最长正文行的宽度、典型宽度、左右边界
  2) 插图定位：图片中所有插图（示意图 / 图象 / 装置图 / 表格）的 bbox

方法（纯投影法，确定性、不依赖模型、只依赖 Pillow）：
  · Otsu 全局阈值 → 前景（墨）二值图
  · 行投影（每行墨占比）→ 两级细化分割，估出「正文行高 text_h」
  · 「细网格连通域」把二值图降采样成小方块（边长 ≈ 0.12×行高）再做 8 邻接
    连通域。这是全篇的关键一刀：
        - 文字 / 行内公式 / 大分数 / 根号 —— 都是一堆「各自独立的小连通块」，
          高度最多一个多行高（分子分母被分数线隔开，不连成一体）；
        - 真插图（弹簧、坐标轴、斜面、圆、装置图）—— 是「一整块大连通墨」，
          高度远超行高。
    所以「连通块高 > 2.6×行高」就能把插图与文字（含行内数学）分开，
    不再需要去猜「是不是紧排的多行文字」。
  · 宽扁的图（纯横线图、长条装置）用「宽 > 5×行高 且 高 > 1.3×行高」补充召回。
  · 近旁的非字形小元素（标注引线、箭头、接地斜线等）按距离吸收进插图框。
  · 剩余连通块按「竖直重叠 ≥ 40% 较矮者」归并成文本行，行宽 = 该行墨的最外侧跨度。

倾斜校正（默认开启，可 --no-deskew 关）：
  · 先测倾角再动手：把图按候选角 a 旋转后做行投影 p[y]，文字摆正时墨集中在少数行里
    （Σ p[y]² 最大），倾斜时被摊到很多行上。a* = argmax 即摆正角，直接喂给 rotate()。
  · 全程在缩到 ~560px 宽的缩略图上搜（粗搜 0.5°、最优附近精搜 0.05°），毫秒级。
  · 倾角 < 0.3° 视为正、不旋转；结果里记 rotation.detected_deg / applied_deg。
  · ⚠️ 摆正在原分辨率上做、且在缩放之前做，因此所有输出的坐标/尺寸都严格对应
    「已摆正的图片」，与 --save-deskew 导出的整图、--box 画的框完全重合。

用法：
    python3 layout_probe.py 图片.png
    python3 layout_probe.py 图片.png --json
    python3 layout_probe.py 图片.png --box 标注.png          # 画框核对
    python3 layout_probe.py 图片.png --figs-out figdir/      # 裁出插图
    python3 layout_probe.py 图片.png --save-deskew fixdir/   # 导出摆正后的整图
    python3 layout_probe.py 图片.png --no-deskew             # 不做倾斜校正
    python3 layout_probe.py inbox/*.png --summary --box-dir _check/

参数旋钮都在下面 P 里，改动只影响判定松紧，不影响方法。
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
from collections import deque

from PIL import Image, ImageChops, ImageDraw

# --------------------------------------------------------------------- 参数
P = {
    # —— 行投影 / 行高估计 ——
    "eps_row":     0.004,   # 行带分割：该行前景占比低于此值算空白行
    "eps_col":     0.004,   # 列投影：该列前景占比低于此值算空白列
    "refine_cut":  0.30,    # 细化分割：段内墨量 < ratio×段内中位数 的行算「谷」
    "refine_rounds": 2,     # 细化分割轮数
    "wide_r":      0.45,    # 估行高时只统计 x 跨度 > ratio×图宽 的带

    # —— 细网格连通域 ——
    "block_r":     0.12,    # 网格块边长 = ratio × 正文行高（越小越「细」）
    "block_fill":  0.02,    # 网格块内墨占比 > 此值算「墨块」
    "min_comp_r":  0.40,    # 丢弃宽或高 < ratio×行高 的碎连通块

    # —— 插图判定 ——
    "fig_h_r":      2.60,   # 连通块 高 > ratio×行高 → 插图
    "fig_w_r":      1.20,   #   且 宽 > ratio×行高
    "fig_flat_w_r": 5.00,   # 宽扁插图：宽 > ratio×行高
    "fig_flat_h_r": 1.30,   #   且 高 > ratio×行高（补召回长条图/纯横线图）
    # 还有一种图是「若干薄件 + 虚线」拼的（两平行板、平行导轨…），细网格里拆成
    # 一堆小薄块，高矮和汉字块一样，靠宽高比分不开。不过它们会留下一个破绽：
    # 归并出来的「文本行」不但高（> 2.4×行高），而且又窄又远离版心左缘 ——
    # 真正的正文行一律贴着左缘、且足够宽。据此把它们回收成插图。
    "row_fig_h_r":  2.40,   # 「文本行」高 > ratio×行高 …
    "row_fig_w_r": 10.00,   #   且 宽 < ratio×行高 …
    "row_fig_l_r":  4.00,   #   且 左缘离版心左缘 > ratio×行高 → 其实是张图
    "fig_merge_r":  1.00,   # 两块间隙（x、y 都）< ratio×行高 → 并成同一张图
    # —— 膨胀（吸收）阶段：分方向限距（2026-12-28 调参） ——
    "fig_absorb_r_x": 3.00,   # 水平方向吸收半径（×行高）：收 × 阵列 / 左右标注 / 虚线辅助线
    "fig_absorb_up_r": 1.40,  # 向上吸收半径（×行高）：收紧，防链式吞入图上方正文/公式
    "fig_absorb_down_r": 2.00,# 向下吸收半径（×行高）：收图下标注 / 说明文字
    # —— 线阵图种子：多条等长平行细线（平行板/导轨/匀强场）单条不成种子，成组升为图框 ——
    "rule_seed_w_r": 3.50,   # 长细线最小宽度（×行高）
    "rule_seed_h_r": 0.90,   # 长细线最大高度（×行高）
    "rule_seed_min_n": 2,    # 至少几条平行等长线
    "rule_seed_gap_r": 3.00, # 相邻平行线最大竖直间隙（×行高）
    # —— 正文行模型（2026-12-28 下午）：左对齐连续文本块成行，作为上下膨胀边界 ——
    "text_line_h_min_r": 0.55,  # 字形块最小高度（×行高）
    "text_line_h_max_r": 1.90,  # 字形块最大高度（×行高）
    "text_line_w_max_r": 8.00,  # 单个字形块最大宽度（×行高）
    "text_line_dy_r": 0.55,     # 同行竖直中心差上限（×行高）
    "text_line_min_blocks": 2,  # 成行最少字形块数
    "text_line_min_span_r": 2.50, # 成行最小横向跨度（×行高）
    "text_line_gap_r": 4.00,    # 行内相邻块最大间隙（×行高）
    "text_line_indent_r": 2.40, # 行首相对正文基准左缘最大缩进（×行高，约 2 个文本宽）
    # —— 合并规则（重叠必并；同高度带近距离合并） ——
    "merge_gap_r": 1.00,        # 同高度带并排图框合并的最大水平间隙（×行高）
    # —— 腐蚀收缩（2026-12-28 傍晚）：膨胀得粗框后，四边向内剥离空白边，收到墨迹的最小外接矩形 ——
    "erode_ink_max":   246,     # 有墨判据：RGB 最小通道 ≤ 此值（含浅灰线条）
    "erode_sat_min":   28,      # 有墨判据：RGB 通道极差 ≥ 此值（彩色元素，如彩色标注/底色）
    "erode_min_px":    2,       # 边界行/列上的墨像素至少这么多才算「遇到内容」
    "erode_min_frac":  0.0015,  #   或该行/列长度的此比例（取较大者）
    "erode_pad_px":    2,       # 收缩后再外留的像素（保抗锯齿/线宽）
    "erode_min_keep":  0.15,    # 收缩后若宽或高 < 原框的此比例（防阈值失灵切光）→ 保留原框
    # —— 表格内图片提取 ——
    "table_dark_thr": 205,      # 表格区域取墨灰度阈值
    "table_row_line_frac": 0.45,# 行墨占比 ≥ 此值 → 表格横线/色带行（剔除）
    "table_col_line_frac": 0.40,# 列墨占比 ≥ 此值 → 表格竖线列（剔除）
    "table_cell_inset_px": 6,   # 单元格内缩像素（避表线）
    "table_img_min_r": 2.20,    # 单元格内图片主连通块最小宽高（×行高）
    # 尺寸含混的候选（既不够宽也不够高）可能是「行内大根号/大分数」，
    # 要再验一下：若它左侧紧贴着正文墨，就判为行内数学、不算插图。
    "inline_w_r":   5.00,   # 宽 < ratio×行高 …
    "inline_h_r":   4.50,   #   且 高 < ratio×行高 → 属于「含混」区间
    "inline_gap_r": 1.50,   # 与同行左侧正文的间隙 <= ratio×行高 → 判为行内数学
    "fig_min_w_r":  2.00,   # 最终插图最小宽度 = ratio×行高
    "fig_min_h_r":  1.60,   # 最终插图最小高度 = ratio×行高

    # 紧挨插图左右侧的「字形块」（选项字母 A./B./C./D. 等）：细网格会把它们和
    # 图框并进同一连通域，吸收步骤又会把近旁非 textish 的小块并进图框，导致裁图
    # 右缘带进相邻选项字母。按「高约一行字、宽不超过 2.5 行高、纵向居于图框中部」
    # 识别并拦在框外；图上方/下方的图注（甲/乙/丙、S、界面等）不满足纵向居中，照旧吸收。
    "glyph_h_lo_r": 0.55,   # 字形块高下限 = ratio×行高
    "glyph_h_hi_r": 1.35,   # 字形块高上限 = ratio×行高
    "glyph_w_r":    1.40,   # 字形块宽上限 = ratio×行高（单字母+点 ≤1.2，双字词 ≥1.5）
    "glyph_side_ov": 0.50,  # 竖直重叠 >= ratio×字形高才开始判断
    "glyph_center_r": 0.25, # 字形中心与图框中心纵距 <= ratio×图框高 → 侧边标签

    # —— 文本行归并 ——
    "row_ovl":      0.50,   # 竖直重叠 ≥ ratio×较矮者 → 同一行
    "row_center_r": 1.20,   # 重叠不成立时，中心距 < ratio×行高 也归并（管大分数跨行）

    # —— 倾斜校正 ——
    "deskew":       True,   # 是否自动摆正
    "deskew_max":   6.0,    # 倾斜搜索范围 ±此角度（顶到边界视为可疑，不旋转）
    "deskew_min":   0.30,   # 检测到的倾角 < 此值 → 视为正，不旋转
    "deskew_det_w": 560,    # 测倾角用的缩略图宽度
    "deskew_coarse": 0.50,  # 粗搜步长（度）
    "deskew_fine":  0.05,   # 精搜步长（度）

    # —— P0 优化新增（不改输出接口，只改判定） ——
    "margin_band_r":   0.12,   # P0-2 页眉带：页面顶部此比例高度
    "margin_bottom_r": 0.05,   # P0-2 页脚带：页面底部此比例高度（收紧，防误伤页底题图）
    "margin_flat_h_r": 3.00,   # P0-2 带内 宽>fig_flat_w_r·H 且 高<此值·H 的宽扁块不作种子
    "cluster_merge_r": 2.50,   # P0-1 吸收后：同水平带的图框 x 间隙 ≤ 此值·H → 并为整框
    "cluster_merge_y": 0.50,   # P0-1 同水平带判据：y 方向重叠 ≥ 较矮者此比例
    "option_min_n":    3,      # P0-3 同行选项小图组：最少个数
    "option_max_n":    5,      # P0-3 同行选项小图组：最多个数
    "option_w_min_r":  2.00,   # P0-3 单块宽范围（×H）
    "option_w_max_r":  12.00,
    "option_h_min_r":  1.20,   # P0-3 单块高范围（×H）
    "option_h_max_r":  11.00,
    "option_dy_r":     0.65,   # P0-3 同排中心 y 差 ≤ 此值·H
    "option_h_tol":    1.45,   # P0-3 组内高最大/最小比上限
    "option_w_tol":    2.00,   # P0-3 组内宽最大/最小比上限
    "option_gap_tol":  1.70,   # P0-3 相邻中心距最大/最小比上限
    "option_span_w":   0.40,   # P0-3 整组横跨 ≥ 此值·图宽
    "table_w_r":       0.85,   # P0-4 通栏表格：宽 ≥ 正文宽×此值
    "table_h_line":    0.80,   # P0-4 长横线判据：整行墨占比 ≥ 此值
    "table_v_line":    0.70,   # P0-4 长竖线判据：整列墨占比 ≥ 此值
    "table_min_lines": 2,      # P0-4 横线、竖线各至少几条 → 判表格

    "max_width":   1600,    # 分析前把宽缩到此值以内（坐标最后换算回原图）
}


# --------------------------------------------------------------------- 工具
def flatten_white(im: Image.Image) -> Image.Image:
    """透明底先合成到白底，返回 RGB——否则透明区会被当成墨。"""
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(bg, im)
    return im.convert("RGB")


def otsu(hist) -> int:
    total = sum(hist)
    if total == 0:
        return 127
    sum_all = sum(i * h for i, h in enumerate(hist))
    w_b = 0
    sum_b = 0.0
    best = -1.0
    thr = 127
    for t in range(256):
        w_b += hist[t]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += t * hist[t]
        m_b = sum_b / w_b
        m_f = (sum_all - sum_b) / w_f
        v = w_b * w_f * (m_b - m_f) ** 2
        if v > best:
            best, thr = v, t
    return thr


def runs(prof, eps, gap):
    """把一维投影按阈值切成若干连续区间 [(start, end), ...]，间隙 <= gap 不算断开。"""
    out = []
    s = prev = None
    for i, v in enumerate(prof):
        if v > eps:
            if s is None:
                s = i
            elif i - prev - 1 > gap:
                out.append((s, prev))
                s = i
            prev = i
    if s is not None:
        out.append((s, prev))
    return out


def row_profile(mask, y0, y1):
    """该 y 区间内每行的前景占比。"""
    m = mask.crop((0, y0, mask.width, y1 + 1))
    return [v / 255.0 for v in m.resize((1, m.height), Image.BOX).tobytes()]


def col_profile(mask, box):
    """box=(x0,y0,x1,y1) 内每列的前景占比。"""
    x0, y0, x1, y1 = box
    m = mask.crop((x0, y0, x1, y1 + 1))
    return [v / 255.0 for v in m.resize((m.width, 1), Image.BOX).tobytes()]


def split_bands(prof, eps_low, rounds, cut_r):
    """两级行分割。

    先按绝对阈值拿粗带；再对每个粗带做「细化」：段内墨量的中位数当作该段的
    “正常水平”，墨量掉到它的 cut_r 倍以下的行就是行间谷 —— 切开。

    为什么必须细化：正文行距紧时，行与行之间并没有真正归零（汉字下伸部、标点、
    抗锯齿、JPEG 残留都会留一点墨，实测谷底 0.008~0.027），固定绝对阈值切不开，
    于是整块多行文字被当成“一个大墨块”。此处只用来估行高与切文本行。
    """
    bands = runs(prof, eps_low, 1)
    for _ in range(rounds):
        out = []
        for a, b in bands:
            seg = prof[a:b + 1]
            vals = sorted(v for v in seg if v > eps_low)
            if len(vals) < 4 or (b - a + 1) < 8:
                out.append((a, b))
                continue
            cut = max(eps_low * 2.0, cut_r * vals[len(vals) // 2])
            sub = [(a + s, a + e) for s, e in runs(seg, cut, 1) if e - s + 1 >= 3]
            out += sub if len(sub) > 1 else [(a, b)]
        bands = out
    return sorted(bands)


def estimate_text_h(span_pairs, W, H):
    """估正文行高：只用「x 跨度接近满行」的带（插图碎块、细线条跨度小，被排除），
    再迭代剔除超高的离群带（图块）。"""
    cand = [h for h, xs in span_pairs if h >= 4 and xs > P["wide_r"] * W]
    if not cand:
        cand = [h for h, xs in span_pairs if h >= 4]
    if not cand:
        return max(8, H // 40)
    cand.sort()
    med = cand[len(cand) // 2]
    for _ in range(2):
        f = [h for h in cand if h <= 3.0 * med] or cand
        m2 = f[len(f) // 2]
        if m2 == med:
            break
        med = m2
    return max(5, round(med))


def detect_skew(mask, max_deg, coarse, fine, det_w):
    """用「行投影锐度」测倾斜角 —— 返回把版面摆正所需的旋转角（度，逆时针为正）。

    原理：按候选角 a 把图旋转后做行投影 p[y] = 该行墨占比。
        文字摆正时墨集中在少数几行里，Σ p[y]² 最大；
        一旦倾斜，同一行字被摊到很多行上，Σ p[y]² 立刻掉下来。
        所以  a* = argmax_a Σ p_a[y]²  就是摆正角，直接喂给 Image.rotate() 即可。

    只搜 ±max_deg（顶到搜索边界视为可疑 → 返回 0，宁可不转），
    先在缩到 det_w 宽的缩略图上粗搜，再在最优点附近精搜。
    旋转时 fillcolor=0（背景，非墨），免得边角被当成墨拉平投影。
    """
    if mask.width < 16 or mask.height < 16:
        return 0.0
    im = mask
    if mask.width > det_w:
        s = det_w / mask.width
        im = mask.resize((det_w, max(8, int(round(mask.height * s)))), Image.BOX)

    def sharp(ang):
        r = im.rotate(ang, resample=Image.BILINEAR, fillcolor=0)
        p = r.resize((1, r.height), Image.BOX).tobytes()
        return sum((v / 255.0) ** 2 for v in p)

    best, bscore = 0.0, -1.0
    ang = -max_deg
    while ang <= max_deg + 1e-9:
        sc = sharp(ang)
        if sc > bscore:
            bscore, best = sc, ang
        ang += coarse
    if abs(best) >= max_deg - 1e-9:
        return 0.0                            # 顶到边界 → 可疑，不旋转
    lo, hi = max(-max_deg, best - coarse), min(max_deg, best + coarse)
    ang = lo
    while ang <= hi + 1e-9:
        sc = sharp(ang)
        if sc > bscore:
            bscore, best = sc, ang
        ang += fine
    return round(best, 2)


def block_components(mask, W, H, bs, min_fill):
    """把二值图按网格降采样成「墨块」，再做 8 邻接连通域 —— 得到若干墨团 bbox。

    bs 取「细」（≈0.12×行高）时，相邻汉字各自成块、分数线的上下不连通，
    文字与行内数学都只能形成「矮小块」；而插图是整片相连的墨 → 高大块。
    """
    gw = max(1, (W + bs - 1) // bs)
    gh = max(1, (H + bs - 1) // bs)
    grid = mask.resize((gw, gh), Image.BOX).tobytes()
    ink = [1 if v / 255.0 > min_fill else 0 for v in grid]

    lab = [-1] * (gw * gh)
    comps = []
    for i in range(gw * gh):
        if not ink[i] or lab[i] >= 0:
            continue
        cid = len(comps)
        q = deque([i])
        lab[i] = cid
        ax = ay = 10 ** 9
        bx = by = -1
        while q:
            j = q.popleft()
            jy, jx = divmod(j, gw)
            ax = min(ax, jx); bx = max(bx, jx)
            ay = min(ay, jy); by = max(by, jy)
            for dy in (-1, 0, 1):
                ny = jy + dy
                if ny < 0 or ny >= gh:
                    continue
                base = ny * gw
                for dx in (-1, 0, 1):
                    nx = jx + dx
                    if nx < 0 or nx >= gw:
                        continue
                    k = base + nx
                    if ink[k] and lab[k] < 0:
                        lab[k] = cid
                        q.append(k)
        comps.append((ax * bs, ay * bs,
                      min(W - 1, (bx + 1) * bs - 1), min(H - 1, (by + 1) * bs - 1)))
    return comps


def _gap(a, b):
    """两个 bbox 在 x、y 上的间隙（重叠时为 0）。"""
    gx = max(a[0] - b[2], b[0] - a[2], 0)
    gy = max(a[1] - b[3], b[1] - a[3], 0)
    return gx, gy


def merge_boxes(boxes, gap):
    """把 x、y 间隙都 <= gap 的框反复并起来（同一张图被切成的几块）。"""
    items = [list(b) for b in boxes]
    changed = True
    while changed:
        changed = False
        out = []
        for b in items:
            hit = None
            for g in out:
                gx, gy = _gap(b, g)
                if gx <= gap and gy <= gap:
                    hit = g
                    break
            if hit is None:
                out.append(b)
            else:
                hit[0] = min(hit[0], b[0]); hit[1] = min(hit[1], b[1])
                hit[2] = max(hit[2], b[2]); hit[3] = max(hit[3], b[3])
                changed = True
        items = out
    return items


def _overlap_y_r(a, b):
    """两个 bbox 的竖直重叠量 / 较矮者高度。"""
    ov = min(a[3], b[3]) - max(a[1], b[1]) + 1
    if ov <= 0:
        return 0.0
    return ov / float(min(a[3] - a[1] + 1, b[3] - b[1] + 1))


def cluster_merge(figs, gap, y_ovl, protected):
    """P0-1：吸收后，把同一水平带、x 间隙 <= gap 的图框并成外接整框。

    protected 里的框（同行选项图组）不参与合并，原样保留。
    """
    items = [list(f) for i, f in enumerate(figs) if i not in protected]
    keep = [list(f) for i, f in enumerate(figs) if i in protected]
    changed = True
    while changed:
        changed = False
        out = []
        for b in items:
            hit = None
            for g in out:
                if _overlap_y_r(b, g) < y_ovl:
                    continue
                gx, gy = _gap(b, g)
                if gx <= gap and gy <= gap:
                    hit = g
                    break
            if hit is None:
                out.append(b)
            else:
                hit[0] = min(hit[0], b[0]); hit[1] = min(hit[1], b[1])
                hit[2] = max(hit[2], b[2]); hit[3] = max(hit[3], b[3])
                changed = True
        items = out
    return keep + items


def find_option_groups(boxes, par, text_h, W):
    """P0-3：找「3–5 个等距、同高、同类小图」组成的同行选项图组。

    返回若干组（每组是 boxes 的下标列表）。只做识别，不改框。
    """
    lo_w = par["option_w_min_r"] * text_h
    hi_w = par["option_w_max_r"] * text_h
    lo_h = par["option_h_min_r"] * text_h
    hi_h = par["option_h_max_r"] * text_h
    cand = []
    for i, b in enumerate(boxes):
        w, h = b[2] - b[0] + 1, b[3] - b[1] + 1
        if lo_w <= w <= hi_w and lo_h <= h <= hi_h:
            cand.append(i)
    cand.sort(key=lambda i: (boxes[i][1] + boxes[i][3]) / 2.0)
    used = set()
    groups = []
    for p, i in enumerate(cand):
        if i in used:
            continue
        cy = (boxes[i][1] + boxes[i][3]) / 2.0
        grp = [i]
        for j in cand[p + 1:]:
            if j in used:
                continue
            cy2 = (boxes[j][1] + boxes[j][3]) / 2.0
            if abs(cy2 - cy) <= par["option_dy_r"] * text_h:
                grp.append(j)
        if not (par["option_min_n"] <= len(grp) <= par["option_max_n"]):
            continue
        grp.sort(key=lambda k: boxes[k][0])
        ws = [boxes[k][2] - boxes[k][0] + 1 for k in grp]
        hs = [boxes[k][3] - boxes[k][1] + 1 for k in grp]
        if max(hs) / float(min(hs)) > par["option_h_tol"]:
            continue
        if max(ws) / float(min(ws)) > par["option_w_tol"]:
            continue
        cxs = [(boxes[k][0] + boxes[k][2]) / 2.0 for k in grp]
        ds = [cxs[k + 1] - cxs[k] for k in range(len(cxs) - 1)]
        if min(ds) <= 0 or max(ds) / float(min(ds)) > par["option_gap_tol"]:
            continue
        span = boxes[grp[-1]][2] - boxes[grp[0]][0] + 1
        if span < par["option_span_w"] * W:
            continue
        groups.append(grp)
        used.update(grp)
    return groups


def looks_like_table(f, mask, text_h, text_w, par):
    """P0-4：通栏、且同时有闭合长横线与长竖线的块 → 判为表格。"""
    x0, y0, x1, y1 = f
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    if bw < par["table_w_r"] * max(1, text_w):
        return False
    if bh < par["min_comp_r"] * text_h:
        return False
    x0 = max(0, x0); y0 = max(0, y0)
    x1 = min(mask.width - 1, x1); y1 = min(mask.height - 1, y1)
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    if bw < 4 or bh < 4:
        return False
    reg = mask.crop((x0, y0, x1 + 1, y1 + 1))
    rp = [v / 255.0 for v in reg.resize((1, bh), Image.BOX).tobytes()]
    cp = [v / 255.0 for v in reg.resize((bw, 1), Image.BOX).tobytes()]
    nh = len(runs(rp, par["table_h_line"], 0))
    nv = len(runs(cp, par["table_v_line"], 0))
    return nh >= par["table_min_lines"] and nv >= par["table_min_lines"]


def merge_overlap_boxes(figs):
    """矩形相交 / 包含 → 并为一个图框（反复合并直到稳定）。"""
    items = [list(f) for f in figs]
    changed = True
    while changed:
        changed = False
        out = []
        for b in items:
            hit = None
            for g in out:
                if not (b[2] < g[0] or b[0] > g[2] or b[3] < g[1] or b[1] > g[3]):
                    hit = g; break
            if hit is None:
                out.append(b)
            else:
                hit[0] = min(hit[0], b[0]); hit[1] = min(hit[1], b[1])
                hit[2] = max(hit[2], b[2]); hit[3] = max(hit[3], b[3])
                changed = True
        items = out
    return items


# --------------------------------------------------------------------- 表格内图片
def table_inner_images(rgb, box, text_h, par):
    """从被判为表格的框内，按表格线切格，把含图片的单元格识别为独立图框。

    仅依赖表格内的几何结构：
      1) 灰度取墨；整行/整列墨占比高的行列为表格横竖线或色带 → 剔除；
      2) 用剔除后的残差按网格切出单元格（横线间 × 竖线间）；
      3) 单元格白底 + 存在大图形连通域（竖长条 h≥table_img_min_r×H 或大块）→ 判为图片格；
      4) 输出格内非白像素外接框（analysis 坐标）。
    """
    x0b, y0b, x1b, y1b = [int(v) for v in box]
    x0b = max(0, x0b); y0b = max(0, y0b)
    x1b = min(rgb.width - 1, x1b); y1b = min(rgb.height - 1, y1b)
    if x1b - x0b < 20 or y1b - y0b < 20:
        return []
    crop = rgb.crop((x0b, y0b, x1b + 1, y1b + 1))
    W, H = crop.size
    px = crop.load()
    thr = int(par["table_dark_thr"])
    dark = bytearray(W * H)
    for y in range(H):
        base = y * W
        for x in range(W):
            r, g, b = px[x, y]
            if (r * 299 + g * 587 + b * 114) // 1000 < thr:
                dark[base + x] = 1

    def _line_runs(vals, f):
        out = []; st = None
        for i, v in enumerate(vals):
            if v >= f and st is None:
                st = i
            if v < f and st is not None:
                out.append((st, i - 1)); st = None
        if st is not None:
            out.append((st, len(vals) - 1))
        return out

    rowfr = [sum(dark[y * W:(y + 1) * W]) / float(W) for y in range(H)]
    colfr = [sum(dark[y * W + x] for y in range(H)) / float(H) for x in range(W)]
    hr = _line_runs(rowfr, par["table_row_line_frac"])
    vr = _line_runs(colfr, par["table_col_line_frac"])
    if len(hr) < 1 or len(vr) < 1:
        return []
    ys = sorted(set([r[0] for r in hr] + [r[1] for r in hr]))
    xs = sorted(set([r[0] for r in vr] + [r[1] for r in vr]))
    inset = int(par["table_cell_inset_px"])
    bs = max(3, int(round(0.15 * text_h)))
    out = []
    for yi in range(len(ys) - 1):
        ya = ys[yi] + inset; yb = ys[yi + 1] - inset
        if yb - ya < 2.2 * text_h:
            continue
        for xi in range(len(xs) - 1):
            xa = xs[xi] + inset; xb = xs[xi + 1] - inset
            if xb - xa < 2.2 * text_h:
                continue
            # 背景需接近白色（蓝底表头跳过）
            tot = 0; bright = 0
            for y in range(ya, yb + 1, 3):
                for x in range(xa, xb + 1, 3):
                    r, g, b = px[x, y]
                    tot += 1
                    if min(r, g, b) > 232:
                        bright += 1
            if tot == 0 or bright / float(tot) < 0.35:
                continue
            # 单元格内按块连通域找主图形
            cw = xb - xa + 1; ch = yb - ya + 1
            gw = (cw + bs - 1) // bs; gh = (ch + bs - 1) // bs
            ink = bytearray(gw * gh)
            for gy in range(gh):
                for gx in range(gw):
                    cnt = 0
                    for yy in range(ya + gy * bs, min(yb + 1, ya + (gy + 1) * bs)):
                        base = yy * W
                        for xx in range(xa + gx * bs, min(xb + 1, xa + (gx + 1) * bs)):
                            cnt += dark[base + xx]
                    if cnt >= 2:
                        ink[gy * gw + gx] = 1
            # 单元格内连通域：出现「竖长条」(h≥2.2H,w≥0.45H) 或「大块」(w,h≥2.2H) 才判为图片格
            lab = [-1] * (gw * gh)
            has_img = False
            for i in range(gw * gh):
                if not ink[i] or lab[i] >= 0:
                    continue
                lab[i] = i; stack = [i]
                ax = ay = 10 ** 9; bx = by = -1
                while stack:
                    j = stack.pop(); jy, jx = divmod(j, gw)
                    ax = min(ax, jx); bx = max(bx, jx)
                    ay = min(ay, jy); by = max(by, jy)
                    for dy in (-1, 0, 1):
                        ny = jy + dy
                        if ny < 0 or ny >= gh:
                            continue
                        for dx in (-1, 0, 1):
                            nx = jx + dx
                            if nx < 0 or nx >= gw:
                                continue
                            k = ny * gw + nx
                            if ink[k] and lab[k] < 0:
                                lab[k] = i; stack.append(k)
                bw = (bx - ax + 1) * bs; bh = (by - ay + 1) * bs
                if (bh >= par["table_img_min_r"] * text_h and bw >= 0.45 * text_h) or \
                   (bw >= par["table_img_min_r"] * text_h and bh >= par["table_img_min_r"] * text_h):
                    has_img = True
                    break
            if not has_img:
                continue
            # 图片格：取格内非白像素外接框
            ix0 = iy0 = 10 ** 9; ix1 = iy1 = -1
            for y in range(ya, yb + 1):
                for x in range(xa, xb + 1):
                    r, g, b = px[x, y]
                    if min(r, g, b) < 232:
                        ix0 = min(ix0, x); ix1 = max(ix1, x)
                        iy0 = min(iy0, y); iy1 = max(iy1, y)
            if ix1 > ix0 and iy1 > iy0:
                out.append([x0b + ix0, y0b + iy0, x0b + ix1, y0b + iy1])
    return out


# --------------------------------------------------------------------- 腐蚀收缩
def _ink_mask_rgb(crop, par):
    """把 RGB 裁片转成「有墨」二值图 L（0/255）：暗像素或彩色像素为墨，近白为空白。"""
    r, g, b = crop.split()
    mn = ImageChops.darker(ImageChops.darker(r, g), b)
    mx = ImageChops.lighter(ImageChops.lighter(r, g), b)
    dark = mn.point(lambda v: 255 if v <= par["erode_ink_max"] else 0)
    sat = ImageChops.subtract(mx, mn).point(lambda v: 255 if v >= par["erode_sat_min"] else 0)
    return ImageChops.lighter(dark, sat)


def _mask_text_rows(m, x0, y0, rows):
    """把落在裁片内的正文字行带涂白（正文行不是图的墨，腐蚀时不得卡住边界）。"""
    if not rows:
        return
    cw, ch = m.size
    draw = ImageDraw.Draw(m)
    for (rx0, ry0, rx1, ry1) in rows:
        a = max(0, int(rx0) - x0); b = min(cw - 1, int(rx1) - x0)
        c = max(0, int(ry0) - y0); d = min(ch - 1, int(ry1) - y0)
        if a <= b and c <= d:
            draw.rectangle([a, c, b, d], fill=0)


def erode_tight_box(b, rgb, par, k=1.0, rows=()):
    """单框腐蚀收缩：从四边向内逐行/列剥离空白，直到边界行/列上出现「有效墨」。

    返回收缩后的框 [x0, y0, x1, y1]（不含则返回 None，由调用方保留原框）。
    k：坐标尺度系数（输出坐标为原图时 k = 1/scale，像素阈值同步放大）。
    rows：正文字行带（坐标与 b 同一尺度），腐蚀前先涂白，避免把正文行墨当图墨。
    """
    x0, y0, x1, y1 = [int(round(v)) for v in b]
    x0 = max(0, x0); y0 = max(0, y0)
    x1 = min(rgb.width - 1, x1); y1 = min(rgb.height - 1, y1)
    cw, ch = x1 - x0 + 1, y1 - y0 + 1
    if cw < 6 or ch < 6:
        return None
    m = _ink_mask_rgb(rgb.crop((x0, y0, x1 + 1, y1 + 1)), par)
    _mask_text_rows(m, x0, y0, rows)
    if m.getbbox() is None:
        return None
    # 行列墨量投影（BOX 缩到 1px：值为该行/列的墨占比 × 255）
    rowp = m.resize((1, ch), Image.BOX).tobytes()
    colp = m.resize((cw, 1), Image.BOX).tobytes()
    min_row = max(1, int(round(par["erode_min_px"] * k)),
                  int(round(par["erode_min_frac"] * cw)))
    min_col = max(1, int(round(par["erode_min_px"] * k)),
                  int(round(par["erode_min_frac"] * ch)))
    # BOX 量化有半像素舍入，阈值留 0.5 像素容差
    thr_row = 255.0 * (min_row - 0.5) / max(1, cw)
    thr_col = 255.0 * (min_col - 0.5) / max(1, ch)
    top = 0
    while top < ch and (rowp[top] == 0 or rowp[top] < thr_row):
        top += 1
    if top >= ch:
        return None
    bot = ch - 1
    while bot > top and (rowp[bot] == 0 or rowp[bot] < thr_row):
        bot -= 1
    left = 0
    while left < cw and (colp[left] == 0 or colp[left] < thr_col):
        left += 1
    if left >= cw:
        return None
    right = cw - 1
    while right > left and (colp[right] == 0 or colp[right] < thr_col):
        right -= 1
    # 过度收缩保护：阈值失灵（如超浅图）时保留原框
    if (right - left + 1) < max(8, int(par["erode_min_keep"] * cw)):
        return None
    if (bot - top + 1) < max(8, int(par["erode_min_keep"] * ch)):
        return None
    pad = max(1, int(round(par["erode_pad_px"] * k)))
    nx0 = max(x0, x0 + left - pad)
    ny0 = max(y0, y0 + top - pad)
    nx1 = min(x1, x0 + right + pad)
    ny1 = min(y1, y0 + bot + pad)
    return [nx0, ny0, nx1, ny1]


def erode_tight_boxes(figs, rgb, par, k=1.0, zones=(), rows=()):
    """对所有框执行腐蚀收缩；表格区（表格内提取的图片框）保持原样。"""
    out = []
    for b in figs:
        if zones:
            cx = (b[0] + b[2]) / 2.0
            cy = (b[1] + b[3]) / 2.0
            if any(z[0] <= cx <= z[2] and z[1] <= cy <= z[3] for z in zones):
                out.append(list(b))
                continue
        nb = erode_tight_box(b, rgb, par, k, rows)
        out.append(nb if nb is not None else list(b))
    return out


_LAST_META = {}


def merge_final_boxes(figs, gap, zones=()):
    """合并规则：相交/包含必并；同一高度带、水平间隙 ≤ gap 的并排框并为一个。"""
    def in_z(b):
        if not zones:
            return False
        cx = (b[0] + b[2]) / 2.0; cy = (b[1] + b[3]) / 2.0
        return any(z[0] <= cx <= z[2] and z[1] <= cy <= z[3] for z in zones)
    items = [list(f) for f in figs]
    changed = True
    while changed:
        changed = False
        out = []
        for b in items:
            if in_z(b):
                out.append(b); continue
            hit = None
            for g in out:
                if in_z(g):
                    continue
                yov = min(b[3], g[3]) - max(b[1], g[1]) + 1
                ymin = max(1, min(b[3] - b[1] + 1, g[3] - g[1] + 1))
                gx = max(b[0] - g[2], g[0] - b[2], 0)
                gy = max(b[1] - g[3], g[1] - b[3], 0)
                if (gx == 0 and gy == 0) or (yov / float(ymin) >= 0.5 and gx <= gap and gy == 0):
                    hit = g; break
            if hit is None:
                out.append(b)
            else:
                hit[0] = min(hit[0], b[0]); hit[1] = min(hit[1], b[1])
                hit[2] = max(hit[2], b[2]); hit[3] = max(hit[3], b[3])
                changed = True
        items = out
    return items


def vert_overlap(a, b):
    return min(a[3], b[3]) - max(a[1], b[1]) + 1


def _ink_bbox(mask, box):
    """box 内实际有墨像素的紧 bbox；无墨返回 None。"""
    x0, y0, x1, y1 = box
    bb = mask.crop((x0, y0, x1 + 1, y1 + 1)).getbbox()
    if not bb:
        return None
    return (bb[0] + x0, bb[1] + y0, bb[2] - 1 + x0, bb[3] - 1 + y0)


def _side_glyph_label(glyph_box, main_box, text_h, par):
    """glyph_box 是否像贴在 main_box 左右侧的选项字母标签。"""
    w, h = glyph_box[2] - glyph_box[0] + 1, glyph_box[3] - glyph_box[1] + 1
    if not (par["glyph_h_lo_r"] * text_h <= h <= par["glyph_h_hi_r"] * text_h
            and w <= par["glyph_w_r"] * text_h):
        return False
    if vert_overlap(glyph_box, main_box) < par["glyph_side_ov"] * h:
        return False
    cy_g = (glyph_box[1] + glyph_box[3]) / 2.0
    cy_m = (main_box[1] + main_box[3]) / 2.0
    return abs(cy_g - cy_m) <= par["glyph_center_r"] * (main_box[3] - main_box[1] + 1)


def _col_runs(mask, box):
    """box 内按「整列有墨/无墨」切成若干连续列段（列段之间至少隔 1 个空列）。"""
    x0, y0, x1, y1 = box
    m = mask.crop((x0, y0, x1 + 1, y1 + 1))
    w, h = m.size
    px = m.load()
    cols = [any(px[x, y] for y in range(h)) for x in range(w)]
    runs, s = [], None
    for x, v in enumerate(cols):
        if v and s is None:
            s = x
        elif not v and s is not None:
            runs.append((s, x - 1))
            s = None
    if s is not None:
        runs.append((s, w - 1))
    return runs


def _trim_side_glyph(mask, box, text_h, par, side):
    """若 bbox 左右极边有一块被空列隔开的字形标签（选项字母/标点），把它从框里去掉。"""
    runs = _col_runs(mask, box)
    if len(runs) < 2:
        return None
    x0, y0, x1, y1 = box
    max_w = par["glyph_w_r"] * text_h
    if side == "right":
        acc, total = [runs[-1]], runs[-1][1] - runs[-1][0] + 1
        keep = runs[:-1]
        for r in reversed(runs[:-1]):
            add = r[1] - r[0] + 1
            if total + add > max_w:
                break
            acc.insert(0, r)
            total += add
            keep = keep[:-1]
        if not keep:
            return None
        sx0, sx1 = acc[0][0], acc[-1][1]
    else:
        acc, total = [runs[0]], runs[0][1] - runs[0][0] + 1
        keep = runs[1:]
        for r in runs[1:]:
            add = r[1] - r[0] + 1
            if total + add > max_w:
                break
            acc.append(r)
            total += add
            keep = keep[1:]
        if not keep:
            return None
        sx0, sx1 = acc[0][0], acc[-1][1]
    glyph_box = _ink_bbox(mask, (x0 + sx0, y0, x0 + sx1, y1))
    main_box = _ink_bbox(mask, (x0 + keep[0][0], y0, x0 + keep[-1][1], y1))
    if not glyph_box or not main_box:
        return None
    if _side_glyph_label(glyph_box, main_box, text_h, par):
        return list(main_box)
    return None


def tighten_seed_box(mask, box, text_h, par):
    """种子框右缘若被空列隔出字形标签（下一选项的 A./B./C./D.），收紧到主体。

    只收右缘：图左缘的物理标注（坐标原点 O、矢量字母等）是图的一部分，保留。
    """
    nb = _trim_side_glyph(mask, box, text_h, par, "right")
    return nb if nb else list(box)


# --------------------------------------------------------------------- 主体
def analyze(path, **over):
    global _LAST_META
    par = dict(P)
    par.update({k: v for k, v in over.items() if v is not None})

    rgb = flatten_white(Image.open(path))
    gray = rgb.convert("L")
    W0, H0 = rgb.size                       # 原图尺寸

    # -1) 倾斜检测（缩略图）→ 在原分辨率上摆正。必须放在缩放之前，
    #     这样输出的坐标/尺寸与「摆正后的整图」严格一一对应。
    rotation = {"detected_deg": 0.0, "applied_deg": 0.0, "applied": False}
    if par["deskew"] and W0 >= 64 and H0 >= 64:
        dw = min(W0, par["deskew_det_w"])
        det = gray if dw == W0 else gray.resize(
            (dw, max(8, int(round(H0 * dw / W0)))), Image.BOX)
        dmask = det.point(lambda v: 255 if v <= otsu(det.histogram()) else 0)
        ink = sum(dmask.tobytes()) / 255.0 / float(det.width * det.height)
        if 0.004 < ink < 0.60:               # 空白图 / 全黑图 不测
            d = detect_skew(dmask, par["deskew_max"], par["deskew_coarse"],
                            par["deskew_fine"], par["deskew_det_w"])
            rotation["detected_deg"] = d
            if abs(d) >= par["deskew_min"]:
                gray = gray.rotate(d, resample=Image.BICUBIC, expand=True,
                                   fillcolor=255)
                rgb = rgb.rotate(d, resample=Image.BICUBIC, expand=True,
                                 fillcolor=(255, 255, 255))
                rotation["applied_deg"] = d
                rotation["applied"] = True
    W1, H1 = gray.size

    scale = 1.0
    im = gray
    if W1 > par["max_width"]:
        scale = par["max_width"] / W1
        im = gray.resize((par["max_width"], max(1, int(round(H1 * scale)))), Image.BOX)
    W, H = im.size

    thr = otsu(im.histogram())
    mask = im.point(lambda v: 255 if v <= thr else 0)

    # 0) 估「正文行高」
    rowp = [v / 255.0 for v in mask.resize((1, H), Image.BOX).tobytes()]
    rough = split_bands(rowp, par["eps_row"], par["refine_rounds"], par["refine_cut"])
    span_pairs = []
    for a, b in rough:
        cp = col_profile(mask, (0, a, W, b + 1))
        rr = runs(cp, par["eps_col"], 0)
        span_pairs.append((b - a + 1, (rr[-1][1] - rr[0][0] + 1) if rr else 0))
    text_h = estimate_text_h(span_pairs, W, H)

    # 1) 细网格连通域
    bs = max(3, int(round(par["block_r"] * text_h)))
    comps = block_components(mask, W, H, bs, par["block_fill"])
    comps = [c for c in comps
             if (c[2] - c[0] + 1) >= par["min_comp_r"] * text_h
             and (c[3] - c[1] + 1) >= par["min_comp_r"] * text_h]

    # 3) 选种子（像插图的连通块）并合并同一张图的碎块
    def is_margin_flat(c):
        """P0-2：页面上下边带里的宽扁块（页眉横条/装饰线）不是插图。"""
        cy = (c[1] + c[3]) / 2.0
        if not (cy < par["margin_band_r"] * H
                or cy > (1.0 - par["margin_bottom_r"]) * H):
            return False
        w, h = c[2] - c[0] + 1, c[3] - c[1] + 1
        return (w > par["fig_flat_w_r"] * text_h
                and h < par["margin_flat_h_r"] * text_h)

    def is_seed(i):
        c = comps[i]
        if is_margin_flat(c):
            return False
        w, h = c[2] - c[0] + 1, c[3] - c[1] + 1
        if h > par["fig_h_r"] * text_h and w > par["fig_w_r"] * text_h:
            return True
        if w > par["fig_flat_w_r"] * text_h and h > par["fig_flat_h_r"] * text_h:
            return True
        return False

    seed_idx = [i for i in range(len(comps)) if is_seed(i)]
    seed_flags = [False] * len(comps)
    for i in seed_idx:
        seed_flags[i] = True
    seed_tight = {i: tighten_seed_box(mask, comps[i], text_h, par) for i in seed_idx}
    seeds = [seed_tight[i] for i in seed_idx]
    figs = merge_boxes(seeds, par["fig_merge_r"] * text_h)

    # 4) 剔除「其实是行内大根号 / 大分数」的候选。
    #    \sqrt{\frac{mER}{q}} 这类行内大符号在细网格里也是一整块高墨，尺寸跟小插图重叠，
    #    光看宽高分不开。但它一定贴着自己那一行正文：把图框在掩膜上涂白后，
    #    若候选左侧 < 1.5×行高 处就有正文墨，那就是行内数学。
    #    必须在「吸收」之前做 —— 否则它会一路把整段选项文字吞进图框。
    if figs:
        tm = mask.copy()
        td = ImageDraw.Draw(tm)
        for f in figs:
            td.rectangle([f[0] - 2, f[1] - 2, f[2] + 2, f[3] + 2], fill=0)
        keep = []
        for f in figs:
            w, h = f[2] - f[0] + 1, f[3] - f[1] + 1
            if w < par["inline_w_r"] * text_h and h < par["inline_h_r"] * text_h:
                cp = col_profile(tm, (0, f[1], W, f[3] + 1))
                j = f[0] - 1
                g = 0
                while j >= 0 and cp[j] <= par["eps_col"]:
                    g += 1
                    j -= 1
                if g <= par["inline_gap_r"] * text_h:
                    continue
            keep.append(f)
        figs = keep

    # 2) 正文行模型：左对齐（缩进≤2 个文本宽）的连续若干字形块成行，作为图框上下膨胀边界
    def _inside_fig(c, boxes):
        return any(b[0] - 2 <= c[0] and c[2] <= b[2] + 2
                   and b[1] - 2 <= c[1] and c[3] <= b[3] + 2 for b in boxes)

    glyph_cand = []
    for i, c in enumerate(comps):
        w, h = c[2] - c[0] + 1, c[3] - c[1] + 1
        if par["text_line_h_min_r"] * text_h <= h <= par["text_line_h_max_r"] * text_h and w <= par["text_line_w_max_r"] * text_h:
            if not _inside_fig(c, figs):
                glyph_cand.append(i)
    glyph_cand.sort(key=lambda i: ((comps[i][1] + comps[i][3]) / 2.0, comps[i][0]))
    groups = []
    for i in glyph_cand:
        c = comps[i]; cy = (c[1] + c[3]) / 2.0
        hit = None; bestd = None
        for g in groups:
            d = abs(cy - g["cy"])
            if d <= par["text_line_dy_r"] * text_h and (bestd is None or d < bestd):
                hit = g; bestd = d
        if hit is None:
            groups.append({"items": [i], "cy": cy})
        else:
            hit["items"].append(i)
            hit["cy"] = sum((comps[j][1] + comps[j][3]) / 2.0 for j in hit["items"]) / len(hit["items"])
    group_cands = []
    for g in groups:
        idxs = sorted(g["items"], key=lambda i: comps[i][0])
        # 同 y 带内按大间隙切段，找「左侧连续文本段」作为正文行判据
        segs = [[idxs[0]]]
        for a, b in zip(idxs, idxs[1:]):
            gap = max(0, comps[b][0] - comps[a][2] - 1)
            if gap > par["text_line_gap_r"] * text_h:
                segs.append([b])
            else:
                segs[-1].append(b)
        left_seg_x0 = None
        for seg in segs:
            if len(seg) < par["text_line_min_blocks"]:
                continue
            sx0 = min(comps[i][0] for i in seg); sx1 = max(comps[i][2] for i in seg)
            if sx1 - sx0 + 1 < par["text_line_min_span_r"] * text_h:
                continue
            left_seg_x0 = sx0
            break
        if left_seg_x0 is not None:
            group_cands.append((idxs, left_seg_x0))
    line_prot = [False] * len(comps)
    text_rows = []
    if group_cands:
        lefts = sorted(x0 for (_idxs, x0) in group_cands)
        left_ref = lefts[len(lefts) // 2]
        limit = left_ref + par["text_line_indent_r"] * text_h
        for idxs, seg_x0 in group_cands:
            if seg_x0 > limit:
                continue
            y0 = min(comps[i][1] for i in idxs); y1 = max(comps[i][3] for i in idxs)
            x0 = min(comps[i][0] for i in idxs); x1 = max(comps[i][2] for i in idxs)
            for i in idxs:
                line_prot[i] = True
            # 同行内的行内公式/标点/分式线块（非图内）一并保护
            for i, c in enumerate(comps):
                if line_prot[i] or seed_flags[i] or _inside_fig(c, figs):
                    continue
                ov = min(c[3], y1) - max(c[1], y0) + 1
                hh = min(c[3] - c[1] + 1, y1 - y0 + 1)
                if ov >= 0.4 * hh and c[0] >= x0 - 1.5 * text_h and c[2] <= x1 + 1.5 * text_h:
                    line_prot[i] = True
                    x0 = min(x0, c[0]); x1 = max(x1, c[2])
                    y0 = min(y0, c[1]); y1 = max(y1, c[3])
            text_rows.append((x0, y0, x1, y1))
    textish = line_prot

    alive = [True] * len(comps)

    # 5a) 线阵图种子：若干条「等长、上下平行」的长细线（平行板/导轨/匀强场区域等）
    #     单条不满足种子尺寸，但叠在一起就是一张图；先立为图框，再交给吸收补周边散件。
    rule_idx = []
    for i, c in enumerate(comps):
        if seed_flags[i] or textish[i]:
            continue
        w, h = c[2] - c[0] + 1, c[3] - c[1] + 1
        if w >= par["rule_seed_w_r"] * text_h and h <= par["rule_seed_h_r"] * text_h:
            rule_idx.append(i)
    used_rule = set()
    for ai, ia in enumerate(rule_idx):
        if ia in used_rule:
            continue
        ca = comps[ia]
        wa = ca[2] - ca[0] + 1
        grp = [ia]
        for ib in rule_idx[ai + 1:]:
            if ib in used_rule:
                continue
            cb = comps[ib]
            wb = cb[2] - cb[0] + 1
            ov = min(ca[2], cb[2]) - max(ca[0], cb[0]) + 1
            if ov < 0.70 * min(wa, wb):
                continue
            if max(wa, wb) > 1.30 * min(wa, wb):
                continue
            gy = max(ca[1] - cb[3], cb[1] - ca[3], 0)
            if gy > par["rule_seed_gap_r"] * text_h:
                continue
            grp.append(ib)
        if len(grp) < par["rule_seed_min_n"]:
            continue
        bx0 = min(comps[i][0] for i in grp); by0 = min(comps[i][1] for i in grp)
        bx1 = max(comps[i][2] for i in grp); by1 = max(comps[i][3] for i in grp)
        if any(not (bx1 < f[0] or bx0 > f[2] or by1 < f[1] or by0 > f[3]) for f in figs):
            continue
        figs.append([bx0, by0, bx1, by1])
        for i in grp:
            used_rule.add(i)
            seed_flags[i] = True

    # 5) 把图框近旁的散件吸收进来（标注 / 引线 / 虚线 / 箭头 / 尺寸线）
    #    分方向限距：水平可放宽（× 阵列/标注多在左右），向上收紧（避免链式吞入图上方正文/公式），
    #    向下适中（含图下标注）；正文块 textish、其它种子 seed_flags 一律不许吸收。
    gap_x = par["fig_absorb_r_x"] * text_h
    gap_up = par["fig_absorb_up_r"] * text_h
    gap_down = par["fig_absorb_down_r"] * text_h
    changed = True
    while changed and figs:
        changed = False
        for i, c in enumerate(comps):
            if not alive[i] or textish[i] or seed_flags[i]:
                continue
            c = seed_tight.get(i, c)             # 种子按收紧后的框参与吸收
            best = None
            for k, f in enumerate(figs):
                # 图框右侧、纵向居中对齐的字形（下一选项字母/标点）是独立文本，不吸收
                if ((c[0] + c[2]) > (f[0] + f[2])
                        and _side_glyph_label(c, f, text_h, par)):
                    continue
                gx, gy = _gap(c, f)
                ylim = gap_up if c[3] < f[1] else (gap_down if c[1] > f[3] else max(gap_up, gap_down))
                if gx <= gap_x and gy <= ylim:
                    d = gx + gy
                    if best is None or d < best[0]:
                        best = (d, k)
            if best is not None:
                k = best[1]
                f = figs[k]
                figs[k] = [min(f[0], c[0]), min(f[1], c[1]),
                           max(f[2], c[2]), max(f[3], c[3])]
                alive[i] = False
                changed = True
    comps = [c for i, c in enumerate(comps) if alive[i]]

    # 5a-1) 重叠即并：相交/包含的图框先合并，再统一做上下吸附
    if len(figs) > 1:
        figs = merge_overlap_boxes(figs)

    # 5b) P0-3：已检出的图里若有「同行等距小图组」，标为受保护，不参与后合并
    prot_idx = set()
    for grp in find_option_groups(figs, par, text_h, W):
        prot_idx.update(grp)
    # 5c) P0-1：吸收后，同一水平带且间隙小的图框并为外接整框（选项小图组除外）
    if len(figs) > 1:
        figs = cluster_merge(figs, par["cluster_merge_r"] * text_h,
                             par["cluster_merge_y"], prot_idx)

    # 6) 图框内的碎块（图里的标注文字）算图的一部分
    def _inside(b):
        return any(f[0] - 2 <= b[0] and b[2] <= f[2] + 2
                   and f[1] - 2 <= b[1] and b[3] <= f[3] + 2 for f in figs)
    comps = [c for c in comps if not _inside(c)]

    # 6b) P0-3：剩余块里的「同行选项小图组」各自成图，不并入文本行
    option_figs = []
    if comps:
        ogroups = find_option_groups(comps, par, text_h, W)
        if ogroups:
            drop = set()
            for grp in ogroups:
                for k in grp:
                    option_figs.append(list(comps[k]))
                    drop.add(k)
            comps = [c for i, c in enumerate(comps) if i not in drop]

    # 7) 剩余连通块 → 文本行。
    #    单遍归并，两条准则按序试：
    #      ① 竖直重叠 >= row_ovl × 较矮者 → 直接并（正常的同一行）；
    #      ② 否则看中心距 —— 落在 row_center_r×行高 以内就并（管「大分数的分子/分母
    #         探到本行上下」的情况，否则分母会被切成一孤零零的窄行）。
    #    两条都不中，才另起一行。相邻正文行中心距约 1.5×行高，不会被误并。
    rows = []          # 每项 = [box]
    for i in sorted(range(len(comps)), key=lambda i: (comps[i][1], comps[i][0])):
        c = comps[i]
        cy = (c[1] + c[3]) / 2.0
        hit = None
        near = nbd = None
        for r in rows[-60:]:
            b = r[0]
            if b[3] < c[1] - 3 * text_h:
                continue
            ov = min(b[3], c[3]) - max(b[1], c[1]) + 1
            if ov >= par["row_ovl"] * min(b[3] - b[1] + 1, c[3] - c[1] + 1):
                hit = r
                break
            d = abs(cy - (b[1] + b[3]) / 2.0)
            if d <= par["row_center_r"] * text_h and (nbd is None or d < nbd):
                near, nbd = r, d
        hit = hit or near
        if hit is None:
            rows.append([list(c)])
        else:
            b = hit[0]
            b[0] = min(b[0], c[0]); b[1] = min(b[1], c[1])
            b[2] = max(b[2], c[2]); b[3] = max(b[3], c[3])
    text_lines = [tuple(r[0]) for r in rows]

    # 8) 回收「薄件拼出来的图」：上面那份「文本行」里，凡是又高又窄、还远离版心左缘的，
    #    都不是正文行，而是一张由薄块/虚线拼起来的装置图（平行板、平行导轨…）。
    if text_lines:
        margin_l = min(t[0] for t in text_lines)
        keep_t, rescue = [], []
        for t in text_lines:
            w, h = t[2] - t[0] + 1, t[3] - t[1] + 1
            if (h > par["row_fig_h_r"] * text_h and w < par["row_fig_w_r"] * text_h
                    and (t[0] - margin_l) > par["row_fig_l_r"] * text_h):
                rescue.append(t)
            else:
                keep_t.append(t)
        text_lines = keep_t
        figs += [list(t) for t in rescue]

    # 8) 插图尺寸过滤（被吸收撑大的框此时再收一次口；宽扁图走另一条放行线）
    figs = [f for f in figs
            if ((f[2] - f[0] + 1) > par["fig_min_w_r"] * text_h
                and (f[3] - f[1] + 1) > par["fig_min_h_r"] * text_h)
            or ((f[2] - f[0] + 1) > par["fig_flat_w_r"] * text_h
                and (f[3] - f[1] + 1) > par["fig_flat_h_r"] * text_h)]

    # 8b) P0-4：通栏且含闭合长横线/长竖线的块是表格；表格本身不计入插图，
    #     但要把单元格里的图片识别出来（表格内图片单独成框）。
    table_zones = []
    if figs:
        tw_rows = [t[2] - t[0] + 1 for t in text_lines]
        tw_ref = max(tw_rows) if tw_rows else int(0.82 * W)
        kept = []
        _rgb_small = None
        for f in figs:
            if looks_like_table(f, mask, text_h, tw_ref, par):
                table_zones.append(list(f))
                if _rgb_small is None:
                    _rgb_small = rgb.resize((W, H), Image.BOX)
                kept.extend(table_inner_images(_rgb_small, f, text_h, par))
            else:
                kept.append(f)
        figs = kept
    # P0-3 找回的选项小图组补回（它们本就小，不受尺寸门槛约束）
    figs += option_figs

    # 8c) 合并规则：重叠/相交必并；同高度带、水平间隙 ≤ merge_gap 的并排框并为一个
    if figs:
        figs = merge_final_boxes(figs, par["merge_gap_r"] * text_h, table_zones)

    # 8d) 腐蚀收缩：膨胀（吸收 + 合并）后，四边向内逐行/列剥离空白边缘，
    #     收到墨迹的最小外接矩形（最小矩形）。正文字行是膨胀的边界（正文块受保护、
    #     不被吸收，所以框不会越过文本行）；表格内提取的图片框保持原样。
    if figs and par["erode_ink_max"] > 0:
        _rgb_s = rgb if (W, H) == rgb.size else rgb.resize((W, H), Image.BOX)
        figs = erode_tight_boxes(figs, _rgb_s, par, 1.0, table_zones)

    # 9) 换算回原图坐标
    k = 1.0 / scale
    r = lambda v: int(round(v * k))
    text_lines = [(r(a), r(b), r(c), r(d)) for a, b, c, d in text_lines]
    figs = [(r(a), r(b), r(c), r(d)) for a, b, c, d in figs]
    W_f, H_f = W1, H1                       # 摆正后的整图尺寸（坐标基准）

    lines = []
    for (x0, y0, x1, y1) in sorted(text_lines, key=lambda t: t[1]):
        lines.append({"x0": x0, "y0": y0, "x1": x1, "y1": y1,
                      "w": x1 - x0 + 1, "h": y1 - y0 + 1})

    _text_rows_out = [(r(a), r(b), r(c), r(d)) for (a, b, c, d) in text_rows]
    _merge_gap_out = par["merge_gap_r"] * int(round(text_h * k))

    widths = sorted(l["w"] for l in lines)
    # 正文宽基准：最长正文行宽。没有正文行时（纯图页 / 整页被误判为图），
    # max_width=0 会让 w_ratio_of_text 的分母退化成 max(1,0)=1，输出一个
    # 等于图宽像素数的“伪比例”（如 1904.0），这不是比例，下游若据此定
    # \includegraphics 宽度会放大几十倍。回退到整图宽，保证比值恒 ≤1。
    text_w = widths[-1] if widths else 0
    if text_w <= 0:
        text_w = W_f
    res = {
        "file": str(path),
        "size": [W_f, H_f],
        "orig_size": [W0, H0],
        "scale_used": round(scale, 4),
        "rotation": rotation,
        "text_h": int(round(text_h * k)),
        "n_text_lines": len(lines),
        "text": {
            "max_width": text_w,
            "typical_width": widths[int(len(widths) * 0.9)] if widths else 0,
            "min_width": widths[0] if widths else 0,
            "left": min((l["x0"] for l in lines), default=0),
            "right": max((l["x1"] for l in lines), default=0),
            "max_line": max(lines, key=lambda l: l["w"]) if lines else None,
            "lines": lines,
        },
        "figures": [
            {"x0": a, "y0": b, "x1": c, "y1": d, "w": c - a + 1, "h": d - b + 1,
             "w_ratio_of_image": round((c - a + 1) / W_f, 4),
             "w_ratio_of_text": round((c - a + 1) / max(1, text_w), 4)}
            for a, b, c, d in figs
        ],
    }
    res["_image"] = rgb                      # 摆正后的整图（供画框 / 裁图 / 导出）
    _LAST_META = {                           # 供拆分封装后处理用（不进入输出 JSON 键）
        "text_rows": _text_rows_out,
        "merge_gap": _merge_gap_out,
        "table_zones": [(r(a), r(b), r(c), r(d)) for (a, b, c, d) in table_zones],
        "erode_k": (1.0 / scale),            # 原图坐标做腐蚀时的尺度系数
        "par": dict(par),
    }
    return res


# --------------------------------------------------------------------- 输出
def skew_note(res):
    """标题/摘要里那句倾斜说明。"""
    rot = res.get("rotation") or {}
    if rot.get("applied"):
        return f"倾斜 {rot['applied_deg']:+.2f}°（已摆正）"
    d = rot.get("detected_deg") or 0.0
    if abs(d) >= 0.01:
        return f"倾斜 {d:+.2f}°（未动）"
    return "无倾斜"


def report(res, show_lines=False):
    W, H = res["size"]
    print(f"■ {pathlib.Path(res['file']).name}   {W} × {H} px   正文行高≈{res['text_h']}px"
          f"   文本行 {res['n_text_lines']} 行   {skew_note(res)}")
    t = res["text"]
    ml = t["max_line"]
    if ml:
        print(f"  正文宽度：最长行 {t['max_width']} px（占图宽 {t['max_width']/W*100:.1f}%）"
              f"，行 x {ml['x0']}–{ml['x1']}，y {ml['y0']}–{ml['y1']}")
    else:
        print("  正文宽度：无")
    print(f"            典型行 {t['typical_width']} px，左边界 {t['left']}，右边界 {t['right']}")
    if res["figures"]:
        print(f"  插图 {len(res['figures'])} 处：")
        for i, f in enumerate(res["figures"], 1):
            print(f"    #{i}  x {f['x0']}–{f['x1']}  y {f['y0']}–{f['y1']}"
                  f"   （{f['w']}×{f['h']} px，占图宽 {f['w_ratio_of_image']*100:.1f}%，"
                  f"为正文宽的 {f['w_ratio_of_text']*100:.0f}%）")
    else:
        print("  插图 0 处")
    if show_lines:
        for l in t["lines"]:
            print(f"      行 y {l['y0']:>5}–{l['y1']:<5} x {l['x0']:>5}–{l['x1']:<5} 宽 {l['w']}")


def draw_boxes(img, res, out):
    """在（已摆正的）整图上画框：文本行=红，插图=蓝。坐标即 img 坐标。"""
    im = img.convert("RGB").copy()
    d = ImageDraw.Draw(im)
    for l in res["text"]["lines"]:
        d.rectangle([l["x0"], l["y0"], l["x1"], l["y1"]], outline=(220, 40, 40), width=2)
    for i, f in enumerate(res["figures"], 1):
        d.rectangle([f["x0"], f["y0"], f["x1"], f["y1"]], outline=(30, 90, 220), width=4)
        d.text((f["x0"] + 5, f["y0"] + 4), f"FIG{i}", fill=(30, 90, 220))
    im.save(out)
    return out


def jsonable(res):
    """剥掉下划线开头的内部键（PIL 对象等），只留可序列化的。"""
    return {k: v for k, v in res.items() if not k.startswith("_")}


def main():
    ap = argparse.ArgumentParser(description="行列墨水投影法：求正文文本宽度 + 插图位置")
    ap.add_argument("files", nargs="+")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--json-out", help="把 JSON 写到文件")
    ap.add_argument("--box", help="画标注框（文本行=红，插图=蓝）")
    ap.add_argument("--box-dir", help="给每张图输出标注框到该目录")
    ap.add_argument("--figs-out", help="把识别到的插图裁出来保存到该目录")
    ap.add_argument("--save-deskew", help="把摆正后的整图存到该目录")
    ap.add_argument("--no-deskew", action="store_true", help="关闭自动倾斜校正")
    ap.add_argument("--skew-max", type=float, help="倾斜搜索范围 ±此角度（默认 %.1f）" % P["deskew_max"])
    ap.add_argument("--skew-min", type=float, help="倾角小于此值不旋转（默认 %.2f）" % P["deskew_min"])
    ap.add_argument("--lines", action="store_true", help="打印每一行的坐标")
    ap.add_argument("--summary", action="store_true", help="多图时只打印一行摘要")
    ap.add_argument("--eps-row", type=float, help="行带阈值（默认 %.3f）" % P["eps_row"])
    ap.add_argument("--fig-h-r", type=float, help="插图高度门槛（默认 %.2f）×行高" % P["fig_h_r"])
    ap.add_argument("--block-r", type=float, help="网格粗细（默认 %.2f）×行高" % P["block_r"])
    ap.add_argument("--max-width", type=int, help="分析前缩放宽上限（默认 %d）" % P["max_width"])
    a = ap.parse_args()

    over = {"eps_row": a.eps_row, "fig_h_r": a.fig_h_r, "block_r": a.block_r,
            "max_width": a.max_width, "deskew": False if a.no_deskew else None,
            "deskew_max": a.skew_max, "deskew_min": a.skew_min}
    allres = []
    for i, f in enumerate(a.files):
        try:
            res = analyze(f, **over)
        except Exception as e:
            print(f"✗ {f}: {type(e).__name__}: {e}", file=sys.stderr)
            continue
        allres.append(res)
        stem = pathlib.Path(f).stem
        base = res["_image"]                 # 已摆正的整图

        if a.summary:
            t = res["text"]
            rot = res["rotation"]
            sk = f"  倾角 {rot['applied_deg']:+.2f}°" if rot["applied"] else ""
            print(f"{pathlib.Path(f).name:<34} {res['size'][0]:>5}×{res['size'][1]:<5} "
                  f"行高{res['text_h']:>3}  正文宽 {t['max_width']:>4}px"
                  f"({t['max_width']/res['size'][0]*100:>4.1f}%)  图 {len(res['figures'])} 处{sk}")
        elif a.json:
            print(json.dumps(jsonable(res), ensure_ascii=False, indent=2))
        else:
            report(res, show_lines=a.lines)
            if i < len(a.files) - 1:
                print()

        if a.box:
            draw_boxes(base, res, a.box)
            print(f"  → 标注图：{a.box}")
        if a.box_dir:
            pathlib.Path(a.box_dir).mkdir(parents=True, exist_ok=True)
            o = str(pathlib.Path(a.box_dir) / f"{stem}_box.png")
            draw_boxes(base, res, o)
        if a.save_deskew:
            pathlib.Path(a.save_deskew).mkdir(parents=True, exist_ok=True)
            base.save(str(pathlib.Path(a.save_deskew) / f"{stem}.png"))
        if a.figs_out:
            pathlib.Path(a.figs_out).mkdir(parents=True, exist_ok=True)
            for k, fig in enumerate(res["figures"], 1):
                base.crop((fig["x0"], fig["y0"], fig["x1"] + 1, fig["y1"] + 1)).save(
                    str(pathlib.Path(a.figs_out) / f"{stem}_fig{k}.png"))

    if a.json_out:
        pathlib.Path(a.json_out).write_text(
            json.dumps([jsonable(r) for r in allres], ensure_ascii=False, indent=2),
            encoding="utf-8")
        print(f"\nJSON → {a.json_out}")


if __name__ == "__main__":
    main()
