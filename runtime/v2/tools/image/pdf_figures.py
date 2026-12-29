#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""从 PDF 提取每道题内嵌插图的精确裁切坐标，供一键入库（B 链）使用。

设计来源：gua-learningplan-organizer / gua-layout-probe skill 的图-题规则。
与 A 链（layout_probe.py 对截图量 bbox → prep_image.py --crop）等价：
本脚本对 PDF 用 pymupdf 的 get_image_info() 直接拿到每张内嵌图的 bbox，
比"先渲染整页再量"更精确，且天然带真实像素尺寸与页号。

输出 JSON（stdout，最后一个 { ... } 块）：
{
  "dpi": 150,                       # 与 renderPdf 的 gs -r150 对齐
  "page_size_pt": [W, H],
  "figures": [
    {"index": 1, "page": 1,
     "bbox_pt": [x0, y0, x1, y1],   # pt，原点页面左上角（pymupdf 约定）
     "bbox_px": [X0, Y0, X1, Y1],   # 150dpi 渲染图像素坐标（给 prep_image --crop）
     "width_cm": w, "height_cm": h, # 由 pt 换算，给 \includegraphics width
     "pixel_w": .., "pixel_h": ..,  # 内嵌图真实像素
     "xref": ..}
  ],
  "full_page": [                  # 整页扫描图（不算题图；调用方用 layout_probe.py 在渲染页上找局部图块）
    {"page": 1, "bbox_pt": [...], "frac_w": .., "frac_h": .., "frac_area": ..,
     "pixel_w": .., "pixel_h": .., "xref": ..}
  ]
}

过滤（对齐 skill 的"页眉 logo / 行内公式不算题图"）：
  - 宽或高 < 20pt 的碎片（行内公式、装饰）丢弃；
  - 每页重复出现（相同 xref 且 bbox 接近页顶）的页眉/页脚 logo 丢弃；
  - 整页扫描图（宽 ≥ 0.60 页宽且高 ≥ 0.60 页高，或面积 ≥ 0.50 页面积）不算题图，
    记入 full_page[] 返回：这类页是"整页即一张扫描图"，题图位置交给调用方用
    layout_probe.py 在渲染页上检测局部图块。
"""
import argparse
import json
import sys


def pt2px(v, dpi):
    return int(round(v * dpi / 72.0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--dpi", type=int, default=150,
                    help="渲染 DPI，需与 gs -r 一致（默认 150）")
    ap.add_argument("--min-pt", type=float, default=20.0,
                    help="宽/高小于此值(pt)的碎片不算题图（默认 20）")
    ap.add_argument("--page-fig-w", type=float, default=0.60,
                    help="内嵌图宽占页宽 ≥ 此值且高占页高 ≥ page-fig-h 视为整页扫描图（默认 0.60）")
    ap.add_argument("--page-fig-h", type=float, default=0.60,
                    help="整页扫描图判定：高占页高下限（默认 0.60）")
    ap.add_argument("--page-fig-area", type=float, default=0.50,
                    help="内嵌图面积占页面积 ≥ 此值也视为整页扫描图（默认 0.50）")
    args = ap.parse_args()

    try:
        import pymupdf  # 新版
    except ImportError:
        try:
            import fitz as pymupdf  # 旧版
        except ImportError:
            sys.stderr.write("pymupdf not installed. Need: pip install pymupdf\n")
            sys.exit(2)

    doc = pymupdf.open(args.pdf)
    if doc.page_count == 0:
        print(json.dumps({"dpi": args.dpi, "page_size_pt": [0, 0], "figures": []}))
        doc.close()
        return

    first = doc[0]
    page_size = [round(first.rect.width, 2), round(first.rect.height, 2)]

    # 先扫一遍，找出每页顶部反复出现的"页眉图"（按 xref + y0 相近判定）
    header_xrefs = {}
    for i in range(doc.page_count):
        page = doc[i]
        for im in page.get_image_info(xrefs=True):
            b = im["bbox"]
            w, h = b[2] - b[0], b[3] - b[1]
            if w < args.min_pt or h < args.min_pt:
                continue
            if b[1] <= 90:  # 距页顶 90pt 内视为页眉区
                xref = im.get("xref")
                if xref:
                    header_xrefs.setdefault(xref, []).append(i)
    # 出现在 >=2 页页眉的 xref 认定为 logo
    header_xrefs = {x for x, pages in header_xrefs.items() if len(set(pages)) >= 2}

    figures = []
    full_page = []
    for i in range(doc.page_count):
        page = doc[i]
        pw, ph = page.rect.width, page.rect.height
        for im in page.get_image_info(xrefs=True):
            b = im["bbox"]
            x0, y0, x1, y1 = b[0], b[1], b[2], b[3]
            w, h = x1 - x0, y1 - y0
            if w < args.min_pt or h < args.min_pt:
                continue
            xref = im.get("xref")
            if xref in header_xrefs and y0 <= 90:
                continue
            frac_w = w / pw if pw > 0 else 0.0
            frac_h = h / ph if ph > 0 else 0.0
            frac_area = (w * h) / (pw * ph) if pw > 0 and ph > 0 else 0.0
            if (frac_w >= args.page_fig_w and frac_h >= args.page_fig_h) or frac_area >= args.page_fig_area:
                # 整页扫描图：不是题图，单独列出供调用方用 layout_probe 找局部图块
                full_page.append({
                    "page": i + 1,
                    "bbox_pt": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
                    "frac_w": round(frac_w, 3), "frac_h": round(frac_h, 3),
                    "frac_area": round(frac_area, 3),
                    "pixel_w": int(im.get("width", 0) or 0),
                    "pixel_h": int(im.get("height", 0) or 0),
                    "xref": xref
                })
                continue
            figures.append({
                "index": len(figures) + 1,
                "page": i + 1,
                "bbox_pt": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
                "bbox_px": [pt2px(x0, args.dpi), pt2px(y0, args.dpi),
                            pt2px(x1, args.dpi), pt2px(y1, args.dpi)],
                "width_cm": round(w / 72.0 * 2.54, 2),
                "height_cm": round(h / 72.0 * 2.54, 2),
                "pixel_w": int(im.get("width", 0) or 0),
                "pixel_h": int(im.get("height", 0) or 0),
                "xref": xref
            })
    doc.close()
    # 已按 页号 → y → x 的顺序遍历（get_image_info 返回顺序不稳定，统一排序）
    figures.sort(key=lambda f: (f["page"], f["bbox_pt"][1], f["bbox_pt"][0]))
    for n, f in enumerate(figures, 1):
        f["index"] = n
    print(json.dumps({"dpi": args.dpi, "page_size_pt": page_size, "figures": figures,
                      "full_page": full_page},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
