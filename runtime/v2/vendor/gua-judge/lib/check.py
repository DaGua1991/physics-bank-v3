#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check.py — 判分结果的本地校验（20 号方案 §3.3 的 6 条 + 4 条补充）。

不联网、零依赖。模型返回什么，先过这里；不合格就回灌重试，仍不合格交人。

用法：
    python3 judge/lib/check.py judge/data/judgments/r1/g06.json \
        --req judge/data/runs/r1/req-g06.json
    python3 judge/lib/check.py judge/data/judgments/r1/*.json --req-dir judge/data/runs/r1
"""
import argparse
import glob
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TAGS = os.path.join(os.path.dirname(HERE), "schemas", "error_tags.json")

VERDICTS = {"correct", "wrong", "blank"}
ATTEMPTS = {"none", "transcribe", "partial", "full"}
LEGIBILITY = {"high", "medium", "low"}


def load_tags():
    d = json.load(open(TAGS, encoding="utf-8"))
    return set(d["tags"].keys())


def check(j, req, tagset):
    errs, warns = [], []

    def e(msg):
        errs.append(msg)

    def w(msg):
        warns.append(msg)

    # 0 结构与身份（v3 仅多 meta；v2 继续兼容）
    if j.get("schema") not in ("kc.judgment/2", "kc.judgment/3"):
        e("schema 应为 kc.judgment/2 或 kc.judgment/3，实为 %r" % j.get("schema"))
    if j.get("schema") == "kc.judgment/3":
        meta = j.get("meta")
        required = ["group_id", "student", "student_raw", "model", "prompt_version",
                    "usage", "elapsed_ms", "created_at", "answer_key_version",
                    "answer_key_sha256", "judge_version"]
        if not isinstance(meta, dict):
            e("kc.judgment/3 必须有 meta 对象")
        else:
            for key in required:
                if key not in meta:
                    e("meta 缺少字段 %s" % key)
            if meta.get("student_raw") is not None:
                raw = meta.get("student_raw")
                if not isinstance(raw, str) or re.search(r"\d{5,}", raw):
                    e("meta.student_raw 必须是脱敏字符串（不允许连续 5 位以上原始学号）")
            if not isinstance(meta.get("usage"), dict):
                e("meta.usage 必须是对象")
    if str(j.get("bank_id")) != str(req["bank_id"]):
        e("bank_id 不符：%r vs %r" % (j.get("bank_id"), req["bank_id"]))
    if int(j.get("no") or 0) != int(req["no"]):
        e("题号不符：%r vs %r" % (j.get("no"), req["no"]))

    if j.get("attempt") not in ATTEMPTS:
        e("attempt 非法：%r" % j.get("attempt"))
    if j.get("legibility") not in LEGIBILITY:
        e("legibility 非法：%r" % j.get("legibility"))
    conf = j.get("confidence")
    if not isinstance(conf, (int, float)) or not (0 <= conf <= 1):
        e("confidence 非法：%r" % conf)
    if not isinstance(j.get("needs_human"), bool):
        e("needs_human 必须是布尔")

    subs = j.get("subs")
    if not isinstance(subs, list) or not subs:
        e("subs 必须是非空数组")
        return errs, warns

    # 1 小问集合必须与基准一致
    got = [str(s.get("sub")) for s in subs]
    exp = [str(x) for x in req["expect_subs"]]
    if sorted(got) != sorted(exp):
        e("小问集合不符：返回 %s，基准 %s" % (got, exp))
    if len(set(got)) != len(got):
        e("小问编号重复：%s" % got)

    refs_ok = set(str(x) for x in req["expect_refs"])

    for s in subs:
        sub = str(s.get("sub"))
        v = s.get("verdict")
        if v not in VERDICTS:
            e("第%s问 verdict 非法：%r" % (sub, v))
            continue

        mref = s.get("matched_refs")
        if not isinstance(mref, list):
            e("第%s问 matched_refs 必须是数组" % sub)
            mref = []
        mref = [str(x) for x in mref]

        # 2 ref 不得越界（方案硬约束：禁止自造编号）
        bad = [r for r in mref if r not in refs_ok]
        if bad:
            e("第%s问 matched_refs 含白名单外的编号：%s" % (sub, bad))

        # 3 ref 不得重复
        if len(set(mref)) != len(mref):
            w("第%s问 matched_refs 有重复：%s" % (sub, mref))

        tag = s.get("error_tag")
        note = s.get("error_note")
        brk = s.get("break_at")

        # 4 correct / blank 不许带 ref
        if v in ("correct", "blank") and mref:
            e("第%s问 %s 却带 matched_refs=%s" % (sub, v, mref))

        # 5 error_tag 非空 ⇔ matched_refs 为空
        if v == "wrong":
            if mref and tag is not None:
                e("第%s问有正确式却给了错因 %s（方案：有式不给因）" % (sub, tag))
            if not mref and tag is None:
                e("第%s问零命中却没给错因（方案：无式必给因）" % sub)
        else:
            if tag is not None:
                e("第%s问 %s 却带 error_tag=%s" % (sub, v, tag))

        # 6 break_at 与 matched_refs 同生同灭
        if not mref and brk is not None:
            e("第%s问 matched_refs 为空却有 break_at=%r" % (sub, brk))
        if brk is not None:
            if str(brk) not in refs_ok:
                e("第%s问 break_at=%r 不在白名单" % (sub, brk))
            if str(brk) in mref:
                w("第%s问 break_at=%r 同时出现在 matched_refs 里（断点应为缺失式）" % (sub, brk))

        # 7 错因标签合法 + 与 note 同生同灭
        if tag is not None:
            if tag not in tagset:
                e("第%s问 error_tag=%r 不在字典" % (sub, tag))
            if not note:
                e("第%s问有 error_tag 却无 error_note" % sub)
        if note is not None:
            if not tag:
                e("第%s问有 error_note 却无 error_tag" % sub)
            elif len(note) > 40:
                w("第%s问 error_note %d 字，超过 40" % (sub, len(note)))

        # 8 student_answer 必填规则，按 verdict 分开
        if "student_answer" not in s:
            e("第%s问缺 student_answer 字段（方案：必填）" % sub)
        else:
            ans = s["student_answer"]
            if ans is None:
                if v == "blank":
                    pass                      # blank 就该是 null
                elif v == "correct":
                    e("第%s问判 correct 却没有 student_answer（判对必须读到答案）" % sub)
                else:
                    w("第%s问 wrong 且未读到最终结果（可能确实没做完，也可能是漏读，建议抽核）" % sub)

    # 9 flags 必须是已知值
    FLAGS_OK = {"carry_forward", "out_of_area", "extra_solution", "answer_key_suspect"}
    fl = j.get("flags")
    if fl is not None:
        if not isinstance(fl, list):
            e("flags 必须是数组")
        else:
            bad = [x for x in fl if x not in FLAGS_OK]
            if bad:
                e("flags 含未知值：%s" % bad)

    # 10 全 blank 却声称写了不少
    if len(subs) >= 3 and all(x.get("verdict") == "blank" for x in subs) \
            and j.get("attempt") in ("partial", "full"):
        w("全部 blank 但 attempt=%s，建议人工核" % j.get("attempt"))

    return errs, warns


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--req", default="")
    ap.add_argument("--req-dir", default="")
    args = ap.parse_args()

    tagset = load_tags()
    files = []
    for f in args.files:
        files.extend(sorted(glob.glob(f)))

    total_err = 0
    for f in files:
        j = json.load(open(f, encoding="utf-8"))
        if args.req:
            rp = args.req
        else:
            gid = j.get("_group_id") or os.path.basename(f).split(".")[0]
            rp = os.path.join(args.req_dir, "req-%s.json" % gid)
        if not os.path.exists(rp):
            print("✗ %s  找不到请求文件 %s" % (f, rp))
            total_err += 1
            continue
        req = json.load(open(rp, encoding="utf-8"))
        errs, warns = check(j, req, tagset)
        total_err += len(errs)
        name = os.path.basename(f)
        mark = "✓" if not errs else "✗"
        print("%s %-14s 错误%d 提醒%d  %s" % (
            mark, name, len(errs), len(warns),
            " ".join("%s:%s" % (x.get("sub"), x.get("verdict")) for x in j.get("subs", []))))
        for x in errs:
            print("     ✗ %s" % x)
        for x in warns:
            print("     · %s" % x)

    print("\n合计错误 %d" % total_err)


if __name__ == "__main__":
    main()
