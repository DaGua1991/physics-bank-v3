#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PDF 取证探针 —— 把「公式读准 / 图归谁」这件事变成**跑一条命令看输出**。

为什么要有这个脚本
------------------
本流水线里最容易做错、也最难自己发现的两件事是：

  1. 公式的**结构**（分子分母谁上谁下、根号罩住哪几个字符、括号到哪结束）
  2. 图**归哪一道题**（浮动图锚点会整体提前一题；详解区的图会被误当成题干图）

这两件事**没有任何"看着差不多"的余地**——`√` 是矢量化多边形、分数线是线段，
两者都**不进 PDF 文本层**；图的长宽比在缩略图上肉眼不可分。
过去靠模型**现场写 pymupdf 代码**来查，于是同一份 docx，强模型查得对、弱模型瞎猜。

本脚本把那几段现场代码固化成子命令：**任何模型只要会跑命令、会读输出**，
就能拿到同一份事实。输出刻意做成纯文本表格，不依赖模型能否看图。

子命令（`-h` 看每个的完整判读口诀）
-----------------------------------
  order    按 y 坐标把「题号 / 选项号 / 图框」排成一列 —— 判图归属、判锚点漂移
           （`--all-blocks` 连每个文字块的 x0..x1 一起列，用于判题干行是否被截短）
  chars    取某页某区域的**文字坐标表**（span 级；`--raw` 切字符级）—— 重建公式
  ink      把某区域**渲染成 ASCII 网格** —— 分式上下 / 根号范围 / 括号跨度的终极手段
           （`--png <图>` 可直接吃 fig/ 里的位图，看不到图 / 无 PDF 时用）
  vec      列出某区域的**矢量图元**（分数线、根号）—— 补上文本层看不见的那一半
  pair     全页全量**图-文件配对**（比例容差）—— 一步把题区图 / 答案区图分开
  census   公式编码普查（oMath / OLE / VML / 图片式）—— 决定走哪条取源路
  media-map docx 媒体 ↔ fig/ 的 **md5 一一对应** —— 把 media 名钉到 _NN.png
  qfigs    逐题数 **⟦图⟧** —— 定题区应有图数，不比 PDF 碎片
  figs     每页内嵌图清单（含答案区分区）—— 反查漏图
  ratio    每页内嵌图的**宽高比清单** —— 源 ↔ 成品终检
  prime    私有区**撇号**扫描（O′ / m′）—— 平铺 get_text 会静默吞掉
  qnums    题号连续性（粗筛 + `search_for` 复核）—— 题号齐
  sheet    把 N 张图**拼成一张** —— 一次 Read 看全，别逐张 Read
  figcheck 图引用自检：**零缺失**(E1.2) + **显示比例**(E1.3)
  widths   落笔前给每张图的**建议宽度**（docx 显示宽 × 0.8，封顶 + 估高）

典型组合（读一个拿不准的公式）
------------------------------
  python3 probe.py chars P.pdf --page 3 --kw "匝数比" --dy 12   # 先定位这一行
  python3 probe.py ink   P.pdf --page 3 --bbox 300,196,420,214  # 看不清结构就渲网格
  python3 probe.py vec   P.pdf --page 3 --bbox 300,196,420,214  # 同时看有没有根号

典型组合（定图归属）
--------------------
  python3 probe.py order P.pdf --pages 1-6          # 看浮动图锚在哪一题
  python3 probe.py pair  P.pdf --fig-dir fig --stem "42周 滚动测试2"

约定
----
* **页号一律 1 起**（内部转 0 起），和源 PDF 阅读器一致。
* `--bbox` 写作 `x0,y0,x1,y1`，单位 pt，原点在**页面左上角**（pymupdf 约定）。
* 输出**只用 ASCII 与中文**，不用 `✓ ★ ⚠` 这类可能缺字形的符号——
  本流水线的核心教训就是「缺字形会静默丢字」，工具自己不该制造这种风险。
* 需要 `pymupdf`；仅 `pair` 子命令额外需要 `Pillow`（缺则自动降级为只列 PDF 侧）。
"""
import argparse
import glob
import hashlib
import os
import re
import sys
import zipfile
from pathlib import Path

__all__ = ["main"]

# docx OOXML 命名空间（census / media-map / qfigs / figcheck 用）
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
WP = '{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'

PT2CM = 0.0352778          # 1pt = 2.54/72 cm
CM2PT = 28.3465            # 1cm = 72/2.54 pt

# MT Extra / Symbol 私有区撇号（P1″b 的 prime 扫描）
PRIME_CODES = {0xF0A2, 0x2032, 0x2019, 0x27, 0x2035}

QRE = re.compile(r'^\s*(\d{1,2})[．.](?!\d)')
OPTRE = re.compile(r'^\s*([A-D])[．.]')


def need_pymupdf():
    try:
        import pymupdf                                  # noqa: F401
        return pymupdf
    except ImportError:
        sys.stderr.write(
            "[!] 缺 pymupdf。装一次即可：\n"
            "    python3 -m pip install pymupdf\n"
            "（若你的环境把包名暴露为 fitz 旧接口，本脚本也能用，但推荐 pymupdf>=1.24）\n")
        sys.exit(2)


def open_doc(path):
    pm = need_pymupdf()
    try:
        return pm.open(path)
    except Exception as e:                              # noqa: BLE001
        sys.stderr.write(f"[!] 打不开 PDF：{path}\n    {e}\n")
        sys.exit(2)


def parse_bbox(s):
    if not s:
        return None
    try:
        v = [float(x) for x in s.replace('，', ',').split(',')]
        assert len(v) == 4
        return v
    except Exception:                                   # noqa: BLE001
        sys.stderr.write(f"[!] --bbox 需要 4 个数字：x0,y0,x1,y1（收到 {s!r}）\n")
        sys.exit(2)


def parse_pages(s, n):
    """'3' | '1-6' -> (lo, hi)，1 起闭区间；None -> 全部"""
    if not s:
        return 1, n
    s = s.strip()
    if '-' in s:
        a, b = s.split('-', 1)
        lo, hi = int(a), int(b)
    else:
        lo = hi = int(s)
    if lo < 1 or hi > n:
        sys.stderr.write(f"[!] 页号超出范围：本 PDF 共 {n} 页（--pages 用 1 起）\n")
        sys.exit(2)
    return lo, hi


def check_page(pno, n):
    if not (1 <= pno <= n):
        sys.stderr.write(f"[!] 页号 {pno} 超出范围：本 PDF 共 {n} 页（--page 用 1 起）\n")
        sys.exit(2)


def clip_of(page, bbox):
    if bbox is None:
        return None
    pm = need_pymupdf()
    return pm.Rect(*bbox)


# --------------------------------------------------------------------------
# order —— 按 y 排「题号 / 选项号 / 图框」
# --------------------------------------------------------------------------
def cmd_order(args):
    doc = open_doc(args.pdf)
    lo, hi = parse_pages(args.pages, doc.page_count)
    ans_page, ans_why = find_ans_start(doc)
    print('# 答案区定位：%s'
          % (('起点 p%d' % (ans_page + 1)) if ans_page is not None
             else '未识别（全部按题区）'))
    print('# 文本行给的 x0..x1 用于 5a-补3b 判「题干行是否被截短」'
          '（题干占满全宽=右侧无图；明显短=右侧有图在绕排）。')
    for i in range(lo - 1, hi):
        page = doc[i]
        zone = '答案区' if (ans_page is not None and i >= ans_page) else '题区'
        items = []
        if args.all_blocks:
            for b in page.get_text('blocks'):
                txt = b[4].strip()
                if not txt:
                    continue
                items.append((b[1], 'blk', 'x%.0f-%.0f' % (b[0], b[2]),
                              txt[:44].replace('\n', '')))
        for b in page.get_text('blocks'):
            txt = b[4].strip()
            if not txt:
                continue
            xr = 'x%.0f-%.0f' % (b[0], b[2])
            for m in QRE.finditer(txt[:6]):
                items.append((b[1], 'txt', 'Q' + m.group(1),
                              '%s %s' % (xr, txt[:44].replace('\n', ''))))
            for m in OPTRE.finditer(txt[:4]):
                items.append((b[1], 'txt', 'opt' + m.group(1),
                              '%s %s' % (xr, txt[:30].replace('\n', ''))))
        for im in page.get_image_info(xrefs=True):
            r = im['bbox']
            if r[2] - r[0] < args.min_fig or r[3] - r[1] < args.min_fig:
                continue                                    # 跳过 logo / 装饰碎片
            items.append((r[1], 'fig',
                          'w%.0fh%.0f' % (r[2] - r[0], r[3] - r[1]),
                          'x%.0f-%.0f' % (r[0], r[2])))
        if not items:
            continue
        items.sort()
        print('== PAGE %d  [%s]' % (i + 1, zone))
        for y, kind, val, txt in items:
            print('   y=%6.1f %-3s %-16s %s' % (y, kind, val, txt))
    return 0


# --------------------------------------------------------------------------
# chars —— 文字坐标表（span 级 / --raw 字符级）
# --------------------------------------------------------------------------
def cmd_chars(args):
    doc = open_doc(args.pdf)
    n = doc.page_count
    pno = args.page
    check_page(pno, n)
    page = doc[pno - 1]
    clip = clip_of(page, parse_bbox(args.bbox))

    if args.kw:
        hits = page.search_for(args.kw)
        if not hits:
            sys.stderr.write(
                f"[!] 这一页找不到关键词 {args.kw!r}。\n"
                "    先确认：a) 页号对不对  b) 该词是否被换行拆开（换成更短的词再试）\n"
                "    c) 是不是在别的页 —— 用 order 子命令扫一遍全部页。\n")
            return 2
        r = hits[0]
        y0, y1 = r.y0 - args.dy, r.y1 + args.dy
        clip = need_pymupdf().Rect(args.x_lo, y0, args.x_hi, y1)
        print('# 由关键词定位：%r @ p%d  y=%.1f..%.1f（上下各留 %.0fpt）'
              % (args.kw, pno, r.y0, r.y1, args.dy))

    if clip is None:
        clip = page.rect

    print('== %s  p%d  bbox=(%.1f,%.1f,%.1f,%.1f)  %s'
          % (os.path.basename(args.pdf), pno, clip.x0, clip.y0, clip.x1, clip.y1,
             '字符级' if args.raw else 'span 级'))

    rd = page.get_text('rawdict', clip=clip)
    rows = []
    for blk in rd.get('blocks', []):
        for line in blk.get('lines', []):
            for sp in line.get('spans', []):
                txt = ''.join(c['c'] for c in sp.get('chars', []))
                if not txt.strip():
                    continue
                if args.raw:
                    for ch in sp.get('chars', []):
                        c = ch['c']
                        if not c.strip() and not args.keep_space:
                            continue
                        bb = ch['bbox']
                        rows.append((round(bb[1], 1), round(bb[0], 1),
                                     round(bb[2] - bb[0], 1), ch['size'],
                                     sp['font'], repr(c)[1:-1]))
                else:
                    bb = sp['bbox']
                    if sp['size'] < args.min_size:
                        continue
                    rows.append((round(bb[1], 1), round(bb[0], 1),
                                 round(bb[2] - bb[0], 1), sp['size'],
                                 sp['font'], txt.replace('\n', '\\n')))

    if not rows:
        print('   （该区域没有文字。若不是预期，多半是：图在这里 / bbox 给偏了 / '
              '或这是矢量线段 —— 试 ink 或 vec 子命令）')
        return 0

    rows.sort(key=lambda r: (round(r[0] / args.group), r[1]))
    last_y = None
    for y, x, w, size, font, txt in rows:
        if last_y is None or abs(y - last_y) > args.group:
            print('   --- 行 y=%.1f ---' % y)
            last_y = y
        print('   y=%6.1f x=%6.1f w=%5.1f sz=%4.1f %-28s %s'
              % (y, x, w, size, font[:28], txt))
    return 0


# --------------------------------------------------------------------------
# ink —— 区域墨迹渲染（ASCII 二维网格）
# --------------------------------------------------------------------------
def _render_grid(width, height, gray_at, cols, thresh, y0, y_per_px):
    """把一块位图压成 ASCII 网格（'#'=暗）。gray_at(x,y) 返回灰度 0-255。"""
    step = max(1, round(width / float(cols)))
    row_step = max(1, round(step * 2))
    for cy in range(0, height, row_step):
        row = []
        for cx in range(0, width, step):
            dark = False
            for dy in range(row_step):
                yy = cy + dy
                if yy >= height:
                    break
                for dx in range(step):
                    xx = cx + dx
                    if xx >= width:
                        break
                    if gray_at(xx, yy) < thresh:
                        dark = True
                        break
                if dark:
                    break
            row.append('#' if dark else '.')
        print('%6.1f %s' % (y0 + cy * y_per_px, ''.join(row)))


def cmd_ink(args):
    # ---- PNG 模式：直接吃 fig/ 里的图（5a-补7 / 5a-补15 的固化版）----
    if args.png:
        try:
            from PIL import Image
        except ImportError:
            sys.stderr.write("[!] PNG 模式需要 Pillow：python3 -m pip install pillow\n")
            return 2
        im = Image.open(args.png).convert("L")
        if args.crop:
            try:
                im = im.crop(tuple(float(v) for v in args.crop.split(',')))
            except Exception:                               # noqa: BLE001
                sys.stderr.write("[!] --crop 需要 4 个数：x0,y0,x1,y1（单位=像素）\n")
                return 2
        w, h = im.size
        px = im.load()
        print('== %s  %dx%d px' % (os.path.basename(args.png), w, h))
        print('# 判读：横贯的一条 #### = 分数线/根号顶杆；其上=分子，其下=分母。')
        print('#       单带=横排公式；双带+中间横线=竖排分式。左边数字是像素 y。')
        print('#       （图内自带的甲/乙/丙、轴标签读得出来时，那是比宽高比更硬的证据。）')
        print()
        _render_grid(w, h, lambda x, y: px[x, y], args.cols, args.thresh, 0, 1.0)
        return 0

    # ---- PDF 模式 ----
    if not args.pdf:
        sys.stderr.write("[!] 要么给 PDF（--page + --bbox），要么给 --png <图片>。\n")
        return 2
    doc = open_doc(args.pdf)
    n = doc.page_count
    pno = args.page
    if pno is None:
        sys.stderr.write("[!] PDF 模式必须给 --page（1 起）。\n")
        return 2
    check_page(pno, n)
    page = doc[pno - 1]
    pm = need_pymupdf()

    bb = parse_bbox(args.bbox)
    if bb is None:
        sys.stderr.write(
            "[!] ink 必须给 --bbox x0,y0,x1,y1（只看一小块，务必含分式上下两行）。\n"
            "    先用 chars --kw 定位这一行的 y，再取 y-10 .. y+10 左右。\n")
        return 2

    Z = args.zoom
    pix = page.get_pixmap(matrix=pm.Matrix(Z, Z), clip=pm.Rect(*bb))
    if pix.width == 0 or pix.height == 0:
        sys.stderr.write("[!] bbox 太小或落在页面外，渲不出内容。\n")
        return 2

    step = max(1, round(pix.width / float(args.cols)))
    row_step = max(1, round(step * 2))
    print('== %s  p%d  bbox=(%.1f,%.1f,%.1f,%.1f)'
          % (os.path.basename(args.pdf), pno, bb[0], bb[1], bb[2], bb[3]))
    print('# 每格约 %.2f x %.2f pt；左边数字是 y（pt）。'
          % (step / float(Z), row_step / float(Z)))
    print('# 判读：横贯的一条 #### = 分数线或根号顶杆；其上=分子/根号内，其下=分母。')
    print('#       逐行左移的短斜线 = 根号的勾；勾+顶杆的横向跨度 = 根号覆盖范围。')
    print('#       左端孤立的 ### 块常是前一个汉字的残影，不是公式字符。')
    print()

    full = pix.pixel
    _render_grid(pix.width, pix.height,
                 lambda x, y: sum(full(x, y)[:3]) / 3.0,
                 args.cols, args.thresh, bb[1], 1.0 / float(Z))
    return 0


# --------------------------------------------------------------------------
# vec —— 矢量图元（分数线 / 根号，文本层看不到的那一半）
# --------------------------------------------------------------------------
def cmd_vec(args):
    doc = open_doc(args.pdf)
    n = doc.page_count
    pno = args.page
    check_page(pno, n)
    page = doc[pno - 1]
    bb = parse_bbox(args.bbox)

    print('== %s  p%d  %s'
          % (os.path.basename(args.pdf), pno,
             'bbox=(%.1f,%.1f,%.1f,%.1f)' % tuple(bb) if bb else '全页'))
    print('# 文本层里没有 √（是填充多边形）、也没有分数线（是线段）——'
          '「没看到」不等于「源文没有」。')

    rows = []
    for dr in page.get_drawings():
        r = dr['rect']
        if bb and (r.x0 < bb[0] - 1 or r.y0 < bb[1] - 1 or
                   r.x1 > bb[2] + 1 or r.y1 > bb[3] + 1):
            continue
        hmax, kinds = 0.0, set()
        for it in dr['items']:
            kinds.add(it[0])
            if it[0] == 'l':
                p1, p2 = it[1], it[2]
                if abs(p1.y - p2.y) < 0.8:                  # 水平线
                    hmax = max(hmax, abs(p1.x - p2.x))
            elif it[0] == 're':
                rr = it[1]
                if rr.height < 1.5:                         # 细长矩形 = 线
                    hmax = max(hmax, rr.width)
        if hmax < args.min_len and not (
                dr['type'] in ('f', 'fs') and r.height < 12 and r.width >= 3):
            continue
        if dr['type'] in ('f', 'fs') and r.height < 12 and 3 <= r.width and hmax < 3:
            guess = '根号候选（勾+顶杆），覆盖宽度=下面的 x 跨度'
        elif hmax >= args.long_len:
            guess = '长横线：分数线 或 根号顶杆'
        else:
            guess = '短横线'
        rows.append((round(r.y0, 1), dr['type'], r.x0, r.x1, r.y1 - r.y0,
                     hmax, ''.join(sorted(kinds)), guess))

    if not rows:
        print('   （这一段没有可用的矢量图元。）')
        return 0

    rows.sort()
    print('   %-7s %-3s %-22s %-8s %-7s %s'
          % ('y0', 'typ', 'x0..x1', 'h(pt)', 'maxlen', '判读 / 图元种类'))
    for y0, typ, x0, x1, hh, hmax, kinds, guess in rows:
        print('   %-7.1f %-3s %6.1f..%-6.1f %8.1f %7.1f  %-9s %s'
              % (y0, typ, x0, x1, hh, hmax, kinds, guess))
    return 0


# --------------------------------------------------------------------------
# pair —— 全页全量图-文件配对（题区 / 答案区分离）
# --------------------------------------------------------------------------
def find_ans_start(doc):
    """定位答案区起始页（0 起）。

    只用一条判据是不够的：有的卷答案区**没有标题**（直接接着题目排），
    有的卷题区最后一页也会出现「详解」字样。按可靠性排三条，谁先命中用谁：
      1. 「参考答案」字样           —— 最可靠
      2. 页眉「答案第 N 页」        —— 每页都有，缺标题时靠它
      3. 该页起密集出现「【详解】」  —— 兜底

    返回 (页号 或 None, 命中的判据说明)。
    """
    texts = [doc[i].get_text() for i in range(doc.page_count)]
    for i, t in enumerate(texts):
        if '参考答案' in t:
            return i, '命中「参考答案」字样'
    for i, t in enumerate(texts):
        if re.search(r'答案\s*第\s*\d+\s*页', t):
            return i, '命中页眉「答案第 N 页」'
    for i, t in enumerate(texts):
        if t.count('【详解】') + t.count('【解析】') >= 2:
            return i, '该页起密集出现「【详解】」标记'
    return None, '三条判据都没命中（可能是纯题目无答案版）'


def deco_keys(doc, cover=0.8):
    """找出**装饰性重复图元**（页眉 logo、页脚横线）。

    特征：同一 (像素尺寸, 纵坐标) 在 >=cover 比例的页面上重复出现。
    它们不是题图，必须剔除，否则每页都会混进一行噪声——
    且会被算成「未配对」，把真正的漏图信号淹掉。
    """
    from collections import Counter
    tally = Counter()
    for pg in doc:
        for im in pg.get_image_info():
            b = im['bbox']
            tally[(round(im['width']), round(im['height']),
                   round(b[1] / 5.0) * 5)] += 1
    need = max(2, int(doc.page_count * cover))
    return {k for k, c in tally.items() if c >= need}


def cmd_pair(args):
    doc = open_doc(args.pdf)
    n = doc.page_count

    ans_page, ans_why = find_ans_start(doc)
    deco = deco_keys(doc, args.deco_cover)

    files = {}
    if args.fig_dir and os.path.isdir(args.fig_dir):
        pat = os.path.join(args.fig_dir, (args.stem or '') + '*')
        try:
            from PIL import Image
            for f in sorted(glob.glob(pat)):
                if os.path.isdir(f):
                    continue
                try:
                    files[os.path.basename(f)] = Image.open(f).size
                except Exception:                          # noqa: BLE001
                    pass
        except ImportError:
            sys.stderr.write('[!] 缺 Pillow，无法读 fig/ 里的图片尺寸，'
                             '降级为只列 PDF 侧。\n    python3 -m pip install pillow\n')
            files = {}
    elif args.fig_dir:
        sys.stderr.write(f'[!] 目录不存在：{args.fig_dir}\n')

    # ---- 1) 收集所有参与考察的图（滤掉小碎片与页眉装饰）----
    entries, deco_skipped = [], 0
    for i in range(n):
        zone = '答案区' if (ans_page is not None and i >= ans_page) else '题区'
        for im in sorted(doc[i].get_image_info(),
                         key=lambda z: (z['bbox'][1], z['bbox'][0])):
            b = im['bbox']
            w, h = b[2] - b[0], b[3] - b[1]
            if w < args.min_fig or h < args.min_fig:
                continue
            if (round(im['width']), round(im['height']),
                    round(b[1] / 5.0) * 5) in deco:
                deco_skipped += 1
                continue
            entries.append(dict(idx=len(entries), page=i, zone=zone, im=im,
                                w=w, h=h, y=b[1]))

    # ---- 2) 全局一对一匹配 ----
    # 逐图独立匹配会出错：同一份卷里常有两张**宽高比接近**但确实是不同的图
    # （如 `_03` 2.16 与 `_13` 2.19），各自都能配上，选错就多拷一张。
    # 正解是把所有 (题区图, 候选文件) 算出代价后**全局升序贪心**：
    # 代价 = x/y 两方向倍率的相对偏差（同宽高比才配得上）；
    # 一张 fig 文件**只允许**配一张页面图（除非源文用 srcRect 裁了两次）。
    # 答案区图**不参与匹配**——它们本来就不拷，参与只会污染结果。
    pairs, used = {}, set()
    if files:
        cands = []
        for e in entries:
            if e['zone'] != '题区':
                continue
            iw, ih = e['im']['width'], e['im']['height']
            if iw <= 0 or ih <= 0:
                continue
            for k, (W, H) in files.items():
                kx, ky = W / float(iw), H / float(ih)
                dev = abs(kx - ky) / max(kx, ky)
                if dev > args.tol or not (args.ratio_lo <= kx <= args.ratio_hi):
                    continue
                cands.append((dev, e['idx'], k, kx))
        cands.sort()
        for dev, idx, k, kx in cands:
            if idx in pairs or k in used:
                continue
            pairs[idx] = (k, round(kx, 2))
            used.add(k)

    print('== %s  共 %d 页' % (os.path.basename(args.pdf), n))
    if ans_page is None:
        print('# 答案区定位：%s' % ans_why)
        print('#   未识别出答案区 —— 全部页都当题区。若本卷其实有答案页，'
              '先用 order 子命令人工核对再决定拷哪几张。')
    else:
        print('# 答案区定位：%s -> 起点 p%d' % (ans_why, ans_page + 1))
        print('#   这一页及其后的图**一律不拷**（详解里常给每道题再配一次'
              '受力图 / v-t 图，长得和题干图很像）。')
    if files:
        print('# fig/ 认到 %d 个候选文件（倍率口径 docx/PDF，%.2f~%.2f）'
              % (len(files), args.ratio_lo, args.ratio_hi))
    else:
        print('# 未读 fig/ —— 只列 PDF 侧。加 --fig-dir <目录> 才能配对。')
    print()

    in_zone = ans_zone = 0
    unmatched = []
    for e in entries:
        im, zone = e['im'], e['zone']
        if zone == '题区':
            in_zone += 1
        else:
            ans_zone += 1
        k, f = pairs.get(e['idx'], (None, None))
        mark = ''
        if zone == '答案区':
            mark = '   <-- 答案区，不要拷'
        elif files and k is None:
            unmatched.append(e)
            mark = '   [!] 未配对'
        print('p%-2d %s y=%6.1f  %5dx%-5d px  %5.2fx%-5.2fcm  -> %s%s%s'
              % (e['page'] + 1, zone, e['y'], im['width'], im['height'],
                 e['w'] / 28.3465, e['h'] / 28.3465,
                 k or '(未配对)', (' (x%s)' % f) if f else '', mark))

    print()
    print('# 小计：**题区图 %d 张**（这些才拷）、答案区图 %d 张（不拷）；'
          '已自动跳过重复装饰图元 %d 张（页眉 logo 等）。'
          % (in_zone, ans_zone, deco_skipped))
    if unmatched:
        print('# [!] %d 张题区图没在 fig/ 里找到对应文件：' % len(unmatched))
        for e in unmatched:
            print('#     p%d  %dx%d px  %.2fx%.2fcm'
                  % (e['page'] + 1, e['im']['width'], e['im']['height'],
                     e['w'] / 28.3465, e['h'] / 28.3465))
        print('#     处理顺序：先放宽 --ratio-lo/--ratio-hi 再试；'
              '仍不中就是**漏提**，回 Step 1 重提，'
              '并核查 docx 与 PDF 是不是同一版本。')
    elif files:
        print('# [ok] 题区图逐张配对完成，没有未识别图。')
    print('# 收尾判据：题区张数 == 题干里说「如图所示」的题数，'
          '且每张图的 y 落在对应题干与选项之间。')
    return 0


# --------------------------------------------------------------------------
# docx 取证：census / media-map / qfigs / figcheck 共用的小工具
# --------------------------------------------------------------------------
def _docx_sheet(docx_path, member):
    try:
        with zipfile.ZipFile(docx_path) as z:
            return z.read(member).decode('utf-8', 'replace')
    except (OSError, KeyError) as e:
        sys.stderr.write(f"[!] 读不到 {member}：{docx_path}\n    {e}\n")
        sys.exit(2)


def _docx_lines(docx_path):
    """正文行（图片标 ⟦图⟧）。与 read_docx_text.py 的默认输出等价，
    内联在这里是为了让 probe.py 单装（organizer 侧）也能用。"""
    from xml.etree import ElementTree as ET
    root = ET.fromstring(_docx_sheet(docx_path, 'word/document.xml'))
    out = []
    for p in root.iter(W + 'p'):
        parts = []
        for ch in p.iter():
            if ch.tag == W + 't':
                parts.append(ch.text or '')
            elif ch.tag in (WP + 'inline', WP + 'anchor'):
                parts.append('⟦图⟧')
        line = ''.join(parts)
        if line.strip():
            out.append(line)
    return out


def _docx_drawings(docx_path):
    """按段落序数出所有 drawing（inline + anchor），解回 media 名与显示尺寸。

    返回 [dict(order, para, media, cx_cm, cy_cm)]。
    """
    from xml.etree import ElementTree as ET
    root = ET.fromstring(_docx_sheet(docx_path, 'word/document.xml'))
    rels = ET.fromstring(_docx_sheet(docx_path, 'word/_rels/document.xml.rels'))
    rmap = {r.get('Id'): r.get('Target') for r in rels.iter(PR + 'Relationship')}
    rows = []
    n = 0
    for pi, p in enumerate(root.iter(W + 'p')):
        for d in p.iter():
            if d.tag not in (WP + 'inline', WP + 'anchor'):
                continue
            n += 1
            ext = d.find(WP + 'extent')
            cx = int(ext.get('cx')) / 360000.0 if ext is not None else 0.0
            cy = int(ext.get('cy')) / 360000.0 if ext is not None else 0.0
            blip = d.find('.//' + A + 'blip')
            media = ''
            if blip is not None and blip.get(R + 'embed') in rmap:
                media = rmap[blip.get(R + 'embed')].split('/')[-1]
            rows.append(dict(order=n, para=pi, media=media, cx_cm=cx, cy_cm=cy))
    return rows


def _md5_of_dir(fig_dir, stem=None):
    """fig/ 里每个文件的 md5 → 文件名列表。"""
    m = {}
    d = Path(fig_dir)
    if not d.is_dir():
        return m
    for f in sorted(d.iterdir()):
        if not f.is_file():
            continue
        if stem and not f.name.startswith(stem):
            continue
        m.setdefault(hashlib.md5(f.read_bytes()).hexdigest(), []).append(f.name)
    return m


# --------------------------------------------------------------------------
# census —— 公式编码普查（Step 4 第一步）
# --------------------------------------------------------------------------
def _count_tag(x, tag):
    """数**开标签** `` <tag> `` / `` <tag ...> ``（不数 </tag>，也不误吞 <tagXxx）。"""
    return len(re.findall(r'<' + re.escape(tag) + r'(?=[\s/>])', x))


def cmd_census(args):
    x = _docx_sheet(args.docx, 'word/document.xml')
    # (键, 说明, 取值方式) —— 只数开标签，避免把 </…> 也数进去（旧内联版会翻倍）
    KEYS = [
        ('m:oMath', 'Word 原生公式（OMML）', 'tag'),
        ('m:f', 'OMML 分式', 'tag'),
        ('m:t', 'OMML 文本 run', 'tag'),
        ('w:object', 'OLE 对象（MathType / Equation 3.0）', 'tag'),
        ('o:OLEObject', 'OLE 内嵌声明', 'tag'),
        ('v:imagedata', '旧式 VML 图片 / 公式', 'tag'),
        ('wp:inline', '内联图（含图片式公式）', 'tag'),
        ('wp:anchor', '浮动图（题图常见）', 'tag'),
        ('w:tbl', '表格', 'tag'),
    ]
    print('== 公式编码普查  %s' % os.path.basename(args.docx))
    c = {}
    for key, desc, how in KEYS:
        c[key] = _count_tag(x, key)
        print('   %-14s %6d   %s' % (key, c[key], desc))
    n_mt = x.count('Equation.DSMT4')
    print('   %-14s %6d   %s' % ('Equation.DSMT4', n_mt, 'MathType 公式 ProgID'))
    print()
    if c['m:oMath']:
        print('# 结论：有 Word 原生公式（OMML）→ 可靠 m:t 逐 run 取字符'
              '（注意 m:f / m:rad 结构）；仍建议 PDF 视觉 + P0 MTEF 兜底。')
    elif c['o:OLEObject'] or n_mt:
        print('# 结论：公式全是 MathType / Equation OLE（w:t 里整段消失）→ '
              '走 P1（PDF 视觉）或 P1′/P1‴（坐标重建）+ P0 MTEF 精确确认。')
    else:
        print('# 结论：未见公式对象（oMath / OLE 均为 0）——若正文确有公式，'
              '可能是图片式，看 wp:inline 小图（高 < 0.6cm）。')
    print('# ⚠️ 「转写数量 >= N」的 N（下界）= m:oMath + w:object + 疑似图片式公式。')
    print('# （此处只数开标签；计数与旧版内联片段略有出入，以本版为准。）')
    return 0


# --------------------------------------------------------------------------
# media-map —— docx 媒体 ↔ fig/ 的 md5 一一对应（5a-补3）
# --------------------------------------------------------------------------
def cmd_media_map(args):
    stem = args.stem or Path(args.src).stem
    figs = _md5_of_dir(args.fig_dir, stem)
    with zipfile.ZipFile(args.src) as z:
        media = [n for n in z.namelist() if n.startswith('word/media/')]
        hits, miss, used = [], [], set()
        for m in media:
            h = hashlib.md5(z.read(m)).hexdigest()
            names = figs.get(h)
            if names:
                hits.append((os.path.basename(m), names))
                used.update(names)
            else:
                miss.append(os.path.basename(m))
    print('== media ↔ fig/ md5 配平   stem=%r' % stem)
    print('# 提图脚本是逐字节拷贝，所以 md5 恒等 —— 这是把 media 名钉到 _NN.png '
          '的最短路径（不猜任何序号）。')
    for name, names in hits:
        print('   %-18s -> %s' % (name, ', '.join(names)))
    for name in miss:
        print('   %-18s -> (fig/ 无此内容：被过滤 / 矢量 / 未提取)' % name)
    print()
    print('# 小结：命中 %d / 未命中 %d（media 共 %d）' % (len(hits), len(miss), len(media)))
    leftover = sorted(set(
        f for names in figs.values() for f in names) - used)
    if leftover:
        print('# [!] fig/ 里 %d 个文件在 media 里没有对应（可能是旧编号残留 / 手工放入）：'
              % len(leftover))
        for f in leftover[:10]:
            print('#     %s' % f)
    else:
        print('# [ok] fig/ 每个文件都能对回一个 media（无多余文件）。')
    return 0


# --------------------------------------------------------------------------
# ratio —— 每页内嵌图「宽 x 高 (r 宽高比)」清单（5a-补3c 终检）
# --------------------------------------------------------------------------
def cmd_ratio(args):
    for f in args.pdfs:
        doc = open_doc(f)
        print('== %s（共 %d 页）' % (os.path.basename(f), doc.page_count))
        total = 0
        for i, page in enumerate(doc):
            row = []
            for im in sorted(page.get_image_info(),
                             key=lambda z: (z['bbox'][1], z['bbox'][0])):
                b = im['bbox']
                w, h = b[2] - b[0], b[3] - b[1]
                if w < args.min_w:
                    continue
                wc, hc = w * PT2CM, h * PT2CM
                row.append('%.2fx%.2f(r%.2f)' % (wc, hc, (wc / hc) if hc else 0))
                total += 1
            print('   p%-3d %s' % (i + 1, ' '.join(row) if row else '(无)'))
        print('   合计 %d 张（宽 >= %.0fpt）' % (total, args.min_w))
        print()
    if len(args.pdfs) > 1:
        print('# 终检用法：源 PDF 与成品 PDF 各跑一次（或一次传两份），'
              '按序比对「宽 x 高 (r)」——比例逐张命中 = 映射与缩放双确认。')
    return 0


# --------------------------------------------------------------------------
# qfigs —— 逐题数 ⟦图⟧（5a-补6）
# --------------------------------------------------------------------------
def cmd_qfigs(args):
    body = '\n'.join(_docx_lines(args.docx))
    ans_hit = None
    for sep in ('参考答案：', '参考答案:', '答案与解析', '【详解】'):
        if sep in body:
            body = body.split(sep)[0]
            ans_hit = sep
            break
    pos = [(m.start(), m.group(1))
           for m in re.finditer(r'(?m)^(?:⟦图⟧)*(\d{1,2})[．.](?!\d)', body)]
    total = body.count('⟦图⟧')
    print('== 逐题数 ⟦图⟧  %s' % os.path.basename(args.docx))
    if ans_hit:
        print('# 已在 %r 处切掉答案区，只数题区。' % ans_hit)
    else:
        print('# 未找到答案区标志 —— 全部按题区数。')
    if not pos:
        print('# 未识别到题号行（源文题号写法特殊？）—— 退回整篇计数：⟦图⟧ = %d' % total)
        return 0
    per = []
    for i, (s, q) in enumerate(pos):
        e = pos[i + 1][0] if i + 1 < len(pos) else len(body)
        c = body[s:e].count('⟦图⟧')
        per.append((q, c))
    for q, c in per:
        print('   Q%-4s 图数=%d' % (q, c))
    print()
    print('# 小结：Q 共 %d 题，题区 ⟦图⟧ 合计 %d 张（各题之和 %d）。'
          % (len(per), total, sum(c for _, c in per)))
    print('# 判据：各题之和必须 == 题区 ⟦图⟧ 总数 == 题干说「如图所示」的题数。'
          '对不平先怀疑自己删多了/拷多了。')
    return 0


# --------------------------------------------------------------------------
# figs —— 每页内嵌图清单（含答案区分区，5a-补14）
# --------------------------------------------------------------------------
def cmd_figs(args):
    doc = open_doc(args.pdf)
    ans_page, why = find_ans_start(doc)
    lo, hi = parse_pages(args.pages, doc.page_count)
    print('== %s  内嵌图清单' % os.path.basename(args.pdf))
    print('# 答案区定位：%s' % (('起点 p%d' % (ans_page + 1)) if ans_page is not None else why))
    print('# 两类图必须先剔除才对得平：页眉 logo（每页重复）、小扁图（行内公式，'
          'width≈42pt×height≈18pt）。')
    n_zone = n_ans = 0
    for i in range(lo - 1, hi):
        page = doc[i]
        zone = '答案区' if (ans_page is not None and i >= ans_page) else '题区'
        for im in sorted(page.get_image_info(),
                         key=lambda z: (z['bbox'][1], z['bbox'][0])):
            b = im['bbox']
            w, h = b[2] - b[0], b[3] - b[1]
            if w < args.min_fig:
                continue
            if zone == '题区':
                n_zone += 1
            else:
                n_ans += 1
            print('   p%-3d [%s] y=%6.1f  w=%6.1fpt(%5.2fcm) h=%5.1fpt  %dx%dpx'
                  % (i + 1, zone, b[1], w, w * PT2CM, h, im['width'], im['height']))
    print()
    print('# 小结：题区 %d 张 / 答案区 %d 张（宽 >= %.0fpt）。' % (n_zone, n_ans, args.min_fig))
    print('# 题区张数应与 5a-补6 的「⟦图⟧」总数互证；不等就以 ⟦图⟧ 为准去查 PDF 漏判。')
    return 0


# --------------------------------------------------------------------------
# prime —— 私有区撇号扫描（P1″b）
# --------------------------------------------------------------------------
def cmd_prime(args):
    doc = open_doc(args.pdf)
    n = doc.page_count
    if args.pages:
        lo, hi = parse_pages(args.pages, n)
    elif args.page:
        check_page(args.page, n)
        lo = hi = args.page
    else:
        lo, hi = 1, n
    print('== 撇号扫描（PRIME 码点）  %s' % os.path.basename(args.pdf))
    print('# 判据用**精确码点集合**，不要用 `ord(c) >= 0xF000` —— '
          '全角标点（．，（））全落在 U+FF00–FFEF，会刷出几百条假 prime。')
    total = 0
    for i in range(lo - 1, hi):
        page = doc[i]
        rd = page.get_text('rawdict')
        for blk in rd.get('blocks', []):
            for line in blk.get('lines', []):
                cs = [c for s in line.get('spans', []) for c in s.get('chars', [])]
                for k, c in enumerate(cs):
                    if ord(c['c']) in PRIME_CODES:
                        total += 1
                        before = ''.join(x['c'] for x in cs[max(0, k - 16):k])
                        after = ''.join(x['c'] for x in cs[k + 1:k + 10])
                        print('   p%-3d %s [PRIME %s] %s'
                              % (i + 1, before, hex(ord(c['c'])), after))
    print()
    if total:
        print('# 命中 %d 处撇号 —— 逐个确认是「镜心 O′ / 质量 m′」还是噪声。' % total)
    else:
        print('# 本范围未命中撇号。')
    return 0


# --------------------------------------------------------------------------
# qnums —— 题号连续性：粗筛 + search_for 行级复核（E3.2）
# --------------------------------------------------------------------------
def cmd_qnums(args):
    doc = open_doc(args.pdf)
    text = '\n'.join(p.get_text() for p in doc)
    flat = re.sub(r'\s+', '', text)
    coarse_missing = [n for n in range(1, args.expect + 1)
                      if not re.search(r'(?<![0-9])%d[．.]' % n, flat)]

    def found(n):
        for p in doc:
            if p.search_for('%d.' % n) or p.search_for('%d．' % n):
                return True
        return False

    real, false_alarm = [], []
    for n in coarse_missing:
        (false_alarm if found(n) else real).append(n)

    print('== 题号连续性  %s（预期 1–%d）' % (os.path.basename(args.pdf), args.expect))
    print('# 正则只当**粗筛线索**；命中不足时先用 search_for 复核，再怀疑文档'
          '（题号后可能是半角 . 或全角 ．；上一题选项的 s²、0.36 会把紧跟的题号吞掉）。')
    if not coarse_missing:
        print('[ok] 粗筛 1–%d 全部命中。' % args.expect)
        return 0
    print('# 粗筛未命中 %d 个：%s' % (len(coarse_missing), coarse_missing))
    if false_alarm:
        print('# [假报警] search_for 已确认**存在**（正则误吞）：%s' % false_alarm)
    if real:
        print('[X] 复核后仍缺失：%s —— 可能整题未渲染。' % real)
        return 1
    print('[ok] 复核后全部存在（粗筛的 %d 个都是假报警）。' % len(false_alarm))
    return 0


# --------------------------------------------------------------------------
# sheet —— 拼版：把若干张图拼成一张，一次 Read 看全（5b）
# --------------------------------------------------------------------------
def cmd_sheet(args):
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        sys.stderr.write("[!] 拼版需要 Pillow：python3 -m pip install pillow\n")
        return 2
    fig_dir = Path(args.fig_dir)
    files = []
    if args.names:
        for tok in args.names.split(','):
            tok = tok.strip()
            if not tok:
                continue
            cand = None
            for f in sorted(fig_dir.glob('*%s*' % tok)):
                if f.is_file() and f.suffix.lower() in ('.png', '.jpg', '.jpeg',
                                                        '.bmp', '.gif', '.webp'):
                    cand = f
                    break
            if cand:
                files.append(cand)
            else:
                sys.stderr.write('[!] fig/ 里找不到 %r\n' % tok)
    else:
        exts = ('.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp')
        files = [f for f in sorted(fig_dir.glob('*'))
                 if f.is_file() and f.suffix.lower() in exts
                 and (not args.stem or f.name.startswith(args.stem))]
    if not files:
        sys.stderr.write('[!] 没有可拼的图（检查 --fig-dir / --stem / --names）\n')
        return 2

    cw, ch, cols = args.cell_w, args.cell_h, args.cols
    rows = (len(files) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * cw, rows * ch), 'white')
    d = ImageDraw.Draw(sheet)
    for i, f in enumerate(files):
        try:
            src = Image.open(f)
        except OSError as e:                                # noqa: BLE001
            sys.stderr.write('[!] 打不开 %s：%s\n' % (f.name, e))
            continue
        w0, h0 = src.size
        im = src.convert('RGB')
        im.thumbnail((cw - 20, ch - 50))
        x = (i % cols) * cw + 10
        y = (i // cols) * ch + 40
        sheet.paste(im, (x, y))
        d.text((x, (i // cols) * ch + 6), '%s %dx%d' % (f.name, w0, h0), fill='red')
    out = args.out or '/tmp/gua_fig_sheet.png'
    sheet.save(out)
    print('== 拼版 %d 张 → %s' % (len(files), out))
    print('# Read 这一张即可一次确认全部归属 —— 图内自带的甲/乙/丙是**最强证据**。')
    print('# 省下的是「逐张 Read」的 N 次调用。')
    return 0


# --------------------------------------------------------------------------
# figcheck —— 成品 tex 的图引用自检：零缺失（E1.2）+ 显示比例（E1.3）
# --------------------------------------------------------------------------
def cmd_figcheck(args):
    fig_dir = Path(args.fig_dir)
    tex = Path(args.tex).read_text(encoding='utf-8', errors='replace')
    refs = re.findall(r'\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}', tex)
    base = [os.path.basename(r) for r in refs]
    print('== 图引用自检  %s' % os.path.basename(args.tex))
    print('# tex 引用 %d 处，去重 %d 个；fig/ 目录：%s'
          % (len(refs), len(set(base)), fig_dir))

    absent = sorted({r for r in base if not (fig_dir / r).is_file()})
    rc = 0
    if absent:
        print('[X] E1.2 缺失 %d 个（fig/ 里找不到）：' % len(absent))
        for r in absent:
            print('     %s' % r)
        rc = 1
    else:
        print('[ok] E1.2 全部 %d 个引用文件都存在于 fig/。' % len(set(base)))

    bad = shown = 0

    def _summary():
        # 稳定的机器可读小结行 —— 供 preflight.py 解析（改词务必同步 preflight 的正则）
        print('# SUMMARY missing=%d bad=%d shown=%d' % (len(absent), bad, shown))

    # E1.3 需要源 docx
    if not args.src:
        print()
        print('[SKIP] E1.3 图显示比例：未给 --src <源.docx>，无法比对 wp:extent。')
        _summary()
        return rc
    if not Path(args.src).is_file():
        print()
        print('[SKIP] E1.3：--src 不存在：%s' % args.src)
        _summary()
        return rc
    try:
        from PIL import Image
    except ImportError:
        print()
        print('[SKIP] E1.3：缺 Pillow（python3 -m pip install pillow）。')
        _summary()
        return rc

    stem = args.stem or Path(args.src).stem
    md5map = _md5_of_dir(fig_dir, stem)
    drawings = _docx_drawings(args.src)
    print()
    print('== E1.3 图显示比例（docx wp:extent 的 ar vs fig 原图像素 ar）')
    print('# 判据：|Δar| > 0.05 说明源文**手工拖拽拉伸过**（不是裁剪），'
          '改用 width=Xcm,height=Ycm 还原。')
    with zipfile.ZipFile(args.src) as z:
        members = set(z.namelist())
        for d in drawings:
            if d['cx_cm'] <= 0 or d['cy_cm'] <= 0:
                continue
            ar_ext = d['cx_cm'] / d['cy_cm']
            fig_file = None
            member = ('word/media/' + d['media']) if d['media'] else None
            if member and member in members:
                h = hashlib.md5(z.read(member)).hexdigest()
                names = md5map.get(h)
                if names:
                    fig_file = names[0]
            if not fig_file:
                continue
            fpath = fig_dir / fig_file
            try:
                Wp, Hp = Image.open(fpath).size
            except OSError:                                 # noqa: BLE001
                continue
            ar_px = Wp / float(Hp)
            delta = abs(ar_ext - ar_px)
            shown += 1
            flag = '[X]' if delta > 0.05 else '[ok]'
            if delta > 0.05:
                bad += 1
            print('   %s #%-2d %-14s extent %5.2fx%-5.2fcm(r%.3f)  %-22s %dx%dpx(r%.3f)  Δar=%.3f'
                  % (flag, d['order'], d['media'], d['cx_cm'], d['cy_cm'], ar_ext,
                     fig_file, Wp, Hp, ar_px, delta))
    print()
    if not shown:
        print('[SKIP] 没有可对上的图（media 与 fig/ 未 md5 匹配上，先跑 media-map）。')
    elif bad:
        print('[X] %d 张图的比例偏差 > 0.05 —— 用 width=Xcm,height=Ycm 还原。' % bad)
        rc = 1
    else:
        print('[ok] 全部 %d 张图比例一致（|Δar| <= 0.05）。' % shown)
    _summary()
    return rc


# --------------------------------------------------------------------------
# widths —— 落笔前的图片宽度建议（docx wp:extent × 系数，封顶 + 估高）
# --------------------------------------------------------------------------
def cmd_widths(args):
    """按 docx 的显示宽度给出 ``\\includegraphics[width=…]`` 的建议值。

    口径（`gua-learningplan-organizer/references/template_conventions.md` §4bis）：
    B5 版心的图**默认取 docx 显示宽 × 0.8**（历次成品实测比值 0.63–0.91，
    集中在 0.78–0.88），再按落笔位置封顶。同时给出预计高度，
    竖长图（> 8cm）一眼可见、需单独下调宽度，免得整页只剩一张图。
    """
    try:
        from PIL import Image                        # noqa: F401  (仅用于确认可用)
    except ImportError:
        print('[X] 缺 Pillow（python3 -m pip install pillow）', file=sys.stderr)
        return 2
    stem = args.stem or Path(args.src).stem
    md5map = _md5_of_dir(args.fig_dir, stem)
    print('== 图片宽度建议  %s' % os.path.basename(args.src))
    print('# 口径：docx wp:extent 显示宽 x %.2f，上限 %.1fcm'
          '（题内 center；enumerate 内再减到约 14.4cm）'
          % (args.scale, args.max_width))
    print('# fig/ 里的文件名 + 建议宽度，可直接写进 \\includegraphics[width=…]')
    shown = 0
    with zipfile.ZipFile(args.src) as z:
        members = set(z.namelist())
        for d in _docx_drawings(args.src):
            if d['cx_cm'] <= 0 or d['cy_cm'] <= 0:
                continue
            fig_file = None
            member = ('word/media/' + d['media']) if d['media'] else None
            if member and member in members:
                names = md5map.get(hashlib.md5(z.read(member)).hexdigest())
                if names:
                    fig_file = names[0]
            if not fig_file:
                continue
            shown += 1
            raw = d['cx_cm'] * args.scale
            w = min(raw, args.max_width)
            h = w * (d['cy_cm'] / d['cx_cm'])         # 用 docx 显示比例估高
            note = []
            if raw > args.max_width:
                note.append('已封顶')
            if h > args.tall:
                note.append('高%.2fcm>%.1f 竖长图，需单独下调宽度' % (h, args.tall))
            print('   #%-2d %-28s extent %5.2fx%-5.2fcm -> width=%.2fcm  预计高 %.2fcm%s'
                  % (d['order'], fig_file, d['cx_cm'], d['cy_cm'], w, h,
                     ('  [' + '; '.join(note) + ']') if note else ''))
    if not shown:
        print('[SKIP] 没有可对上的图（media 与 fig/ 未 md5 匹配上，先跑 media-map）。')
    else:
        print('# SUMMARY figures=%d' % shown)
    return 0


# --------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(
        prog='probe.py',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description='PDF 取证探针：把公式结构 / 图归属变成可复现的命令输出。',
        epilog='各子命令都有独立说明，例如：  python3 probe.py chars -h')
    sub = ap.add_subparsers(
        dest='cmd',
        metavar='{order,chars,ink,vec,pair,census,media-map,ratio,qfigs,figs,'
                'prime,qnums,sheet,figcheck,widths}')

    p = sub.add_parser('order', help='按 y 排「题号/选项号/图框」——判图归属')
    p.add_argument('pdf')
    p.add_argument('--pages', default=None, help='如 1-6 或 3（1 起，默认全部）')
    p.add_argument('--min-fig', type=float, default=8.0, help='忽略小于此(pt)的图，默认 8')
    p.add_argument('--all-blocks', action='store_true',
                   help='连每个文字块的 x0..x1 一起列（5a-补3b 判题干行是否被截短）')
    p.set_defaults(func=cmd_order)

    p = sub.add_parser('chars', help='某页某区域的文字坐标表——重建公式结构')
    p.add_argument('pdf')
    p.add_argument('--page', type=int, required=True, help='页号（1 起）')
    p.add_argument('--bbox', default=None, help='x0,y0,x1,y1（pt）；与 --kw 二选一')
    p.add_argument('--kw', default=None, help='关键词：自动取它所在行 ±dy 的范围')
    p.add_argument('--dy', type=float, default=10.0, help='--kw 时上下各留多少 pt，默认 10')
    p.add_argument('--x-lo', type=float, default=36.0, help='--kw 时取的横向左边界，默认 36')
    p.add_argument('--x-hi', type=float, default=565.0, help='--kw 时取的横向右边界，默认 565')
    p.add_argument('--raw', action='store_true', help='字符级（默认 span 级，更易读）')
    p.add_argument('--keep-space', action='store_true', help='--raw 时保留空格字符')
    p.add_argument('--min-size', type=float, default=0.0, help='span 级忽略小于此字号')
    p.add_argument('--group', type=float, default=3.0, help='y 差小于此值算同一行，默认 3')
    p.set_defaults(func=cmd_chars)

    p = sub.add_parser('ink', help='区域墨迹渲染成 ASCII 网格——分式/根号的终极手段')
    p.add_argument('pdf', nargs='?', help='PDF 路径（PDF 模式必需；--png 模式省略）')
    p.add_argument('--page', type=int, default=None, help='页号（1 起；PDF 模式必需）')
    p.add_argument('--bbox', default=None,
                   help='x0,y0,x1,y1（pt），务必含分式上下两行；PNG 模式忽略')
    p.add_argument('--png', default=None,
                   help='PNG 模式：直接吃 fig/ 里的图（看不到图 / 无 PDF 时的兜底）')
    p.add_argument('--crop', default=None,
                   help='PNG 模式裁剪：x0,y0,x1,y1（**像素**）')
    p.add_argument('--zoom', type=int, default=6, help='放大倍数，默认 6（PDF 模式）')
    p.add_argument('--cols', type=int, default=120, help='目标列数，默认 120（自适应格宽）')
    p.add_argument('--thresh', type=int, default=150, help='灰度阈值，默认 150（越小越严）')
    p.set_defaults(func=cmd_ink)

    p = sub.add_parser('vec', help='列出矢量图元（分数线/根号）')
    p.add_argument('pdf')
    p.add_argument('--page', type=int, required=True, help='页号（1 起）')
    p.add_argument('--bbox', default=None, help='x0,y0,x1,y1（pt），默认全页')
    p.add_argument('--min-len', type=float, default=3.0, help='忽略短于此(pt)的线')
    p.add_argument('--long-len', type=float, default=9.0,
                   help='超过此长度(pt)算「长横线」，默认 9')
    p.set_defaults(func=cmd_vec)

    p = sub.add_parser('pair', help='全页全量图-文件配对——分开题区图/答案区图')
    p.add_argument('pdf')
    p.add_argument('--fig-dir', default=None, help='工作区的 fig/ 目录')
    p.add_argument('--stem', default=None, help='只配对这些前缀的文件，如 "42周 滚动测试2"')
    p.add_argument('--ratio-lo', type=float, default=0.20,
                   help='倍率下限（口径 docx/PDF），默认 0.20')
    p.add_argument('--ratio-hi', type=float, default=6.00,
                   help='倍率上限（口径 docx/PDF），默认 6.00')
    p.add_argument('--tol', type=float, default=0.03,
                   help='宽高比相对容差，默认 0.03（即 3%%）')
    p.add_argument('--deco-cover', type=float, default=0.8,
                   help='同尺寸同位置出现在此比例页面上即判为页眉装饰，默认 0.8')
    p.add_argument('--min-fig', type=float, default=25.0,
                   help='忽略小于此(pt)的图（滤碎片），默认 25')
    p.set_defaults(func=cmd_pair)

    # ---- docx 侧取证（不需要 PDF）----
    p = sub.add_parser('census', help='公式编码普查（Step 4 第一步）')
    p.add_argument('docx')
    p.set_defaults(func=cmd_census)

    p = sub.add_parser('media-map', help='docx 媒体 ↔ fig/ 的 md5 配平（5a-补3）')
    p.add_argument('--src', required=True, help='源 .docx')
    p.add_argument('--fig-dir', default='fig', help='fig/ 目录，默认 fig')
    p.add_argument('--stem', default=None, help='只配对此前缀的图（默认取 docx 主名）')
    p.set_defaults(func=cmd_media_map)

    p = sub.add_parser('qfigs', help='逐题数 ⟦图⟧（5a-补6）')
    p.add_argument('docx')
    p.set_defaults(func=cmd_qfigs)

    p = sub.add_parser('figcheck', help='图引用自检：零缺失(E1.2)+显示比例(E1.3)')
    p.add_argument('--tex', required=True, help='成品 .tex')
    p.add_argument('--fig-dir', default='fig', help='fig/ 目录，默认 fig')
    p.add_argument('--src', default=None, help='源 .docx（给上才做 E1.3 比例检查）')
    p.add_argument('--stem', default=None, help='fig 前缀（默认取 docx 主名）')
    p.set_defaults(func=cmd_figcheck)

    p = sub.add_parser('widths',
                       help='落笔前给每张图的建议宽度（docx 显示宽 x 0.8，封顶+估高）')
    p.add_argument('--src', required=True, help='源 .docx')
    p.add_argument('--fig-dir', default='fig', help='fig/ 目录，默认 fig')
    p.add_argument('--stem', default=None, help='fig 前缀（默认取 docx 主名）')
    p.add_argument('--scale', type=float, default=0.8,
                   help='docx 显示宽到成品的缩放系数，默认 0.8（B5 版心经验值）')
    p.add_argument('--max-width', type=float, default=15.2,
                   help='单图宽度上限(cm)，默认 15.2（题内 center）')
    p.add_argument('--tall', type=float, default=8.0,
                   help='超过此高度(cm)就提示「竖长图需下调」，默认 8')
    p.set_defaults(func=cmd_widths)

    p = sub.add_parser('sheet', help='拼版：N 张图拼成一张，一次 Read 看全（5b）')
    p.add_argument('--fig-dir', default='fig', help='fig/ 目录，默认 fig')
    p.add_argument('--stem', default=None, help='只拼此前缀的图（默认全部）')
    p.add_argument('--names', default=None,
                   help='逗号分隔的图号/片段，如 08,09,13（默认拼 --stem 全部）')
    p.add_argument('--cols', type=int, default=4, help='列数，默认 4')
    p.add_argument('--cell-w', type=int, default=440, help='格宽(px)，默认 440')
    p.add_argument('--cell-h', type=int, default=340, help='格高(px)，默认 340')
    p.add_argument('--out', default=None, help='输出 PNG（默认 /tmp/gua_fig_sheet.png）')
    p.set_defaults(func=cmd_sheet)

    # ---- 只读 PDF 的补充命令 ----
    p = sub.add_parser('ratio', help='每页内嵌图宽高比清单（5a-补3c 终检）')
    p.add_argument('pdfs', nargs='+', help='一份或两份 PDF（源 + 成品）')
    p.add_argument('--min-w', type=float, default=25.0,
                   help='忽略窄于此(pt)的图，默认 25')
    p.set_defaults(func=cmd_ratio)

    p = sub.add_parser('figs', help='每页内嵌图清单（含答案区分区，5a-补14）')
    p.add_argument('pdf')
    p.add_argument('--pages', default=None, help='如 1-6 或 3（1 起，默认全部）')
    p.add_argument('--min-fig', type=float, default=25.0,
                   help='忽略宽小于此(pt)的图，默认 25')
    p.set_defaults(func=cmd_figs)

    p = sub.add_parser('prime', help='私有区撇号扫描（P1″b，O′ / m′）')
    p.add_argument('pdf')
    p.add_argument('--page', type=int, default=None, help='单页（1 起）')
    p.add_argument('--pages', default=None, help='页范围，如 1-6（默认全部）')
    p.set_defaults(func=cmd_prime)

    p = sub.add_parser('qnums', help='题号连续性：粗筛 + search_for 复核（E3.2）')
    p.add_argument('pdf')
    p.add_argument('--expect', type=int, required=True, help='源卷实有题数')
    p.set_defaults(func=cmd_qnums)

    args = ap.parse_args(argv)
    if not getattr(args, 'func', None):
        ap.print_help()
        return 2
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())
