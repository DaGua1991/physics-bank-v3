#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""regress.py — 提示词改动的回归闸门。

由来（21 号 §4）：r1→r2→r3 每次改提示词都直接改变了判定，说明这套判据对措辞很敏感，
而当时只有 3 个样本、还是"边调边看"。**以后每次改 prompts/judge.v1.md，先跑这个。**

基线是人工逐条核过题库原文的判定（`judge/data/regression/*.json`），
不是"模型上次的输出"——模型的输出只有经过人核对才能当基线。

比较口径分两档：
  · **硬指标**：`verdict`（correct/wrong/partial/blank）、`break_at`
    —— 变了就是行为变了，直接判失败，退出码 1
  · **软指标**：`matched_refs` 集合
    —— 等价解的表述可能合理变动，默认只提示；加 `--strict-refs` 才算失败

用法：
    python3 judge/lib/regress.py --actual judge/data/judgments/r4
    python3 judge/lib/regress.py --actual judge/data/judgments/r4/g02.json
"""
import argparse
import json
import os
import sys

BASE_DEFAULT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                            "data", "regression")


def load_dir(path):
    """接受目录或单文件；返回 {(bank_id, group_id): judgment}。

    跳过 `_` 开头的辅助文件（`_failed.json` 是失败清单，是 list 不是 judgment，
    不过滤会让这里 `d["_path"]` 直接崩）。

    ⚠ 复合键（2026-11-16 修）：只用 `group_id`（座位号）当键时，**不同批次会撞名**
    —— Doc0158 的 g02 是 PHY-2026-4334，Doc0159 的 g02 是 PHY-2026-4359，
    按文件名匹配会把两道不同题的判定拿去比对，报出一堆假"硬冲突"，闸门直接失效。
    因此键必须带上 `bank_id`；没有 `bank_id` 时退化为 `""`（同一批次内仍可用）。
    """
    out = {}
    if os.path.isdir(path):
        paths = [os.path.join(path, f) for f in sorted(os.listdir(path))
                 if f.endswith(".json") and not f.startswith("_")]
    else:
        paths = [path]
    for p in paths:
        try:
            d = json.load(open(p, encoding="utf-8"))
        except Exception as e:                                   # noqa: BLE001
            print("⚠ 读不了 %s：%s" % (p, e))
            continue
        d["_path"] = p
        gid = d.get("group_id") or os.path.splitext(os.path.basename(p))[0]
        out[(str(d.get("bank_id") or ""), gid)] = d
    return out


def index_by_gid(items):
    """{group_id: [judgment, ...]}，用于识别"座位号同名但换了题"的情况。"""
    out = {}
    for (bank, gid), d in items.items():
        out.setdefault(gid, []).append(d)
    return out


def subs_of(j):
    """统一取逐小问列表。baseline 与 judgment 都用 `subs`，键取 sub/index。"""
    lst = j.get("subs") or j.get("submissions") or []
    return {str(s.get("sub") if s.get("sub") is not None else i + 1): s
            for i, s in enumerate(lst)}


def compare(base, act, strict_refs):
    rows, hard = [], 0
    bs, as_ = subs_of(base), subs_of(act)
    for k in sorted(bs, key=lambda x: (len(x), x)):
        b, a = bs[k], as_.get(k)
        if a is None:
            rows.append(dict(sub=k, ok=False, bv="—", av="缺该问", ref_ok=True))
            hard += 1
            continue
        v_ok = (b.get("verdict") or None) == (a.get("verdict") or None)
        br_ok = (b.get("break_at") or None) == (a.get("break_at") or None)
        ref_ok = ({str(x) for x in (b.get("matched_refs") or [])} ==
                  {str(x) for x in (a.get("matched_refs") or [])})
        ok = v_ok and br_ok and (ref_ok or not strict_refs)
        if not ok:
            hard += 1
        rows.append(dict(sub=k, ok=ok,
                         bv="%s / %s" % (b.get("verdict"), b.get("break_at")),
                         av="%s / %s" % (a.get("verdict"), a.get("break_at")),
                         ref_ok=ref_ok))
    return rows, hard


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--baseline", default=BASE_DEFAULT)
    ap.add_argument("--actual", required=True)
    ap.add_argument("--strict-refs", action="store_true",
                    help="matched_refs 有差异也算失败（默认只提示）")
    a = ap.parse_args()

    bases, acts = load_dir(a.baseline), load_dir(a.actual)
    if not bases:
        sys.exit("基线目录是空的：%s" % a.baseline)
    acts_by_gid = index_by_gid(acts)

    total_hard, total_subs = 0, 0
    skipped = []                      # 座位号同名但 bank_id 不同：不同题，不算失败
    print("基线 %d 份 / 实测 %d 份\n" % (len(bases), len(acts)))
    for key in sorted(bases):
        bank, gid = key
        b, act = bases[key], acts.get(key)
        title = "%s  %s no=%s" % (gid, b.get("bank_id"), b.get("no"))
        if act is None:
            same_no = acts_by_gid.get(gid) or []
            if same_no:
                skipped.append((gid, b.get("bank_id"),
                                sorted({str(s.get("bank_id")) for s in same_no})))
                continue
            print("✗ %s —— 本轮没有这份结果\n" % title)
            total_hard += 1
            total_subs += len(subs_of(b))
            continue
        rows, hard = compare(b, act, a.strict_refs)
        total_hard += hard
        total_subs += len(rows)
        print("%s %s  （%d 问，硬冲突 %d）"
              % ("✓" if hard == 0 else "✗", title, len(rows), hard))
        for r in rows:
            print("   问%-3s %s  基线 %-18s 实测 %-18s%s"
                  % (r["sub"], "✓" if r["ok"] else "✗", r["bv"], r["av"],
                     "" if r["ref_ok"] else "  ⚠refs 变了"))
        if act.get("confidence") is not None:
            print("   confidence=%s  attempt=%s  legibility=%s"
                  % (act.get("confidence"), act.get("attempt"), act.get("legibility")))
        print()

    if skipped:
        print("─" * 58)
        print("跳过 %d 份（座位号同名但换了题，不参与比对）：" % len(skipped))
        for gid, base_bank, act_banks in skipped:
            print("  %s  基线 %s ↔ 本轮 %s" % (gid, base_bank, "/".join(act_banks)))
        if total_subs == 0:
            print()
            print("⚠ 本次回归**一个基线都没覆盖到**——如果本意是测提示词有没有退化，"
                  "换回基线对应的那批卷子再跑。")
        print()

    print("=" * 58)
    print("%d 问，硬冲突 %d 问 → %s"
          % (total_subs, total_hard, "通过" if total_hard == 0 else "**不通过**"))
    return 0 if total_hard == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
