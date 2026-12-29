#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""gua TeX 风格合规检查（stylelint）—— 把 dongjy-tex 风格包压成**可执行判据**。

**为什么需要它**：风格包（`dongjy-tex-style/`）是描述性的规范文档，每个模型读完后
写出的检查代码都不一样，甚至干脆跳过。本脚本把其中**能机械判定**的部分固化成一条
命令，让「是否符合作者风格」变成可判、可进 CI、可 `--fix` 的东西。

来源与边界
----------
* 判据逐条取自风格包 `dongjy-tex-rules.json`（44 条）与 gua 系列 `references/` 的
  明文裁定；每条规则在下方 `RULES` 里注明 `id`，便于回溯。
* **只管能机械判定的**。以下**不判**（仍需 LLM / PDF 几何）：
  图位按题型、根号"罩谁"、撇号私有区 `U+F0A2`、图-题映射、A/B 档笔误、
  公式正确性、`\djyxx` 会不会把 C/D 粘连。这些各有专门脚本或规范条款。
  （`probe.py prime` / `probe.py figcheck` / `verify_diff.py` 覆盖其中一部分。）

三档处理
--------
  F  可自动修（`--fix`）—— 无语义风险，纯写法
  R  只报不改         —— 结构 / 物理含义 / 需要人判断
  INFO 只列不改       —— 语料实测与风格包相反，纯参考（见下 F2/F3）
  （第四档"交 LLM/PDF"不在此表，见上）

⚠️ **F2 / F3 默认只报不改，且降为 INFO 级**（`$ x $` 紧写、中文↔`$` 去空格）：
风格包 math-01/math-02 明写这两条，但**全量语料实测相反** ——

    2026 速通（书）    中文↔`$` 带空格 1557 : 紧写 25；`$ x $` 内侧带空格 711 处
    27 级竞赛作业      带空格 1063 : 紧写 12；`$ x $` 1719 处
    2025 速通          `$ x $` 内侧带空格 5231 处
    2026 整册 37 文件  命中 629 处 —— 若算 WARN，每次自检都刷 629 行，规则等于失效

一次 `--fix` 会把现行写法翻掉几千处。要按风格包改需显式加 `--fix-math-spacing`。
（风格包自己的 math-01 证据行把"中文↔`$`"与"`$` 内侧"两种现象算在了一起，故频次失真。）

「照风格包写」还是「照语料写」由作者裁决 —— 本脚本只如实报出冲突，不替作者选。

实测收敛记录（2026 速通整册 37 文件，越改越准）
-----------------------------------------------
首轮 332 处 → 定稿 **可修 0 / 失败 1 / 提醒 1 / 仅记录 629**，逐条复核均为真命中。
期间按语料实测**收窄**的判据（都是避免"规则字面正确但语料相反 → 纯误报"）：

* **F1 行首缩进**：语料 11 447 行 Tab vs 131 行空格 —— 规则成立；但那 131 行里
  **120 行是 `\\djyxx{}` 多行参数的「续行对齐」**（5 个空格对齐到首行 `{` 下方，
  作者手工排的）。故凡**行首空白后紧跟 `{`（或 `&`）一律豁免**，表格环境内也豁免。
* **R5 `enumerate` 可选参数**：structure-08 的措辞是「**题目内**一律裸用」。
  语料正文侧 69 处 `[label=(\\arabic*)]` 是既有写法（实验误差分类、实验步骤），
  **不算违规**；只在 `djyproblem` / `djyexample` / `djysikao` / `djyjiexi` 内才报。
* **R15 并排图总宽**：必须先把 `center` 体按**断行标志**切排 —— 空行、`\\\\`（含 `\\\\[6pt]`）、
  `\\par` / `\\newline` / `\\vspace` / `\\medskip` 等。否则 `01-附录B` 7 张**竖排**读数图
  被累加成 63.64cm、`02-7` 用 `\\\\[6pt]` 分两排的两张被累加成 16.62cm，全是误报。
* **R18 裸单位**：`width=2cm`、`p{16mm}`、`m{1.5cm}`、`\\newgeometry{left=2cm}`、
  表格前导里的 `cm/mm` 是**排版长度**不是物理量。语料侧 R18 命中 24 处**全部**属于此类，
  已整类屏蔽；屏蔽后剩余的（`在第 1 s 内`、`6 m`）经复核确为真命中。
* **R13 `width=\\linewidth`**：`minipage` 内是标准写法（图宽随分栏），不报。
* **R7 `\\djytk{}` 泄题**：`{答案}` 占位之外的非空内容一律报 —— 学生版会**直接露出答案**
  （`\\djytk` 只靠 `\\CJKunderline*[hidden=true]` 藏下划线，藏不住文字）。
  按 2026-10-08 裁决：实验/填空/解答题答案一律走 `\\djyda{}`。

与 `check_risky_glyphs.py` 的分工
---------------------------------
高危字符的**穷举扫描**（含西里尔同形字、上标下标区）仍归 `check_risky_glyphs.py`，
本脚本**复用**它的区段表（同目录 import；找不到时用内置镜像），只额外负责把
`①②③④` / `Ⅰ Ⅱ` 这两类**能安全自动改**的替换成 `\\circled{N}` / `\\djyRoman{n}`。
实心圈码 `❶❷`（U+2776–2793）**绝不自动改** —— 它在一份稿里可能是"一级标题"，
要 `\\djysubzsd{}`，是判断题（见风格包 glyph-04）。

用法
----
    # 只检查（默认；退出码非 0 = 有 FAIL）
    python3 stylelint.py "卷.tex"

    # 批量 / 整册（gua 书稿的 .tex 多在 ch/*/sec/ 下，整册自检要 -r）
    python3 stylelint.py --dir <工作区>
    python3 stylelint.py --dir <书稿根> -r

    # 自动修（改前存 <file>.bak，改后打印逐处 diff 摘要）
    python3 stylelint.py "卷.tex" --fix

    # 严格：WARN / INFO 也算失败；机器可读
    python3 stylelint.py "卷.tex" --strict --json

    # 关掉／只看某几条（id 见 --list）
    python3 stylelint.py "卷.tex" --skip R3 --only F5,F6
    python3 stylelint.py --list

退出码：0 = 干净（或仅 WARN/INFO）；1 = 有 FAIL，或 `--strict` 下含 WARN/INFO/尚可修的 F；
        2 = 用法 / 环境错误。

不变式（改动后务必自测）
------------------------
1. **报 == 改**：`lint_text` 报出的 F 档命中集合，必须等于 `fix_text` 实际改写集合
   （差异只允许是门控关闭的 F2/F3）。两者共用 `_apply_fixers`，故注释保护、F1 豁免
   在两边天然一致 —— 这也是"报告说能修但 `--fix` 不改"这类假阳性的根治办法。
2. **幂等**：`--fix` 后再 `--fix`，必须报「可修 0」且文件字节不变。
   计数一律基于**文件当前状态**，故 fix 模式下「可修」= 还没修掉的。
3. **静默失败自查**：报告命中数与实际不符时，先看是否是 F 档走了旁路
   （曾出现 `fix_indent` 同时挂在 `FIXERS` 与 `_apply_fixers` 里，导致计数翻倍）。

注：本脚本与 `probe.py` / `preflight.py` / `verify_diff.py` 同属「三个 skill 共用」的
   脚本族（`sync_vendor.py` 的 `SHARED_FILES`），canonical 在 `gua-docx-pipeline/scripts/`。
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil
import sys

__all__ = ["main", "lint_text", "fix_text", "RULES", "SUMMARY_PREFIX"]

SUMMARY_PREFIX = "# SUMMARY"

# 中日韩统一表意文字（含扩展 A / 兼容区）—— 用于"中文邻接"判据
CJK = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
CJK_CLS = f"[{CJK}]"
RE_CJK = re.compile(CJK_CLS)

# 逐字跳过改写的环境（内容不参与任何 fix）
VERBATIM_ENVS = ("verbatim", "verbatim*", "lstlisting", "minted", "comment")

# 题目环境：「题内 / 正文」判据靠它（R5 只在题内生效）
QUEUE_ENVS = ("djyproblem", "djyexample", "djyexercise", "djysikao", "djyjiexi")


# ==========================================================================
# 一、规则表（供 --list 与文档；实际判据见下方各 fixer / checker）
# ==========================================================================
# (id, tier, cat, rule, source)
RULES = [
    # ---- F 档：可自动修 ------------------------------------------------
    ("F1", "F", "code-style", "行首缩进一律硬 Tab（不用空格）", "code-style-01"),
    ("F2", "F", "math", "$…$ 内外不留空格（行内数学紧写）⚠️ 默认只报不改（语料相反）", "math-01"),
    ("F3", "F", "math", "中文与 $ 之间不留空格、不加 \\ ⚠️ 默认只报不改（语料相反）", "math-02"),
    ("F4", "F", "structure", "`\\quad`/`\\qquad` 后接汉字必须补 `{}`", "structure-10"),
    ("F5", "F", "punctuation", "中文里的半角 , . 归全角（小数点除外）", "punctuation-02"),
    ("F6", "F", "math", "向量一律 `\\bm{}`（`\\vec`/`\\overrightarrow`/`\\boldsymbol` → `\\bm`）",
     "math-04 / 2026-10-16 硬约束"),
    ("F7", "F", "structure", "已知历史残留：`\\par\\djykh`、`\\djyxx[N]`、`\\mathrm{~x}`",
     "structure-06 / 曾多次踩坑"),
    ("F8", "F", "glyph", "`①②③④`→`\\circled{N}`、`Ⅰ Ⅱ`→`\\djyRoman{n}`（复用高危字形区表）",
     "glyph-01 / glyph-02"),
    # ---- R 档：只报不改 -------------------------------------------------
    ("R1", "R", "math", "`$$…$$` 展示数学已废弃（用 `\\[ … \\]`）", "math-10"),
    ("R2", "R", "math", "`eqnarray`/`gather`/`multline` 不用（首选 `equation` / `aligned`）", "math-10"),
    ("R3", "R", "math", "向量仍有 `\\vec`/`\\overrightarrow`（`--fix` 未跑或 `F6` 被跳过）", "math-04"),
    ("R4", "R", "structure", "`djyproblem`/`djyexample` 的可选参数 `[ ]` 必须留空", "structure-04"),
    ("R5", "R", "structure", "题内 `enumerate` 不加任何可选参数", "structure-08"),
    ("R6", "R", "structure", "`\\djykh{…}` 与下一行的 `\\djyxx`/图/选项之间必须空一行", "structure-06"),
    ("R7", "R", "answers", "**泄题**：`\\djytk{}` 里写了真答案（应只留占位，答案走 `\\djyda`）",
     "answers-02 / 2026-10-08 裁决"),
    ("R8", "R", "answers", "`\\djyda{}` 落在 `\\end{djyproblem}` **之后**（应在题块内末尾）",
     "structure-11"),
    ("R9", "R", "structure", "手写空括号 `（　　）`/`(　　)` —— 选择题应用 `\\djykh{答案}`", "structure-06"),
    ("R10", "R", "structure", "`\\djyxx` 参数不是恰好 4 个（3/5 选项须手写布局）", "structure-05"),
    ("R11", "R", "math", "数学模式里的中文下标须用 `\\text{}`（如 `$T_{\\text{月}}$`）", "math-06"),
    ("R12", "R", "figure", "`\\includegraphics` 同时给 `width=` 与 `height=`/`scale=`",
     "figure-04"),
    ("R13", "R", "figure", "`\\includegraphics` 用 `width=\\linewidth`（该用 cm 实测值）", "figure-04"),
    ("R14", "R", "figure", "`\\includegraphics{带目录/路径}`（`\\graphicspath` 已含 fig/）", "figure-03"),
    ("R15", "R", "figure", "并排图总宽超过限额（顶层 15.4cm / 题内 14.3cm）", "figure-05"),
    ("R16", "R", "glyph", "缺字形高危字符（实心圈码 / 上标下标区 / 字母式符号 / 西里尔同形字）",
     "glyph-04 / glyph-06"),
    ("R17", "R", "math", "区间符写了裸 `~`（应 `$\\sim$`；裸 `~` 只作不换行空格）", "math-08"),
    ("R18", "R", "math", "数学模式外的裸单位（如 `10m/s2`、`1.5m`）", "math-05"),
    ("R19", "R", "punctuation", "英文直引号 `\"`（中文里应用全角弯引号 “ ”）", "punctuation-01"),
    ("R20", "R", "structure", "**跨类命令**：`guapaper` 里出现学案/试卷专有命令（`\\djykh` 等）",
     "风格包 §5.6 同名不同实现对照表"),
    ("R21", "R", "math", "数学模式外的裸字符符号（`°` `≥` `≤` `→` `²` `∶` `＝` …）",
     "glyph-05"),
]
RULE_META = {r[0]: r for r in RULES}

# 这些规则**只作提醒**（WARN）：命中不阻塞交付，`--strict` 才计入失败。
# 判据：可能是有意为之 / 有语境依赖，误报代价 > 漏报代价。
WARN_RULES = {
    "R12",   # width+height 同给：源文真拉伸过时是正确写法
    "R13",   # width=\linewidth：能跑，只是非现行习惯
    "R14",   # 带路径的图名：能跑，只是非现行习惯
    "R15",   # 并排总宽：cm 值推算，可能与实际留白不符
    "R18",   # 裸单位：数字+字母也可能是题号/代号
    "R19",   # 直引号：可能在英文语境内
    "R21",   # 裸符号：字体有字形、渲染正常，纯风格偏好（glyph-06 白名单）
}

# 「行内数学紧写 / 中文与 $ 之间不留空格」这两条：风格包 math-01/math-02 明写，但
# **全量语料实测相反**（2026 书 1 557 带空格 : 25 紧写；27 级竞赛作业 1 063 : 12；
# `$ x $` 内侧带空格 711/1719/5231 处；2026 整册 37 文件 629 处命中）。
# 故降为 **INFO**：逐行列出但不计入 fail/warn，`--strict` 才计入，默认也不改
# （要改需 `--fix-math-spacing`），避免一次 `--fix` 把几千处现行写法全部翻掉。
SPACING_RULES = ("F2", "F3")
ADVISORY_RULES = SPACING_RULES

# ==========================================================================
# 二、基础工具：数学区段切分（所有 fixer 的前提）
# ==========================================================================
def math_spans(line):
    """返回该行里数学区段的 (start, end, is_display) 列表；end 为开区间。

    转义 `\\$` 跳过；`$$` 视为一个 display 区段。未闭合的 `$` 记为延伸到行尾，
    由调用方决定是否放弃改写（半行数学里改标点会坏事）。
    """
    spans = []
    i, n = 0, len(line)
    while i < n:
        c = line[i]
        if c == "\\" and i + 1 < n:
            i += 2
            continue
        if c == "$":
            if i + 1 < n and line[i + 1] == "$":
                j = line.find("$$", i + 2)
                j = n if j < 0 else j + 2
                spans.append((i, j, True))
                i = j
                continue
            j = i + 1
            closed = False
            while j < n:
                if line[j] == "\\":
                    j += 2
                    continue
                if line[j] == "$":
                    closed = True
                    break
                j += 1
            end = j + 1 if closed else n
            spans.append((i, end, not closed))
            i = end
            continue
        i += 1
    return spans


def mask_math(line):
    """把数学区段内容替换成等长的 `M`，供"只看正文"的正则使用（偏移不变）。"""
    out = list(line)
    for s, e, _disp in math_spans(line):
        for k in range(s, e):
            out[k] = "M"
    return "".join(out)


def in_math(pos, spans):
    return any(s <= pos < e for s, e, _ in spans)


# ==========================================================================
# 三、F 档：fixer（输入一行 → 输出 (新行, 命中列表)）
# ==========================================================================
CIRCLED = {0x2460 + i: i + 1 for i in range(20)}        # ①…⑳
ROMAN_UP = {0x2160 + i: i + 1 for i in range(12)}       # Ⅰ…Ⅻ
ROMAN_LO = {0x2170 + i: i + 1 for i in range(12)}       # ⅰ…ⅻ
# 同形异码（一眼看不出，但检索/比对会失败）—— 证据见 check_risky_glyphs.py 文档
CYR_HOMOGLYPH = {"Р": "P", "О": "O", "А": "A", "В": "B",
                 "С": "C", "Е": "E", "М": "M", "Т": "T",
                 "Н": "H", "К": "K", "Х": "X"}


def _hit(rid, lineno, col, before, after, note=""):
    if rid in ADVISORY_RULES:
        sev = "INFO"
    elif rid in WARN_RULES:
        sev = "WARN"
    else:
        sev = "FAIL"
    return {"rule": rid, "line": lineno, "col": col,
            "before": before, "after": after, "note": note, "sev": sev}


def fix_glyphs(line, lineno, ctx):
    """F8：空心圈码 / 罗马数字 → 命令。实心圈码留给 R16（是判断题）。"""
    hits, out = [], []
    for col, ch in enumerate(line, 1):
        cp = ord(ch)
        if cp in CIRCLED:
            rep = "\\circled{%d}" % CIRCLED[cp]
        elif cp in ROMAN_UP:
            rep = "\\djyRoman{%d}" % ROMAN_UP[cp]
        elif cp in ROMAN_LO:
            rep = "\\djyroman{%d}" % ROMAN_LO[cp]
        elif ch in CYR_HOMOGLYPH:
            rep = CYR_HOMOGLYPH[ch]
        else:
            out.append(ch)
            continue
        hits.append(_hit("F8", lineno, col, ch, rep))
        out.append(rep)
    return "".join(out), hits


def fix_vec(line, lineno, ctx):
    """F6：向量写法统一 `\\bm{}`。"""
    hits = []
    s = line
    for pat, rep in (
        (r"\\overrightarrow\s*\{([^{}]*)\}", r"\\bm{\1}"),
        (r"\\vec\s*\{([^{}]*)\}", r"\\bm{\1}"),
        (r"\\boldsymbol\s*\{([^{}]*)\}", r"\\bm{\1}"),
        (r"\\overrightarrow\s+([A-Za-z])\b", r"\\bm \1"),
        (r"\\vec\s+([A-Za-z])\b", r"\\bm \1"),
    ):
        s, n = re.subn(pat, rep, s)
        if n:
            hits.append(_hit("F6", lineno, 1, pat.split("\\")[0] or "\\vec",
                             "→\\bm", f"{n} 处"))
    return s, hits


def fix_legacy(line, lineno, ctx):
    """F7：已知历史残留。"""
    hits = []
    s, n = re.subn(r"\\par\s*(?=\\djykh)", "", line)
    if n:
        hits.append(_hit("F7", lineno, 1, "\\par\\djykh", "\\djykh", f"{n} 处"))
    line = s
    if ctx.get("class") != "guabeamer":
        s, n = re.subn(r"(\\djyxx)\s*\[[0-9]+\]", r"\1", line)
        if n:
            hits.append(_hit("F7", lineno, 1, "\\djyxx[N]", "\\djyxx",
                             f"{n} 处（学案/试卷档方括号本就被忽略）"))
        line = s
    s, n = re.subn(r"\\mathrm\{\s*~\s*", r"\\,\\mathrm{", line)
    if n:
        hits.append(_hit("F7", lineno, 1, "\\mathrm{~x}", "\\,\\mathrm{x}", f"{n} 处"))
    return s, hits


def fix_quad_cjk(line, lineno, ctx):
    """F4：`\\quad`/`\\qquad` 后紧跟汉字 → 补 `{}`（否则整串被当控制词）。"""
    hits = []
    pat = re.compile(r"\\(qquad|quad)(?![{}])(?=" + CJK_CLS + r")")
    s, n = pat.subn(r"\\\1{}", line)
    if n:
        hits.append(_hit("F4", lineno, 1, "\\quad汉字", "\\quad{}汉字", f"{n} 处"))
    return s, hits


def fix_math_pad(line, lineno, ctx):
    """F2 + F3：行内数学紧写、中文与 `$` 之间不留空格。"""
    hits = []
    spans = math_spans(line)
    # 未闭合的 `$`（math_spans 第三位为 True）→ 放弃改写，避免把正文当数学
    if any(flag for _s, _e, flag in spans):
        return line, hits

    # ---- ① 数学区段内侧去空格 ----
    pieces, prev = [], 0
    for s, e, _flag in spans:
        pieces.append(line[prev:s])
        seg = line[s:e]
        if seg.startswith("$$") or len(seg) < 2:
            pieces.append(seg)
            prev = e
            continue
        inner = seg[1:-1]
        new_inner = inner.strip(" \t")
        if new_inner != inner:
            hits.append(_hit("F2", lineno, s + 1, "$" + inner[:12] + "…",
                             "$" + new_inner[:12] + "…", "数学区段内外侧空格"))
        pieces.append("$" + new_inner + "$")
        prev = e
    pieces.append(line[prev:])
    fixed = "".join(pieces)

    # ---- ② 中文 ↔ $ 之间的空格 ----
    fixed, n1 = re.subn(rf"({CJK_CLS})[ \t]+\$", r"\1$", fixed)
    fixed, n2 = re.subn(rf"\$[ \t]+({CJK_CLS})", r"$\1", fixed)
    if n1 + n2:
        hits.append(_hit("F3", lineno, 1, "中文 $…$ 中文", "中文$…$中文", f"{n1 + n2} 处"))
    return fixed, hits


def fix_punct(line, lineno, ctx):
    """F5：中文里的半角 `,` `.` → 全角（数学区段、小数点、**文件名**一律不动）。

    三道保险（都来自实测踩坑）：
    * 数学区段跳过（否则 `$x,y$` 里的逗号被改成全角）；
    * `.` 后面必须是**空白/行尾/汉字/中文标点** —— 否则 `讲义.docx`、`图.png`
      里的点会被改成 `。`（全量语料里有 238 处这种写法，会直接改坏图名）；
    * `\\includegraphics{…}` 的花括号内一律不动（图名里的 `.` `,`）。
    """
    spans = math_spans(line)
    if any(flag for _s, _e, flag in spans):
        return line, []
    masked = mask_math(line)
    # 图名区间：整段豁免
    exempt = [(m.start(1), m.end(1))
              for m in re.finditer(r"\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}",
                                   masked)]
    def _exempt(pos):
        return any(a <= pos < b for a, b in exempt)

    hits, out = [], list(line)
    # ① 半角逗号：紧跟汉字之后，且后面不是字母数字（排除 `,docx` 这类）
    for m in re.finditer(rf"({CJK_CLS}),(?![0-9A-Za-z])", masked):
        pos = m.start() + len(m.group(1))
        if not _exempt(pos):
            out[pos] = "，"
            hits.append(_hit("F5", lineno, pos + 1, ",", "，"))
    # ② 半角句点：紧跟汉字之后，且后面是空白/行尾/汉字/中文标点
    for m in re.finditer(rf"({CJK_CLS})\.(?=$|[\s]|{CJK_CLS}|[，。；：！？、）】」》”])",
                         masked):
        pos = m.start() + len(m.group(1))
        if not _exempt(pos):
            out[pos] = "。"
            hits.append(_hit("F5", lineno, pos + 1, ".", "。"))
    # ③ 半角逗号：后面紧跟汉字（如 `$5m$,温度` 这种数学后面的逗号）
    for m in re.finditer(rf",(?={CJK_CLS})", masked):
        if out[m.start()] == "," and not _exempt(m.start()):
            out[m.start()] = "，"
            hits.append(_hit("F5", lineno, m.start() + 1, ",", "，"))
    return "".join(out), hits


def split_comment(line):
    """把一行切成 (代码, 注释)。`\\%` 不算注释起点。注释保留（含 `%` 本身）。"""
    i, n = 0, len(line)
    while i < n:
        if line[i] == "\\":
            i += 2
            continue
        if line[i] == "%":
            return line[:i], line[i:]
        i += 1
    return line, ""


def _spacing_off(rids, ctx):
    return (ctx.get("_applying") and not ctx.get("fix_spacing")
            and any(r in SPACING_RULES for r in rids))


# 表格环境：其中的行首空白是**对齐**（`&` 前的空格），不是缩进，F1 不动
TABLE_ENVS = ("tabular", "tabular*", "tabularx", "array", "longtable", "matrix")


def fix_indent(line, lineno, ctx):
    """F1：行首空格缩进 → 硬 Tab。

    三条豁免（全部来自 114 份真实语料实测，见模块 docstring 计数）：
    * 行首空白后紧跟 `&`（表格对齐）→ 不动；
    * 行首空白后紧跟 `{`（多行参数的**续行对齐**）→ 不动；
    * 处在 `tabular` / `array` 等表格环境内 → 不动。

    `{` 那条是关键：真实语料 131 处行首空格里 120 处都是这种写法 ——
    `\\djyxx{}` 的四行参数由作者手工用 5 个空格对齐到首行 `{` 下方，
    改成 `\\t\\t` 会破坏对齐（且 Tab 宽度随编辑器变化，对齐必然失效）。
    """
    if ctx.get("_in_table"):
        return line, []
    m = re.match(r"^([ \t]+)", line)
    if not m:
        return line, []
    lead = m.group(1)
    if " " not in lead:
        return line, []                       # 已经是纯 Tab
    rest = line[len(lead):]
    if rest.startswith("&"):
        return line, []                       # 表格行对齐，非缩进
    if rest.startswith("{"):
        return line, []                       # 多行参数的续行对齐，非缩进
    tw = max(1, ctx.get("tab_width", 4))
    width = sum(tw if ch == "\t" else 1 for ch in lead)
    tabs = max(1, -(-width // tw))            # 向上取整
    return "\t" * tabs + rest, [_hit("F1", lineno, 1, repr(lead), repr("\t" * tabs))]


# [(规则 id 元组, 处理函数)] —— id 仅用于文档/门控，改写顺序即此列表顺序
FIXERS = [
    (("F8",), fix_glyphs),
    (("F6",), fix_vec),
    (("F7",), fix_legacy),
    (("F4",), fix_quad_cjk),
    (("F2", "F3"), fix_math_pad),
    (("F5",), fix_punct),
    (("F1",), fix_indent),
]


# 注释里会**引用**这些命令当反例（如「题 3 源文 \par\djykh 的 \par 已删」），
# 一律不改注释；缩进 F1 例外（注释行同样该用 Tab 缩进）。
def _apply_fixers(body, lineno, ctx):
    """按固定顺序跑 F 档，返回 (新行, 命中)。注释段只吃 F1。"""
    hits = []
    code, comment = split_comment(body)
    if not code.strip() and comment:
        new, h = fix_indent(body, lineno, ctx)
        return new, h
    cur = code
    for rids, fx in FIXERS:
        if rids == ("F1",) or _spacing_off(rids, ctx):
            continue
        cur, h = fx(cur, lineno, ctx)
        hits += h
    cur = cur + comment
    cur, h = fix_indent(cur, lineno, ctx)
    hits += h
    return cur, hits


# ==========================================================================
# 四、R 档：checker（文档级）
# ==========================================================================
def _iter_lines(text):
    for i, ln in enumerate(text.splitlines(), 1):
        yield i, ln


def check_display_dollars(text, ctx):
    """R1：`$$…$$` 展示数学。`math_spans` 把 `$$` 认成数学区段，故这里直接看
    数学区段本身是不是以 `$$` 开头的 display 段。"""
    for i, ln in _iter_lines(text):
        for s, e, _flag in math_spans(ln):
            if ln[s:s + 2] == "$$":
                yield _hit("R1", i, s + 1, "$$", "\\[ \\]（展示数学已废弃）")
                break


def check_forbidden_envs(lines, ctx):
    bad = ("eqnarray", "gather", "multline")
    for i, ln in lines:
        for b in bad:
            if re.search(r"\\begin\{" + b + r"\*?\}", ln):
                yield _hit("R2", i, 1, "\\begin{%s}" % b, "equation / aligned")


def check_vec_remains(lines, ctx):
    """R3：只在 `--fix` 之后复查 —— `--fix` 前该由 F6 报告（避免同一条报两遍）。"""
    if not ctx.get("post_fix"):
        return
    for i, ln in lines:
        if re.search(r"\\vec\b|\\overrightarrow\b", ln):
            yield _hit("R3", i, 1, "\\vec / \\overrightarrow",
                       "`--fix` 未能改写（行内数学未闭合？）")


def check_env_optargs(lines, ctx):
    """R4：`djyproblem` 等环境可选参数必须留空。
    R5：**题目内**的 `enumerate` 一律裸用（不加 `[label=]`/`[start=]`/`[resume]`）。

    R5 限定在题目环境内，与 structure-08 的措辞（「题目内」）一致 ——
    正文 / 知识点里的编号列表用 `[label=(\\arabic*)]` 是作者既有写法，
    全量语料正文侧 69 处，不算违规；题内才是真违规。
    """
    q_envs = "|".join(QUEUE_ENVS)
    depth = 0
    for i, ln in lines:
        m = re.search(r"\\begin\{(djyproblem|djyexample|djyexercise|djysikao)\}"
                      r"\s*\[([^\]]*)\]", ln)
        if m and m.group(2).strip():
            yield _hit("R4", i, m.start() + 1, m.group(0),
                       "\\begin{%s}（题干写环境首行）" % m.group(1))
        if depth > 0 and re.search(r"\\begin\{enumerate\}\s*\[", ln):
            yield _hit("R5", i, 1, "\\begin{enumerate}[…]", "\\begin{enumerate}")
        for mm in re.finditer(r"\\(begin|end)\{(%s)\}" % q_envs, ln):
            depth = max(0, depth + (1 if mm.group(1) == "begin" else -1))


def check_djykh_blankline(lines, ctx):
    for idx, (i, ln) in enumerate(lines):
        if "\\djykh{" not in ln:
            continue
        if idx + 1 >= len(lines):
            continue
        j, nxt = lines[idx + 1]
        if not nxt.strip():
            continue
        if re.search(r"\\djyxx|\\includegraphics|\\textbf\{[A-E]", nxt):
            yield _hit("R6", i, ln.find("\\djykh{") + 1,
                       "\\djykh{…} 紧接下一行", "中间补一个空行")


def check_djytk_leak(lines, ctx):
    """R7：`\\djytk{真答案}` —— 学生版会直接露答案（泄题级）。"""
    for i, ln in lines:
        for m in re.finditer(r"\\djytk\{([^{}]*)\}", ln):
            body = m.group(1).strip()
            if body and "答案" not in body and body not in ("~", "*"):
                yield _hit("R7", i, m.start() + 1, m.group(0),
                           "\\djytk{} 只留占位；答案写 \\djyda{}", "泄题")


def check_djyda_after_end(lines, ctx):
    for idx, (i, ln) in enumerate(lines):
        if "\\end{djyproblem}" not in ln:
            continue
        for j, nxt in lines[idx + 1:idx + 3]:
            if not nxt.strip():
                continue
            if "\\djyda{" in nxt:
                yield _hit("R8", j, nxt.find("\\djyda{") + 1,
                           "\\end{djyproblem} 之后的 \\djyda", "移到题块内末尾")
            break


def check_manual_paren(lines, ctx):
    for i, ln in lines:
        for m in re.finditer(r"[（(]\s*[　\s]{1,}\s*[）)]", ln):
            yield _hit("R9", i, m.start() + 1, m.group(0), "\\djykh{答案}")


def count_braced_args(text, start):
    """从 `start` 起连续取 `{...}` 组（跳过空白与 `[...]`），返回个数。"""
    i, n, cnt = start, len(text), 0
    while i < n:
        while i < n and text[i] in " \t\r\n":
            i += 1
        if i < n and text[i] == "[":
            j = text.find("]", i)
            i = n if j < 0 else j + 1
            continue
        if i < n and text[i] == "{":
            depth, j = 1, i + 1
            while j < n and depth:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            cnt += 1
            i = j
            continue
        break
    return cnt


def check_djyxx_args(text, ctx):
    for m in re.finditer(r"\\djyxx\b", text):
        if m.start() and text[m.start() - 1] == "\\":
            continue
        n = count_braced_args(text, m.end())
        if n != 4:
            line = text.count("\n", 0, m.start()) + 1
            yield _hit("R10", line, 1, "\\djyxx 参数 %d 个" % n,
                       "恰好 4 个，3/5 选项改手写布局")


def check_cjk_subscript(lines, ctx):
    for i, ln in lines:
        for s, e, _f in math_spans(ln):
            seg = ln[s:e]
            for m in re.finditer(r"[_^]\s*" + CJK_CLS, seg):
                yield _hit("R11", i, s + m.start() + 1, m.group(0).strip(),
                           "\\text{…}（如 $T_{\\text{月}}$）")


def check_graphics(lines, ctx):
    mini = 0          # `minipage` 深度：其内 `width=\linewidth` 是标准写法，不报 R13
    for i, ln in lines:
        in_mini = mini > 0 or "\\begin{minipage}" in ln or "\\parbox" in ln
        for m in re.finditer(r"\\includegraphics\s*(\[[^\]]*\])?\s*\{([^}]*)\}", ln):
            opts = m.group(1) or ""
            has_w = re.search(r"width\s*=", opts)
            has_h = re.search(r"height\s*=", opts)
            has_s = re.search(r"scale\s*=", opts)
            if has_w and (has_h or has_s):
                yield _hit("R12", i, m.start() + 1, opts.strip(),
                           "仅当源文拉伸过才 width+height；否则只给 width")
            if re.search(r"width\s*=\s*\\linewidth", opts) and not in_mini:
                yield _hit("R13", i, m.start() + 1, "width=\\linewidth", "cm 实测值")
            name = m.group(2)
            if "/" in name:
                yield _hit("R14", i, m.start() + 1, "{%s}" % name,
                           "只写文件名（\\graphicspath 已含 fig/）")
        mini += len(re.findall(r"\\begin\{minipage\}", ln))
        mini -= len(re.findall(r"\\end\{minipage\}", ln))
        mini = max(0, mini)


def check_parallel_width(text, ctx):
    """R15：`center` 环境里**同一行排开**的图总宽（含 `\\quad` 的间隔）。

    「同一行」= 相邻 `\\includegraphics` 之间只有空白 / `\\quad` / `\\qquad` / `~`。
    断行标志（以下任一都另起一排）：空行、`\\\\`（含 `\\\\[6pt]`）、`\\par`、`\\newline`、
    `\\vspace` / `\\medskip` / `\\smallskip` / `\\bigskip`。

    实测教训：`01-附录B` 把 7 张读数图**竖排**堆叠（旧算法跨空行累加得 63.64cm），
    `02-7` 用 `\\\\[6pt]` 把两张图分两排（旧算法累加得 16.62cm）—— 都是纯误报。
    """
    for m in re.finditer(r"\\begin\{center\}(.*?)\\end\{center\}", text, re.S):
        depth = text.count("\\begin{enumerate}", 0, m.start()) - \
            text.count("\\end{enumerate}", 0, m.start())
        limit = 14.3 if depth > 0 else 15.4
        for row, seg in _split_rows(m.group(1)):
            widths = [float(x) for x in re.findall(r"width\s*=\s*([\d.]+)\s*cm", row)]
            if len(widths) < 2:
                continue
            quads = (len(re.findall(r"\\quad\b", row))
                     + 2 * len(re.findall(r"\\qquad\b", row)))
            total = sum(widths) + 0.37 * quads
            if total > limit:
                line = text.count("\n", 0, m.start(1) + seg) + 1
                yield _hit("R15", line, 1,
                           "同排 %d 图 = %.2fcm + %d×\\quad = %.2fcm"
                           % (len(widths), sum(widths), quads, total),
                           "限额 %.1fcm（%s）→ 显式叠两行" %
                           (limit, "题内 enumerate" if depth > 0 else "顶层"))


# 断行标志：命中即另起一排（不是并排）
ROW_BREAK = re.compile(
    r"(?:\n[ \t]*\n)"                                  # 空行
    r"|\\\\\s*(?:\[[^\]]*\])?"                         # \\ 或 \\[6pt]
    r"|\\(?:par|newline|linebreak|vspace\*?|smallskip|medskip|bigskip|"
    r"vfill|clearpage|newpage)\b")                     # 其它换行/竖向留白


def _split_rows(body):
    """按「断行标志」切段，返回 `[(段文本, 段起始偏移)]`（偏移相对 body）。"""
    out, start = [], 0
    for m in ROW_BREAK.finditer(body):
        out.append((body[start:m.start()], start))
        start = m.end()
    out.append((body[start:], start))
    return out


# 内置镜像（仅当同目录找不到 check_risky_glyphs.py 时启用）
_MIRROR_RANGES = [
    (0x2460, 0x24FF, "带圈字母数字"),
    (0x2776, 0x2793, "负圈码（Dingbat 黑底圈码）"),
    (0x2160, 0x217F, "罗马数字"),
    (0x2070, 0x209F, "上标/下标"),
    (0x2100, 0x214F, "字母式符号"),
    (0x0400, 0x04FF, "西里尔字母（同形异码）"),
]
_MIRROR_EXACT = {0x00D7: "乘号 ×", 0x00F7: "除号 ÷"}


def _load_risky():
    """复用 check_risky_glyphs.py 的区段表（同目录 → 找不到用内置镜像）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        sys.path.insert(0, here)
        import check_risky_glyphs as crg           # type: ignore
        return list(crg.RANGES), dict(crg.EXACT), "check_risky_glyphs.py"
    except Exception:                              # noqa: BLE001
        return list(_MIRROR_RANGES), dict(_MIRROR_EXACT), "内置镜像"


def check_risky_rest(lines, ctx):
    """R16：`check_risky_glyphs.py` 覆盖、但**不能安全自动改**的那部分。"""
    ranges, exact, src = _load_risky()
    handled = set(CIRCLED) | set(ROMAN_UP) | set(ROMAN_LO) | set(map(ord, CYR_HOMOGLYPH))
    for i, ln in lines:
        for col, ch in enumerate(ln, 1):
            cp = ord(ch)
            if cp in handled:
                continue
            name = exact.get(cp)
            if name is None:
                for lo, hi, nm in ranges:
                    if lo <= cp <= hi:
                        name = nm
                        break
            if name:
                yield _hit("R16", i, col, ch, "见 check_risky_glyphs.py 的改法（区段表来源：%s）"
                           % src, "U+%04X %s" % (cp, name))


def check_tilde_range(lines, ctx):
    for i, ln in lines:
        if re.search(r"[0-9]\s*~\s*[0-9]", ln):
            yield _hit("R17", i, 1, "数字~数字", "$\\sim$（裸 ~ 只作不换行空格）")


BARE_UNIT = re.compile(
    r"(?<![\w$.])[0-9]+(?:\.[0-9]+)?\s*(?:m/s2|m/s\^2|m/s|km/h|kg/m3|"
    r"kg|g|mg|cm|mm|km|dm|Hz|kHz|MHz|Pa|kPa|MPa|mN|kN|N|mV|kV|μV|V|"
    r"mA|μA|A|mΩ|kΩ|Ω|kW|MW|W|kJ|J|mol|mL|L|min|ms|μs|ns|h|m|s)\b(?![\w])")

# 数学模式外该归数学的裸字符符号（风格偏好；`·` 在中文人名里是合法的间隔号，故排除）
SYMBOL_CHARS = "°≥≤≠≈→⇒⇔∶＝²³∝∠⊥±∓∞△√∑∫"
CMD_OPTARG = re.compile(r"(\\[a-zA-Z]+\*?|\\begin\{[^}]*\})\s*\[([^\]]*)\]")


def _mask_optargs(masked):
    """把 `\\cmd[...]` / `\\begin{...}[...]` 的方括号内容抹成 `M`。

    否则 `\\includegraphics[width=8cm]` 里的 `8cm` 会被"裸单位"误报。
    """
    out = list(masked)
    for m in CMD_OPTARG.finditer(masked):
        for k in range(m.start(2), m.end(2)):
            out[k] = "M"
    return "".join(out)


# LaTeX **长度参数**（排版量，不是物理量）：`width=2cm`、`p{16mm}`、`\newgeometry{left=2cm}`、
# 表格前导。实测 2026 整册 R18 命中 24 处**全部**属于这一类 —— 不屏蔽就是纯误报。
LEN_VAL = r"-?[0-9.]+\s*(?:cm|mm|pt|bp|pc|in|ex|em|sp|dd|cc|fil|fill)"
RE_LEN_CTX = (
    # key=长度：width= / height= / left= / right= / top= / bottom= / marginparwidth= …
    re.compile(r"[a-zA-Z@]+\s*=\s*" + LEN_VAL),
    # 表格列宽：p{16mm} m{1.5cm} b{2cm}
    re.compile(r"\b[pmb]\s*\{[^{}]*\}"),
    # 版面/长度设置命令的参数
    re.compile(r"\\(?:newgeometry|geometry|setlength|addtolength|settowidth|"
               r"settoheight|hspace\*?|vspace\*?|rule|parbox|makebox|framebox|"
               r"raisebox)\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}"),
    # 表格环境前导 `\begin{tabular}{@{}p{16mm}…}`
    re.compile(r"\\begin\{(?:tabular\*?|tabularx|array|longtable)\}\s*"
               r"\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}"),
)


def _mask_lengths(masked):
    """把 LaTeX 长度参数的字符全抹成 `M`（长度不变，偏移不变）。"""
    out = list(masked)
    for rx in RE_LEN_CTX:
        for m in rx.finditer(masked):
            for k in range(m.start(), m.end()):
                out[k] = "M"
    return "".join(out)


def check_bare_units(lines, ctx):
    for i, ln in lines:
        spans = math_spans(ln)
        masked = _mask_lengths(_mask_optargs(mask_math(ln)))
        for m in BARE_UNIT.finditer(masked):
            if in_math(m.start(), spans):
                continue
            yield _hit("R18", i, m.start() + 1, m.group(0),
                       "进数学模式：$10\\,\\mathrm{m/s^2}$")


def check_bare_symbols(lines, ctx):
    for i, ln in lines:
        spans = math_spans(ln)
        masked = _mask_optargs(mask_math(ln))
        for col, ch in enumerate(masked, 1):
            if ch in SYMBOL_CHARS and not in_math(col - 1, spans):
                yield _hit("R21", i, col, ch, "归数学模式（如 $37^\\circ$、$a\\ge b$）")


def check_straight_quotes(lines, ctx):
    for i, ln in lines:
        if '"' in ln and RE_CJK.search(ln):
            yield _hit("R19", i, ln.find('"') + 1, '"', "全角弯引号 “ ”")


FORBIDDEN_IN_PAPER = ("\\djykh", "\\djytk", "\\djyda", "\\djyzsd", "\\djysubzsd",
                      "\\djyxx", "\\djylanmu", "\\printallanswers", "djyproblem")
FORBIDDEN_IN_BEAMER = ()


def check_cross_class(text, ctx):
    cls = ctx.get("class") or ""
    if cls == "guapaper":
        for cmd in FORBIDDEN_IN_PAPER:
            n = text.count(cmd)
            if n:
                line = text.count("\n", 0, text.find(cmd)) + 1
                yield _hit("R20", line, 1, "%s ×%d" % (cmd, n),
                           "guapaper 无该命令（见风格包 §5.6 对照表）")


CHECKERS = [check_forbidden_envs, check_vec_remains, check_env_optargs,
            check_djykh_blankline, check_djytk_leak, check_djyda_after_end,
            check_manual_paren, check_cjk_subscript, check_graphics,
            check_risky_rest, check_tilde_range,
            check_bare_units, check_bare_symbols, check_straight_quotes]
DOC_CHECKERS = [check_display_dollars, check_djyxx_args, check_cross_class,
                check_parallel_width]


# ==========================================================================
# 五、驱动
# ==========================================================================
def _detect_class(text):
    m = re.search(r"\\documentclass(?:\[[^\]]*\])?\{([^}]*)\}", text)
    return m.group(1).strip() if m else None


def _strip_comments(text):
    """去掉 `%` 注释（保留 `\\%`）—— R 档检查不看注释，避免注释里举反例被误报。

    F 档（--fix）**不**用这个 —— 缩进/标点在注释里也该修，且改注释无编译风险。
    """
    out = []
    for ln in text.splitlines(True):
        i, n = 0, len(ln)
        cut = None
        while i < n:
            if ln[i] == "\\":
                i += 2
                continue
            if ln[i] == "%":
                cut = i
                break
            i += 1
        out.append(ln if cut is None else ln[:cut] + "\n")
    return "".join(out)


def lint_text(text, ctx=None, only=None, skip=None):
    """返回 (hits, meta)。hits 已按 (line, rule) 排序并去重。"""
    ctx = dict(ctx or {})
    ctx.setdefault("tab_width", 4)
    ctx.setdefault("class", _detect_class(text))
    raw = text.splitlines()

    hits = []
    # --- R 档（逐行，行号与原文对齐）---
    lines = list(_iter_lines(_strip_comments(text)))
    for chk in CHECKERS:
        hits += list(chk(lines, ctx))
    for chk in DOC_CHECKERS:
        hits += list(chk(_strip_comments(text), ctx))

    # --- F 档：模拟修一遍，报告"还能修什么" ---
    spans = _env_spans(text)
    for i, ln in enumerate(raw, 1):
        in_verb, in_tbl = spans[i - 1]
        if in_verb:
            continue
        # 走与 --fix 完全相同的通道（含注释保护、F1 豁免），
        # 保证「报告说能修」==「--fix 真会改」，不留两边不一致的假阳性。
        ctx["_in_table"] = in_tbl
        _cur, h = _apply_fixers(ln, i, ctx)
        hits += h
    ctx.pop("_in_table", None)
    # 行级 F 命中的"before/after"用于展示；注意 ctx 里 class 影响 F7

    if only:
        keep = {x.strip().upper() for x in only}
        hits = [h for h in hits if h["rule"].upper() in keep]
    if skip:
        drop = {x.strip().upper() for x in skip}
        hits = [h for h in hits if h["rule"].upper() not in drop]

    seen, uniq = set(), []
    for h in sorted(hits, key=lambda x: (x["line"], x["rule"])):
        key = (h["rule"], h["line"], h["col"], h["before"], h["after"])
        if key in seen:
            continue
        seen.add(key)
        uniq.append(h)
    return uniq, ctx


def _env_spans(text):
    """逐行返回 `(in_verbatim, in_table)`，行号与 `text.splitlines()` 对齐。

    只跟**一层**环境 —— 与 gua 模板的实际写法一致（verbatim / tabular 不嵌套）。
    `\\begin`/`\\end` 自身所在行也标注为「在内」，避免误改 `\\end{verbatim}`。
    """
    tracked = VERBATIM_ENVS + TABLE_ENVS
    out, env = [], None
    for ln in text.splitlines():
        s = ln.strip()
        opened = re.match(r"\\begin\{([^}]*)\}", s)
        closed = re.match(r"\\end\{([^}]*)\}", s)
        if env is None:
            out.append((False, False))
            if opened is not None and opened.group(1) in tracked:
                env = opened.group(1)
            continue
        out.append((env in VERBATIM_ENVS, env in TABLE_ENVS))
        if closed is not None and closed.group(1) == env:
            env = None
    return out


def fix_text(text, ctx=None, only=None, skip=None):
    """对全文跑 F 档，返回 (新文本, 命中列表)。R 档不参与改写。"""
    ctx = dict(ctx or {})
    ctx.setdefault("tab_width", 4)
    ctx.setdefault("class", _detect_class(text))
    spans = _env_spans(text)
    out, hits = [], []
    for i, ln in enumerate(text.splitlines(True), 1):
        in_verb, in_tbl = spans[i - 1]
        if in_verb:
            out.append(ln)
            continue
        body = ln[:-1] if ln.endswith("\n") else ln
        ctx["_in_table"] = in_tbl
        ctx["_applying"] = True
        cur, h = _apply_fixers(body, i, ctx)
        hits += h
        out.append(cur + ("\n" if ln.endswith("\n") else ""))
    ctx.pop("_applying", None)
    if only:
        keep = {x.strip().upper() for x in only}
        hits = [h for h in hits if h["rule"].upper() in keep]
    if skip:
        drop = {x.strip().upper() for x in skip}
        hits = [h for h in hits if h["rule"].upper() not in drop]
    # only/skip 只影响**报告**；若要限制改写需在 FIXERS 层面裁 —— 这里保持简单：
    # 传入 --only/--skip 时本函数不写盘（由 main 判断）。
    return "".join(out), hits


def _print_hits(path, hits, fix=False, stream=sys.stdout):
    w = stream.write
    if not hits:
        return
    w(f"\n=== {path} ===\n")
    for h in hits:
        tier = RULE_META.get(h["rule"], ("", "?", "", "", ""))[1]
        if h["sev"] == "INFO":
            tag = "INFO"
        elif h["sev"] == "WARN":
            tag = "WARN"
        elif tier == "F":
            tag = "FIX " if fix else "FIX?"
        else:
            tag = "FAIL"
        note = f"   ({h['note']})" if h.get("note") else ""
        w(f"[{tag}] {h['rule']:<3} L{h['line']:<5} {h['before']}  →  {h['after']}{note}\n")


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="gua TeX 风格合规检查（可 --fix）",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="*", help="要检查的 .tex")
    ap.add_argument("--dir", help="检查该目录下全部 *.tex（配 -r 递归子目录）")
    ap.add_argument("-r", "--recursive", action="store_true",
                    help="--dir 时递归子目录 —— gua 书稿的 .tex 多在 ch/*/sec/ 下，"
                         "整册自检需要它")
    ap.add_argument("--fix", action="store_true",
                    help="把 F 档（无语义风险项）就地改写；改前存 <文件>.bak")
    ap.add_argument("--no-backup", action="store_true", help="--fix 时不写 .bak")
    ap.add_argument("--fix-math-spacing", action="store_true",
                    help="连 F2/F3（行内数学紧写、中文↔$ 去空格）一起改 —— "
                         "⚠️ 全量语料实测**相反**（现行写法是带空格），默认不动")
    ap.add_argument("--strict", action="store_true",
                    help="WARN / 尚有可修项 也算失败（CI 用）")
    ap.add_argument("--json", action="store_true", help="机器可读")
    ap.add_argument("--quiet", action="store_true", help="只打汇总")
    ap.add_argument("--tab-width", type=int, default=4, help="缩进换算的 Tab 宽度（默认 4）")
    ap.add_argument("--only", help="只看这些规则 id（逗号分隔）")
    ap.add_argument("--skip", help="跳过这些规则 id（逗号分隔）")
    ap.add_argument("--list", action="store_true", help="列出全部规则后退出")
    args = ap.parse_args(argv)

    if args.list:
        print("tier sev   id    判据                                          来源")
        for rid, tier, cat, rule, src in RULES:
            sev = ("INFO" if rid in ADVISORY_RULES
                   else "WARN" if rid in WARN_RULES else "FAIL")
            print(f"{tier}    {sev:<4}  {rid:<5} {rule:<46} {src}")
        print("\nF = `--fix` 可自动改；R = 只报不改。"
              "\nsev=FAIL 命中即退出码 1；WARN / INFO 只在 `--strict` 下计入。"
              "\nINFO = 语料实测与风格包相反，只列不改（F2/F3 行内数学空格）。"
              "\n不判：图位按题型 / 根号罩谁 / 撇号私有区 / 图-题映射 / A-B 档笔误。")
        return 0

    targets = list(args.files)
    if args.dir:
        pat = "**/*.tex" if args.recursive else "*.tex"
        targets += sorted(glob.glob(os.path.join(args.dir, pat), recursive=args.recursive))
    targets = [t for t in targets if t.endswith(".tex") and os.path.isfile(t)]
    if not targets:
        print("没有找到 .tex 文件（用法见 --help / --list）", file=sys.stderr)
        return 2

    only = args.only.split(",") if args.only else None
    skip = args.skip.split(",") if args.skip else None
    if args.fix and (only or skip):
        print("[X] --fix 不能与 --only/--skip 同用（避免只改一半、留下不自洽的文件）",
              file=sys.stderr)
        return 2

    report = {"files": [],
              "totals": {"fixable": 0, "fail": 0, "warn": 0, "info": 0}}
    for path in targets:
        try:
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
        except OSError as e:
            print(f"[X] 读不了 {path}：{e}", file=sys.stderr)
            return 2

        ctx = {"tab_width": args.tab_width, "class": _detect_class(text),
               "fix_spacing": args.fix_math_spacing}
        if args.fix:
            new, fixed_hits = fix_text(text, ctx)
            # 写盘
            if new != text:
                if not args.no_backup:
                    shutil.copyfile(path, path + ".bak")
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(new)
            fctx = dict(ctx)
            fctx["post_fix"] = True
            state, _ = lint_text(new, fctx)        # 改后文件的状态（计数用它）
            hits = fixed_hits + state              # 打印用：已修 + 剩余
            if not args.quiet:
                _print_hits(path, sorted(hits, key=lambda x: (x["line"], x["rule"])), True)
                print(f"\n[OK] 已修 {len(fixed_hits)} 处"
                      + (f"，备份 {path}.bak" if new != text and not args.no_backup else ""))
        else:
            state, _ = lint_text(text, ctx, only=only, skip=skip)
            hits = state
            if not args.quiet:
                _print_hits(path, hits, False)

        def _tier(rid):
            return RULE_META.get(rid, ("", "?", "", "", ""))[1]

        # F2/F3 是 tier=F 但**默认门控关闭**（语料实测相反）且 sev=INFO，不能算"可修"，
        # 否则同一处会同时落进 fixable 和 info 两个桶（重复计数）。
        spacing_gated = (not args.fix_math_spacing)

        def _counts_as_fixable(h):
            if _tier(h["rule"]) != "F":
                return False
            return not (spacing_gated and h["rule"] in SPACING_RULES)

        # ⚠️ 计数一律基于**文件当前状态**（fix 模式 = 改后），
        # 所以「可修」= 还没修掉的；已修多少由 `[OK] 已修 N 处` 单独给。
        # 这样 `--fix` 跑完再跑一次 `--fix` 应报 可修 0（幂等可验证）。
        fx = sum(1 for h in state if _counts_as_fixable(h))
        fail = sum(1 for h in state if h["sev"] == "FAIL" and _tier(h["rule"]) != "F")
        warn = sum(1 for h in state if h["sev"] == "WARN")
        info = sum(1 for h in state if h["sev"] == "INFO")
        report["files"].append({
            "path": path, "fixable": fx, "fail": fail, "warn": warn, "info": info,
            "hits": hits if args.json else None,
        })
        report["totals"]["fixable"] += fx
        report["totals"]["fail"] += fail
        report["totals"]["warn"] += warn
        report["totals"]["info"] += info
        if args.quiet:
            print(f"{os.path.basename(path)}: 可修 {fx} / 失败 {fail} / 提醒 {warn}"
                  + (f" / 仅记录 {info}" if info else ""))

    t = report["totals"]
    print(f"\n{SUMMARY_PREFIX} mode={'fix' if args.fix else 'check'} "
          f"files={len(targets)} fixable={t['fixable']} "
          f"fail={t['fail']} warn={t['warn']} info={t['info']}")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))

    bad = t["fixable"] + t["fail"] + ((t["warn"] + t["info"]) if args.strict else 0)
    if bad:
        print("[!] 风格未达标 —— 交付前应处理（可修项跑 `--fix`；失败项需人工判断；"
              "提醒项 / 仅记录项加 `--strict` 才计入）。")
        return 1
    extra = f"（另有 {t['warn']} 条提醒、{t['info']} 条仅记录，未计入）" \
        if (t["warn"] or t["info"]) else ""
    print(f"[OK] 风格检查通过{extra}。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
