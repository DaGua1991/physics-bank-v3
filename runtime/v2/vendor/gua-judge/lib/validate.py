#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""KC 契约校验器（零依赖，与 card/pipeline 同风格）

用法
  python3 judge/lib/validate.py data/samples/*.json     # 逐个按 schema 校验
  python3 judge/lib/validate.py --all                   # 扫 data/ 下全部 json
  python3 judge/lib/validate.py --rubric R.json --judgment J.json   # 交叉校验

退出码：0 全通过 / 1 有问题（逐条打印路径与原因）
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMA_DIR = os.path.normpath(os.path.join(HERE, "..", "schemas"))
DATA_DIR = os.path.normpath(os.path.join(HERE, "..", "data"))

KIND_BY_SCHEMA = {
    "kc.rubric": "rubric",
    "kc.submission": "submission",
    "kc.judgment": "judgment",
}

# 这几个目录下的每个 json 都必须是三契约之一；缺 schema 就是错，不能静默跳过。
# 其余目录（solutions/、regression/、runs/、sheets-*.json）是辅助产物，跳过校验。
FORCE_DIRS = {"judgments", "rubrics", "submissions"}

# 已知的历史缺陷：当年跑出来、后来已修，旧文件保留作对照，所以降级为 WARN。
# 只登记"确实不想再改"的条目 —— 不要用它掩盖新问题。
KNOWN_HISTORY = {
    # 21 号 §2.8 的原始案例：r1 的 g05 第(2)问既说命中 ref 4、又说断在 4。
    # r2/r3 已修正（断点为空），r1 留作三轮对比的原始产物。
    ("judgments/r1/g05.json", "$.subs[1].break_at"),
}


def kind_of(schema):
    """按 <族>/<版本> 取族名，兼容 kc.judgment/1 与 /2。"""
    if not isinstance(schema, str):
        return None
    return KIND_BY_SCHEMA.get(schema.split("/")[0])

TYPES = {
    "string": lambda v: isinstance(v, str),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "boolean": lambda v: isinstance(v, bool),
    "array": lambda v: isinstance(v, list),
    "object": lambda v: isinstance(v, dict),
    "null": lambda v: v is None,
}


def typename(v):
    for k, f in TYPES.items():
        if k != "number" and f(v):
            return k
    return "number" if TYPES["number"](v) else type(v).__name__


def check(value, schema, path, errs):
    """递归校验；errs 收集 (路径, 原因)"""
    if schema is True or not isinstance(schema, dict) or not schema:
        return

    t = schema.get("type")
    if t is not None:
        allowed = t if isinstance(t, list) else [t]
        if not any(TYPES[x](value) for x in allowed):
            errs.append((path, "类型应为 %s，实际 %s" % ("/".join(allowed), typename(value))))
            return

    if "const" in schema and value != schema["const"]:
        errs.append((path, "应为常量 %r，实际 %r" % (schema["const"], value)))

    if "enum" in schema and value not in schema["enum"]:
        errs.append((path, "应为 %s 之一，实际 %r" % (schema["enum"], value)))

    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errs.append((path, "长度至少 %d，实际 %d" % (schema["minLength"], len(value))))
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errs.append((path, "不匹配 %s，实际 %r" % (schema["pattern"], value)))

    if TYPES["number"](value):
        if "minimum" in schema and value < schema["minimum"]:
            errs.append((path, "应 ≥ %s，实际 %s" % (schema["minimum"], value)))
        if "maximum" in schema and value > schema["maximum"]:
            errs.append((path, "应 ≤ %s，实际 %s" % (schema["maximum"], value)))
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errs.append((path, "应 > %s，实际 %s" % (schema["exclusiveMinimum"], value)))

    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errs.append((path, "至少 %d 项，实际 %d" % (schema["minItems"], len(value))))
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errs.append((path, "最多 %d 项，实际 %d" % (schema["maxItems"], len(value))))
        if "uniqueItems" in schema and schema["uniqueItems"]:
            seen = [json.dumps(v, ensure_ascii=False, sort_keys=True) for v in value]
            if len(set(seen)) != len(seen):
                errs.append((path, "存在重复项"))
        item_schema = schema.get("items")
        if item_schema:
            for i, v in enumerate(value):
                check(v, item_schema, "%s[%d]" % (path, i), errs)

    if isinstance(value, dict):
        for k in schema.get("required", []):
            if k not in value:
                errs.append((path, "缺必填字段 %s" % k))
        props = schema.get("properties", {})
        ap = schema.get("additionalProperties", True)
        for k, v in value.items():
            if k in props:
                check(v, props[k], "%s.%s" % (path, k), errs)
            elif ap is False:
                errs.append((path, "不允许的字段 %s" % k))
            elif isinstance(ap, dict):
                check(v, ap, "%s.%s" % (path, k), errs)


# ------------------------- 跨字段业务校验 -------------------------

def biz_rubric(doc, errs):
    pts = doc.get("points") or []
    total = doc.get("total_score")
    s = sum(p.get("score", 0) for p in pts)
    if total is not None and abs(s - total) > 1e-6:
        errs.append(("$.points", "分点之和 %g ≠ total_score %g" % (s, total)))

    subs = (doc.get("meta") or {}).get("sub_questions") or []
    legal = [str(i + 1) for i in range(len(subs))]
    seen = set()
    for p in pts:
        pid = p.get("id")
        if pid in seen:
            errs.append(("$.points", "分点 id 重复：%s" % pid))
        seen.add(pid)
        if legal and p.get("sub") not in legal:
            errs.append(("$.points", "分点 %s 的 sub=%r 超出小问范围 1..%d" % (pid, p.get("sub"), len(subs))))

    if doc.get("status") == "approved" and not doc.get("provenance", {}).get("approved_by"):
        errs.append(("$.provenance", "status=approved 但缺 approved_by（谁审的必须留名）"))


def biz_submission(doc, errs):
    pages = doc.get("pages") or []
    if doc.get("expected_pages") is not None and len(pages) != doc["expected_pages"]:
        if doc.get("complete"):
            errs.append(("$.complete", "页数 %d ≠ expected %d，却标了 complete" % (len(pages), doc["expected_pages"])))
    order = [p.get("page") for p in pages]
    if order != sorted(order):
        errs.append(("$.pages", "页序未按 page 升序：%s" % order))


def biz_judgment(doc, errs, rubric=None):
    results = doc.get("results") or []
    grand = 0.0
    point_max = {}
    if rubric:
        for p in rubric.get("points") or []:
            point_max[p["id"]] = p["score"]

    for r in results:
        sid = r.get("student")
        sub_sum = 0.0
        for s in r.get("subs") or []:
            got = 0.0
            for p in s.get("points") or []:
                pid, g = p.get("id"), p.get("got", 0)
                got += g
                if rubric and pid not in point_max:
                    errs.append(("$.results", "%s 的分点 %s 不在 rubric 里" % (sid, pid)))
                elif rubric and g > point_max[pid] + 1e-6:
                    errs.append(("$.results", "%s 的分点 %s 得分 %g 超过满分 %g" % (sid, pid, g, point_max[pid])))
            if abs(got - s.get("score", 0)) > 1e-6:
                errs.append(("$.results", "%s 小问 %s 的分点之和 %g ≠ score %g" % (sid, s.get("sub"), got, s.get("score"))))
            if s.get("score", 0) > s.get("max", 0) + 1e-6:
                errs.append(("$.results", "%s 小问 %s 得分超过 max" % (sid, s.get("sub"))))
            sub_sum += s.get("score", 0)
        if abs(sub_sum - r.get("total", 0)) > 1e-6:
            errs.append(("$.results", "%s 小问之和 %g ≠ total %g" % (sid, sub_sum, r.get("total"))))
        grand += r.get("total", 0)

    ck = doc.get("check") or {}
    if ck.get("sum_ok") is True and abs(ck.get("sum", 0) - grand) > 1e-6:
        errs.append(("$.check", "check.sum %g ≠ 各学生 total 之和 %g" % (ck.get("sum", 0), grand)))
    if rubric and doc.get("rubric_version") != rubric.get("version"):
        errs.append(("$.rubric_version", "判分用的 rubric 版本 %r ≠ 当前 %r" % (doc.get("rubric_version"), rubric.get("version"))))


# ------------------------- 驱动 -------------------------

def load_schema(kind, schema=None):
    """按契约版本取文件：kc.judgment/2 → judgment.v2.schema.json，没有就退回 v1。

    版本化是为了让契约能演进而不破坏历史产物 —— r1/r2 是 v1 结构，r1–r3 判分是 v2 结构，
    两者都要能过校验（或各自按自己的版本报错），而不是一刀切。
    """
    cands = []
    if isinstance(schema, str) and "/" in schema:
        cands.append("%s.v%s.schema.json" % (kind, schema.rsplit("/", 1)[1]))
    cands.append("%s.schema.json" % kind)
    for c in cands:
        p = os.path.join(SCHEMA_DIR, c)
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                return json.load(f)
    raise FileNotFoundError("找不到 %s 的 schema（试过 %s）" % (kind, cands))


def load_tag_set():
    """错因字典的合法取值。读不到就返回空集（不因此拒收）。"""
    p = os.path.join(SCHEMA_DIR, "error_tags.json")
    try:
        d = json.load(open(p, encoding="utf-8"))
        return set(d.get("tags") or {}), dict(d.get("removed") or {})
    except Exception:                                            # noqa: BLE001
        return set(), {}


def validate_doc(doc, kind=None, rubric=None):
    schema = doc.get("schema")
    kind = kind or kind_of(schema)
    if not kind:
        return [("$", "无法识别文档类型（schema 字段 = %r）" % doc.get("schema"))]
    errs = []
    check(doc, load_schema(kind, schema), "$", errs)
    if kind == "rubric":
        biz_rubric(doc, errs)
    elif kind == "submission":
        biz_submission(doc, errs)
    elif kind == "judgment":
        if isinstance(schema, str) and schema.endswith("/2"):
            biz_judgment_v2(doc, errs)
        else:
            biz_judgment(doc, errs, rubric)
    return errs


def biz_judgment_v2(doc, errs):
    """v2（一题一人）的跨字段规则。对应 21 号 §2.6–§2.9 那几条实测出来的坑。"""
    ok_tags, removed = load_tag_set()
    for i, s in enumerate(doc.get("subs") or []):
        p = "$.subs[%d]" % i
        v = s.get("verdict")
        refs = [str(x) for x in (s.get("matched_refs") or [])]
        ba = s.get("break_at")
        et = s.get("error_tag")
        if v in ("correct", "blank") and refs:
            errs.append((p + ".matched_refs", "%s 时 matched_refs 必须为空（实际 %s）" % (v, refs)))
        if et and refs:
            errs.append((p + ".error_tag",
                         "有命中（%s）就不该有 error_tag —— 错因的定位是「一条正确式都没有」" % refs))
        if et and ok_tags and et not in ok_tags:
            errs.append((p + ".error_tag", "不在 error_tags.json 里：%r" % et))
        if et and et in removed:
            errs.append((p + ".error_tag",
                         "%s 已移出字典（原因：%s）" % (et, removed[et][:40])))
        if et and not (s.get("error_note") or "").strip():
            errs.append((p + ".error_note", "给了 error_tag 就要有 error_note"))
        if et and not refs and v not in ("wrong", "blank"):
            errs.append((p + ".verdict", "零命中且非 blank 时应判 wrong，实际 %r" % v))
        if ba and ba in refs:
            errs.append((p + ".break_at",
                         "断点 %s 同时出现在 matched_refs 里（21 号 §2.8）" % ba))
        if ba and not refs:
            errs.append((p + ".break_at", "零命中时不该给断点，用 error_tag 表达"))


def report(path, errs):
    name = os.path.relpath(path, os.getcwd())
    if not errs:
        print("  OK   %s" % name)
        return True
    print("  FAIL %s" % name)
    for p, m in errs:
        print("       %-28s %s" % (p, m))
    return False


def main(argv):
    if not argv:
        print(__doc__)
        return 2

    if argv[0] == "--all":
        files = []
        for root, _, names in os.walk(DATA_DIR):
            files += [os.path.join(root, n) for n in names if n.endswith(".json")]
        files.sort()
        rubric_doc, ok, skipped = None, True, 0
        for f in files:
            try:
                doc = json.loads(open(f, encoding="utf-8").read())
            except Exception as e:
                print("  FAIL %s\n       JSON 解析失败：%s" % (os.path.relpath(f, os.getcwd()), e))
                ok = False
                continue
            forced = bool(FORCE_DIRS & set(os.path.normpath(f).split(os.sep)))
            if not kind_of(doc.get("schema")) and not forced:
                skipped += 1              # solutions/regression/runs 等辅助产物
                continue
            if doc.get("schema") == "kc.rubric/1" and doc.get("status") == "approved":
                rubric_doc = doc
            errs = validate_doc(doc, rubric=rubric_doc)
            rel = os.path.relpath(f, DATA_DIR).replace(os.sep, "/")
            known = [e for e in errs if (rel, e[0]) in KNOWN_HISTORY]
            for where, why in known:
                print("  WARN %s\n       %s —— 已知历史问题，保留作对照（见 21 号 §2.8）" % (rel, why))
            ok = report(f, [e for e in errs if (rel, e[0]) not in KNOWN_HISTORY]) and ok
        print("\n%s%s" % ("全部通过" if ok else "存在问题",
                         "（跳过 %d 个非契约 json）" % skipped if skipped else ""))
        return 0 if ok else 1

    rubric_doc, judgment_files, plain = None, [], []
    i = 0
    while i < len(argv):
        if argv[i] == "--rubric":
            rubric_doc = json.loads(open(argv[i + 1], encoding="utf-8").read())
            i += 2
        elif argv[i] == "--judgment":
            judgment_files.append(argv[i + 1])
            i += 2
        else:
            plain.append(argv[i])
            i += 1

    ok = True
    for f in plain:
        doc = json.loads(open(f, encoding="utf-8").read())
        ok = report(f, validate_doc(doc, rubric=rubric_doc)) and ok
    for f in judgment_files:
        doc = json.loads(open(f, encoding="utf-8").read())
        ok = report(f, validate_doc(doc, kind="judgment", rubric=rubric_doc)) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
