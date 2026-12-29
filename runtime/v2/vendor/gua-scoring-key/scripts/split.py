#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""split.py — 把 gua-qbank-solve 的 solution.json 拆成「一行一句/一行一式」的草稿。

只做规则，不调模型、不联网。拆出来的东西一律标 is_point 的默认值，
最终由人在标注台里勾选。

单题：
    python3 split.py sol.json --qtex /path/to/q.tex -o judge/data/keys/PHY-2026-4332/draft.json

批量（solution 目录 → keys 目录，按题号自动找 q.tex）：
    python3 split.py --batch judge/data/solutions \
        --bank ~/Documents/物理题库/physics-bank/bank -o judge/data/keys
"""
import argparse
import glob
import hashlib
import json
import os
import re
import sys

RULE_VERSION = "split.v3"

DISPLAY = re.compile(r"\\\[(.+?)\\\]", re.S)
CIRCLED_TAG = re.compile(r"\\tag\*\{\\circled\{(\d+)\}\}")
SUB_HEAD = re.compile(r"^（(\d+)）\s*(.*)$")
PLAIN_CIRCLED = re.compile(r"(?<!\\)①|(?<!\\)②|(?<!\\)③|(?<!\\)④|(?<!\\)⑤|(?<!\\)⑥|(?<!\\)⑦|(?<!\\)⑧|(?<!\\)⑨")
CIRCLED_TEX = re.compile(r"\\circled\{([1-9]|1[0-9]|20)\}")


def readable(text):
    """把 \\circled{n}（1–20）换成 ①–⑳，正文里给人看更清楚（只作用于非公式文字）。"""
    return CIRCLED_TEX.sub(lambda m: chr(0x2460 + int(m.group(1)) - 1), text)


# ---- tex_jiexi 规范化（与 gua-qbank-solve/scripts/validate.py 同一规则）----
# 只清「包装/排版」：enumerate/itemize 等文本环境与 \item 标记；数学段原样保留。
_JIEXI_TOKEN = re.compile(
    r"\\begin\{enumerate\}(?:\s*\[[^\]]*\])?"
    r"|\\end\{enumerate\}"
    r"|\\item(?![A-Za-z])(?:\s*\[[^\]]*\])?"
    r"|\\(?:begin|end)\{(?:itemize|flushright|flushleft|center|minipage|figure|tikzpicture|djyproblem)\}(?:\[[^\]]*\])?"
)
_SUB_HEAD_LINE = re.compile(r"(?m)^\s*（\d+）")
_MATH_ENV_NAMES = frozenset((
    "cases", "aligned", "align", "align*", "array", "matrix", "pmatrix",
    "bmatrix", "vmatrix", "Vmatrix", "Bmatrix", "smallmatrix", "split",
    "gathered", "subarray",
))


def canonicalize_jiexi(text, expected_subs=None):
    r"""规范化 tex_jiexi 的包装结构，返回 (new_text, info)。

    - enumerate/itemize 等文本环境的 begin/end 与 \item 一律剥除；
    - 顶层 enumerate 的 item 仅在「无 （n） 标题且 item 数 == expected_subs(≥1)」
      时转成 （1）（2）… 小问标题，避免把单问的步骤列表误切成多小问；
    - 其余情况只去标记、保留文字行；不丢公式、不改写题干/答案。
    幂等：已规范化文本不含这些标记，原样返回。
    """
    if not isinstance(text, str) or not text:
        return text, {"changed": False, "items": 0, "promoted": False}
    matches = list(_JIEXI_TOKEN.finditer(text))
    if not matches:
        return text, {"changed": False, "items": 0, "promoted": False}
    chunks = []
    cur_text = []
    items = None
    item_buf = None
    depth = 0

    def flush_text():
        nonlocal cur_text
        s = "".join(cur_text).strip("\n")
        if s.strip():
            chunks.append(("text", s))
        cur_text = []

    def append(chunk):
        nonlocal item_buf
        if not chunk:
            return
        if depth == 0:
            cur_text.append(chunk)
            return
        if item_buf is None:
            if not chunk.strip():
                return
            item_buf = []
        item_buf.append(chunk)

    pos = 0
    for m in matches:
        append(text[pos:m.start()])
        pos = m.end()
        tok = m.group(0)
        if tok.startswith("\\begin{enumerate}"):
            if depth == 0:
                flush_text()
                items, item_buf, depth = [], None, 1
            else:
                depth += 1
                if item_buf is not None:
                    item_buf.append("\n")
        elif tok.startswith("\\end{enumerate}"):
            if depth <= 0:
                continue
            if depth == 1:
                if item_buf is not None:
                    items.append("".join(item_buf))
                chunks.append(("list", items or []))
                items, item_buf, depth = None, None, 0
            else:
                depth -= 1
                if item_buf is not None:
                    item_buf.append("\n")
        elif tok.startswith("\\item"):
            if depth == 1 and items is not None:
                if item_buf is not None:
                    items.append("".join(item_buf))
                item_buf = []
            elif depth > 1:
                if item_buf is not None:
                    item_buf.append("\n")
            else:
                cur_text.append("\n")
        else:  # 其它文本环境标记 → 断行，不丢内部文字；嵌套 itemize 计深度
            if tok.startswith("\\begin{") and tok[7:].startswith("itemize}") and depth > 0:
                depth += 1
            elif tok.startswith("\\end{") and tok[5:].startswith("itemize}") and depth > 1:
                depth -= 1
            append("\n")
    append(text[pos:])
    if depth > 0 and items is not None:
        if item_buf is not None:
            items.append("".join(item_buf))
        chunks.append(("list", items))
        flush_text()
    else:
        flush_text()
    total_items = sum(len(val) for kind, val in chunks if kind == "list")
    has_head = bool(_SUB_HEAD_LINE.search(text))
    promote = (not has_head and expected_subs is not None
               and 1 <= total_items == int(expected_subs))
    parts = []
    n = 0
    for kind, val in chunks:
        if kind == "text":
            parts.append(val)
            continue
        rendered = []
        for raw in val:
            body = raw.strip()
            if promote:
                body = re.sub(r"^（\d+）\s*", "", body)
                n += 1
                rendered.append(("（%d）%s" % (n, body)) if body else ("（%d）" % n))
            elif body:
                rendered.append(body)
        if rendered:
            parts.append("\n\n".join(rendered) if promote else "\n".join(rendered))
    out = "\n\n".join(p for p in parts if p.strip())
    if text.endswith("\n") and not out.endswith("\n"):
        out += "\n"
    return out, {"changed": out != text, "items": total_items, "promoted": promote}

CONSTRAINT_HINTS = ("几何", "约束", "关系", "位置", "长度", "距离关系")
RESULT_HINTS = ("解得", "得", "故", "因此", "则")


def sentences(text):
    """按句号切句，保留标点。"""
    out, cur = [], ""
    for ch in text:
        cur += ch
        if ch == "。":
            if cur.strip():
                out.append(cur.strip())
            cur = ""
    if cur.strip():
        out.append(cur.strip())
    return out


def norm_math(expr):
    expr = CIRCLED_TAG.sub("", expr)
    expr = re.sub(r"\s+", " ", expr).strip()
    return expr


def infer_type(prefix, body):
    blob = (prefix or "") + body
    if any(h in blob for h in CONSTRAINT_HINTS):
        return "约束"
    return "规律"


def _strip_braced(s, cmd):
    """删掉 \\cmd{...}，花括号按配平匹配（\\frac{1}{3} 这种嵌套不会截断）。"""
    out, i = [], 0
    while True:
        j = s.find(cmd + "{", i)
        if j < 0:
            out.append(s[i:])
            return "".join(out)
        out.append(s[i:j])
        k, depth = j + len(cmd) + 1, 1
        while k < len(s) and depth:
            if s[k] == "{":
                depth += 1
            elif s[k] == "}":
                depth -= 1
            k += 1
        i = k


def parse_stem(raw):
    """取题干预文本，供无 enumerate 的题目（竞赛题多数一问到底）当 ask 显示。"""
    m = re.search(r"\\begin\{djyproblem\}(.*?)\\end\{djyproblem\}", raw, re.S)
    body = m.group(1) if m else raw
    body = re.sub(r"(?<!\\)%.*", "", body)
    body = re.sub(r"\\begin\{(tikzpicture|center|flushright|flushleft)\}.*?"
                  r"\\end\{\1\}", "", body, flags=re.S)
    body = re.sub(r"\\includegraphics(\[[^\]]*\])?\{[^}]*\}", "", body)
    body = _strip_braced(body, "\\djyda")
    body = _strip_braced(body, "\\djytk")
    body = body.replace("\\begin{enumerate}", " ").replace("\\end{enumerate}", " ")
    body = re.sub(r"\\item\s*", " ", body)
    body = body.replace("\\dw{", "\\mathrm{")   # gua 单位宏 → 通用写法，便于编辑器渲染
    body = " ".join(body.split())
    return body


def parse_asks(qtex_path):
    """从 q.tex 的 enumerate 里取小问原文；没有 enumerate 时退回题干原文。

    返回 (asks, has_enum)。has_enum=False 时 asks 只有一个 "*" 键（题干原文），
    各小问共用它作显示用 ask，且不参与「小问数」校验。
    """
    if not qtex_path or not os.path.exists(qtex_path):
        return {}, False
    raw = open(qtex_path, encoding="utf-8").read()
    m = re.search(r"\\begin\{enumerate\}(.*?)\\end\{enumerate\}", raw, re.S)
    if not m:
        stem = parse_stem(raw)
        return ({"*": stem[:200] + ("…" if len(stem) > 200 else "")} if stem
                else {}), False
    items = re.split(r"\\item\s*", m.group(1))[1:]
    asks = {}
    for i, it in enumerate(items, 1):
        txt = " ".join(it.split())
        asks[str(i)] = txt.strip()
    return asks, True


def parse_answer(answer):
    """answer 形如「（1）…；（2）…」，按小问切开。"""
    if not answer:
        return {}
    marks = list(re.finditer(r"（(\d+)）", answer))
    if not marks:
        return {"1": answer.strip()}
    out = {}
    for i, m in enumerate(marks):
        start = m.end()
        end = marks[i + 1].start() if i + 1 < len(marks) else len(answer)
        out[m.group(1)] = answer[start:end].strip(" ；;")
    return out


def split_solution(sol, asks, has_enum=False):
    tex = sol.get("tex_jiexi", "")
    tex = re.sub(r"\\begin\{djyjiexi\}", "", tex)
    tex = re.sub(r"\\end\{djyjiexi\}", "", tex)
    tex, _ = canonicalize_jiexi(tex, len(asks) if has_enum and asks else None)

    answers = parse_answer(sol.get("answer", ""))
    subs, order = {}, []

    def sub_of(num):
        if num not in subs:
            subs[num] = {
                "sub": num,
                "ask": asks.get(num) or asks.get("*", ""),
                "lines": [],
                "needs_edit": False,
            }
            order.append(num)
        return subs[num]

    cur = None
    pending = []

    def add(num, kind, text, **kw):
        s = sub_of(num)
        seq = sum(1 for ln in s["lines"] if ln["kind"] != "answer")
        line = {
            "line_id": "s%s-%s" % (num, kw.pop("lid", seq + 1)),
            "kind": kind,
            "text": text,
            "is_point": kw.pop("is_point", False),
            "ref": None,
            "type": kw.pop("type", ""),
            "role": "必答",
            "src_ref": kw.pop("src_ref", None),
            "judge": kw.pop("judge", kind != "note"),
            "accept": [],
        }
        line.update(kw)
        s["lines"].append(line)
        return line

    def flush_notes(num):
        while pending:
            t = pending.pop(0)
            add(num, "note", readable(t), type="说明")

    def take_prefix(max_len=80, force=False):
        if not pending:
            return None
        if len(pending) >= 2:
            return pending.pop()
        only = pending[0]
        if force or len(only) <= max_len:
            return pending.pop()
        return None

    parts = DISPLAY.split(tex)
    for i, part in enumerate(parts):
        if i % 2 == 1:  # 展示式
            body = norm_math(part)
            tag = CIRCLED_TAG.search(part)
            src_ref = tag.group(1) if tag else None
            num = cur or "1"
            cur = num
            prefix = take_prefix(80) if src_ref else take_prefix(force=True)
            flush_notes(num)
            pre = readable(prefix) if prefix else ""
            text = ("%s $%s$" % (pre, body)) if pre else "$%s$" % body
            if body.startswith("\\begin") or "$" in body:
                add(num, "note", text, type="说明", needs_edit=True)
                sub_of(num)["needs_edit"] = True
            elif src_ref:
                add(num, "eq", text, is_point=True, src_ref=src_ref,
                    type=infer_type(prefix, body))
            else:
                add(num, "note", text, type="结果")
            continue

        for raw_line in part.split("\n"):
            line = raw_line.strip()
            if not line:
                continue
            m = SUB_HEAD.match(line)
            if m:
                num = m.group(1)
                if cur is not None:
                    flush_notes(cur)
                cur = num
                sub_of(num)
                rest = m.group(2).strip()
                if rest:
                    pending.extend(sentences(rest))
                continue
            if cur is None:
                cur = "1"
                sub_of(cur)
            pending.extend(sentences(line))

    if cur is not None:
        flush_notes(cur)

    # 答案行插到每问最前
    out_subs = []
    for num in order:
        s = subs[num]
        ans = answers.get(num, "")
        lines = []
        if ans:
            lines.append({
                "line_id": "s%s-a" % num,
                "kind": "answer",
                "text": ans,
                "is_point": False,
                "ref": None,
                "type": "答案",
                "role": "必答",
                "src_ref": None,
                "judge": True,
                "accept": [],
            })
        elif answers:
            s["needs_edit"] = True
        eqs = [ln for ln in s["lines"] if ln["kind"] == "eq"]
        if not eqs:
            s["needs_edit"] = True
        out_subs.append({**s, "lines": lines + s["lines"]})

    return out_subs


def build_draft(sol, raw, qtex_path, rel_solution):
    asks, has_enum = parse_asks(qtex_path)
    subs = split_solution(sol, asks, has_enum)
    answer_subs = len(parse_answer(sol.get("answer", "")))
    return {
        "schema": "kc.answer_key.draft/1",
        "bank_id": sol.get("id", ""),
        "bank_type": sol.get("type", ""),
        "source": {
            "solution": rel_solution,
            "solution_sha256": hashlib.sha256(raw.encode("utf-8")).hexdigest(),
            "split_rule": RULE_VERSION,
            "qtex": qtex_path,
        },
        "warn": sol.get("warn", ""),
        "expected_subs": len(asks) if has_enum else None,
        "solution_subs": answer_subs,
        "subs": subs,
        "state": {"edited": False, "frozen_version": 0},
    }


def stats_of(draft):
    subs = draft["subs"]
    return (len(subs),
            sum(len(s["lines"]) for s in subs),
            sum(1 for s in subs for ln in s["lines"] if ln.get("is_point")),
            any(s.get("needs_edit") for s in subs))


def report(draft, verbose=True):
    n_sub, n_lines, n_pts, need = stats_of(draft)
    flag = " [有 needs_edit]" if need else ""
    print("✓ %s → %d 问 / %d 行 / %d 个默认得分点%s"
          % (draft["bank_id"], n_sub, n_lines, n_pts, flag))
    if not verbose:
        return
    for s in draft["subs"]:
        print("   第(%s)问  %d 行" % (s["sub"], len(s["lines"])))
        for ln in s["lines"]:
            mark = "☑" if ln.get("is_point") else " "
            print("     %s %-6s %s" % (mark, ln["kind"], ln["text"][:70]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("solution", help="solution.json；--batch 时为 solutions 目录")
    ap.add_argument("--qtex", default="")
    ap.add_argument("--bank", default="",
                    help="题库 bank 根目录；批量时按 <bank>/<id>/q.tex 取题干")
    ap.add_argument("-o", "--out", required=True,
                    help="单题：draft.json 路径；批量：keys 根目录")
    ap.add_argument("--batch", action="store_true", help="批量：solution 传目录")
    ap.add_argument("--overwrite", action="store_true",
                    help="批量时覆盖已有 draft（默认跳过，避免冲掉人工改动）")
    args = ap.parse_args()

    if not args.batch:
        raw = open(args.solution, encoding="utf-8").read()
        draft = build_draft(json.loads(raw), raw, args.qtex,
                            os.path.relpath(args.solution))
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(draft, f, ensure_ascii=False, indent=2)
        report(draft)
        return

    # ---- 批量 ----
    files = sorted(glob.glob(os.path.join(args.solution, "*.json")))
    if not files:
        print("✗ %s 下没有 solution.json" % args.solution)
        sys.exit(1)
    done = skipped = failed = 0
    for f in files:
        try:
            raw = open(f, encoding="utf-8").read()
            sol = json.loads(raw)
        except Exception as e:
            print("✗ %s 读不了：%s" % (os.path.basename(f), e))
            failed += 1
            continue
        bid = sol.get("id") or os.path.splitext(os.path.basename(f))[0]
        out = os.path.join(args.out, bid, "draft.json")
        if os.path.exists(out) and not args.overwrite:
            skipped += 1
            continue
        qtex = os.path.join(os.path.expanduser(args.bank), bid, "q.tex") if args.bank else ""
        if qtex and not os.path.exists(qtex):
            qtex = ""
        draft = build_draft(sol, raw, qtex, os.path.relpath(f))
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, "w", encoding="utf-8") as fh:
            json.dump(draft, fh, ensure_ascii=False, indent=2)
        n_sub, _, n_pts, need = stats_of(draft)
        print("  %-16s %d 问 / %d 点%s%s"
              % (bid, n_sub, n_pts, "  [needs_edit]" if need else "",
                 "" if qtex else "  [无题干]"))
        done += 1
    print("✓ 批量完成：新增 %d，跳过已存在 %d，失败 %d" % (done, skipped, failed))


if __name__ == "__main__":
    main()
