#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gua-qbank-solve 自检：不需要模型、不需要联网、不动真实题库。

覆盖：
  1. 提示词模板：占位符替换干净（只查 {{大写标识符}}，不笼统查 {{ }}
  2. 提示词里的示例 JSON 合法且恰好 7 字段
  3. validate.py：合规样本通过；带围栏+单反斜杠的坏样本修复后无损
  4. 落点分流：计算题进 \\djyda，选择题改 \\djykh
  5. meta.yml 往返：YAML 能解回来且值一致（无 PyYAML 时跳过）

跑法：python3 selftest.py
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
# P2-09 修复：不再写死作者机器的绝对路径；优先读环境变量，缺省用脚本所在仓库的相对位置。
# 自检在无题库的机器上会跳过需要真题的用例，而不是崩在硬编码路径上。
_BANK_ROOT = os.environ.get("PHYSICS_BANK_ROOT") or str(SKILL.parent.parent.parent)
BANK = Path(_BANK_ROOT) / "bank"
Q_CALC = BANK / "PHY-2026-1788"      # 计算题，无图
Q_CHOICE = BANK / "PHY-2026-0003"    # 选择题，有图

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  ✓ " if cond else "  ✗ ") + name
          + (("  ← " + str(detail)) if detail and not cond else ""))


def run(script, *args, **kw):
    return subprocess.run([sys.executable, str(HERE / script)] + list(args),
                          capture_output=True, text=True, **kw)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="qbank_selftest_"))
    print("自检工作目录：%s\n" % tmp)

    # ---- 1. 提示词组装
    print("[1] 提示词组装")
    r = run("build_prompt.py", str(Q_CALC), "--json")
    check("build_prompt 退出码 0", r.returncode == 0, r.stderr.strip())
    payload = json.loads(r.stdout) if r.returncode == 0 else {}
    prompt = payload.get("user", "")
    check("id 已填入", "PHY-2026-1788" in prompt)
    check("type 已填入", "计算题" in prompt)
    check("题干已嵌入", "跳伞" in prompt)
    # 只查「形如 {{ID}} 的大写占位符」，不能笼统查 "{{"/"}}"
    # —— 合法 LaTeX 的嵌套花括号天然含 "}}"（如 T_{\text{月}}、\bm{F}}），
    # 笼统查会误报。
    left = re.findall(r"\{\{[A-Z][A-Z0-9_]*\}\}", prompt)
    check("无残留占位符", not left, left)
    check("题库系统注释已清掉", "physics-bank figs" not in prompt)
    qtex_raw = (Q_CALC / "q.tex").read_text(encoding="utf-8") if (Q_CALC / "q.tex").exists() else ""
    tpl_size = len(prompt) - len(qtex_raw)
    check("提示词模板 ≤ 2200 字（不含题干，省 token）", 0 < tpl_size <= 2200, tpl_size)
    print("    提示词 %d 字（模板 %d + 题干 %d）" % (len(prompt), tpl_size, len(qtex_raw)))

    # ---- 2. 提示词内置示例
    print("\n[2] 提示词内置示例")
    tpl = (SKILL / "prompts" / "solve.md").read_text(encoding="utf-8")
    ex = [ln for ln in tpl.splitlines() if ln.startswith('{"id":"PHY-0000"')]
    check("示例存在", len(ex) == 1, len(ex))
    if ex:
        try:
            o = json.loads(ex[0])
            check("示例 JSON 合法", True)
            check("示例恰好 7 字段", len(o) == 7, len(o))
            check("示例字段齐全",
                  set(o) == {"id", "type", "answer", "analysis",
                             "tex_answer", "tex_jiexi", "warn"}, list(o))
        except json.JSONDecodeError as e:
            check("示例 JSON 合法", False, e)

    # ---- 3. 校验与修复
    print("\n[3] 校验与修复")
    good = {"id": "PHY-2026-1788", "type": "计算题",
            "answer": "（1）$50\\,\\mathrm{m/s}$；（2）$13\\,\\mathrm{s}$",
            "analysis": "（1）由 $v_1^2=2gh_1$ 得 $v_1=50\\,\\mathrm{m/s}$。\n"
                        "（2）由 $h_2=\\dfrac{v_1+v}{2}t_2$ 得 $t_2=8\\,\\mathrm{s}$。",
            "tex_answer": "\\djyda{（1）$50\\,\\mathrm{m/s}$；（2）$13\\,\\mathrm{s}$}",
            "tex_jiexi": "\\begin{djyjiexi}\n由 $v_1=gt_1$ 得 $t_1=5\\,\\mathrm{s}$。\n"
                         "\\[h_2=\\dfrac{v_1+v}{2}t_2 \\tag*{\\circled{1}}\\]\n"
                         "\\end{djyjiexi}",
            "warn": ""}
    gp = tmp / "good.json"
    gp.write_text(json.dumps(good, ensure_ascii=False), encoding="utf-8")
    r = run("validate.py", str(gp))
    check("合规样本通过", r.returncode == 0, (r.stderr or r.stdout).strip()[:120])

    # 坏样本：markdown 围栏 + 反斜杠全单写
    bad_text = ("好的，结果如下：\n```json\n"
                + json.dumps(good, ensure_ascii=False).replace("\\\\", "\\")
                + "\n```\n希望有帮助！")
    bp = tmp / "bad.txt"
    bp.write_text(bad_text, encoding="utf-8")
    fixed = tmp / "fixed.json"
    r = run("validate.py", str(bp), "--fix", "-o", str(fixed))
    check("坏样本能修复并通过", r.returncode == 0, (r.stderr or r.stdout).strip()[:160])
    if fixed.exists():
        back = json.loads(fixed.read_text(encoding="utf-8"))
        diff = [k for k in good if good[k] != back.get(k)]
        check("修复后逐字段无损", not diff, diff)
        check("换行未被误伤", "\n" in back.get("analysis", ""),
              repr(back.get("analysis", "")[:40]))
        check("\\frac 类命令还原正确",
              "\\dfrac" in back.get("tex_jiexi", ""),
              repr(back.get("tex_jiexi", "")[:60]))

    # 选择题却给了 \djyda → 必须拦下
    wrong = dict(good, type="选择题", answer="AD")
    wp = tmp / "wrong.json"
    wp.write_text(json.dumps(wrong, ensure_ascii=False), encoding="utf-8")
    r = run("validate.py", str(wp))
    check("选择题带 tex_answer 被判不合格", r.returncode == 1,
          r.stdout.strip()[:100])

    # 数学模式里的裸中文：编译不报错，但渲染成空白
    cjk = dict(good, type="计算题",
               answer="$q_{内}=-q$",
               analysis="由 $q_{内}=-q$ 得结果。",
               tex_answer="\\djyda{$q_{内}=-q$}",
               tex_jiexi="\\begin{djyjiexi}\n由 \\[q_{外}=Q+q_{内}\\] 得\n\\end{djyjiexi}")
    cp = tmp / "cjk.json"
    cp.write_text(json.dumps(cjk, ensure_ascii=False), encoding="utf-8")
    cf = tmp / "cjk_fixed.json"
    r = run("validate.py", str(cp), "--fix", "-o", str(cf))
    check("中文下标被自动包 \\text{}", r.returncode == 0, r.stdout.strip()[:120])
    if cf.exists():
        back = json.loads(cf.read_text(encoding="utf-8"))
        check("中文下标修复到字段",
              "q_{\\text{内}}" in back.get("answer", "")
              and "q_{\\text{外}}" in back.get("tex_jiexi", ""),
              back.get("answer", ""))

    cjk2 = dict(good, analysis="由 $v=风$ 得结果。")
    c2 = tmp / "cjk2.json"
    c2.write_text(json.dumps(cjk2, ensure_ascii=False), encoding="utf-8")
    r = run("validate.py", str(c2))
    check("修不了的裸中文被拦下", r.returncode == 1, r.stdout.strip()[:120])

    # ---- 3.5 tex_jiexi 的 enumerate/\\item 双端规范化（与 split.py 同口径）----
    print("\n[3.5] tex_jiexi 规范化（enumerate -> （n）小问）")
    qtex2 = tmp / "q2.tex"
    qtex2.write_text("\\begin{djyproblem}\n题干\n\\begin{enumerate}\n\\item 问一\n\\item 问二\n\\end{enumerate}\n\\end{djyproblem}\n", encoding="utf-8")
    enum_sol = dict(good, tex_jiexi=(
        "\\begin{djyjiexi}\n\\begin{enumerate}\n"
        "\\item 对物体由牛顿第二定律有\n\\[F=ma \\tag*{\\circled{1}}\\]\n"
        "\\item 对物体由动能定理有\n\\[W=\\frac12 mv^2 \\tag*{\\circled{2}}\\]\n"
        "\\end{enumerate}\n\\end{djyjiexi}"))
    ep = tmp / "enum.json"
    ep.write_text(json.dumps(enum_sol, ensure_ascii=False), encoding="utf-8")
    ef = tmp / "enum_fixed.json"
    r = run("validate.py", str(ep), "--fix", "-o", str(ef), "--qtex", str(qtex2))
    check("含 enumerate 的求解能规范化通过", r.returncode == 0, (r.stdout + r.stderr).strip()[:160])
    if ef.exists():
        back_enum = json.loads(ef.read_text(encoding="utf-8"))
        tj = back_enum.get("tex_jiexi", "")
        check("enumerate/item 已转为（1）（2）", "（1）" in tj and "（2）" in tj
              and "\\begin{enumerate}" not in tj and "\\end{enumerate}" not in tj
              and "\\item" not in tj, tj[:120].replace("\n", " "))
        check("公式与编号内容保留", "F=ma" in tj and "W=\\frac12" in tj
              and "\\tag*{\\circled{1}}" in tj, tj[:160])
    # 无 qtex 时只清理包装，不硬切小问（不产生（n）标题）
    ep2 = tmp / "enum_noqtex.json"
    ep2.write_text(json.dumps(enum_sol, ensure_ascii=False), encoding="utf-8")
    ef2 = tmp / "enum_noqtex_fixed.json"
    r = run("validate.py", str(ep2), "--fix", "-o", str(ef2))
    check("无 qtex 时清理包装且不臆造小问标题", r.returncode == 0, (r.stdout + r.stderr).strip()[:160])
    if ef2.exists():
        tj2 = json.loads(ef2.read_text(encoding="utf-8")).get("tex_jiexi", "")
        check("无 qtex：无 enumerate/item 残留且无（1）标题",
              "\\begin{enumerate}" not in tj2 and "\\item" not in tj2 and "（1）" not in tj2,
              tj2[:120].replace("\n", " "))
    # 数学段内 cases 环境应放行；文本环境残留应判不合格
    cases = dict(good, tex_jiexi=(
        "\\begin{djyjiexi}\n由 $\\begin{cases}a=1\\\\b=2\\end{cases}$ 得 $x$。\n\\end{djyjiexi}"))
    cp2 = tmp / "cases.json"
    cp2.write_text(json.dumps(cases, ensure_ascii=False), encoding="utf-8")
    r = run("validate.py", str(cp2))
    check("数学段内 cases 环境放行", r.returncode == 0, (r.stdout + r.stderr).strip()[:140])

    # ---- 4. 写回落点（临时副本，不碰真实题库）
    print("\n[4] 写回落点")
    for src, expect, label in ((Q_CALC, "\\djyda{", "计算题"),
                               (Q_CHOICE, "\\djykh{AD}", "选择题")):
        if not src.is_dir():
            check("%s 样本存在" % label, False, str(src))
            continue
        dst = tmp / src.name
        shutil.copytree(src, dst)
        sample = dict(good)
        if label == "选择题":
            sample.update({"id": src.name, "type": "选择题",
                           "answer": "AD", "tex_answer": "",
                           "analysis": "A．……正确。B．……正确。C．……错误。D．……错误。故选AD。"})
        sp = tmp / ("%s.json" % src.name)
        sp.write_text(json.dumps(sample, ensure_ascii=False), encoding="utf-8")
        r = run("apply.py", str(dst), str(sp), "--no-backup")
        check("%s 写回成功" % label, r.returncode == 0, r.stderr.strip()[:120])
        qtex = (dst / "q.tex").read_text(encoding="utf-8")
        check("%s 答案落点正确（%s）" % (label, expect), expect in qtex,
              qtex[:80].replace("\n", " "))
        # djyjiexi 必须落在题块内部（\end{djyproblem} 之前），否则脱离
        # printanswer 开关的管理，变成题块外的裸环境。
        i_b = qtex.find("\\begin{djyjiexi}")
        i_e = qtex.find("\\end{djyjiexi}")
        i_end = qtex.find("\\end{djyproblem}")
        check("%s djyjiexi 在题块内" % label,
              -1 not in (i_b, i_e, i_end) and i_b < i_e < i_end,
              "begin@%d end@%d djyproblem@%d" % (i_b, i_e, i_end))
        old_q = (src / "q.tex").read_text(encoding="utf-8")
        marks = [i for i in (old_q.find("\\djyda"), old_q.find("\\begin{djyjiexi}")) if i >= 0]
        head = old_q[:min(marks)] if marks else old_q
        head = head.split("\\end{djyproblem}")[0]
        norm = lambda t: re.sub(r"\\djykh\{[^}]*\}", r"\\djykh{}", t)
        check("%s 题干主体未被改动" % label,
              bool(head.strip()) and norm(qtex).startswith(norm(head))
              and "\\end{djyproblem}" in qtex,
              "head=%d qtex=%d" % (len(head), len(qtex)))
        meta = (dst / "meta.yml").read_text(encoding="utf-8")
        check("%s meta.answer 已写入" % label,
              re.search(r"^answer:\s*\"", meta, re.M) is not None)

        if label == "计算题":
            # 幂等：同样的 JSON 再写一次，q.tex 必须字节不变
            q1 = qtex
            r = run("apply.py", str(dst), str(sp), "--no-backup")
            q2 = (dst / "q.tex").read_text(encoding="utf-8")
            check("计算题 重复写回幂等",
                  r.returncode == 0 and q1 == q2,
                  "首次 %d 字 / 再次 %d 字" % (len(q1), len(q2)))

            # 只给答案、不给解析：原有解析必须原样保留。
            # 曾经的 bug：`\\djyda\{.*?\}` 会停在 `\\end{djyjiexi}` 的 "}" 上，
            # 把整个解析块一起替换掉（静默删解析）。
            only = dict(sample, tex_jiexi="")
            op = tmp / "ansonly.json"
            op.write_text(json.dumps(only, ensure_ascii=False), encoding="utf-8")
            r = run("apply.py", str(dst), str(op), "--no-backup")
            q3 = (dst / "q.tex").read_text(encoding="utf-8")
            check("只给答案时原有解析不被删",
                  q3.count("\\begin{djyjiexi}") == 1
                  and q3.count("\\end{djyjiexi}") == 1
                  and q3.count("\\djyda{") == 1,
                  "begin=%d end=%d djyda=%d"
                  % (q3.count("\\begin{djyjiexi}"),
                     q3.count("\\end{djyjiexi}"),
                     q3.count("\\djyda{")))

        # ---- 5. meta.yml 往返（有 PyYAML 才验）
        try:
            import yaml
            m = yaml.safe_load(meta)
            check("%s meta.yml 可被 YAML 解析" % label, isinstance(m, dict))
            check("%s answer 往返保真" % label,
                  m.get("answer") == sample["answer"],
                  repr(m.get("answer"))[:60])
            check("%s 其余字段未受影响" % label,
                  m.get("id") == src.name and "review" in m)
        except ImportError:
            print("    （无 PyYAML，跳过 YAML 往返检查）")

    # ---- 汇总
    print("\n" + "=" * 54)
    print("通过 %d，失败 %d" % (len(PASS), len(FAIL)))
    if FAIL:
        for n in FAIL:
            print("  失败项：%s" % n)
        return 1
    print("全部通过。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
