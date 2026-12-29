#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""学案 / 试卷排版 skill 的最小回归单测：覆盖三个共享脚本的纯函数。

**本文件由两个 organizer 共用**（canonical 在 gua-learningplan-organizer，
由 gua-docx-pipeline/scripts/sync_vendor.py 机械同步到 gua-exam-organizer），
所以文案保持中性、不绑某个模板。
⚠️ 与 `gua-docx-pipeline/scripts/selftest.py` **同名但不同物** ——
那个测 pipeline 自己的打包/同步规则，别混用。

直接跑：python3 selftest.py   （退出码 0 = 全过，1 = 有失败）
仅用标准库，无第三方依赖。
"""
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import check_risky_glyphs as crg          # noqa: E402
import extract_pdf as ep                  # noqa: E402  （fitz 已改为懒加载，可安全导入）
import stylelint as sl                    # noqa: E402


def t(name, cond):
    print(("  [✓] " if cond else "  [X] ") + name)
    return bool(cond)


def _hits(text, rule=None, ctx=None):
    """跑 stylelint.lint_text，按需要筛某条规则的命中。"""
    got, _ = sl.lint_text(text, dict(ctx or {"tab_width": 4}))
    return [h for h in got if rule is None or h["rule"] == rule]


def _key(h):
    return (h["rule"], h["line"], h["before"], h["after"])


def main() -> int:
    ok = True

    # ---- check_risky_glyphs.which_range ----
    ok &= t("which_range 带圈数字 ① → 带圈字母数字",
            crg.which_range(ord("①"))[2] == "带圈字母数字")
    ok &= t("which_range 罗马数字 Ⅰ → 罗马数字",
            crg.which_range(ord("Ⅰ"))[2] == "罗马数字")
    ok &= t("which_range 下标 ₂ → 上标/下标",
            crg.which_range(ord("₂"))[2] == "上标/下标")
    ok &= t("which_range ×(U+00D7) → 乘号 ×",
            crg.which_range(0x00D7) == (0x00D7, 0x00D7, "乘号 ×"))
    ok &= t("which_range 普通字母 a → None",
            crg.which_range(ord("a")) is None)

    # ---- check_risky_glyphs.scan ----
    td = tempfile.mkdtemp()
    p = Path(td) / "x.tex"
    p.write_text("正常文本一行\n\\djyRoman{1} 与 ① 圈\n× 乘号在这里\n",
                 encoding="utf-8")
    hits = crg.scan(p)
    ok &= t("scan 命中 ① 与 × 共 2 处", len(hits) == 2)
    ok &= t("scan 不误伤正常 ASCII", all(ord(h[2]) > 0x7F for h in hits))

    # ---- extract_pdf.pt_to_cm ----
    ok &= t("pt_to_cm 72pt == 2.54cm", abs(ep.pt_to_cm(72) - 2.54) < 1e-9)
    ok &= t("pt_to_cm 0 == 0", ep.pt_to_cm(0) == 0.0)

    print("\n-- stylelint 规则表自洽 --")
    ok &= t("规则 id 无重复",
            len({r[0] for r in sl.RULES}) == len(sl.RULES))
    ok &= t("WARN 与 INFO 两桶不相交",
            not (set(sl.WARN_RULES) & set(sl.ADVISORY_RULES)))
    ok &= t("INFO 桶就是 F2/F3（语料实测与风格包相反的两条）",
            set(sl.ADVISORY_RULES) == {"F2", "F3"})

    print("\n-- stylelint F 档：改写与豁免 --")
    ok &= t("F1 普通 4 空格缩进 → 命中",
            bool(_hits("    \\item 甲\n", "F1")))
    ok &= t("F1 纯 Tab 缩进 → 不报",
            not _hits("\t\\item 甲\n", "F1"))
    ok &= t("F1 续行对齐（空格后紧跟 `{`）→ 豁免（实测语料 120 处）",
            not _hits("     {$\\dfrac{1}{2}$}\n", "F1"))
    ok &= t("F1 表格对齐（空格后紧跟 `&`）→ 豁免",
            not _hits("     & 甲\n", "F1"))
    ok &= t("F1 表格环境内的空格缩进 → 豁免",
            not _hits("\\begin{tabular}{@{}m{1.5cm}@{}}\n    \\hline\n"
                      "\\end{tabular}\n", "F1"))
    ok &= t("F5 中文里的半角句点 → 命中",
            bool(_hits("测出.多测几组\n", "F5")))
    ok &= t("F5 文件名里的点 → 不误伤（.docx / .png）",
            not _hits("见表甲.docx 与 乙.png\n", "F5"))
    ok &= t("F6 `\\vec{}`/`\\overrightarrow{}`/`\\boldsymbol{}` → 命中",
            bool(_hits("$\\vec{F}$\n", "F6")) and
            bool(_hits("$\\overrightarrow{AB}$\n", "F6")) and
            bool(_hits("$\\boldsymbol{a}$\n", "F6")))
    ok &= t("F7 历史残留 `\\djyxx[N]` → 命中",
            bool(_hits("\\djyxx[2]{a}{b}{c}{d}\n", "F7")))
    ok &= t("F7 注释里引用的 `\\par\\djykh` → 不改不报（注释保护）",
            not _hits("% 剥壳：去 \\par\\djykh 2 处\n", "F7"))
    ok &= t("F8 空心圈码 ① → 命中",
            bool(_hits("第 ① 步\n", "F8")))

    print("\n-- stylelint R 档：只报不改 --")
    ok &= t("R7 `\\djytk{真答案}` → 报泄题",
            bool(_hits("\\djytk{20m}\n", "R7")))
    ok &= t("R7 `\\djytk{答案}` 占位 → 不报",
            not _hits("\\djytk{答案}\n", "R7"))
    ok &= t("R5 题内 `enumerate[label=…]` → 报",
            bool(_hits("\\begin{djyproblem}\n"
                       "\\begin{enumerate}[label=(\\arabic*)]\n"
                       "\\item 甲\n\\end{enumerate}\n"
                       "\\end{djyproblem}\n", "R5")))
    ok &= t("R5 正文里的 `enumerate[label=…]` → 不报（实测 69 处属既有写法）",
            not _hits("误差分两类：\n"
                      "\\begin{enumerate}[label=(\\arabic*)]\n"
                      "\\item 甲\n\\end{enumerate}\n", "R5"))
    ok &= t("R15 同排两图超限 → 报",
            bool(_hits("\\begin{center}\n"
                       "\\includegraphics[width=8cm]{a}\\quad"
                       "\\includegraphics[width=8cm]{b}\n"
                       "\\end{center}\n", "R15")))
    ok &= t("R15 空行分隔的竖排堆叠 → 不报",
            not _hits("\\begin{center}\n"
                      "\\includegraphics[width=8cm]{a}\n\n"
                      "\\includegraphics[width=8cm]{b}\n"
                      "\\end{center}\n", "R15"))
    ok &= t("R15 `\\\\[6pt]` 换行分隔 → 不报",
            not _hits("\\begin{center}\n"
                      "\\includegraphics[width=8cm]{a}\\\\[6pt]\n"
                      "\\includegraphics[width=8cm]{b}\n"
                      "\\end{center}\n", "R15"))
    ok &= t("R18 LaTeX 长度参数不报（width=/p{}/\\newgeometry）",
            not _hits("\\includegraphics[width=1.5cm]{a}\n", "R18") and
            not _hits("\\begin{tabular}{@{}p{16mm}p{72mm}@{}}\n", "R18") and
            not _hits("\\newgeometry{left=2cm,right=2.5cm}\n", "R18"))
    ok &= t("R18 正文里的裸单位照报（在第 1 s 内 / 6 m）",
            bool(_hits("在第 1 s 内\n", "R18")) and
            bool(_hits("位移是 6 m\n", "R18")))
    ok &= t("R13 minipage 内的 width=\\linewidth → 不报（标准写法）",
            not _hits("\\begin{minipage}[c]{0.34\\linewidth}\n"
                      "\\includegraphics[width=\\linewidth]{a}\n"
                      "\\end{minipage}\n", "R13"))

    print("\n-- stylelint 不变式：报 == 改、幂等 --")
    dense = (
        "\\documentclass{guaLearningPlan}\n"
        "\\begin{document}\n"
        "\\begin{djyproblem}\n"
        "    {$\\dfrac{1}{2}gt_2^2$}\n"
        "    \\djykh{答案}\n"
        "    \\djyxx[2]{甲}{乙}{丙}{丁}\n"
        "    用 \\vec{F} 与 ① 与 $0\\mathrm{~m}$\n"
        "    测出.速度为 $10m/s$\n"
        "\\end{djyproblem}\n"
        "\\end{document}\n")
    reported = [h for h in _hits(dense)
                if sl.RULE_META.get(h["rule"], ("", "?"))[1] == "F"
                and h["rule"] not in sl.SPACING_RULES]
    fixed_txt, applied = sl.fix_text(dense, {"tab_width": 4})
    ok &= t("lint 报的非门控 F 档 == --fix 真改的",
            {_key(h) for h in reported} == {_key(h) for h in applied})
    ok &= t("门控项 F2/F3 仍被报出（只是不算可修）",
            bool([h for h in _hits(dense)
                  if h["rule"] in sl.SPACING_RULES]))
    again, hits2 = sl.fix_text(fixed_txt, {"tab_width": 4})
    ok &= t("幂等：--fix 后再 fix，文本不变且无命中",
            again == fixed_txt and not hits2)
    after = _hits(fixed_txt, "F1") + _hits(fixed_txt, "F5") + \
        _hits(fixed_txt, "F6") + _hits(fixed_txt, "F7") + _hits(fixed_txt, "F8")
    ok &= t("改后 F 档归零", not after)
    ok &= t("--fix 不动注释内容（注释里引用的反例不被改写）",
            "% 去 \\par\\djykh 2 处" in
            sl.fix_text("% 去 \\par\\djykh 2 处\n", {})[0])

    print()
    if ok:
        print("[✓] gua 排版 skill（学案 / 试卷共用）单测全过")
    else:
        print("[X] 有单测失败")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
