#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把校验通过的解题 JSON 写回题库：q.tex 与 meta.yml。

用法
----
    python3 apply.py <题目目录> <result.json>            # 写入（自动备份）
    python3 apply.py <题目目录> <result.json> --dry-run  # 只看会改什么
    python3 apply.py <题目目录> <result.json> --no-backup

写回规则
--------
| 位置 | 动作 |
|---|---|
| q.tex | 计算/填空/实验题：在 `\\end{djyproblem}` 前插 `\\djyda{…}`；选择题：把 `\\djykh{…}` 改成 `\\djykh{字母}` |
| q.tex | `tex_jiexi` 插到 `\\end{djyproblem}` 之前（题块内），已有则整块替换 |
| meta.yml | 更新 `answer` 与 `analysis` 两个字段（双引号字符串，换行写成 \\n） |

⚠️ 只动这两个字段和 q.tex 的答案/解析，题干与元数据其余部分一字不改。
"""

import argparse
import json
import re
import shutil
import sys
import time
from pathlib import Path

ANSWER_KEY = re.compile(r"^answer:", re.M)
ANALYSIS_KEY = re.compile(r"^analysis:", re.M)
FIELD_LINE = re.compile(r"^(?P<key>answer|analysis):.*?(?=^[A-Za-z_]+:|\Z)",
                        re.M | re.S)


def yaml_dq(s):
    """写成 YAML 双引号字符串：转义反斜杠、引号、换行。"""
    s = s.replace("\\", "\\\\").replace('"', '\\"')
    s = s.replace("\r\n", "\n").replace("\n", "\\n")
    return '"%s"' % s


def set_field(text, key, value):
    """替换 meta.yml 里某个顶层字段（含其后续多行内容）。"""
    pat = re.compile(r"^(%s):.*?(?=^[A-Za-z_]+:|\Z)" % key, re.M | re.S)
    new = "%s: %s\n" % (key, yaml_dq(value))
    if pat.search(text):
        return pat.sub(lambda m: new, text, count=1)
    return text.rstrip("\n") + "\n" + new


def find_brace_arg(tex, cmd):
    """定位 `cmd{...}` 并按花括号配对返回 (start, end)。

    ⚠ 不能用 `re.sub(r"\\\\djyda\\{.*?\\}", ...)`：LaTeX 里 `\\end{djyjiexi}`
    是 **`\\djyda{…}` 之后最近的一个 `}`**，非贪婪正则会把整个解析块一起吃掉，
    造成「只给答案不给解析」时静默删掉已有解析（2026-10-26 实测复现）。
    """
    i = tex.find(cmd + "{")
    if i < 0:
        return None
    j = i + len(cmd) + 1
    depth = 1
    while j < len(tex):
        c = tex[j]
        if c == "\\":          # 跳过被转义的字符，避免 \{ \} 干扰配对
            j += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i, j + 1
        j += 1
    return None


def find_env_span(tex, name):
    """返回 `\\begin{name} … \\end{name}` 的 (start, end)，不含则 None。"""
    b = tex.find("\\begin{%s}" % name)
    if b < 0:
        return None
    e = tex.find("\\end{%s}" % name, b)
    if e < 0:
        return None
    return b, e + len("\\end{%s}" % name)


def patch_jiexi_only(qtex, obj):
    """仅补解析：只写/替换 djyjiexi，不动 \\djyda / \\djykh 等答案标记。"""
    acts = []
    tex_jiexi = obj.get("tex_jiexi", "").strip()
    if not tex_jiexi:
        acts.append("⚠ 解题 JSON 无 tex_jiexi，解析未写入")
        return qtex, acts
    span = find_env_span(qtex, "djyjiexi")
    if span:
        qtex = qtex[:span[0]] + tex_jiexi + qtex[span[1]:]
        acts.append("替换原有 djyjiexi")
    elif "\\end{djyproblem}" in qtex:
        qtex = qtex.replace("\\end{djyproblem}",
                            tex_jiexi + "\n\\end{djyproblem}", 1)
        acts.append("插入 djyjiexi（题块内）")
    else:
        qtex = qtex.rstrip("\n") + "\n\n" + tex_jiexi + "\n"
        acts.append("⚠ 无 djyproblem 环境，djyjiexi 追加到文件末尾")
    if not qtex.endswith("\n"):
        qtex += "\n"
    return qtex, acts


def patch_qtex(qtex, obj):
    """在 q.tex 里落答案与解析。返回 (新文本, 动作说明列表)。"""
    acts = []
    tex_answer = obj.get("tex_answer", "").strip()
    tex_jiexi = obj.get("tex_jiexi", "").strip()
    is_choice = "选择" in obj.get("type", "")

    # ① 答案
    if is_choice:
        letters = obj.get("answer", "").strip()
        if re.search(r"\\djykh\{[^}]*\}", qtex):
            qtex = re.sub(r"\\djykh\{[^}]*\}", "\\\\djykh{%s}" % letters, qtex,
                          count=1)
            acts.append("\\djykh{} 填入 %s" % letters)
        else:
            acts.append("⚠ 题干里没有 \\djykh{}，选择题答案无处落")
    elif tex_answer:
        span = find_brace_arg(qtex, "\\djyda")
        if span:
            qtex = qtex[:span[0]] + tex_answer + qtex[span[1]:]
            acts.append("替换原有 \\djyda{}")
        elif "\\end{djyproblem}" in qtex:
            qtex = qtex.replace("\\end{djyproblem}",
                                tex_answer + "\n\\end{djyproblem}", 1)
            acts.append("插入 \\djyda{}")
        else:
            acts.append("⚠ 找不到 \\end{djyproblem}，答案未落")

    # ② 解析：已有 djyjiexi 就整块替换，否则插到题块内（\end{djyproblem} 之前）
    if tex_jiexi:
        span = find_env_span(qtex, "djyjiexi")
        if span:
            qtex = qtex[:span[0]] + tex_jiexi + qtex[span[1]:]
            acts.append("替换原有 djyjiexi")
        elif "\\end{djyproblem}" in qtex:
            # ⚠ 必须放进题块内部：djyjiexi 受 printanswer 开关控制，
            # 落在 \end{djyproblem} 之外就成了题块外的裸环境。
            qtex = qtex.replace("\\end{djyproblem}",
                                tex_jiexi + "\n\\end{djyproblem}", 1)
            acts.append("插入 djyjiexi（题块内）")
        else:
            qtex = qtex.rstrip("\n") + "\n\n" + tex_jiexi + "\n"
            acts.append("⚠ 无 djyproblem 环境，djyjiexi 追加到文件末尾")

    if not qtex.endswith("\n"):
        qtex += "\n"
    return qtex, acts


def main(argv=None):
    ap = argparse.ArgumentParser(description="把解题 JSON 写回题库")
    ap.add_argument("qdir", help="题目目录")
    ap.add_argument("jsonfile", help="模型返回并已校验的 JSON")
    ap.add_argument("--dry-run", action="store_true", help="不写盘，只报告")
    ap.add_argument("--analysis-only", action="store_true",
                    help="只补解析：写/替换 djyjiexi 与 meta.yml analysis，保留答案与 answer 字段/\\djyda/\\djykh")
    ap.add_argument("--no-backup", action="store_true", help="不备份（不推荐）")
    ap.add_argument("--backup-root", help="备份根目录（默认 <题库>/backups）")
    args = ap.parse_args(argv)

    qdir = Path(args.qdir).expanduser().resolve()
    qfile, mfile = qdir / "q.tex", qdir / "meta.yml"
    if not qfile.exists():
        print("✗ 没有 q.tex：%s" % qdir, file=sys.stderr)
        return 2

    obj = json.loads(Path(args.jsonfile).expanduser().read_text(encoding="utf-8"))
    old_q = qfile.read_text(encoding="utf-8")
    old_m = mfile.read_text(encoding="utf-8") if mfile.exists() else ""

    if args.analysis_only:
        new_q, acts = patch_jiexi_only(old_q, obj)
        # meta.yml：人工已有解析时保留原文；meta.analysis 为空则写入求解解析。
        has_meta_analysis = False
        m_analysis = re.search(r"^analysis:[ \t]*(.*)$", old_m, re.M)
        if m_analysis:
            raw = m_analysis.group(1).strip()
            has_meta_analysis = bool(raw) and raw not in ("''", '""')
        if has_meta_analysis:
            new_m = old_m
            meta_note = "meta.yml  analysis 已有内容，保留原文（answer 保留）"
        else:
            new_m = set_field(old_m, "analysis", obj.get("analysis", ""))
            meta_note = "meta.yml  analysis 已更新（answer 保留）"
    else:
        new_q, acts = patch_qtex(old_q, obj)
        new_m = set_field(old_m, "answer", obj.get("answer", ""))
        new_m = set_field(new_m, "analysis", obj.get("analysis", ""))
        meta_note = "meta.yml  answer / analysis 已更新"

    print("题目：%s" % qdir.name)
    for a in acts:
        print("  · q.tex  %s" % a)
    print("  · %s" % meta_note)

    if args.dry_run:
        print("\n--dry-run：未写盘。q.tex 变更 %+d 字，meta.yml 变更 %+d 字"
              % (len(new_q) - len(old_q), len(new_m) - len(old_m)))
        return 0

    if not args.no_backup:
        root = Path(args.backup_root).expanduser().resolve() if args.backup_root \
            else qdir.parent.parent / "backups"
        dest = root / ("apply-" + time.strftime("%Y%m%d-%H%M%S")) / qdir.name
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy2(qfile, dest / "q.tex")
        if mfile.exists():
            shutil.copy2(mfile, dest / "meta.yml")
        print("\n备份：%s" % dest)

    qfile.write_text(new_q, encoding="utf-8")
    if mfile.exists():
        mfile.write_text(new_m, encoding="utf-8")
    print("已写入 q.tex%s" % ("、meta.yml" if mfile.exists() else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
