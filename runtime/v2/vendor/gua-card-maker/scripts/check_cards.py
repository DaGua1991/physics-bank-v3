#!/usr/bin/env python3
"""出卡质量闸门：编译告警 + 页数 + 页脚 + 正文越界。

用法：
    python3 scripts/check_cards.py <批次目录>
    python3 scripts/check_cards.py <批次目录> --max-overfull 15 --quiet

检查项
  ① cards/*.log 里的 `!` 错误（一次都不能有）
  ② Overfull \\hbox 超阈值（默认 15pt≈5mm；图片卡 12pt 级的小溢出可放过）
  ③ 每个 PDF 的页数 == report.json 里的 pages
  ④ 每页都有页脚「共 N 页」
  ⑤ 正文最低点不压到页脚（允许版心底外几毫米的字形下伸部）

退出码：0 全通过；1 有问题。
"""
import json
import os
import re
import sys

import pymupdf

MM = 2.834645
BODY_TOP_MM = 62.0      # CardTopMargin 20 + CardHeadBox 38 + CardGap 4（供参考）
BODY_H_MM = 215.0       # 版心高


def check_log(path, max_over):
    errs, overs = [], []
    try:
        text = open(path, encoding="utf-8", errors="ignore").read()
    except OSError as e:
        return [f"读不到 {e}"], []
    for m in re.finditer(r"^! (.*)$", text, re.M):
        errs.append(m.group(1).strip()[:70])
    for m in re.finditer(r"Overfull \\hbox \(([\d.]+)pt too wide\)", text):
        v = float(m.group(1))
        if v > max_over:
            overs.append(v)
    return errs, overs


def check_pdf(path, expect_pages):
    out = []
    doc = pymupdf.open(path)
    if expect_pages is not None and doc.page_count != expect_pages:
        out.append(f"页数 {doc.page_count} ≠ 报告 {expect_pages}")
    for i, page in enumerate(doc, 1):
        blocks = page.get_text("blocks")
        foot = [b for b in blocks if "共" in b[4] and "页" in b[4]]
        if not foot:
            out.append(f"p{i} 无页脚")
            continue
        # 正文最低点排除页脚本身，判据是「离页脚顶还有没有 1mm」——
        # 版心底 277mm 之外仍允许几毫米的字形下伸部（公式下标、分式），
        # 真正要看的是会不会压到页脚。
        fb = foot[0][:4]
        body = [b for b in blocks if b[:4] != fb]
        low = max((b[3] for b in body), default=0) / MM
        foot_top = foot[0][1] / MM
        if low > foot_top - 1.0:
            out.append(f"p{i} 正文到 {low:.1f}mm，压到页脚（{foot_top:.1f}mm）")
    doc.close()
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        return 2
    batch = args[0]
    max_over = 15.0
    if "--max-overfull" in sys.argv:
        max_over = float(sys.argv[sys.argv.index("--max-overfull") + 1])
    quiet = "--quiet" in sys.argv

    rep_file = os.path.join(batch, "report.json")
    report = {}
    if os.path.exists(rep_file):
        report = {r["id"]: r for r in json.load(open(rep_file, encoding="utf-8"))["results"]}
    cards_dir = os.path.join(batch, "cards")
    logs = sorted(f for f in os.listdir(cards_dir) if f.endswith(".log"))
    pdfs = sorted(f for f in os.listdir(cards_dir) if f.endswith(".pdf"))
    if not logs:
        print(f"没有找到编译日志：{cards_dir}")
        return 1

    problems = []
    for log in logs:
        rid = re.sub(r"^card-\d+-|\.log$", "", log)
        errs, overs = check_log(os.path.join(cards_dir, log), max_over)
        for e in errs:
            problems.append(f"{rid} 编译错误：{e}")
        for v in overs:
            problems.append(f"{rid} 溢出 {v:.0f}pt（{v / 2.845:.1f}mm）")
    for pdf in pdfs:
        rid = re.sub(r"^card-\d+-|\.pdf$", "", pdf)
        exp = (report.get(rid) or {}).get("pages")
        for p in check_pdf(os.path.join(cards_dir, pdf), exp):
            problems.append(f"{rid} {p}")

    pages = sum((r.get("pages") or 0) for r in report.values())
    modes = {}
    for r in report.values():
        modes[r.get("mode")] = modes.get(r.get("mode"), 0) + 1
    if not quiet:
        print(f"批次：{batch}")
        print(f"卡片 {len(pdfs)} 张　总页数 {pages}　判定 {modes}")
    if problems:
        print(f"\n发现 {len(problems)} 个问题：")
        for p in problems[:40]:
            print("  ✗ " + p)
        if len(problems) > 40:
            print(f"  … 另有 {len(problems) - 40} 条")
        return 1
    print("\n✓ 全部通过（编译无错、无超阈溢出、页数与报告一致、页脚齐全、正文未越界）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
