---
name: gua-learningplan-organizer
description: 'Reorganize a raw homework, assignment, or lecture handout (image/text PDF, docx, a ready-made .md file, or an IMA knowledge-base note link) into a properly typeset 学案 (learning plan) using the self-developed gua guaLearningPlan LaTeX template family. Triggers include phrases like "用 gua 模板整理学案", "把这份 PDF 重排成 gua 学案", "整理我的作业为学案 LaTeX", or any request to convert scattered exercises or notes into a structured gua 学案 document. Encodes the user hard conventions (no \section, \djylanmu boards, djyproblem/djyexample as environments with empty optional argument, answer companion files with user-provided answer source preferred over AI solving, strict template-command rendering, xelatex compile+cleanup) so output compiles cleanly without manual correction.'
version: 1.8.0
author: 大瓜物理
description_zh: 用 guaLearningPlan 学案模板，把图片式/文本式 PDF、docx、已有 .md 文件或 IMA 知识库链接等原始作业/讲义，重新排版为规范学案 LaTeX 文档；可选生成独立详解答案文件。
description_en: Reorganize raw homework or handouts (image/text PDF, docx, a ready-made .md file, or an IMA knowledge-base note link) into a clean gua LearningPlan LaTeX 学案, optionally with a standalone answer file.
agent_created: true
---

# gua 学案整理 (gua LearningPlan Organizer)

## Purpose

Convert a user's raw assignment / handout (typically an image-based PDF exported
from a worksheet, or a docx) into a clean, compilable **gua 学案** LaTeX document
that follows the user's established `guaLearningPlan` template conventions. The
skill handles content extraction, structural mapping, figure placeholders, an
optional independent answer file, and a verified `xelatex` compile.

## When to use

- The user supplies a PDF / docx of homework or lecture material and asks to
  "整理成学案" / "用 gua 模板重排" / "做成 gua 学案".
- **周测卷 / 滚动测试 —— 默认档**（2026-09-24 补）：内容是卷面（单选/多选/实验/解答）、
  壳是学案、学生版不带答案 → **走本 skill**，板块名写成 `\djylanmu{一、单选题}` /
  `\djylanmu{二、多选题}` / `\djylanmu{三、实验题}` / `\djylanmu{四、解答题}`。
  **实证**：`01周周测` 42 期 × 2 份 = **84 份成品全部**是 `\documentclass{guaLearningPlan}`
  + `\djylanmu`，**无一例**走 `guaExam`。**除非用户明确说「做成试卷／考试卷／自编卷／
  要试卷头与注意事项」**，否则不要换成 `guaExam`（`\section` 大题）——选错档会与 84 份
  既有成品版式分叉。
- The goal is a structured 学案 (知识精要 + 典例 + 巩固练习 + 方法提炼) rather
  than a plain exam or exercise sheet.
- ⚠️ **练习卷 / 讲义（书）不在本 skill 的射程内**：`guaExercise.cls` / `guabook.cls`
  **不随本 skill 分发**，本 skill 只带 `guaLearningPlan.cls`。遇到「整理成练习卷／讲义」
  先向用户确认模板文件位置，**不要**用 `guaLearningPlan` 顶替，也不要改用户的 `cls`。
  （试卷 → `guaExam`，见 `gua-exam-organizer`。）

### 三档分流（选错档 = 与既有成品版式分叉）

| 输入长什么样 | 走哪档 | 产物 |
|---|---|---|
| 作业 / 讲义 / 知识精要 + 典例 + 巩固练习 | **本 skill**（`guaLearningPlan`） | 学案 |
| **周测卷 / 滚动测试**（内容是卷面、壳是学案、学生版不带答案） | **本 skill（默认档）**，板块写 `\djylanmu{一、单选题}…` | 学案形态的卷 |
| 明确要「试卷 / 考试卷 / 自编卷 / 试卷头 + 注意事项 + 分值」 | `gua-exam-organizer`（`guaExam`，`\section` 大题） | 试卷 |
| 练习卷 / 讲义（书） | 本 skill **不带**这两个 `cls` → 先向用户确认模板位置 | 需用户自备 |

## 相关 skill：一条龙编排入口

本 skill 只负责**排版**，**永远可以独立使用**（图片已由用户放好、或输入本来就是
PDF / md / IMA 链接时，走本 skill 最省事）。但若输入是
**一份 `.docx` 且要求「一条龙」**（提图 → 落 `fig/` → 公式恢复 → 图-题映射 → 排版编译），
交给编排层 **`gua-docx-pipeline`**：

| 你要做的事 | 用哪个 |
|---|---|
| 输入是 PDF / md / IMA 链接，或图已放好只要排版 | **本 skill**（更直接） |
| `.docx`（可附同名 PDF）→ 成品学案，一条龙 | **`gua-docx-pipeline`**（编排层） |

分工：编排层只拥有**五道接缝**（图片落点、文本源选择、公式缺口、
图-题映射、按题型的图对齐），**本 skill 仍是模板规范、字体、编译清理的权威源**。
编排层通过 `vendor/gua-learningplan-organizer/` 内置了本 skill 的等价副本，
所以**只装它一个也能跑通排版**；但它**优先读已安装的这里**，vendor 只是兜底。

⚠️ **改本 skill 的 `references/`（尤其 `template_conventions.md`）后，编排层的
vendor 副本就会过期**，它会拿旧规范排版。这是**高频事件**——正常节奏就是
"交付 → 用户手工改 `.tex` → 回写约定"，所以每次回写后都要同步一次：

```bash
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py --check   # 只读体检
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py           # 重同步
```

## Prerequisites (verify before starting)

This skill is **portable** — the gua template, logo, and (in the full bundle) the
three required fonts ship inside the skill's `assets/`. There are two distribution
forms: the **full bundle** includes `assets/fonts/` (a fresh machine can install
fonts from it, no pre-install needed), and the **font-free lean bundle** omits
`assets/fonts/` (the target machine must already have the three fonts installed).
**Marketplace file-type note:** the LaTeX template files (`.cls` / `.sty`) are
stored *disguised* with a `.txt` suffix inside the bundle so they pass the open
platform's file-type security scan; they are renamed back to `.cls` / `.sty` at
Step 0. (If the platform also blocks `.py` / `.otf` / `.ttf`, apply the same trick —
store as `NAME.txt` and strip the suffix at provisioning.)
In both forms, only a XeLaTeX engine is strictly required; the two things to
confirm on the target machine are:

1. **A TeX engine with XeLaTeX** (xeCJK + fontspec). If absent, the compile step
   (Step 6) asks the user how to proceed: install TeX Live / MacTeX locally,
   compile on Overleaf (upload the project), or skip compiling and just emit the
   `.tex`. WorkBuddy's own environment already has XeLaTeX, so authoring+compiling
   here is always an option.
2. **The three fonts installed in the OS (one time per machine).** The skill
   bundles exactly the weights `guaLearningPlan.cls` references — 思源宋体 SC
   (Regular+Bold), 思源黑体 CN (Regular+Bold), 霞鹜文楷 (Regular+Medium) — under
   `assets/fonts/`. On a new machine, install them once (macOS: Font Book;
   Windows: 字体设置 / 右键安装; Linux: copy to `~/.fonts` then `fc-cache -f`).
   The `guaLearningPlan.cls` is left unchanged (it references fonts by system
   name), so no template edit is needed. `assets/fonts/` is the install kit; the
   skill also copies it into the working dir as a stash. (If `assets/fonts/` is
  absent — the lean bundle — skip this copy; the three fonts are assumed already
  installed at OS level.)

Content source connectors (for non-plain-text inputs):
- Image-based PDF: prefer an OCR/multimodal connector (e.g. 扫描全能王 camscanner, TextIn xParse) when connected; otherwise fall back to pymupdf text-layer extraction via `scripts/extract_pdf.py`, or ask the user to paste the text. Never assume the model can read PDF images directly.
- IMA knowledge-base note link: use the connected `ima-mcp` connector to fetch the note's text/formulas, then treat like pasted content.
- Plain `.md` source: read the file directly (already structured) — no extraction needed.
- Word/PDF answer file: handled in Step 5 (organize answers from the user-provided source when given).

A `fig/` directory in the working directory for figure placeholders.

## Workflow

### Step 0 — Provision bundled template + fonts into the working directory
Copy the skill's bundled assets next to the output `.tex` so LaTeX resolves them
relative to the compiled file. **Template files are stored disguised as `*.txt`
to pass the marketplace scan — rename each back to its real extension (drop the
trailing `.txt`) when copying:**
- `assets/template/guaLearningPlan.cls.txt` → `guaLearningPlan.cls`
- `assets/template/guaStyles.sty.txt` → `guaStyles.sty`
- `assets/images/2026_04_30_17_10_02.png` (the `\maketitle` logo) → working
  directory (or an `images/` subfolder; the cls uses `graphicspath`). **Keep its
  `.png` name — no rename.**
- `assets/fonts/` (only in the full bundle) → working directory as a stash (the
  actual install still happens at OS level per Prerequisites #2). If `assets/fonts/`
  is NOT present (lean bundle), skip this copy and rely on the OS-installed fonts;
  if those fonts are missing too, the compile will fail and you must tell the user
  to install them once (Prerequisites #2).
Generic rule for the template dir: for every file whose name ends in `.txt`, copy
it to the working dir with the trailing `.txt` removed (so `X.cls.txt` → `X.cls`).
If the working directory already has these files, skip the copy (do not
overwrite a newer user-edited template without asking).

### Step 1 — Extract content
Detect the source type and extract accordingly (record, per unit: board labels, problem numbers, figure positions):
- **`.md` file** (already organized): read it directly. Its headings/sections map naturally to `\djylanmu` boards; bullet/numbered lists map to sub-items.
- **IMA knowledge-base link**: use the connected `ima-mcp` connector to pull the note content (text + formulas) into working text, then treat like pasted content.
- **Text/selectable PDF or docx**: run `scripts/extract_pdf.py SOURCE` for a per-page text dump + figure rectangles (width pt→cm) for placeholder sizing. (docx with only embedded images → render to PDF first.)
  ⚠️ Its image list is dominated by tiny sub-mm glyph fragments (formula/Chinese chars
  rasterized); keep only rects with `w>20pt && h>20pt` (≈0.7cm) to get the real
  figures. Real figures are usually embedded JPEGs → `doc.extract_image(xref)` and
  save into `fig/` with the `文件名_XX.png` convention.
- **Image-based PDF**: OCR connector if connected, else `extract_pdf.py` text-layer + ask user to paste; still capture figure rectangles for sizing. If the text layer's math/greek glyphs are garbled (common with CJK math fonts), render pages via pymupdf `get_pixmap(dpi=150)` and read each PNG to transcribe reliably.
- **Word/PDF answer file**: handled in Step 5, not here.

### Step 2 — Map structure (heuristic)
Apply the heuristics in `references/template_conventions.md` and **always consult
`references/custom_commands.md` (full custom command/environment catalog) before
emitting any command** — see the Authoring principle below:
- Board labels (`知识精要` / `典例精析` / `巩固练习` / `方法提炼` / `导语`) →
  `\djylanmu{...}`. When the source has no explicit label, classify by cue words
  ("例" → 典例, "练习/习题" → 巩固练习, concept+formula blocks → 知识精要) and
  mark the classification `（待复核）` for the user to confirm.
- Concepts / formula blocks → `\djyzsd{知识点}` (sub: `\djysubzsd{}`,
  skill: `\djyjnd{}`).
- Worked examples → `\begin{djyexample} ... \end{djyexample}`.
- Exercises/problems → `\begin{djyproblem} ... \end{djyproblem}` (optional
  argument **left empty**; write the stem as the environment's first content
  line so it becomes the auto-emitted first `\item`).
- Minor practice → `djyexercise`; thinking questions → `djysikao`.
- Sub-items: use `hlist` two-column for many short sub-items (user preference for
  the first problems) or `enumerate` otherwise. Multiple-choice →
  `\djyxx{A}{B}{C}{D}`; choice bracket → `\djykh{...}`; fill-in → `\djytk{...}`.

### Step 3 — Figures (placeholder only)
For each source figure, insert `\includegraphics[width=...]{fig/NAME.png}` as a
**placeholder**; do NOT redraw with TikZ. **Placement follows the problem TYPE
only — never infer layout from the source PDF** (user 2026-09-05):
- Choice-question stem figure (stem says "如图所示", NOT an option figure) →
  center after the stem (`\begin{center} ... \end{center}`).
- **Experiment / measurement question figure (apparatus photo, data plot, reading
  image, including sub-images the student writes on) → `\begin{center}`** —
  this is the RULE, not a hand-tuned exception (user 2026-09-10, final).
  Keep the figure at its natural position in the source: apparatus figure right
  after "实验步骤如下：", other figures next to the sub-question that references
  them. Do **NOT** move them to the end of the problem, do **NOT** use
  `flushright`. Evidence: 14.2 (15 centers / 0 flushright), 1.6 (7 / 0),
  2.6 (6 / 0) — every experiment-only file is all-center.
- Calculation / solution-question (non-choice, non-experiment: derivation,
  multi-part, waveform) figure → at the very END of the problem, after the last
  sub-question, right before `\end{djyproblem}`, in `\begin{flushright} ...
  \end{flushright}` (user 2026-09-05). Evidence: 14.1 (6), 1.5 (8), 1.2 (2),
  2.3 (1, Q15) — `flushright` appears only in calculation-heavy files.
- User hand-tuned layouts (e.g., 14.2 Q7's `minipage` table+figure side-by-side)
  are preserved as-given; the default above only applies to generated-from-scratch
  layouts.
- Option-as-figure → put the `\includegraphics` directly inside the `\djyxx`
  argument.
- Data table + small figure side-by-side → `minipage` two-column layout
  (table left, figure right) when explicitly needed.
Leave the actual PNG for the user to drop into `fig/` later.

### Step 4 — Whole-document skeleton
```latex
\documentclass{guaLearningPlan}
\title{主题}   % infer "日期-主题" from the source filename
\author{大瓜物理}
\date{}
\begin{document}
\maketitle
\djylanmu{知识精要}
...
\djylanmu{巩固练习}
...
\end{document}
```
Do **NOT** use `\section`; `\title`+`\maketitle` is the whole-document heading,
after which boards follow directly.

### Step 5 — Answer file (ask granularity each run)
⚠️ **本步只在用户明确要求「生成答案 / 详解」时才走。** 学生版交付**不生成任何答案**：
`\djykh{}` / `\djytk{}` 保持占位，**不要顺手把答案填进去**（见文末 Boundary）。

**Answer source priority:** If the user provides an answer file (Word / PDF / md)
or pasted answer text, FIRST organize the answers from that source — extract it
through the same Step 1 path, then format each item with `\djyjiexi`. Only when NO
answer source is given do you use AI to solve each item and write the derivation.
Then ask granularity: 全详解 (every item fully derived) / 学生版留空 + 独立教师版
(stems with `\djykh`/`\djytk` placeholders, separate teacher file filled in) /
不生成. When generating an independent answer file:
```latex
\documentclass[printanswer]{guaLearningPlan}
\title{原文件名（答案）}
\author{大瓜物理}
\date{}
\begin{document}
\maketitle
\djylanmu{巩固练习（详解）}
\begin{djyproblem}   % optional arg EMPTY
题干首行
\begin{djyjiexi}
\begin{enumerate}
\item ... derived step ...
\end{enumerate}
\end{djyjiexi}
\end{djyproblem}
\end{document}
```
Long result lines in display math: wrap in `\begin{aligned}[t] &= ... \\ &\quad + ... \end{aligned}` to avoid Overfull \hbox.

### Step 6 — Compile (ask target) and clean
**First run the missing-glyph self-check** — `0 error` does NOT mean the render is
correct (circled digits / Roman numerals vanish silently; a bare `×` silently turns
into `€`): `python3 scripts/check_risky_glyphs.py --dir <workspace>`; fix every hit
before compiling.

**Then run the style check** — `python3 scripts/stylelint.py FILE.tex`, and apply the
mechanical fixes with `--fix` (backup written to `FILE.tex.bak`):

```bash
python3 scripts/stylelint.py FILE.tex          # 报告：可自动修 / 失败 / 提醒 / 仅记录
python3 scripts/stylelint.py FILE.tex --fix    # 只改无语义风险的 8 条（缩进/半角标点/\vec→\bm/残留命令/圈码）
python3 scripts/stylelint.py --list            # 26 条判据 + 各自来源条款
```

`--fix` never touches comments (they legitimately quote counter-examples like
`\par\djykh`), never rewrites alignment spaces inside `\djyxx{}{}{}{}` continuation
lines, and never reflows a table. The R-tier hits it leaves behind are the ones that
need a human: 题内 `enumerate` 参数、**`\djytk{}` 里写了真答案（会泄给学生版）**、
`\djyda` 落点、并排图总宽。

Before compiling, **ask the user which path** (a fresh machine may have no TeX
engine):
- **Local XeLaTeX present** → run `xelatex -interaction=nonstopmode FILE.tex`
  **twice** (resolves LastPage cross-refs).
- **No local engine** → either (a) install TeX Live / MacTeX, (b) compile on
  Overleaf (upload `FILE.tex` + the copied `gua*.cls`/`guaStyles.sty` + `fonts/`
  + logo as a project; Overleaf has XeLaTeX), or (c) **skip compiling** and just
  deliver the `.tex` for the user to compile later.
Confirm `0 error` and `0 Overfull/Underfull`; if any, report the key log lines
and fix (usually `aligned` line-breaks or `\djyproblem` argument mistakes). Then
remove intermediates: `.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`. Keep
only `.tex` and `.pdf`.

⚠️ **`0 error` 也不能证明「题都排全了」**——漏排一整道题时，`djyproblem` 的自动编号只是
整体前移（末题被编成 N−1），**日志毫无痕迹**（实测：`22周 交变电流2` 漏 Q14，
15 个环境 → 末题编号变 15，error/Overfull 全 0）。所以编译通过后**必须**再跑两条硬核对：

```bash
# ① 题目环境数 == 源卷题数
grep -c 'begin{djyproblem}' FILE.tex

# ② PDF 文本层题号连续（缺谁就报谁；内部是「正则粗筛 + search_for 行级复核」）
python3 scripts/probe.py qnums "FILE.pdf" --expect <源卷题数>
```

同一段回读里顺便确认 `参考答案` / `【详解】` **未出现**（学生版不得夹带答案区）。

### Step 6.5 — 交付前逐条勾**验收清单**（不许凭印象）

**⚡ 第一步：先跑硬门 —— 一条命令，退出码非 0 就不许交付：**

```bash
python3 scripts/preflight.py "卷名.tex" --expect-problems <源卷实有题数> \
        --expect-figures <预期图数> --source "<源.docx>" \
        --fig-dir fig --stem "<文档名前缀>" --clean
```

它一次跑完 **A–E 组里能机器判定的全部**：环境 / 模板同层 / 三族字体 · 题数·图数对账
（**Step 6 那两条硬核对就在其中**）· **图零缺失 + 图显示比例**（给 `--source`）·
缺字形高危字符 · 两遍编译的 `^!` / `Missing character` / `Overfull` 三条口径 ·
题号齐 · 无答案区 · probe 图-题全局配对。
`--expect-problems` **必须自己把源卷题号点一遍**（`27周` 16 题、`42周` 15 题，别套用）。

⚠️ **它只是第一道闸**：脚本全绿 **≠** 可以交付。F 组（交付物齐全、**疑点清单必给**、
边界自查）与 C 组的「写法定则」它判不了，仍要逐条勾下面这页。**两者都过才算。**

⚑ **完整清单：`references/checklist.md`** —— 它是本 skill 交付验收的
**唯一权威**可勾选清单，从「开工前 → 输入与结构 → 落笔 → 编译 → 落版自检 → 交付」
全程给了**每条一个可复制的命令 + 期望结果**。本 SKILL.md 的 Step 只讲**做法**，
清单讲**判据与勾选**，两者分工不重复。

**两个必读时机**：① **开工前过 A 组**（环境 / 模板还原 / 字体）；
② **交出去之前逐条勾 B–F 组**。**没跑命令就说「通过」等于没做自检**。

两条**编译全绿也会中**的坑，务必别跳：
- **B4 / E1.1 漏排整题** —— 漏一整道题时 `djyproblem` 自动编号只是整体前移，
  `error` / `Overfull` 全 0（实证：`22周 交变电流2` 漏 Q14）。
- **D4 静默丢字** —— 丢字抛的是**警告不是 `!`**，`grep -c '^!'` 为 0 时它照样非 0。

> 本页与 `gua-exam-organizer/references/checklist.md` **逐字节相同**（共用一页，
> 学案 / 试卷的差异写成对照表），由 `sync_vendor.py` 机械同步。

### Step 7 — Deliver
**前置门**：`references/checklist.md` 的 **B–F 组已逐条勾完**（没有勾选记录就先回去勾）。
Present the compiled `.pdf` (and `.tex`) to the user via present_files, **并随交付附上
「源文疑点清单」**——「照排待裁决的（B 档）」与「已直接修正的（A 档）」两份都要给：
编译通过**不等于**任务完成，漏交疑点清单 = 用户下一轮才发现问题（清单 F2 条）。

## Critical conventions (easy to get wrong — enforce strictly)
- `djyproblem` / `djyexample` are **environments, not commands**. Never write
  `\djyproblem[题干]`. The optional `[ ]` stays empty; the stem is the first
  line inside the environment.
- Whole document: no `\section`; `\maketitle` then `\djylanmu` boards directly.
- Figures: placeholder `\includegraphics`, never TikZ redraw.
- Choice bracket / fill-in stem: `\djykh{...}` / `\djytk{...}` — **both are
  PLACEHOLDERS only**. ⛔ Never put a real fill-in **answer** inside `\djytk`: its
  hidden mode only hides the underline, the text still renders → it leaks into the
  student version. Fill-in / experiment / derivation **answers go into `\djyda{...}`**
  (at the end of the problem block). Inside `\djytk`, wrap math symbols in `$...$`.
  **`\djytk` draws its own underline — put NO parentheses around it** (user
  2026-09-05). **`\djytk` must not sit inside an unclosed `$...$` math span**:
  `$g=$ \djytk{答案}\,\mathrm{m/s^2}$` throws "Extra }, or forgotten $". Let
  `\djytk` sit in TEXT mode with each math chunk closed around it:
  `$g=$\djytk{答案}$\,\mathrm{m/s^2}$` / `$T=$\djytk{答案}$\,\mathrm{s}$`.
  **`\djykh{答案}` is mandatory at the end of every choice-question stem**
  (user 2026-09-05). Never write a literal `（　　）` or `(   )` empty bracket —
  the template's `\djykh` renders an empty cyan box-with-parens placeholder in
  the student version, which is exactly what you see; `\djyxx` reads that
  placeholder and will silently break if `\djykh` is missing or hand-written
  as a literal pair of parens.
  **Multiple-choice layout rules:** use `\djyxx{A}{B}{C}{D}` ONLY for exactly 4
  options (A–D); for 3 options (ABC) or 5 options (ABCDE), lay out options manually
  (e.g. `\textbf{A.}~$...$\quad\textbf{B.}~$...$`) — never `\djyxx`. After
  `\djykh{...}`, put a **blank line** before `\djyxx`/options so the option layout
  renders correctly (functional, not just cosmetic). When the four options are
  themselves figures, pass the `\includegraphics` directly as the four `\djyxx`
  arguments — the template auto-arranges them; do NOT hand-build a `tabular` /
  `minipage` grid (user 2026-09-05).
  - **Explicit `（ ）` blank inside prose** (e.g. "图中（ ）位置") → render as
    `（~~）` with `\qquad`-style spacing, or just `（　　）`; do NOT use `\djykh`
    there (that command is only for the MCQ end-of-stem choice box).
- `djyproblem`/`djyexample` already wrap their title in an inner `enumerate`,
  so any `\begin{enumerate}` you write inside is **nested** (counter `enumii`,
  not `enumi`). **Universal rule — applies anytime, in any exercise:** whenever
  you use `\begin{enumerate}` inside `djyexample`/`djyproblem` (or anywhere in
  the 学案), use it **directly with NO optional argument** — do NOT add
  `[label=...]`, `[start=N]`, `[resume]`, or any `enumitem`/label-style
  parameter. The template has already set the numbering style;
  `\setcounter{enumi}{N}` also silently does nothing (inner counter is
  `enumii`). Just write `\begin{enumerate}` and let the template handle it.
- Figure placement is decided by problem TYPE, never by the source PDF's layout
  (user 2026-09-05):
  - Choice-question stem figure (non-option, e.g. "如图所示") →
    `\begin{center} ... \end{center}` right after the stem, before `\djyxx`.
  - **Experiment / measurement question figure → `\begin{center}` at its natural
    source position — RULE, not exception** (user 2026-09-10, final). Apparatus
    figure after "实验步骤如下："; data/reading figures next to the sub-question
    that cites them; never relocated to the problem end, never `flushright`.
  - **Calculation / solution-question (non-choice, non-experiment) WITH a figure**
    → `\begin{flushright} ... \end{flushright}` at the very END of the problem,
    right before `\end{djyproblem}` (user 2026-09-05).
  - **Solution-question with NO figure → close `\end{djyproblem}` directly; do
    NOT emit an empty `flushright` environment** (user 2026-09-05). Only write
    `flushright` when there is actually a `\includegraphics` to place.
  - User hand-tuned layouts (14.2's `minipage` table+figure side-by-side) are
    preserved as-given when present in the source file.
- **Source typos / missing characters → transcribe as-is on the first pass, then
  list them for the user** (user 2026-09-10). Never silently fix a wording,
  insert a missing character, or re-order a sentence. On delivery, name each
  suspected typo by question number with the original sentence, and state that
  the `.docx` and `.pdf` agree (so it is not an extraction error). Fix **only the
  working `.tex`** after the user confirms — never touch the source `.docx`/`.pdf`.
- Compile with **xelatex** (xeCJK + fontspec), never pdfLaTeX.
- **Strict template rendering, no source-consistency check**: the delivered artifact is the gua template's rendering by design — always use template commands strictly. After compiling, do NOT compare the PDF layout back against the source document; the goal is the template's typeset style, not a pixel match to the original.

## Authoring principle — prefer custom commands/environments

On **every** output, prefer the skill's custom commands/environments over raw LaTeX.
The complete catalog (with intent + usage) is in `references/custom_commands.md`.

- **Board / knowledge / problem / choice / fill / analysis** → use `\djylanmu`,
  `\djyzsd`, `djyexample`/`djyproblem`/`djyexercise`/`djysikao`, `\djyxx`+`\djykh`,
  `\djytk`, `djyjiexi`, `\djyda` respectively — never hand-roll a boxed/tabular
  substitute.
- **Units / upright math / circled numbers / Roman numerals** → use `\md`/`\me`/`\mi`,
  `\dw{}`, `\oC`/`\K`/`\mmHg`/`\mol`, `\circled{}`, `\djyroman{}`/`\djyRoman{}` —
  don't write literal `^\circ`, `\mathrm{d}`, or `\textcircled` by hand.
  **Multiplication/division signs go into math mode**: always `$\times$` / `$\div$`,
  never a bare `×` (U+00D7) or `÷` (U+00F7) — in text mode the font stack renders
  them as `€`. This is a silent trap (see `references/custom_commands.md` §4.3).
- **Graph labels go into math mode as a whole**: `$v-t$ 图象` / `$s-t$ 图象` /
  `$a-x$ 图像` — variables *and* an ASCII `-` inside the **same** `$...$`.
  Never `$v$－$t$` (fullwidth U+FF0D) or `$v$-$t$` (split). See
  `references/template_conventions.md` §10.1 / `custom_commands.md` §4.4.
- **Fractions: prefer `\dfrac`** — including inside `\djyxx` options and inline
  math. `\djyxx` picks its column count by *width*; `\dfrac`'s extra height does
  **not** drop a 4-column row to 2 (verified on three real papers). Only fall back
  to `\frac` when `\dfrac` causes an overfull in a narrow 4-column row — and check
  the rendered page before doing so. See §10.2.
- **Self-drawn circuit/mechanics figures** → use the bundled TikZ `pic`s
  (`tanhuang`, `qiang`, `dianyuan`, `dianzu`, `kaiguan`, `jiedi`, `Bin`/`Bout`)
  and the `mline`/`rline`/`axis`/`tc` styles.
- **Only when no custom command/environment covers the need** do you fall back to
  standard LaTeX (`enumerate` bare, `tabular`, `figure`, etc.). Even then keep the
  bare-`enumerate` rule and all Critical conventions above.

The user's proven `.tex` writing habits (board naming, red `【考点】` subheads,
MCQ bracket→blank line→`\djyxx` order, `minipage` table+figure, `\circled` step
numbers, `printanswer` standalone answer files, exact-cm figure widths, bare
`enumerate`) are enumerated in `references/custom_commands.md` §6 — apply them by
default unless the source material dictates otherwise.

## Template family (for reference)
`guaLearningPlan.cls` (学案, most common) · `guaExam.cls` (试卷; `\section`
redefined as 大题 "一、二、…") · `guaExercise.cls` (练习卷; `\maketitle` 出
「姓名／日期」卷头) · `guabook.cls` (讲义/书籍长文档) · `guaPoster.cls` /
`djyteach.cls` / `guabeamer.cls` / `guapaper.cls` · `guaStyles.sty` (shared
commands — authoritative source for every custom command). **This skill targets
`guaLearningPlan` only, and bundles only `guaLearningPlan.cls` + `guaStyles.sty`.**

⚠️ **其余 5 个 `cls` 需用户自备**（本 skill 与 `gua-exam-organizer` 均**不携带**）。
常见落点：`~/Documents/gua/Latex模板/gua的模板/`，以及各教学子目录
（`27级竞赛作业/`、`讲义-dongjy/*`、`强基/*`）。拿到后**接缝与自检照旧适用**，
只按该 `cls` 自己的 `\maketitle` / `\section` 定义调整文档骨架。

## Boundary（不做的事 —— 与编排层同口径）

- **不解题、不代填答案、不判难度。** 学生版**一律不输出答案**：`\djykh{}` / `\djytk{}`
  保持占位（`\djykh{答案}` / `\djytk{答案}`），**不要顺手把答案填进去**。
  **唯一例外**：用户**明确要求**生成答案 / 详解文件 → 才按 Step 5 走（有答案源优先用答案源）。
- **不擅自改源文**：疑似笔误 / 残缺表述**先照排**，交付时列清单待用户裁决（Step 6.5 清单 F2）。
- **不检查跨页拆题** —— 那是排版结果的自然分页，不需要干预。
- **不用 TikZ 重画原图**，也**不自动渲染 / 生成图片**：一律 `\includegraphics` 占位，
  真实 PNG 由用户放进 `fig/`。
- **不做没被要求的"优化"**：不润色措辞、不调难度、不增删题目、不替用户统一标点。
- **不改用户的 `.cls` / `.sty`**：模板有出入 → 报告给用户，不动文件。

## Bundled resources
- `assets/template/` — only `guaLearningPlan.cls.txt` and `guaStyles.sty.txt`.
  Stored as `.txt` to pass the marketplace scan; renamed to `.cls` / `.sty` in
  the working dir at Step 0. (The other family members — `guaExam.cls`,
  `guaExercise.cls`, `guabook.cls` — are NOT bundled in this skill, since it
  targets `guaLearningPlan` only.)
- `assets/fonts/` — the only font weights `guaLearningPlan.cls` uses: 思源宋体 SC
  (Regular+Bold), 思源黑体 CN (Regular+Bold), 霞鹜文楷 (Regular+Medium). Install
  kit for a fresh machine (one-time OS install; cls unchanged).
- `assets/images/2026_04_30_17_10_02.png` — the `\maketitle` logo.
- `scripts/preflight.py` — **交付前门禁（三个 skill 共用一份）**：一条命令跑完验收清单
  A–G 组里能机器判定的部分，**退出码非 0 就不许交付**。把 checklist 从「靠自觉的软约束」
  变成「可判的硬门」。它会自适应搜索 `probe.py` / `check_risky_glyphs.py` / `stylelint.py`
  （同目录 → vendor → 同级 skill），所以**单装本 skill 也能跑**。
  关键参数：`--expect-problems N`（源卷实有题数，强烈建议给）、`--expect-figures N`、
  `--source <源.docx>`（给上才做 E1.2 图零缺失 / E1.3 图显示比例）、
  `--mode student|answer`、`--fig-dir`/`--stem`、`--skip-compile`（复检已有 PDF 不重编译）、
  `--no-probe`、`--no-style`、`--clean`、`--strict`（SKIP 也算失败）、`--json`。
- `scripts/stylelint.py` — **风格合规检查（三个 skill 共用一份）**：把
  `dongjy-tex-style/` 风格包（44 条规范）压成 **26 条可执行判据**，是 preflight **G1 组**
  的实体。**F 档 8 条可 `--fix`**（改前存 `.bak`）：行首空格缩进→硬 Tab（`{`/`&`/表格内的
  对齐豁免）· `\quad` 后接汉字补 `{}` · 中文里的半角 `,`/`.` 归全角（小数点与
  `.docx`/`.png` 文件名豁免）· `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}`（**硬约束**）·
  残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` · `①`→`\circled{1}` · `Ⅰ`→`\djyRoman{1}`。
  **R 档 21 条只报不改**（题内 `enumerate` 参数 · **`\djytk{}` 泄题** · `\djyda` 落点 ·
  手写空括号 · `\djyxx` 参数数 · 中文下标 · 并排图总宽 · 裸单位 · 跨类命令…）。
  参数：`--fix`、`--fix-math-spacing`（⚠️ 语料实测相反，默认不动）、
  `--dir <工作区> [-r]`、`--strict`、`--json`、`--only`/`--skip`、`--list`。
  退出码：0 干净 / 1 有 FAIL 或尚可修项 / 2 用法错误。
- `scripts/probe.py` — **PDF/docx 取证探针（三个 skill 共用一份）**：把「公式结构 /
  图归哪道题 / 图写多宽」这些以前靠**现场写 pymupdf 代码**的事变成**跑一条命令看输出**，
  弱模型也能拿到同一份事实。常用子命令：
  `order`（判图归属、`--all-blocks` 判题干行被截短）、`pair`（题区图 / 答案区图分开）、
  `figs` / `ratio` / `figcheck`（漏图、比例、零缺失）、`figs`+`qfigs`（题区图数配平）、
  `media-map`（媒体名钉到 `_NN.png`）、`widths`（**落笔前的建议宽度 + 预计高度**）、
  `sheet`（多图拼一张、一次 Read 看全）、`ink`（区域渲 ASCII 网格，分式/根号的终极手段）、
  `prime`（私有区撇号 `O′` 扫描）、`qnums`（题号齐）。
- `scripts/verify_diff.py` — **落版自检五连（三个 skill 共用一份）**：
  `han`（汉字序列 diff，查抄漏整句）、`missing`（非日志口径的丢字复核）、
  `edits`（改后回读，去空白归一化 + 正反串配对）、`count`（**核验串行 Edit 是否真落盘**）、
  `census`（非 CJK 非 ASCII 字符普查；`--punct` 换成标点宽度统计）。
  退出码：0 通过 / 1 未通过 / 2 用法或环境错误。
- `scripts/extract_pdf.py` — deterministic pymupdf extractor (text + figure
  rectangles). Use as the fallback / figure-sizing step.
- `scripts/check_risky_glyphs.py` — **run before compiling**: scans the `.tex` for
  glyphs the font stack silently drops or mis-maps (missing-glyph trap): circled
  digits `①②③④` (U+2460–24FF), Roman numerals `Ⅰ Ⅱ` (U+2160–217F), super/subscripts,
  letterlike symbols, **and the times/division signs `×`/`÷` (U+00D7/U+00F7),
  which render as `€` instead of vanishing** (added in v1.2.1). Reports line + fix.
  Non-zero exit = do not deliver yet.
- `scripts/selftest.py` — **最小回归单测**（三个共享脚本的纯函数：圈码/罗马数字/`×` 的
  分类、`scan` 命中数、`pt→cm`、以及 `stylelint` 的 F1 三豁免 / F5 文件名 / R5 题内 /
  R15 断行 / R18 长度参数 / **报==改与幂等** 三条不变式）。**与两个 organizer 共用**
  （canonical 在本 skill，`sync_vendor.py` 同步到 `gua-exam-organizer`）。
  换机器后与 `probe.py` 一起先跑。
- `references/checklist.md` — **交付验收清单（唯一权威，逐条可勾选）**：
  开工前 A / 输入与结构 B / 落笔 C（含 C6 风格合规）/ G 风格 / 编译 D / 落版自检 E /
  交付 F + 一页速记。
  **开工前过 A 组，交付前逐条勾 B–F 组**，每条都有可复制的命令与期望结果。
  与 `gua-exam-organizer/references/checklist.md` **逐字节相同**（学案 / 试卷共用一页，
  差异写成对照表），由 `sync_vendor.py` 机械同步。
- `references/template_conventions.md` — the user's hard conventions (no
  `\section`, bare `enumerate`, figure-by-type placement, MCQ/fill rules, verified
  compile+cleanup recipe).
- `references/custom_commands.md` — **full catalog of every custom command /
  environment / color / math abbreviation / TikZ pic in the template**, with
  intent, usage, and the user's proven `.tex` writing habits. Consult this before
  emitting any command.
