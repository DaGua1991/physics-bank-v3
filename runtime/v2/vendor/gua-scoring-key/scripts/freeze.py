#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""freeze.py — 把人工勾选过的 draft.json 冻结成只读的 answer_key（带版本与 sha256）。

冻结规则：
  1. 只对 is_point=true 的行分配 ref，按顺序重排 1..n（跨小问连续）
  2. 每问必须有非空答案行；每问至少 1 个得分点（选择/填空豁免）
  3. $ 必须成对；行不超过 200 字；不允许残留 needs_edit
  4. 版本号自增，旧版不删（status 由 index.json 指认当前版本）
  5. sha256 只覆盖 bank_id + subs + policy，不含时间戳，便于重算核对
  6. 内容与任一历史版本相同 → 不升版本，只把 index.current 指回去

用法：
    python3 freeze.py <keys>/PHY-2026-4332/draft.json --check
    python3 freeze.py <keys>/PHY-2026-4332/draft.json --by 大瓜
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import sys

KEY_SCHEMA = "kc.answer_key/1"
EXEMPT_TYPES = ("选择题", "填空题")
MAX_LINE_CHARS = 200
# 数学段内允许的 LaTeX 环境（与 validate.py 的 _MATH_ENV_NAMES 同一白名单）
MATH_ENV_NAMES = frozenset((
    "cases", "aligned", "align", "align*", "array", "matrix", "pmatrix",
    "bmatrix", "vmatrix", "Vmatrix", "Bmatrix", "smallmatrix", "split",
    "gathered", "subarray",
))
_ENV_TOKEN = re.compile(r"\\(?:begin|end)\{([^}]+)\}")
_ITEM_TOKEN = re.compile(r"\\item(?![A-Za-z])")


def _line_texts(sub):
    for ln in sub.get("lines", []):
        yield ln


def split_math(text):
    """返回 (数学段外文本, 数学段列表)；识别 $…$ 与 \\[…\\]，忽略成对的 \\$。"""
    segs = []

    def keep_display(m):
        segs.append(m.group(1))
        return "\x00"

    t = re.sub(r"\\\[(.+?)\\\]", keep_display, text, flags=re.S)
    buf = []
    i, n = 0, len(t)
    while i < n:
        ch = t[i]
        if ch == "\\" and i + 1 < n and t[i + 1] == "$":
            buf.append("\\$")
            i += 2
            continue
        if ch == "$":
            j = i + 1
            while j < n:
                if t[j] == "\\":
                    j += 2
                    continue
                if t[j] == "$":
                    break
                j += 1
            if j < n:
                segs.append(t[i + 1:j])
                i = j + 1
                continue
        buf.append(ch)
        i += 1
    return "".join(buf), segs


def structural_errors(draft):
    """结构性错误（小问数不符/没有小问）：两种冻结途径（普通/强制）都不可绕过。"""
    subs = draft.get("subs") or []
    if not subs:
        return ["没有小问"]
    errs = []
    exp = draft.get("expected_subs")
    if exp and len(subs) != exp:
        if len(subs) < exp:
            errs.append("小问数不符：题干有 %d 问，基准只做了 %d 问（缺的第几问见 warn）"
                        % (exp, len(subs)))
        else:
            errs.append("小问数不符：题干有 %d 问，基准拆出了 %d 问（多出的多半是把一问拆成了几段）"
                        % (exp, len(subs)))
    if not errs:
        sol_subs = draft.get("solution_subs")
        if isinstance(sol_subs, int) and sol_subs > 1 and len(subs) != sol_subs:
            errs.append("小问数不符：已有求解含 %d 问，基准拆出 %d 问"
                        % (sol_subs, len(subs)))
    return errs


def hard_errors(draft):
    """不可被 force 绕过的硬错误：小问结构错误 + 行内残留 LaTeX 文本环境/\\item。"""
    hard = list(structural_errors(draft))
    if hard:
        return hard
    return [e for e in validate(draft)
            if ("LaTeX 环境" in e or "\\item" in e or "不支持的 LaTeX 环境" in e)]


def validate(draft):
    """返回错误列表；空列表 = 可以冻结。"""
    errs = []
    subs = draft.get("subs") or []
    if not subs:
        return ["没有小问"]
    errs.extend(structural_errors(draft))

    ids = []
    for s in subs:
        n = s.get("sub", "?")
        lines = s.get("lines") or []
        ans = [l for l in lines if l.get("kind") == "answer"]
        if not ans:
            errs.append("第(%s)问缺答案行" % n)
        elif not (ans[0].get("text") or "").strip():
            errs.append("第(%s)问答案行为空" % n)
        pts = [l for l in lines if l.get("is_point")]
        if draft.get("bank_type") not in EXEMPT_TYPES and not pts:
            errs.append("第(%s)问没有得分点" % n)
        if s.get("needs_edit"):
            errs.append("第(%s)问有未确认行（needs_edit）" % n)
        if not lines:
            errs.append("第(%s)问没有任何行" % n)

        for ln in lines:
            ids.append(ln.get("line_id"))
            text = ln.get("text") or ""
            if not text.strip():
                errs.append("第(%s)问有一行是空的（%s）" % (n, ln.get("line_id")))
            if text.count("$") % 2:
                errs.append("第(%s)问「%s…」的 $ 不配平" % (n, text[:16]))
            if len(text) > MAX_LINE_CHARS:
                errs.append("第(%s)问有一行 %d 字，超过 %d（%s）"
                            % (n, len(text), MAX_LINE_CHARS, text[:16]))
            outside, math_segs = split_math(text)
            outside_envs = _ENV_TOKEN.findall(outside)
            if outside_envs or "$$" in outside:
                errs.append("第(%s)问有一行含 LaTeX 环境或 $$（%s）" % (n, text[:16]))
            else:
                bad_envs = [name for seg in math_segs
                            for name in _ENV_TOKEN.findall(seg)
                            if name not in MATH_ENV_NAMES]
                if bad_envs:
                    errs.append("第(%s)问有一行含不支持的 LaTeX 环境 \\begin{%s}（%s）"
                                % (n, bad_envs[0], text[:16]))
                if _ITEM_TOKEN.search(outside):
                    errs.append("第(%s)问有一行含未清理的 \\item（%s）" % (n, text[:16]))
    dup = {i for i in ids if ids.count(i) > 1}
    if dup:
        errs.append("line_id 重复：%s" % "、".join(sorted(dup)))
    return errs


def assign_refs(subs):
    """对 is_point 行按顺序重排 ref；非得分点 ref 置空。"""
    n = 0
    for s in subs:
        for ln in s["lines"]:
            if ln.get("is_point") and ln.get("kind") != "answer":
                n += 1
                ln["ref"] = str(n)
            else:
                ln["ref"] = None
                if ln.get("kind") == "answer":
                    ln["is_point"] = False
    return n


def payload_hash(bank_id, subs, policy):
    blob = json.dumps({"bank_id": bank_id, "subs": subs, "policy": policy},
                      sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def next_version(folder):
    v = 0
    if os.path.isdir(folder):
        for f in os.listdir(folder):
            m = re.match(r"answer_key\.v(\d+)\.json$", f)
            if m:
                v = max(v, int(m.group(1)))
    return v + 1


def freeze(draft, frozen_by="local", force=False):
    hard = hard_errors(draft)
    if hard:
        return None, hard
    errs = validate(draft)
    if errs and not force:
        return None, errs

    subs = json.loads(json.dumps(draft["subs"], ensure_ascii=False))
    n_pts = assign_refs(subs)
    policy = {"answer_line_required": True,
              "min_points_per_sub": 0 if draft.get("bank_type") in EXEMPT_TYPES else 1,
              "scoring": "verdict_only"}
    sha = payload_hash(draft["bank_id"], subs, policy)

    path = draft.get("_path")
    if not path:
        raise ValueError("draft 缺少 _path（应为其自身文件路径），无法定位 keys 目录")
    folder = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(folder):
        raise ValueError("keys 目录不存在：%s" % folder)
    idx_path = os.path.join(folder, "index.json")
    cur_idx = {}
    if os.path.exists(idx_path):
        try:
            cur_idx = json.load(open(idx_path, encoding="utf-8"))
        except Exception:
            cur_idx = {}
    cur = cur_idx.get("current") or 0
    # 去重：扫全部已有版本，任一 sha 相同即视为「内容未变」，不再写新版本
    same = None
    if os.path.isdir(folder):
        for f in os.listdir(folder):
            m = re.match(r"answer_key\.v(\d+)\.json$", f)
            if not m:
                continue
            try:
                old = json.load(open(os.path.join(folder, f), encoding="utf-8"))
            except Exception:
                continue
            if old.get("sha256") == sha:
                if same is None or int(m.group(1)) > same[0]:
                    same = (int(m.group(1)), old)
    if same:
        ver_same, old = same
        if cur != ver_same:
            cur_idx["current"] = ver_same
            cur_idx.setdefault("versions", [])
            with open(idx_path, "w", encoding="utf-8") as f:
                json.dump(cur_idx, f, ensure_ascii=False, indent=2)
        # 顺手自愈：draft 记录的版本号若与 index 不一致，以实际命中的版本为准
        if (draft.get("state") or {}).get("frozen_version") != ver_same:
            draft.setdefault("state", {})["frozen_version"] = ver_same
            with open(path, "w", encoding="utf-8") as f:
                json.dump({k: v for k, v in draft.items() if k != "_path"}, f,
                          ensure_ascii=False, indent=2)
        return old, [], True    # 内容没变，不升版本
    ver = next_version(folder)
    key = {
        "schema": KEY_SCHEMA,
        "bank_id": draft["bank_id"],
        "bank_type": draft.get("bank_type", ""),
        "version": ver,
        "status": "frozen",
        "sha256": sha,
        "source": dict(draft.get("source") or {}, **{
            "solution_version": 1,
            "frozen_at": datetime.datetime.now().isoformat(timespec="seconds"),
            "frozen_by": frozen_by,
            "edited": bool((draft.get("state") or {}).get("edited")),
        }),
        "warn": draft.get("warn", ""),
        "policy": policy,
        "stats": {"subs": len(subs), "lines": sum(len(s["lines"]) for s in subs),
                  "points": n_pts},
        "subs": subs,
    }

    out = os.path.join(folder, "answer_key.v%d.json" % ver)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(key, f, ensure_ascii=False, indent=2)

    idx_path = os.path.join(folder, "index.json")
    idx = {"bank_id": draft["bank_id"], "current": ver,
           "versions": []}
    if os.path.exists(idx_path):
        try:
            idx = json.load(open(idx_path, encoding="utf-8"))
        except Exception:
            pass
    idx.setdefault("versions", [])
    idx["current"] = ver
    idx["versions"] = [v for v in idx["versions"] if v.get("version") != ver]
    idx["versions"].append({"version": ver, "sha256": sha,
                            "at": key["source"]["frozen_at"],
                            "points": n_pts, "status": "frozen"})
    idx["versions"].sort(key=lambda x: x["version"])
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, indent=2)

    draft.setdefault("state", {})["frozen_version"] = ver
    with open(draft["_path"], "w", encoding="utf-8") as f:
        json.dump({k: v for k, v in draft.items() if k != "_path"}, f,
                  ensure_ascii=False, indent=2)
    return key, [], False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("draft")
    ap.add_argument("--check", action="store_true", help="只校验，不写盘")
    ap.add_argument("--force", action="store_true", help="校验不过也冻结（会记 warn）")
    ap.add_argument("--by", default="local")
    args = ap.parse_args()

    draft = json.load(open(args.draft, encoding="utf-8"))
    draft["_path"] = args.draft
    errs = validate(draft)
    hard = hard_errors(draft)
    if errs:
        print("✗ %d 处不能冻结：" % len(errs))
        for e in errs:
            print("   -", e)
    else:
        print("✓ 校验通过")
    if hard:
        print("✗ 结构性/LaTeX 包装错误不可强制冻结，请先修正小问拆分或按已有求解重拆")
        sys.exit(1)
    if args.check:
        if errs:
            sys.exit(1)
        n = sum(1 for s in draft["subs"] for ln in s["lines"] if ln.get("is_point"))
        print("   会冻结 %d 问 / %d 个得分点" % (len(draft["subs"]), n))
        return
    if errs and not args.force:
        sys.exit(1)

    result = freeze(draft, frozen_by=args.by, force=args.force)
    if result[0] is None:
        print("✗ 不能冻结：")
        for e in result[1]:
            print("   -", e)
        sys.exit(1)
    key, _, unchanged = result
    if unchanged:
        print("✓ 内容未变，仍是 v%d  %s" % (key["version"], key["sha256"][:16]))
        return
    print("✓ 已冻结 v%d  %s" % (key["version"], key["sha256"][:16]))
    print("   %d 问 / %d 行 / %d 个得分点 → %s"
          % (key["stats"]["subs"], key["stats"]["lines"], key["stats"]["points"],
             os.path.join(os.path.dirname(os.path.abspath(args.draft)),
                          "answer_key.v%d.json" % key["version"])))


if __name__ == "__main__":
    main()
