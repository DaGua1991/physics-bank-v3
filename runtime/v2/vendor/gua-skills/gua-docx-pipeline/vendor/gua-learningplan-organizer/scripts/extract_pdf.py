#!/usr/bin/env python3
"""Extract text and figure rectangles from a PDF for the gua 学案 organizer.

This is the deterministic fallback used when no OCR/multimodal connector is
available, and the figure-sizing step even when OCR is used (it captures image
positions so the skill can emit correctly-sized \\includegraphics placeholders).

Usage:
    python3 extract_pdf.py <source.pdf> [--json out.json]

Output: per-page text dump plus, for each embedded image, its bounding-box
width converted to cm (1 pt = 1/72 in; 1 in = 2.54 cm) as a hint for the
\\includegraphics width. Image rectangles are matched to figure files in fig/
by best pixel-size fit when possible.
"""
import sys
import json
import argparse


def pt_to_cm(pt):
    return pt / 72.0 * 2.54


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--json", help="optional path to write JSON summary")
    args = ap.parse_args()

    try:
        import fitz  # pymupdf
    except ImportError:
        sys.stderr.write("pymupdf not installed. Run: pip install pymupdf\n")
        sys.exit(2)

    doc = fitz.open(args.pdf)
    pages = []
    for i, page in enumerate(doc):
        text = page.get_text("text")
        imgs = []
        for block in page.get_text("dict")["blocks"]:
            if block.get("type") == 1:  # image block
                bbox = block["bbox"]  # x0,y0,x1,y1 in pt
                w_pt = bbox[2] - bbox[0]
                h_pt = bbox[3] - bbox[1]
                imgs.append({
                    "width_cm": round(pt_to_cm(w_pt), 2),
                    "height_cm": round(pt_to_cm(h_pt), 2),
                })
        pages.append({"page": i + 1, "text": text, "images": imgs})

    doc.close()

    # Text report
    for p in pages:
        print(f"\n===== PAGE {p['page']} =====")
        print(p["text"].rstrip() or "(no text layer)")
        if p["images"]:
            print(f"[figures: {len(p['images'])}] " +
                  ", ".join(f"{im['width_cm']}cm x {im['height_cm']}cm" for im in p["images"]))

    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(pages, f, ensure_ascii=False, indent=2)
        print(f"\nJSON summary -> {args.json}")

    print(f"\nTotal pages: {len(pages)}")


if __name__ == "__main__":
    main()
