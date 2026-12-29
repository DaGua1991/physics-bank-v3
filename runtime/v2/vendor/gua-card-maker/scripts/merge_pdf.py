#!/usr/bin/env python3
"""把多份题卡 PDF 合并成一份，便于整批打印。用法：merge_pdf.py out.pdf a.pdf b.pdf ..."""
import sys
import pymupdf

out, parts = sys.argv[1], sys.argv[2:]
doc = pymupdf.open()
for p in parts:
    doc.insert_pdf(pymupdf.open(p))
doc.save(out, deflate=True)
print(f"{out}  {len(parts)} 份  {doc.page_count} 页")
