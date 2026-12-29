#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""[已并入 `probe.py pair` —— 保留仅为向后兼容；新流程请用
     python3 scripts/probe.py pair <pdf> --fig-dir fig --stem "<源名>"
   它同时输出 PDF 侧图位、与 fig/ 的配对结果、以及题区/答案区归属。]

PDF 图位交叉校验（Step 5a）。

用 pymupdf 的 page.get_image_info() 取每张图的 bbox；过滤掉装饰性斜线填充
碎片（宽/高 ≤ 25pt 的会返回几百个 24x24 碎片），按 (y, x) 排序打印：

    p<页> (<x0>,<y0>) <宽>x<高>pt  px=<W>x<H>

拿 media 名去对照 map_figures.py 的产出，按**原生像素尺寸完全相等**配对，
用来发现「同一张图 docx 与 PDF 不是同一版」的情况。

用法：
    python3 pdf_image_info.py "<源.pdf>"
"""
import argparse
import sys


def main():
    ap = argparse.ArgumentParser(description="PDF 图位交叉校验（Step 5a）")
    ap.add_argument('pdf', help='pdf 路径')
    args = ap.parse_args()
    try:
        import pymupdf
    except ImportError:
        sys.stderr.write("pymupdf not installed. Run: pip install pymupdf\n")
        sys.exit(2)
    doc = pymupdf.open(args.pdf)
    for pno, page in enumerate(doc, 1):
        infos = [i for i in page.get_image_info()
                 if (i['bbox'][2] - i['bbox'][0]) > 25
                 and (i['bbox'][3] - i['bbox'][1]) > 25]
        for inf in sorted(infos, key=lambda i: (round(i['bbox'][1] / 10), i['bbox'][0])):
            x0, y0, x1, y1 = inf['bbox']
            print(f"p{pno} ({x0:.1f},{y0:.1f}) {x1-x0:.1f}x{y1-y0:.1f}pt "
                  f"px={inf['width']}x{inf['height']}")


if __name__ == '__main__':
    main()
