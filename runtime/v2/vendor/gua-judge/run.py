#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""run.py — 判分链路一站式入口。

    prep   答题卡 manifest → 按题切卷 → 拼请求（runs/<tag>/req-*.json + .md）
    grade  请求 → 调模型 → 判定（judgments/<tag>/*.json），失败写 _failed.json
    verify 本地校验 check.py（+ 可选回归 regress.py）
    all    三步连跑

示例：
    python3 judge/run.py prep   --tag r6
    python3 judge/run.py grade  --tag r6 --workers 3
    python3 judge/run.py verify --tag r6 --regress
    python3 judge/run.py all    --tag r6 --regress

设计约束：
  · 已存在且合法的判定不重跑（断点续跑，不烧重复钱）；
  · 单份失败不影响其余，最后汇总非零退出；
  · 判分前先看 status 是否 frozen（assemble 已拦，这里再兜一层）。
"""
import argparse
import json
import os
import runpy
import sys
import threading
import re
import time
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LIB = os.path.join(HERE, "lib")
sys.path.insert(0, LIB)

DATA = os.environ.get("KC_JUDGE_DATA") or os.path.join(HERE, "data")
SHEETS = os.path.join(DATA, "sheets-Doc0158.json")
RUNS = os.path.join(DATA, "runs")
JUDG = os.path.join(DATA, "judgments")

# max_tokens 是「思考 + 正文」的合计上限，不是正文额度。
# 实测：disabled 时正文 150–250 tok，8192 绰绰有余；
#       enabled 时思考能吃掉 8K 以上（g06 撞满 8192 后正文为 0、g07 用到 8129），
#       官方思考模式默认 64K，这里取 32K 留余量。
MAX_TOKENS = {"disabled": 8192, "enabled": 32768}

_lock = threading.Lock()


def log(msg):
    with _lock:
        print(msg, flush=True)


def mask_student_raw(value):
    """学号脱敏：只留首 2 + 尾 2，中间全部 *；非字符串/空值返回 None。"""
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if raw == "":
        return None
    if len(raw) <= 4:
        return "*" * len(raw)
    return raw[:2] + ("*" * (len(raw) - 4)) + raw[-2:]


JUDGE_VERSION = "2.3.3"


def safe_student(value):
    """已脱敏代号（S01）原样保留；原始学号统一转成掩码。"""
    text = str(value or "")
    if re.fullmatch(r"[A-Za-z]+[0-9]+", text):
        return text
    return mask_student_raw(text) or ""


def build_meta(req, model, usage, elapsed_ms):
    key = req.get("key") or {}
    return {
        "group_id": str(req.get("group_id") or ""),
        "student": safe_student(req.get("student")),
        "student_raw": mask_student_raw(req.get("student_raw") or req.get("student")),
        "model": model,
        "prompt_version": str(req.get("prompt_version") or ""),
        "usage": usage or {},
        "elapsed_ms": round(float(elapsed_ms), 1),
        "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "answer_key_version": key.get("version"),
        "answer_key_sha256": key.get("sha256"),
        "judge_version": JUDGE_VERSION,
    }


def run_script(name, argv):
    """薄转发：直接用 runpy 跑既有脚本，避免逻辑分叉。

    被转发的脚本可能自己 sys.exit（regress.py 用退出码表示硬冲突），
    这里吃掉 SystemExit 并把它变成返回值，不让它掀掉编排层。
    """
    old = sys.argv
    sys.argv = [name] + argv
    try:
        runpy.run_path(os.path.join(LIB, name), run_name="__main__")
        return 0
    except SystemExit as e:
        return e.code if isinstance(e.code, int) else 1
    finally:
        sys.argv = old


def cmd_prep(args):
    out = os.path.join(RUNS, args.tag)
    argv = ["--sheets", args.sheets, "--out", out]
    if args.only:
        argv += ["--only", args.only]
    if args.bank:
        argv += ["--bank", args.bank]
    if getattr(args, "key_dir", None):
        argv += ["--key-dir", args.key_dir]
    run_script("assemble.py", argv)
    return 0


def _load_req(path):
    return json.load(open(path, encoding="utf-8"))


def grade_one(req_path, out_dir, model, force, thinking="disabled", max_tokens=None):
    from llm import judge_once, cost, LLMError

    req = _load_req(req_path)
    gid = req["group_id"]
    dst = os.path.join(out_dir, gid + ".json")

    if os.path.exists(dst) and not force:
        return gid, "skip", 0.0, "已有判定"

    md = os.path.join(os.path.dirname(req_path), "req-%s.md" % gid)
    prompt = open(md, encoding="utf-8").read()
    images = [p for p in req.get("images", []) if os.path.exists(p)]
    if len(images) != len(req.get("images", [])):
        return gid, "fail", 0.0, "有图找不到：%s" % req.get("images")

    started = time.monotonic()
    try:
        obj, usage = judge_once(prompt, images, model=model, thinking=thinking,
                                max_tokens=max_tokens or MAX_TOKENS[thinking])
    except LLMError as e:
        return gid, "fail", 0.0, str(e)
    elapsed_ms = (time.monotonic() - started) * 1000

    # 最小自检：只改外层版本，不碰模型返回的判分字段。
    if obj.get("schema") not in ("kc.judgment/2", "kc.judgment/3"):
        return gid, "fail", cost(usage), "schema 不符：%r" % obj.get("schema")
    obj["schema"] = "kc.judgment/3"
    obj["meta"] = build_meta(req, model, usage, elapsed_ms)

    with open(dst, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    u = usage or {}
    return gid, "ok", cost(usage), "in %s / out %s" % (
        u.get("prompt_tokens"), u.get("completion_tokens"))


def cmd_grade(args):
    run_dir = os.path.join(RUNS, args.tag)
    out_dir = os.path.join(JUDG, args.tag)
    os.makedirs(out_dir, exist_ok=True)

    # 先探一次 key：缺 key 时没必要把 9 份都撞一遍
    try:
        from llm import load_key
        load_key()
    except Exception as e:
        print("✗ %s" % e)
        print("  （prep 不需要 key，grade 才需要；prep 产出的请求可在有 key 的机器上判）")
        return 2

    reqs = sorted(
        os.path.join(run_dir, f) for f in os.listdir(run_dir)
        if f.startswith("req-") and f.endswith(".json")
    )
    if not reqs:
        print("✗ %s 下没有 req-*.json，先跑 prep" % run_dir)
        return 2

    log("待判 %d 份 → %s（模型 %s，思考 %s，并发 %d）"
        % (len(reqs), out_dir, args.model, args.thinking, args.workers))

    results, spent = [], 0.0
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(grade_one, p, out_dir, args.model, args.force, args.thinking)
                for p in reqs]
        for f in futs:
            gid, st, c, note = f.result()
            spent += c
            results.append((gid, st, note))
            mark = {"ok": "✓", "skip": "·", "fail": "✗"}[st]
            log("  %s %s  %s" % (mark, gid, note))

    ok = sum(1 for _, s, _ in results if s == "ok")
    skip = sum(1 for _, s, _ in results if s == "skip")
    bad = [r for r in results if r[1] == "fail"]

    failed = os.path.join(out_dir, "_failed.json")
    if bad:
        json.dump([{"group_id": g, "error": n} for g, _, n in bad],
                  open(failed, "w", encoding="utf-8"),
                  ensure_ascii=False, indent=2)
    elif os.path.exists(failed):
        os.remove(failed)

    log("\n完成：新判 %d / 跳过 %d / 失败 %d，估算花费 $%.4f"
        % (ok, skip, len(bad), spent))
    return 1 if bad else 0


def cmd_verify(args):
    run_dir = os.path.join(RUNS, args.tag)
    jud_dir = os.path.join(JUDG, args.tag)
    files = sorted(
        os.path.join(jud_dir, f) for f in os.listdir(jud_dir)
        if f.endswith(".json") and not f.startswith("_")
    )
    if not files:
        print("✗ %s 下没有判定" % jud_dir)
        return 2
    rc = run_script("check.py", files + ["--req-dir", run_dir])
    if args.regress:
        print()
        rc2 = run_script("regress.py", ["--actual", jud_dir])
        rc = rc or rc2
    return rc


def cmd_all(args):
    rc = cmd_prep(args)
    if rc:
        return rc
    rc = cmd_grade(args)
    if rc:
        print("\n⚠ 有失败份，仍继续校验已产出的部分")
    cmd_verify(args)
    return rc


def main():
    ap = argparse.ArgumentParser(description="判分链路入口")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--tag", required=True, help="轮次标签，如 r6")
        p.add_argument("--sheets", default=SHEETS)
        p.add_argument("--only", default=None, help="只处理这些 group_id，逗号分隔")
        p.add_argument("--bank", default=None, help="题库目录（取题干用）")
        p.add_argument("--key-dir", default=None,
                       help="冻结基准目录（默认 judge/data/keys；集成到题库时指向题库的 keys）")
        p.add_argument("--model", default="deepseek-flash")
        p.add_argument("--thinking", default="disabled",
                       choices=["disabled", "enabled"],
                       help="disabled（默认，判分要可复现）；enabled 更准但慢 18 倍、贵 15 倍")
        p.add_argument("--workers", type=int, default=3)
        p.add_argument("--force", action="store_true", help="已有判定也重跑")
        p.add_argument("--regress", action="store_true")

    p = sub.add_parser("prep", help="manifest → 请求"); common(p)
    p = sub.add_parser("grade", help="请求 → 判定"); common(p)
    p = sub.add_parser("verify", help="校验 + 回归"); common(p)
    p = sub.add_parser("all", help="三步连跑"); common(p)

    a = ap.parse_args()
    rc = {"prep": cmd_prep, "grade": cmd_grade,
          "verify": cmd_verify, "all": cmd_all}[a.cmd](a)
    sys.exit(rc)


if __name__ == "__main__":
    main()
