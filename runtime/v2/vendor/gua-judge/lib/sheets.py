#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""sheets.py — 把一次扫描的 manifest 切成「一份卷子的一道题」。

切法（来自 20 号方案 §1）：
  · Q 页是起点；紧随其后、同 bank_id 的 A 页并入同一份
  · 连续两张 Q 页之间没有 A 页，就是两份卷子
  · 学号只在 Q 页印，A 页继承；学号缺失不影响分组，只记 null

用法：
    python3 judge/lib/sheets.py card/out/扫描测试-Doc0158-20261116/manifest.json
    python3 judge/lib/sheets.py <manifest> -o judge/data/sheets.json
"""
import argparse
import json
import os

SCHEMA = "kc.sheets/1"


def ink_of(page):
    """墨迹度量。优先用 preprocess 的新口径 `answer.ink`（深墨 + 连通域），
    没有就退回旧的 `ink_ratio`（非白像素占比）。两者单位都是百分数。"""
    a = page.get("answer") or {}
    new = a.get("ink")
    if isinstance(new, dict):
        return new
    return {"ratio": float(a.get("ink_ratio") or 0) * 100, "core": None,
            "blobs": None, "core_area": None, "blank": None}


def is_blank(page):
    """空白判据。新口径直接看 `blank`（大块数 0 且深墨 <0.25%）；
    没有新口径时按旧 ink_ratio < 0.6% 粗判（会误伤"只抄一行"，所以只当提示）。"""
    ink = ink_of(page)
    if ink.get("blank") is not None:
        return bool(ink["blank"])
    return float((page.get("answer") or {}).get("ink_ratio") or 0) * 100 < 0.6


def student_of(page):
    s = page.get("student") or {}
    if not s.get("present"):
        return None
    digits = [d for d in (s.get("digits") or []) if d is not None]
    return "".join(str(d) for d in digits) or None


def split_sheets(manifest):
    pages = manifest.get("pages") or []
    groups = []
    for p in pages:
        kind = (p.get("kind") or "").upper()
        if kind == "Q":
            groups.append({"pages": [p], "bank_id": p.get("bank_id"),
                           "no": p.get("no")})
        elif kind == "A" and groups and groups[-1]["bank_id"] == p.get("bank_id"):
            groups[-1]["pages"].append(p)
        else:
            # 孤立 A 页（前面没有同题 Q 页）：单独成组并标记，不能静默丢弃
            groups.append({"pages": [p], "bank_id": p.get("bank_id"),
                           "no": p.get("no"), "_orphan_a": True})

    out = []
    for i, g in enumerate(groups, 1):
        q = g["pages"][0]
        pages_info = []
        for p in g["pages"]:
            ink = ink_of(p)
            pages_info.append({
                "pdf_page": p.get("pdf_page") or p.get("index"),
                "qr_page": p.get("qr_page"),
                "kind": (p.get("kind") or "").upper(),
                "cell": (p.get("answer") or {}).get("cell_img"),
                "ink_ratio": ink.get("ratio"),
                "ink_core": ink.get("core"),
                "ink_blobs": ink.get("blobs"),
                "blank": is_blank(p),
                "sharpness": p.get("sharpness"),
            })
        # 送图清单：仍然全送。空白页也送 —— ink 度量再准也只是"看起来没写"，
        # 而"学生把答案写在边角/字很小"这种事机器判不了。这里只把 blank 标出来，
        # 供 assemble 在提示词里给一句提示，并供人工复核优先看。
        send = list(pages_info)
        out.append({
            "group_id": "g%02d" % i,
            "bank_id": g["bank_id"],
            "no": g["no"],
            "student": student_of(q),
            "pages": pages_info,
            "send": send,
            "blank_pages": [x["kind"] for x in pages_info if x["blank"]],
            "all_blank": bool(pages_info) and all(x["blank"] for x in pages_info),
            "orphan": bool(g.get("_orphan_a")),
        })
    return out


def load(path):
    return json.load(open(path, encoding="utf-8"))


def resolve_cell(manifest_path, cell):
    """cell 是相对 manifest 所在目录的路径。"""
    if not cell:
        return None
    base = os.path.dirname(os.path.abspath(manifest_path))
    p = os.path.normpath(os.path.join(base, cell))
    return p if os.path.exists(p) else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("manifest")
    ap.add_argument("-o", "--out", default="")
    args = ap.parse_args()

    m = load(args.manifest)
    sheets = split_sheets(m)
    doc = {"schema": SCHEMA, "source": os.path.basename(args.manifest),
           "root": os.path.dirname(os.path.abspath(args.manifest)),
           "total": len(sheets), "sheets": sheets}

    print("✓ %d 份卷子" % len(sheets))
    for s in sheets:
        tag = " ⚠缺Q页" if s["orphan"] else ""
        print("  %s  %-14s no=%s  学号=%-10s 送图%d/%d  %s%s" % (
            s["group_id"], s["bank_id"], s["no"], s["student"] or "未涂",
            len(s["send"]), len(s["pages"]),
            "+".join(x["kind"] for x in s["pages"]), tag))

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
        print("→ %s" % args.out)


if __name__ == "__main__":
    main()
