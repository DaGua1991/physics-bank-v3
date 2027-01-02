#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""assemble.py — 把「卷子 + 冻结基准」拼成一次判分请求。

输入：
  · sheets 文档（judge/lib/sheets.py 产物）
  · answer_key.v1.json（judge/lib/freeze.py 产物）
  · 模板 judge/prompts/judge.v1.md
  · 错因字典 judge/schemas/error_tags.json

输出（一次运行一个目录）：
  judge/data/runs/<run_id>/
      req-<group_id>.md      完整提示词（可直接人工审阅）
      req-<group_id>.json    结构化请求：提示词 + 图绝对路径 + 基准摘要 + 期望小问
用法：
    python3 judge/lib/assemble.py --sheets judge/data/sheets-Doc0158.json \
        --key-dir judge/data/keys --out judge/data/runs/r1
"""
import argparse
import glob
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.dirname(HERE)
ROOT = os.path.dirname(BASE)
TEMPLATE = os.path.join(BASE, "prompts", "judge.v1.md")
ERROR_TAGS = os.path.join(BASE, "schemas", "error_tags.json")

PROMPT_VERSION = "judge.v1.5"
SCHEMA = "kc.judge_request/1"


def load(p):
    return json.load(open(p, encoding="utf-8"))


def extract_stem(bank_id, bank_root):
    """从真库 q.tex 取题干正文（djyproblem 之后、enumerate 之前）。只读。"""
    if not bank_root:
        return ""
    q = os.path.join(bank_root, bank_id, "q.tex")
    if not os.path.exists(q):
        return ""
    raw = open(q, encoding="utf-8").read()
    m = re.search(r"\\begin\{djyproblem\}(.*?)(?:\\begin\{enumerate\}|% >>> physics-bank figs)",
                  raw, re.S)
    if not m:
        return ""
    txt = m.group(1)
    txt = re.sub(r"^\s*（\s*[0-9]+\s*分\s*）\s*", "", txt)
    return re.sub(r"\s+", " ", txt).strip()


def build_subs_block(key):
    out = []
    for s in key["subs"]:
        ans = ""
        for ln in s["lines"]:
            if ln["kind"] == "answer":
                ans = ln["text"]
                break
        out.append("### 第(%s)问\n\n- 题干：%s\n- 标准答案：%s"
                   % (s["sub"], s["ask"] or "（题干缺）", ans or "（缺答案行）"))
    return "\n\n".join(out)


def build_points_block(key):
    rows = []
    for s in key["subs"]:
        for ln in s["lines"]:
            if not ln.get("is_point"):
                continue
            rows.append("| %s | (%s) | %s | %s |"
                        % (ln["ref"], s["sub"], ln.get("type") or "-", ln["text"]))
    if not rows:
        return "本题没有得分点（应为选择/填空题，请只按结果判对错）。"
    head = ("| ref | 小问 | 类型 | 正确式子 |\n|---|---|---|---|")
    return head + "\n" + "\n".join(rows)


def build_tags_block():
    d = load(ERROR_TAGS)
    order = []
    for layer, tags in d["layers"].items():
        for t in tags:
            order.append((t, layer))
    lines = []
    for t, layer in order:
        info = d["tags"][t]
        lines.append("- `%s`（%s·%s）：%s" % (t, layer, info["label"], info["hint"]))
    return "\n".join(lines)


def render(sheet, key, tmpl, tags_block, stem=""):
    n = len(sheet["send"])
    seq = "、".join(str(i + 1) for i in range(n))
    blank = ""
    bp = sheet.get("blank_pages") if "blank_pages" in sheet else sheet.get("low_ink_pages")
    if bp:
        blank = ("\n> 注：本题共 %d 页作答区，其中 **%s 页疑似空白**（深墨连通域为零，"
                 "虚线横格不算笔迹）。请以图上实际内容为准：真空白就判 blank，"
                 "若你看到字迹则以看到的为准，不要被这句提示带偏。"
                 % (len(sheet["pages"]), "、".join(bp)))
    if sheet.get("all_blank"):
        blank += "\n> 本题所有作答页均疑似空白 —— 仍需逐页确认后再判。"
    stem_block = ""
    if stem:
        stem_block = ("\n> 题目原文（含全部已知条件，判分以此为准，不要用标准答案反推条件）：\n>\n> %s\n" % stem)
    out = tmpl
    repl = {
        "{{STEM_BLOCK}}": stem_block,
        "{{BANK_ID}}": str(sheet["bank_id"]),
        "{{NO}}": str(sheet["no"]),
        "{{ITEM_TYPE}}": str(key.get("bank_type") or "计算题"),
        "{{PAGES_N}}": str(n),
        "{{PAGES_SEQ}}": seq,
        "{{BLANK_NOTE}}": blank,
        "{{SUBS_BLOCK}}": build_subs_block(key),
        "{{POINTS_BLOCK}}": build_points_block(key),
        "{{ERROR_TAGS_BLOCK}}": tags_block,
    }
    for k, v in repl.items():
        out = out.replace(k, v)
    left = [k for k in repl if k in out]
    if left:
        raise RuntimeError("模板占位符未替换：%s" % left)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheets", required=True)
    ap.add_argument("--key-dir", default=os.path.join(BASE, "data", "keys"))
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="", help="只处理这些 group_id，逗号分隔")
    ap.add_argument("--bank", default=(os.path.join(os.environ.get("PHYSICS_BANK_ROOT", ""), "bank") if os.environ.get("PHYSICS_BANK_ROOT") else ""),
                    help="真库目录（只读，取题干原文）；缺省取环境变量 PHYSICS_BANK_ROOT/bank")
    args = ap.parse_args()
    if not args.bank:
        ap.error("需用 --bank 或环境变量 PHYSICS_BANK_ROOT 指定题库目录")

    sheets_doc = load(args.sheets)
    base = sheets_doc.get("root") or os.path.dirname(os.path.abspath(args.sheets))
    tmpl = open(TEMPLATE, encoding="utf-8").read()
    tags_block = build_tags_block()
    only = {x.strip() for x in args.only.split(",") if x.strip()}

    os.makedirs(args.out, exist_ok=True)
    n = 0
    for sh in sheets_doc["sheets"]:
        if only and sh["group_id"] not in only:
            continue
        kp = os.path.join(args.key_dir, sh["bank_id"], "answer_key.v1.json")
        if not os.path.exists(kp):
            print("⚠ %s %s 没有冻结基准，跳过" % (sh["group_id"], sh["bank_id"]))
            continue
        key = load(kp)
        # R55：answer_key 只有两个状态，frozen 是唯一可判分态。
        # superseded 一律拦下（旧版可能对应已修过的答案，拿它判会系统性判错）。
        if key.get("status") != "frozen":
            print("✗ %s 基准状态 %s ≠ frozen，跳过（不判分）"
                  % (sh["bank_id"], key.get("status")))
            continue
        stem = extract_stem(sh["bank_id"], args.bank)
        if not stem:
            print("⚠ %s 取不到题干原文" % sh["bank_id"])
        prompt = render(sh, key, tmpl, tags_block, stem)

        images = []
        for p in sh["send"]:
            cell = p.get("cell")
            if not cell:
                continue
            pth = os.path.normpath(os.path.join(base, cell))
            if os.path.exists(pth):
                images.append(pth)
        if len(images) != len(sh["send"]):
            print("⚠ %s 送图缺文件：期望 %d 实得 %d"
                  % (sh["group_id"], len(sh["send"]), len(images)))

        req = {
            "schema": SCHEMA,
            "run_id": os.path.basename(os.path.abspath(args.out)),
            "prompt_version": PROMPT_VERSION,
            "group_id": sh["group_id"],
            "bank_id": sh["bank_id"],
            "no": sh["no"],
            "student": sh["student"],
            "key": {"version": key["version"], "sha256": key["sha256"]},
            "images": images,
            "expect_subs": [s["sub"] for s in key["subs"]],
            "expect_refs": sorted({str(ln["ref"]) for s in key["subs"]
                                   for ln in s["lines"] if ln.get("is_point")},
                                  key=lambda x: (len(x), x)),
            "prompt_chars": len(prompt),
        }
        with open(os.path.join(args.out, "req-%s.md" % sh["group_id"]), "w",
                  encoding="utf-8") as f:
            f.write(prompt)
        with open(os.path.join(args.out, "req-%s.json" % sh["group_id"]), "w",
                  encoding="utf-8") as f:
            json.dump(req, f, ensure_ascii=False, indent=2)
        n += 1
        print("✓ %s  %s  图%d  提示词%d字  小问%s  ref%s"
              % (sh["group_id"], sh["bank_id"], len(images), len(prompt),
                 ",".join(req["expect_subs"]), ",".join(req["expect_refs"])))
    print("\n共 %d 份请求 → %s" % (n, args.out))


if __name__ == "__main__":
    main()
