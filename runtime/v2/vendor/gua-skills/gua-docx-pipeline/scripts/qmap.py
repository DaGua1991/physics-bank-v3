#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""[已并入 `probe.py order` —— 保留仅为向后兼容；新流程请用
     python3 scripts/probe.py order <pdf> --pages 1-6
   `probe.py` 是统一的 PDF 取证探针（15 个子命令，见 `probe.py -h`）。]

把 PDF 某页的「题目号 / 选项号 / 图片 bbox」按 **纵坐标 y** 排成一列打印。

用途：判定**浮动图的归属**——Word 里浮动图的锚点段落可能整体**提前/滞后一题**，
docx 结构说了不算，以 PDF 实测 y 坐标为准。

典型判据（见 gua-learningplan-organizer/references/template_conventions.md §13bis）：
  「某题题干写着『如图所示』，但 docx 里该题前后都没有 ⟦图⟧ 锚点」
  → 别急着判"源文漏图"，先用本脚本看**下一题**的图是不是被锚到了**上一题**的选项段。
  实例：`21周 电磁感应22` Q4 —— 图锚在 Q3 选项 D 段（docx p015），
  但 PDF 里 bbox 落在 Q4 题干**上方**（p2 y=80 vs Q4 题干 y=115），要素全是 Q4 的
  （导轨 ab/cd + 导体棒 MN + 虚线框 + 定值电阻 r + 「粗糙」标记 + 轨道间距 L）
  → 判定归 Q4。

用法:
  python3 qmap.py <同名.pdf> [--pages 1-6]

输出示例:
  == PAGE 2
     y=  80.5 fig w146h82        x413-559
     y= 115.4 txt Q4             4．如图所示，足够长的平行金属导轨ab、cd 置于水…
     y= 241.4 txt optA           A．能使导体棒MN 运动，矩形区域磁场的速度至少为6m/s

依赖：pymupdf（fitz）。
"""
import argparse
import re
import sys

import pymupdf

QRE = re.compile(r'^\s*(\d{1,2})[．.](?!\d)')
OPTRE = re.compile(r'^\s*([A-D])[．.]')


def main():
    ap = argparse.ArgumentParser(description='按 y 坐标打印 PDF 里的题号/选项号/图片框')
    ap.add_argument('pdf', help='同名 PDF 路径')
    ap.add_argument('--pages', default=None,
                    help='只输出指定页，如 1-6 或 3（默认全部）')
    args = ap.parse_args()

    doc = pymupdf.open(args.pdf)
    lo, hi = 1, doc.page_count
    if args.pages:
        if '-' in args.pages:
            a, b = args.pages.split('-', 1)
            lo, hi = int(a), int(b)
        else:
            lo = hi = int(args.pages)

    for i in range(lo - 1, min(hi, doc.page_count)):
        page = doc[i]
        items = []
        for b in page.get_text('blocks'):
            txt = b[4].strip()
            if not txt:
                continue
            for m in QRE.finditer(txt[:6]):
                items.append((b[1], 'txt', 'Q' + m.group(1),
                              txt[:44].replace('\n', '')))
            for m in OPTRE.finditer(txt[:4]):
                items.append((b[1], 'txt', 'opt' + m.group(1),
                              txt[:30].replace('\n', '')))
        for im in page.get_image_info(xrefs=True):
            r = im['bbox']
            if r[2] - r[0] < 8 or r[3] - r[1] < 8:      # 跳过 logo / 极小图元
                continue
            items.append((r[1], 'fig', 'w%.0fh%.0f' % (r[2] - r[0], r[3] - r[1]),
                          'x%.0f-%.0f' % (r[0], r[2])))
        if not items:
            continue
        items.sort()
        print('== PAGE %d' % (i + 1))
        for y, kind, val, txt in items:
            print('   y=%6.1f %-3s %-16s %s' % (y, kind, val, txt))


if __name__ == '__main__':
    sys.exit(main())
