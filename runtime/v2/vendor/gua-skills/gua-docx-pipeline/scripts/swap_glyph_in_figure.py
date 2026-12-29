#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图内字形替换 —— 把配图里的某个数学符号整体换成另一个。

**为什么要这个脚本**：源卷里「题干符号」与「配图里画的符号」不一致是真实存在的
高频瑕疵（实测 `02周相互作用2` Q10：题干用 α=37°/60°，图里画的是 θ）。
`\\includegraphics` 无法改图内文字，排版层无解，只能做**像素级字形替换**：
在原位置擦除旧字形 → 用**同谱系字体**按**正确 x-height 比例**渲染新字形 → 按**基线**贴回。

用法
----
    python3 swap_glyph_in_figure.py \
        --image fig/xxx.png \
        --roi 60,50,145,112 \
        --old θ --new α \
        --at 98,78 \
        --preview /tmp/prev.png

参数
----
--image     目标 PNG（原地改写；首次运行自动备份为 <name>_orig.png）
--roi       x0,y0,x1,y1 搜索区域（**必须包住旧字形**，可略宽松）
--old/--new 旧字符 / 新字符（Unicode 字符，默认 θ → α）
--at        x,y 旧字形内部任意一点，用于精确锁定（ROI 内有多个候选时强烈建议给）
--font      字体文件；默认自动定位 TeX Gyre Termes Italic（Times 克隆，
            与国内教材插图同谱系）
--pad       擦除时向外膨胀像素数（默认 2）
--keep-彩色 保护饱和度高于该阈值的像素（默认 40，用于保住蓝色虚线等）
--preview   输出放大预览图，便于目视核验

关键实现要点（踩坑记录）
----
1. **字号不是「等高」而是按旧字符比例反推**：θ 带升部、α 只有 x-height，
   若让 α 高度 = θ 高度，α 会明显偏大。做法是用同字体分别量 h(θ)、h(α)，
   由图上旧字形高度反推字号，新字形自然获得正确比例（实测 θ:α ≈ 1:0.676）。
2. **基线对齐**：新字形底部与旧字形底部对齐（两者都无降部时即同基线）。
3. **擦除要保护彩色元素**：膨胀区内若像素是彩色的（max-min > 阈值）则跳过，
   否则会把穿过字形的蓝色虚线一起涂白。
4. **备份**：脚本只写 <name>_orig.png 一次，重复运行不会覆盖已有备份。
5. ⚠️ 重新从 docx 提图会**覆盖**改好的图 —— 改完记得别再重跑提图，或把改动
   同步到源 fig 目录。
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from collections import deque
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit('需要 Pillow：pip install pillow')


def find_default_font() -> str:
    """定位 TeX Gyre Termes Italic（Times 克隆）。"""
    candidates = []
    kpse = shutil.which('kpsewhich')
    if kpse:
        try:
            out = subprocess.run([kpse, 'texgyretermes-italic.otf'],
                                 capture_output=True, text=True, timeout=20)
            p = out.stdout.strip()
            if p:
                candidates.append(p)
        except Exception:
            pass
    candidates += [
        '/usr/local/texlive/2025/texmf-dist/fonts/opentype/public/tex-gyre/texgyretermes-italic.otf',
        '/usr/local/texlive/2024/texmf-dist/fonts/opentype/public/tex-gyre/texgyretermes-italic.otf',
        '/Library/TeX/texmf-dist/fonts/opentype/public/tex-gyre/texgyretermes-italic.otf',
    ]
    for c in candidates:
        if Path(c).exists():
            return c
    sys.exit('未找到 TeX Gyre Termes Italic，请用 --font 显式指定（kpsewhich 定位）')


def is_dark(p, thr=120):
    return p[0] < thr and p[1] < thr and p[2] < thr


def is_colored(p, thr=40):
    return (max(p[:3]) - min(p[:3])) > thr


def components(px, roi):
    """ROI 内黑色像素的 8-连通分量。"""
    x0, y0, x1, y1 = roi
    seen, comps = set(), []
    for yy in range(y0, y1):
        for xx in range(x0, x1):
            if (xx, yy) in seen or not is_dark(px[xx, yy]):
                continue
            q = deque([(xx, yy)])
            seen.add((xx, yy))
            pts = []
            while q:
                cx, cy = q.popleft()
                pts.append((cx, cy))
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        nx, ny = cx + dx, cy + dy
                        if (x0 <= nx < x1 and y0 <= ny < y1
                                and (nx, ny) not in seen and is_dark(px[nx, ny])):
                            seen.add((nx, ny))
                            q.append((nx, ny))
            comps.append(pts)
    comps.sort(key=len, reverse=True)
    return comps


def bbox(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def glyph_h(font: ImageFont.FreeTypeFont, ch: str) -> int:
    img = Image.new('L', (600, 600), 0)
    ImageDraw.Draw(img).text((150, 150), ch, font=font, fill=255)
    bb = img.getbbox()
    return 0 if bb is None else bb[3] - bb[1]


def main() -> int:
    ap = argparse.ArgumentParser(description='图内字形替换（θ→α 之类）')
    ap.add_argument('--image', required=True)
    ap.add_argument('--roi', required=True, help='x0,y0,x1,y1')
    ap.add_argument('--old', default='\u03b8')
    ap.add_argument('--new', default='\u03b1')
    ap.add_argument('--at', default=None, help='x,y 旧字形内一点（推荐）')
    ap.add_argument('--font', default=None)
    ap.add_argument('--pad', type=int, default=2)
    ap.add_argument('--keep-colored', type=int, default=40, dest='keep_colored')
    ap.add_argument('--preview', default='/tmp/swap_preview.png')
    ap.add_argument('--no-backup', action='store_true')
    args = ap.parse_args()

    src = Path(args.image)
    if not src.exists():
        sys.exit(f'图片不存在：{src}')
    roi = tuple(int(v) for v in args.roi.split(','))
    if len(roi) != 4:
        sys.exit('--roi 需要 4 个整数 x0,y0,x1,y1')
    font_path = args.font or find_default_font()

    # ---------- 备份 ----------
    backup = src.with_name(src.stem + '_orig' + src.suffix)
    if not args.no_backup and not backup.exists():
        shutil.copy2(src, backup)
        print(f'已备份 -> {backup.name}')
    elif backup.exists():
        print(f'备份已存在，沿用：{backup.name}')

    im = Image.open(src).convert('RGB')
    W, H = im.size
    px = im.load()

    # ---------- 定位旧字形 ----------
    comps = components(px, roi)
    if not comps:
        sys.exit('ROI 内未找到任何深色连通块，请放宽 --roi')
    print(f'ROI{roi} 内连通块 {len(comps)} 个（前 6）：')
    for c in comps[:6]:
        x0, y0, x1, y1 = bbox(c)
        print(f'  {len(c):5d}px  x{x0}-{x1} y{y0}-{y1}  w={x1-x0+1} h={y1-y0+1}')

    target = None
    if args.at:
        ax, ay = (int(v) for v in args.at.split(','))
        for c in comps:
            if any(abs(p[0] - ax) <= 1 and abs(p[1] - ay) <= 1 for p in c):
                target = c
                break
        if target is None:                       # 种子点不在笔画上 → 取最近块
            def dist(c):
                x0, y0, x1, y1 = bbox(c)
                return max(x0 - ax, 0, ax - x1) ** 2 + max(y0 - ay, 0, ay - y1) ** 2
            target = min(comps, key=dist)
            print('⚠️ --at 未落在笔画上，已取距离最近的块；请核对上方 bbox')
    else:
        cand = [c for c in comps
                if 8 <= (bbox(c)[2] - bbox(c)[0] + 1) <= 30
                and 16 <= (bbox(c)[3] - bbox(c)[1] + 1) <= 45]
        if not cand:
            sys.exit('未找到形如单字形的候选块，请用 --at 精确指定')
        target = max(cand, key=len)
        if len(cand) > 1:
            print(f'⚠️ 有 {len(cand)} 个候选，已自动取最大者；建议用 --at 明确指定')

    bx0, by0, bx1, by1 = bbox(target)
    print(f'\n锁定旧字形「{args.old}」：x{bx0}-{bx1} y{by0}-{by1} '
          f'宽{bx1-bx0+1} 高{by1-by0+1} 像素{len(target)}')

    # 取旧字形最深 10% 像素的均值作为新字形颜色（避开抗锯齿边缘把笔画拉浅）
    k = max(1, len(target) // 10)
    ink = tuple(
        sum(sorted(px[x, y][c] for (x, y) in target)[:k]) // k
        for c in range(3)
    )
    print(f'墨色 = {ink}（取最深 10% 像素均值）')

    # ---------- 擦除（膨胀 + 保护彩色像素）----------
    erase, kept = set(), 0
    for (cx, cy) in target:
        for dx in range(-args.pad, args.pad + 1):
            for dy in range(-args.pad, args.pad + 1):
                erase.add((cx + dx, cy + dy))
    for (ex, ey) in erase:
        if 0 <= ex < W and 0 <= ey < H:
            if is_colored(px[ex, ey], args.keep_colored):
                kept += 1
                continue
            px[ex, ey] = (255, 255, 255)
    print(f'擦除 {len(erase)} 像素，保护彩色元素像素 {kept} 个')

    # ---------- 渲染新字形（按旧字符比例反推字号）----------
    probe = ImageFont.truetype(font_path, 200)
    h_old_font = glyph_h(probe, args.old)
    h_new_font = glyph_h(probe, args.new)
    if h_old_font == 0 or h_new_font == 0:
        sys.exit(f'字体 {font_path} 缺少「{args.old}」或「{args.new}」字形')
    h_img = by1 - by0 + 1
    order = int(round(200 * h_img / h_old_font))
    font = ImageFont.truetype(font_path, order)

    mask = Image.new('L', (600, 600), 0)
    ImageDraw.Draw(mask).text((200, 200), args.new, font=font, fill=255)
    mb = mask.getbbox()
    glyph = mask.crop(mb)
    gw, gh = glyph.size
    print(f'字体 {Path(font_path).name}：{args.old}→{h_old_font}px / '
          f'{args.new}→{h_new_font}px（[email protected]）｜比例 {h_new_font/h_old_font:.3f}')
    print(f'目标字号 {order}pt -> 新字形 {gw}x{gh}px（图上旧字形高 {h_img}px）')

    # ---------- 基线对齐 + 水平居中贴回 ----------
    left = bx0 + (bx1 - bx0 + 1 - gw) // 2
    top = by1 - gh + 1
    im.paste(ink, (left, top), glyph)
    print(f'新字形贴于 x{left} y{top}（底边对齐旧字形底边 y={by1}）')

    im.convert('RGBA').save(src)
    print(f'\n✔ 已写出 {src}')

    # ---------- 预览 ----------
    if args.preview:
        pad = 30
        box = (max(0, bx0 - pad * 2), max(0, by0 - pad), min(W, bx1 + pad * 2), min(H, by1 + pad))
        prev = im.crop(box)
        prev = prev.resize((prev.width * 4, prev.height * 4), Image.LANCZOS)
        prev.save(args.preview)
        print(f'预览（4×）{args.preview} —— 请目视核对字形/基线/是否伤及图形元素')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
