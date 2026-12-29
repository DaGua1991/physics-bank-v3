#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""selftest.py — 不联网、不调模型、不碰题库，全在临时目录里跑。

覆盖：拆行（小问/式号/幂等/无小问/宏归一/默认点/批量跳过）、
冻结（四类拦截 + 正例 + 式号跨问连续 + 答案行不占号 + 幂等 + 升版 + sha 可复算 + index）、
标注服务（列表/单题/路径穿越/首页）。

    python3 ~/.workbuddy/skills/gua-scoring-key/scripts/selftest.py
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import split as SP   # noqa: E402
import freeze as FZ  # noqa: E402
import keyserver as KS  # noqa: E402

KS.Handler.log_message = lambda *a, **k: None    # 自检不打印访问日志

CASES = []


def case(name):
    def deco(fn):
        CASES.append((name, fn))
        return fn
    return deco


# ---------------------------------------------------------------- 造样本

SOL = {
    "id": "PHY-TEST-0001",
    "type": "计算题",
    "answer": "（1）$2\\,\\mathrm{m/s}$；（2）$4\\,\\mathrm{J}$",
    "analysis": "（1）由牛顿第二定律……（2）由动能定理……",
    "tex_answer": "\\djyda{（1）$2\\,\\mathrm{m/s}$；（2）$4\\,\\mathrm{J}$}",
    "tex_jiexi": (
        "\\begin{djyjiexi}\n"
        "（1）对物体由牛顿第二定律有\n"
        "\\[F=ma \\tag*{\\circled{1}}\\]\n"
        "由匀变速运动规律有\n"
        "\\[v=at \\tag*{\\circled{2}}\\]\n"
        "联立\\circled{1}\\circled{2}式，解得 $v=2\\,\\mathrm{m/s}$。\n"
        "\n"
        "（2）对物体由动能定理有\n"
        "\\[W=\\frac{1}{2}mv^{2} \\tag*{\\circled{3}}\\]\n"
        "代入数据得 $W=4\\,\\mathrm{J}$。\n"
        "\\end{djyjiexi}"
    ),
    "warn": "",
}

QTEX_2SUB = r"""\begin{djyproblem}
质量为 $m$ 的物体在恒力作用下由静止开始运动。
\begin{enumerate}
\item 求 $2\,\mathrm{s}$ 末的速度；
\item 求前 $2\,\mathrm{s}$ 内合力做的功。
\end{enumerate}
\end{djyproblem}
"""

QTEX_NOENUM = r"""\begin{djyproblem}
一物体自高度 $h$ 自由下落，空气阻力与速度成正比。求落地速度。
\end{djyproblem}
"""

QTEX_DW = r"""\begin{djyproblem}
一根长 $l=\dw{2}{m}$ 的细杆绕端点转动。
\end{djyproblem}
"""


def mkwork():
    d = tempfile.mkdtemp(prefix="kckey-")
    os.makedirs(os.path.join(d, "sol"), exist_ok=True)
    os.makedirs(os.path.join(d, "keys"), exist_ok=True)
    return d


def write(p, obj):
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


def mkdraft(tmp, sol=None, qtex=QTEX_2SUB, name="PHY-TEST-0001"):
    """跑一遍 split，返回落盘的 draft（带 _path）。"""
    sol = sol or SOL
    solp = os.path.join(tmp, "sol", name + ".json")
    write(solp, sol)
    qp = os.path.join(tmp, "q.tex")
    with open(qp, "w", encoding="utf-8") as f:
        f.write(qtex)
    draft = SP.build_draft(sol, json.dumps(sol, ensure_ascii=False), qp,
                           os.path.relpath(solp))
    outp = os.path.join(tmp, "keys", name, "draft.json")
    write(outp, draft)
    draft["_path"] = outp
    return draft


def pts(draft):
    return [ln for s in draft["subs"] for ln in s["lines"] if ln.get("is_point")]


# ---------------------------------------------------------------- 拆行

@case("拆行：2 小问 / 每问行数")
def _(tmp):
    d = mkdraft(tmp)
    assert len(d["subs"]) == 2, d["subs"]
    assert [s["sub"] for s in d["subs"]] == ["1", "2"]
    assert all(s["lines"] for s in d["subs"])
    assert d["expected_subs"] == 2


@case("拆行：编号式 ① ② ③ 全捕获且顺序正确")
def _(tmp):
    d = mkdraft(tmp)
    refs = [ln["src_ref"] for ln in pts(d)]
    assert refs == ["1", "2", "3"], refs


@case("拆行：默认得分点 = 每个编号式")
def _(tmp):
    d = mkdraft(tmp)
    n_eq = sum(1 for s in d["subs"] for ln in s["lines"] if ln["kind"] == "eq")
    assert len(pts(d)) == n_eq == 3, (len(pts(d)), n_eq)


@case("拆行：每问有答案行，且取自 answer 逐问切分")
def _(tmp):
    d = mkdraft(tmp)
    for s in d["subs"]:
        ans = [ln for ln in s["lines"] if ln["kind"] == "answer"]
        assert len(ans) == 1, s["sub"]
        assert ans[0]["text"].strip()
    assert "2" in d["subs"][0]["lines"][0]["text"]
    assert "4" in d["subs"][1]["lines"][0]["text"]


@case("拆行：幂等（同输入两遍，draft 完全一致）")
def _(tmp):
    a = mkdraft(tmp)
    b = SP.build_draft(SOL, json.dumps(SOL, ensure_ascii=False), a["source"]["qtex"], "x")
    c = SP.build_draft(SOL, json.dumps(SOL, ensure_ascii=False), a["source"]["qtex"], "x")
    assert json.dumps(b, sort_keys=True) == json.dumps(c, sort_keys=True)


@case("拆行：无 enumerate 时 expected_subs=None 且 ask 回退题干")
def _(tmp):
    d = mkdraft(tmp, sol={"id": "PHY-TEST-0002", "type": "计算题",
                          "answer": "$v=\\sqrt{2gh}$", "analysis": "",
                          "tex_answer": "", "tex_jiexi": "\\begin{djyjiexi}\n由机械能守恒有\n\\[v=\\sqrt{2gh} \\tag*{\\circled{1}}\\]\n\\end{djyjiexi}",
                          "warn": ""},
                qtex=QTEX_NOENUM, name="PHY-TEST-0002")
    assert d["expected_subs"] is None, d["expected_subs"]
    assert d["subs"][0]["ask"].strip(), "ask 不能为空"
    assert "自由下落" in d["subs"][0]["ask"]


@case("拆行：\\dw 宏归一为 \\mathrm，且 ask 保留 $…$")
def _(tmp):
    d = mkdraft(tmp, sol={"id": "PHY-TEST-0003", "type": "计算题",
                          "answer": "1", "analysis": "", "tex_answer": "",
                          "tex_jiexi": "\\begin{djyjiexi}\n得 $1$\n\\end{djyjiexi}", "warn": ""},
                qtex=QTEX_DW, name="PHY-TEST-0003")
    ask = d["subs"][0]["ask"]
    assert "\\dw{" not in ask, ask
    assert "\\mathrm{" in ask, ask
    assert "$" in ask, ask


@case("拆行：批量模式跳过已存在 draft，--overwrite 才覆盖")
def _(tmp):
    import contextlib
    import io
    sols = os.path.join(tmp, "sol")
    write(os.path.join(sols, "PHY-TEST-0001.json"), SOL)
    keys = os.path.join(tmp, "keys")
    p = os.path.join(keys, "PHY-TEST-0001", "draft.json")
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        sys.argv = ["split.py", "--batch", sols, "-o", keys]
        SP.main()
    assert os.path.exists(p)
    assert "新增 1" in buf.getvalue(), buf.getvalue()
    # 人工改动
    d = json.load(open(p, encoding="utf-8"))
    d["subs"][0]["lines"][-1]["text"] = "人工改过的一行"
    write(p, d)
    buf2 = io.StringIO()
    with contextlib.redirect_stdout(buf2):
        sys.argv = ["split.py", "--batch", sols, "-o", keys]
        SP.main()
    assert json.load(open(p, encoding="utf-8"))["subs"][0]["lines"][-1]["text"] == "人工改过的一行"
    assert "跳过已存在 1" in buf2.getvalue(), buf2.getvalue()


# ---------------------------------------------------------------- 冻结

@case("冻结：缺答案行被拦")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"][1]["lines"] = [l for l in d["subs"][1]["lines"] if l["kind"] != "answer"]
    errs = FZ.validate(d)
    assert any("缺答案行" in e for e in errs), errs


@case("冻结：计算题没有得分点被拦")
def _(tmp):
    d = mkdraft(tmp)
    for l in pts(d):
        l["is_point"] = False
    errs = FZ.validate(d)
    assert any("没有得分点" in e for e in errs), errs


@case("冻结：小问数不符被拦（少一问）")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"] = d["subs"][:1]
    errs = FZ.validate(d)
    assert any("小问数不符" in e for e in errs), errs


@case("冻结：$ 不配平被拦")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"][0]["lines"][1]["text"] += " $x"
    errs = FZ.validate(d)
    assert any("不配平" in e for e in errs), errs


@case("冻结：残留 needs_edit 被拦")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"][0]["needs_edit"] = True
    errs = FZ.validate(d)
    assert any("needs_edit" in e for e in errs), errs


@case("冻结：正例通过，式号跨小问连续 1..n")
def _(tmp):
    d = mkdraft(tmp)
    key, errs, unchanged = FZ.freeze(d, frozen_by="selftest")
    assert not errs, errs
    assert unchanged is False
    refs = [l["ref"] for s in key["subs"] for l in s["lines"] if l["ref"]]
    assert refs == ["1", "2", "3"], refs
    assert key["stats"] == {"subs": 2, "lines": sum(len(s["lines"]) for s in key["subs"]),
                            "points": 3}, key["stats"]


@case("冻结：答案行不占式号（is_point 恒 false / ref 恒 null）")
def _(tmp):
    d = mkdraft(tmp)
    for l in [l for s in d["subs"] for l in s["lines"] if l["kind"] == "answer"]:
        l["is_point"] = True          # 故意违规
    key, _, _ = FZ.freeze(d, frozen_by="selftest")
    for s in key["subs"]:
        for l in s["lines"]:
            if l["kind"] == "answer":
                assert l["is_point"] is False and l["ref"] is None, l


@case("冻结：幂等 —— 同内容再冻不升版本、不新增文件")
def _(tmp):
    d = mkdraft(tmp)
    k1, _, _ = FZ.freeze(d, frozen_by="selftest")
    folder = os.path.dirname(d["_path"])
    n1 = len([f for f in os.listdir(folder) if f.startswith("answer_key.")])
    d2 = json.load(open(d["_path"], encoding="utf-8"))
    d2["_path"] = d["_path"]
    k2, _, unchanged = FZ.freeze(d2, frozen_by="selftest")
    n2 = len([f for f in os.listdir(folder) if f.startswith("answer_key.")])
    assert unchanged is True, "同内容应判定未变"
    assert k2["version"] == k1["version"]
    assert n1 == n2 == 1, (n1, n2)


@case("冻结：draft 记录的版本号与 index 不一致时自愈")
def _(tmp):
    d = mkdraft(tmp)
    k1, _, _ = FZ.freeze(d, frozen_by="selftest")
    d2 = json.load(open(d["_path"], encoding="utf-8"))
    d2["state"]["frozen_version"] = 0        # 人为制造不一致
    d2["_path"] = d["_path"]
    FZ.freeze(d2, frozen_by="selftest")
    saved = json.load(open(d["_path"], encoding="utf-8"))
    assert saved["state"]["frozen_version"] == k1["version"], saved["state"]


@case("冻结：改一行 → v2，sha 变化，旧版仍在")
def _(tmp):
    d = mkdraft(tmp)
    k1, _, _ = FZ.freeze(d, frozen_by="selftest")
    d2 = json.load(open(d["_path"], encoding="utf-8"))
    d2["_path"] = d["_path"]
    d2["subs"][0]["lines"][1]["text"] = "由匀变速运动规律有（已改）"
    k2, _, unchanged = FZ.freeze(d2, frozen_by="selftest")
    assert unchanged is False
    assert k2["version"] == k1["version"] + 1
    assert k2["sha256"] != k1["sha256"]
    folder = os.path.dirname(d["_path"])
    assert os.path.exists(os.path.join(folder, "answer_key.v1.json"))
    assert os.path.exists(os.path.join(folder, "answer_key.v2.json"))


@case("冻结：sha256 可独立复算（不依赖时间戳）")
def _(tmp):
    d = mkdraft(tmp)
    key, _, _ = FZ.freeze(d, frozen_by="selftest")
    again = FZ.payload_hash(key["bank_id"], key["subs"], key["policy"])
    assert again == key["sha256"], (again[:12], key["sha256"][:12])


@case("冻结：index.json 记录 current 与版本表")
def _(tmp):
    d = mkdraft(tmp)
    FZ.freeze(d, frozen_by="selftest")
    folder = os.path.dirname(d["_path"])
    idx = json.load(open(os.path.join(folder, "index.json"), encoding="utf-8"))
    assert idx["current"] == 1
    assert [v["version"] for v in idx["versions"]] == [1]
    assert idx["versions"][0]["points"] == 3


# ---------------------------------------------------------------- 规范化与硬门禁

SOL_ENUM = dict(SOL, tex_jiexi=(
    "\\begin{djyjiexi}\n\\begin{enumerate}\n"
    "\\item 对物体由牛顿第二定律有\n\\[F=ma \\tag*{\\circled{1}}\\]\n"
    "由匀变速运动规律有\n\\[v=at \\tag*{\\circled{2}}\\]\n"
    "\\item 对物体由动能定理有\n\\[W=\\frac{1}{2}mv^{2} \\tag*{\\circled{3}}\\]\n"
    "\\end{enumerate}\n\\end{djyjiexi}"))


@case("规范化：enumerate/\\item 拆成 2 小问且无文本环境残留")
def _(tmp):
    d = mkdraft(tmp, sol=SOL_ENUM)
    assert len(d["subs"]) == 2, [(s["sub"], len(s["lines"])) for s in d["subs"]]
    assert d["expected_subs"] == 2 and d["solution_subs"] == 2
    texts = [ln["text"] for s in d["subs"] for ln in s["lines"]]
    assert not any("\\begin{" in t or "\\end{" in t for t in texts), texts
    assert not any("\\item" in t for t in texts), texts
    assert sum(1 for s in d["subs"] for ln in s["lines"] if ln.get("is_point")) == 3


@case("规范化：幂等（二次规范化不变）")
def _(tmp):
    d = mkdraft(tmp, sol=SOL_ENUM)
    one, _ = SP.canonicalize_jiexi(SOL["tex_jiexi"].replace("\\begin{djyjiexi}", "").replace("\\end{djyjiexi}", ""), 2)
    two, info = SP.canonicalize_jiexi(one, 2)
    assert two == one and not info["changed"], (one[:60], two[:60])


@case("规范化：单问（无 enumerate）里的 enumerate 步骤不误切小问")
def _(tmp):
    sol = dict(SOL_ENUM, answer="$v=2\\,\\mathrm{m/s}$")
    d = mkdraft(tmp, sol=sol, qtex=QTEX_NOENUM, name="PHY-TEST-0004")
    assert d["expected_subs"] is None and len(d["subs"]) == 1, d["subs"]
    texts = [ln["text"] for s in d["subs"] for ln in s["lines"]]
    assert not any("\\begin{" in t or "\\end{" in t or "\\item" in t for t in texts), texts
    assert any("F=ma" in t for t in texts) and any("W=" in t for t in texts), texts


@case("规范化：嵌套列表只去标记不切小问")
def _(tmp):
    sol = dict(SOL_ENUM, tex_jiexi=(
        "\\begin{djyjiexi}\n\\begin{enumerate}\n"
        "\\item 第一问：\n\\begin{itemize}\n\\item 要点 A $a=1$\n\\item 要点 B $b=2$\n\\end{itemize}\n"
        "\\[F=ma \\tag*{\\circled{1}}\\]\n"
        "\\item 第二问：\n\\[W=mv \\tag*{\\circled{2}}\\]\n"
        "\\end{enumerate}\n\\end{djyjiexi}"))
    d = mkdraft(tmp, sol=sol)
    assert len(d["subs"]) == 2, [(s["sub"], len(s["lines"])) for s in d["subs"]]
    texts = [ln["text"] for s in d["subs"] for ln in s["lines"]]
    assert not any("\\begin{" in t or "\\end{" in t or "\\item" in t for t in texts), texts
    assert any("要点 A" in t for t in texts) and any("要点 B" in t for t in texts), texts


@case("规范化：两位数 \\circled 转 ⑩–⑳")
def _(tmp):
    sol = dict(SOL, tex_jiexi=(
        "\\begin{djyjiexi}\n（1）由\\circled{10}\\circled{20}式得\n\\[v=at \\tag*{\\circled{11}}\\]\n"
        "（2）得\n\\[W=mv \\tag*{\\circled{12}}\\]\n\\end{djyjiexi}"))
    d = mkdraft(tmp, sol=sol)
    texts = [ln["text"] for s in d["subs"] for ln in s["lines"]]
    assert any("⑩" in t and "⑳" in t for t in texts), texts
    assert not any("\\circled{" in t for t in texts), texts


@case("冻结：小问数不符时 force 也不可冻结")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"] = d["subs"][:1]
    key, errs = FZ.freeze(d, frozen_by="selftest", force=True)
    assert key is None and any("小问数不符" in e for e in errs), errs
    assert FZ.structural_errors(d)


@case("冻结：与已有求解小问数不符也不可强制冻结")
def _(tmp):
    d = mkdraft(tmp)
    d["expected_subs"] = None
    d["solution_subs"] = 2
    d["subs"] = d["subs"][:1]
    errs = FZ.structural_errors(d)
    assert any("已有求解" in e for e in errs), errs
    key, e2 = FZ.freeze(d, force=True)
    assert key is None and e2, e2


@case("冻结：数学段内 cases 放行；段外文本环境/\\item 被拦")
def _(tmp):
    d = mkdraft(tmp)
    ln = d["subs"][0]["lines"][1]
    ln["text"] = "由 $\\begin{cases}a=1\\\\b=2\\end{cases}$ 得 $x=1$"
    assert not [e for e in FZ.validate(d) if "环境" in e or "\\item" in e], FZ.validate(d)
    ln["text"] = "由 \\begin{enumerate} 得 $x=1$"
    assert any("LaTeX 环境" in e for e in FZ.validate(d)), FZ.validate(d)
    ln["text"] = "\\item 残留标记"
    assert any("\\item" in e for e in FZ.validate(d)), FZ.validate(d)


@case("冻结：\\item 行在强制冻结时被硬拦")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"][0]["lines"][1]["text"] = "\\item 遗留"
    key, errs = FZ.freeze(d, force=True)
    assert key is None and any("\\item" in e for e in errs), errs


# ---------------------------------------------------------------- 标注服务

def _serve(keys):
    KS.KEYS = Path(keys)
    srv = KS.ThreadingHTTPServer(("127.0.0.1", 0), KS.Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def _get(port, path):
    with urllib.request.urlopen("http://127.0.0.1:%d%s" % (port, path), timeout=5) as r:
        return r.status, r.read().decode("utf-8")


def _post(port, path, obj):
    req = urllib.request.Request(
        "http://127.0.0.1:%d%s" % (port, path),
        data=json.dumps(obj, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read().decode("utf-8"))


@case("标注服务：structural 错误时 force 冻结被拒")
def _(tmp):
    d = mkdraft(tmp)
    d["subs"] = d["subs"][:1]
    write(d["_path"], {k: v for k, v in d.items() if k != "_path"})
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        _, body = _get(port, "/api/item?bank=PHY-TEST-0001")
        assert json.loads(body)["_structural"], body[:200]
        code, r = _post(port, "/api/freeze", {"bank_id": "PHY-TEST-0001", "force": True})
        assert code == 200 and r["ok"] is False and r.get("structural") is True, r
        assert not os.path.exists(os.path.join(tmp, "keys", "PHY-TEST-0001", "answer_key.v1.json"))
    finally:
        srv.shutdown()


@case("标注服务：/api/save 未改内容不标 edited，真实修改才标")
def _(tmp):
    d = mkdraft(tmp)
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        _, body = _get(port, "/api/item?bank=PHY-TEST-0001")
        item = json.loads(body)
        cur = json.load(open(d["_path"], encoding="utf-8"))
        _post(port, "/api/save", {"bank_id": "PHY-TEST-0001", "draft": cur})
        saved = json.load(open(d["_path"], encoding="utf-8"))
        assert saved["state"]["edited"] is False, saved["state"]
        cur2 = json.loads(json.dumps(saved))
        cur2["subs"][0]["lines"][1]["text"] += "（人工改）"
        _post(port, "/api/save", {"bank_id": "PHY-TEST-0001", "draft": cur2})
        saved2 = json.load(open(d["_path"], encoding="utf-8"))
        assert saved2["state"]["edited"] is True, saved2["state"]
    finally:
        srv.shutdown()


@case("标注服务：/api/items 列出 draft 与冻结版本")
def _(tmp):
    d = mkdraft(tmp)
    FZ.freeze(d, frozen_by="selftest")
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        _, body = _get(port, "/api/items")
        items = json.loads(body)
        assert len(items) == 1, items
        it = items[0]
        assert it["bank_id"] == "PHY-TEST-0001"
        assert it["frozen_version"] == 1
        assert it["points"] == 3
        assert it["errors"] == []
    finally:
        srv.shutdown()


@case("标注服务：/api/item 返回 draft + 实时校验结果")
def _(tmp):
    d = mkdraft(tmp)
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        _, body = _get(port, "/api/item?bank=PHY-TEST-0001")
        obj = json.loads(body)
        assert obj["bank_id"] == "PHY-TEST-0001"
        assert len(obj["subs"]) == 2
        assert obj["_errors"] == []
        assert obj["_frozen_version"] == 0
    finally:
        srv.shutdown()


@case("标注服务：路径穿越与非法题号一律 404")
def _(tmp):
    mkdraft(tmp)
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        for bad in ("..%2F..%2Fetc", "../q.tex", "a/b", ""):
            try:
                code, _ = _get(port, "/api/item?bank=" + bad)
            except urllib.error.HTTPError as e:
                code = e.code
            assert code == 404, (bad, code)
    finally:
        srv.shutdown()


@case("标注服务：首页返回 HTML")
def _(tmp):
    mkdraft(tmp)
    srv, port = _serve(os.path.join(tmp, "keys"))
    try:
        _, body = _get(port, "/")
        assert "<title>答案标注台</title>" in body
        assert "api/freeze" in body
    finally:
        srv.shutdown()


# ---------------------------------------------------------------- runner

def main():
    passed = failed = 0
    bad = []
    for name, fn in CASES:
        tmp = mkwork()
        try:
            fn(tmp)
            passed += 1
            print("  ✓ %s" % name)
        except Exception as e:
            failed += 1
            bad.append((name, e))
            print("  ✗ %s\n      %s: %s" % (name, type(e).__name__, e))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d / %d" % (passed, passed + failed))
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
