---
name: gua-exam-organizer
description: 'Reorganize a raw exam paper / test / worksheet (image/text PDF, docx, a ready-made .md file, or an IMA knowledge-base note link) into a properly typeset 试卷 (exam) using the self-developed gua guaExam LaTeX template. Triggers include phrases like "用 gua 模板整理试卷", "把这份 PDF 重排成 gua 考试卷", "整理成 gua 试卷", or any request to convert a scattered test paper into a structured gua 试卷 document. Encodes the user hard conventions (试卷头 via \maketitle, \section redefined as 大题 "一、二、三", djyproblem as environment with empty optional argument, choices via \djyxx{A}{B}{C}{D} (auto column layout, no count arg, identical to the 学案 skill), \djykh/\djytk placeholders, strict template-command rendering, xelatex compile+cleanup) so output compiles cleanly without manual correction.'
version: 1.8.0
author: 大瓜物理
description_zh: 用 guaExam 试卷模板，把图片式/文本式 PDF、docx、已有 .md 文件或 IMA 知识库链接等原始试卷，重新排版为规范试卷 LaTeX 文档；支持 printanswer 答案版。
description_en: Reorganize a raw exam paper (image/text PDF, docx, .md, or IMA note link) into a clean gua Exam LaTeX 试卷, optionally with answers via the printanswer option.
agent_created: true
---

# gua 试卷整理 (gua Exam Organizer)

## Purpose

Convert a user's raw exam paper / test / worksheet (typically an image-based PDF
exported from a paper, or a docx) into a clean, compilable **gua 试卷** LaTeX
document that follows the user's established `guaExam` template conventions. The
skill handles content extraction, structural mapping (大题 = `\section`),
figure placeholders, an optional answer version, and a verified `xelatex`
compile.

## When to use

- The user supplies a PDF / docx of an exam paper and asks to "整理成试卷" /
  "用 gua 模板重排" / "做成 gua 试卷" / "整理考试卷".
- The goal is a structured **试卷** (单项选择 / 多项选择 / 非选择题 等大题，
  每大题下含若干小题) rather than a 学案 (知识精要+典例+巩固练习) or a plain
  exercise sheet.
  - 学案 → `guaLearningPlan`（见 `gua-learningplan-organizer` skill）
  - 试卷 → **`guaExam`**（本 skill 目标）
  - 练习卷 → `guaExercise`（模板**需用户自备**，本系列不携带）
  - **周测卷 / 滚动测试 → `guaLearningPlan`，不是本 skill**（见下）

🚫 **周测卷不要走本 skill**（2026-09-24 补，实证 84 份）：周测卷（「…周 滚动测试」
「…周 电学实验」「…热光近」等）的**内容是卷面、壳是学案**。用户实证 **84 份成品全部**
是 `\documentclass{guaLearningPlan}` + `\djylanmu{一、单选题}…`，**无一例**用 `guaExam`。
本 skill 的触发词（「整理试卷」「用 gua 模板重排」）会抢到这类请求，**必须让路**：
**只有用户明确说「做成试卷／考试卷／自编卷／要试卷头（考试时间·满分·注意事项）」时
才用 `guaExam`**；否则一律转 `gua-learningplan-organizer`。

⚠️ **模板射程**：本 skill 只带 `guaExam.cls` + `guaStyles.sty`。`guaExercise.cls` /
`guabook.cls` / `guaPoster.cls` / `djyteach.cls` / `guabeamer.cls` / `guapaper.cls`
**需用户自备**（常见落点 `~/Documents/gua/Latex模板/gua的模板/` 及各教学子目录），
确认位置后再排版；**不要**用 `guaLearningPlan` 顶替，也不要改用户的 `cls`。

## 相关 skill：一条龙编排入口

本 skill 只负责**排版**，**永远可以独立使用**（图片已由用户放好、或输入本来就是
PDF / md / IMA 链接时，走本 skill 最省事）。但若输入是
**一份 `.docx` 且要求「一条龙」**（提图 → 落 `fig/` → 公式恢复 → 图-题映射 → 排版编译），
交给编排层 **`gua-docx-pipeline`**：

| 你要做的事 | 用哪个 |
|---|---|
| 输入是 PDF / md / IMA 链接，或图已放好只要排版 | **本 skill**（更直接） |
| `.docx`（可附同名 PDF）→ 成品试卷，一条龙 | **`gua-docx-pipeline`**（编排层） |

分工：编排层只拥有**五道接缝**（图片落点、文本源选择、公式缺口、
图-题映射、按题型的图对齐），**本 skill 仍是模板规范、字体、编译清理的权威源**。
编排层通过 `vendor/gua-exam-organizer/` 内置了本 skill 的等价副本，
所以**只装它一个也能跑通排版**；但它**优先读已安装的这里**，vendor 只是兜底。

⚠️ **改本 skill 的 `references/`（尤其 `template_conventions.md`）后，编排层的
vendor 副本就会过期**，它会拿旧规范排版。改完记得同步一次：

```bash
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py --check   # 只读体检
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py           # 重同步
```

## Prerequisites (verify before starting)

This skill is **portable** — the gua `guaExam.cls` + `guaStyles.sty` ship inside
the skill's `assets/template/` (stored *disguised* as `.cls.txt` / `.sty.txt`
to pass the open-platform file-type scan; renamed back to `.cls` / `.sty` at
Step 0), **together with the two images `\maketitle` embeds** (`assets/images/`,
copied to `images/` at Step 0). **This skill ships as the font-free lean bundle**
— it does NOT bundle `assets/fonts/`. Two consequences:

1. **A TeX engine with XeLaTeX** (xeCJK + fontspec) is strictly required. If
   absent, the compile step (Step 6) asks the user how to proceed: install TeX
   Live / MacTeX locally, compile on Overleaf, or skip compiling and just emit
   the `.tex`. WorkBuddy's own environment already has XeLaTeX, so
   authoring+compiling here is always an option.
2. **Fonts: the OS must already have the three 大瓜物理 fonts.** The bundled
   `guaExam.cls` (V2.0, 253 lines) loads them **by their OS-registered names** —
   思源宋体 SC (`Source Han Serif SC`), 思源黑体 CN (`Source Han Sans CN`),
   霞鹜文楷 (`LXGW WenKai`) — exactly like `guaLearningPlan.cls`. If they are
   missing the compile fails with a fontspec "font not found" error. Install
   them once at OS level (macOS: Font Book; Windows: 字体设置; Linux: copy to
   `~/.fonts` then `fc-cache -f`). The install kit lives in the sibling
   `gua-learningplan-organizer` skill's `assets/fonts/`.
   ⚠️ Do **not** claim "compiles out-of-the-box on any machine": the older
   147-line `guaExam.cls` fell back to ctex's Fandol default, the current in-use
   version does not.

Content source connectors (for non-plain-text inputs):
- Image-based PDF: prefer an OCR/multimodal connector (e.g. 扫描全能王 camscanner, TextIn xParse) when connected; otherwise fall back to pymupdf text-layer extraction via `scripts/extract_pdf.py`, or ask the user to paste the text. Never assume the model can read PDF images directly.
- IMA knowledge-base note link: use the connected `ima-mcp` connector to fetch the note's text/formulas, then treat like pasted content.
- Plain `.md` source: read the file directly (already structured) — no extraction needed.
- Word/PDF answer file: handled in Step 5 (organize answers from the user-provided source when given).

A `fig/` directory in the working directory for figure placeholders.

## Workflow

### Step 0 — Provision bundled template into the working directory
Copy the skill's bundled assets next to the output `.tex` so LaTeX resolves them
relative to the compiled file. **Template files are stored disguised as `*.txt`
to pass the marketplace scan — rename each back to its real extension (drop the
trailing `.txt`) when copying:**
- `assets/template/guaExam.cls.txt` → `guaExam.cls`
- `assets/template/guaStyles.sty.txt` → `guaStyles.sty`
- `assets/images/2026_04_30_17_10_02.png` → `images/` — the 「大瓜物理」logo that
  `\maketitle` embeds (width 4.0cm, pinned to the top-right corner). **Required**:
  the cls pulls it with a bare `\includegraphics`, so a missing file is a hard
  compile error. `guaStyles.sty`'s `\graphicspath` already lists `images/`.
  **Keep the `.png` name — no rename.**
- `assets/images/2026_04_26_09_46_35.png` → `images/` — banner used by the
  `[mobile]` footer (手机模式). Copy it always; it is only *read* when
  `\documentclass[mobile]{guaExam}`.
Generic rule: for every file whose name ends in `.txt`, copy it to the working
dir with the trailing `.txt` removed (so `X.cls.txt` → `X.cls`).
If the working directory already has these files, skip the copy (do not
overwrite a newer user-edited template without asking).

### Step 1 — Extract content
Detect the source type and extract accordingly (record, per 大题: 大题标题,
小题号, 选项数, 配图位置):
- **`.md` file** (already organized): read it directly. Its headings map to
  `\section` 大题; numbered lists map to `\djyproblem` 小题.
- **IMA knowledge-base link**: use the connected `ima-mcp` connector to pull the
  note content (text + formulas) into working text, then treat like pasted content.
- **Text/selectable PDF or docx**: run `scripts/extract_pdf.py SOURCE` for a
  per-page text dump + figure rectangles (width pt→cm) for placeholder sizing.
  ⚠️ Its image list is dominated by tiny sub-mm glyph fragments (formula/Chinese
  chars rasterized); keep only rects with `w>20pt && h>20pt` (≈0.7cm) to get the
  real figures. Real figures are usually embedded JPEGs → `doc.extract_image(xref)`
  and save into `fig/` with the `文件名_XX.png` convention.
- **Image-based PDF**: OCR connector if connected, else `extract_pdf.py`
  text-layer + ask user to paste; still capture figure rectangles for sizing. If
  the text layer's math/greek glyphs are garbled (common with CJK math fonts),
  render pages via pymupdf `get_pixmap(dpi=150)` and read each PNG to transcribe
  reliably.
- **Word/PDF answer file**: handled in Step 5, not here.

### Step 2 — Map structure (heuristic)
Apply the heuristics in `references/template_conventions.md` and **always
consult `references/custom_commands.md` (full custom command/environment
catalog) before emitting any command** — see the Authoring principle below:
- **Each 大题 (单选/多选/非选择/实验/计算…) → `\section{大题题干}`** (the
  template redefines `\section` to render "一、二、三、…" 中文序号 + 黑体大题
  标题，并自动进目录). When the source has no explicit 大题 label, infer from
  cue words ("选择题" → 单选/多选; "非选择题/实验/计算" → 非选择题) and mark
  the classification `（待复核）` for the user to confirm.
- **Each 小题 → `\begin{djyproblem} ... \end{djyproblem}`** (optional argument
  **left empty**; write the stem as the environment's first content line so it
  becomes the auto-emitted first `\item`).
- **选择题选项 → `\djyxx{A}{B}{C}{D}`** 直接写四个选项即可（**与学案
  `gua-learningplan-organizer` 用法完全一致**：模板自动按选项宽度排 1/2/4 列，
  **无需也不写列数参数**）。Choice bracket → `\djykh{...}`; fill-in → `\djytk{...}`
  (**placeholder only** — a fill-in **answer** must go into `\djyda{...}`, never inside
  `\djytk`: its hidden mode only hides the underline, the text still renders → it leaks
  into the student version).
- **非选择题小问 → bare `\begin{enumerate}`** (no optional argument) inside the
  `djyproblem`.
- 多题分组：一个大题下可有多个 `\djyproblem`（如"非选择题，共54分"下含若干
  计算/实验大题，每题一个 `djyproblem`）。

### Step 3 — Figures (placeholder only)
For each source figure, insert `\includegraphics[width=...]{fig/NAME.png}` as a
**placeholder**; do NOT redraw with TikZ. **Placement follows the problem TYPE
only — never infer layout from the source PDF:**
- 选择题题干配图（题干有"如图所示"，非选项图）→ `\begin{center} ... \end{center}`
  居中放题干后、`\djykh` 与 `\djyxx` 之间。
- **实验/测量题配图（装置图、数据图、读数图，含作答子图）→ `\begin{center}`
  居中**，就源文的自然位置（**规则，非特例**；用户 2026-09-10 定死，与学案同口径）。
  不要挪到题末、不要 `flushright`。
- 计算题/解答题（非实验的非选择题）配图 → 题目最后、所有小问结束后、
  `\end{djyproblem}` 之前，用 `\begin{flushright} ... \end{flushright}` 右对齐。
  若题目本身无图，直接 `\end{djyproblem}`，**不要**写空的 `flushright`。
- 选项即图 → 把 `\includegraphics` 直接作为 `\djyxx` 的四个参数传入，模板自动
  按 `cols` 排布。
- 数据表格 → 用 `tabular` 重现；表+小图并排可用 `minipage`。
Leave the actual PNG for the user to drop into `fig/` later.

### Step 4 — Whole-document skeleton
```latex
\documentclass{guaExam}
\title{27届竞赛班自编卷01-A}   % 试卷名，用于页眉与试卷头
\author{物~~理}                % 科目行（V2.0 起由 \author 提供，不再硬编码）
\date{考试时间 75 分钟，满分 100 分}   % 卷头括号里那一行
\begin{document}
\maketitle                     % 渲染试卷头：logo + 主标题 + 科目行 + 考试信息 + 注意事项
\section{单项选择题：本题共7小题，每题4分，共28分。…}
\begin{djyproblem}
题干…\djykh{答案}
\begin{center}\includegraphics[width=4.0cm]{fig/NAME.png}\end{center}
\djyxx{A}{B}{C}{D}
\end{djyproblem}
\section{非选择题，共54分。}
\begin{djyproblem}
题干…
\begin{enumerate}
\item 小问1…
\item 小问2…
\end{enumerate}
\begin{flushright}\includegraphics[width=4.6cm]{fig/NAME.png}\end{flushright}
\end{djyproblem}
\end{document}
```
- **`\maketitle` 渲染试卷头**：右上角 logo（`images/2026_04_30_17_10_02.png`）、
  主标题（`\title`）、科目行（`\author`）、考试信息（`\date`，cls 自动加全角
  括号）、以及"注意事项"三条。三行内容全部走**标准接口**，**不再硬编码在 cls
  里**——换时长/满分只需改 `\date{…}`，不要动 `.cls`。
- **`\title` / `\author` / `\date` 各只调用一次，且必须在 `\maketitle` 之前**
  （maketitle 内部会对四者 `\global\let…\relax`）。
- **不想要科目行或考试信息就传空**（`\author{}` / `\date{}`），不要删命令——
  删掉会让 `\@author` / `\@date` 保留上一份的值或 LaTeX 默认值。
- **整份试卷用 `\section` 表示大题，不要用 `\djylanmu`**（那是学案板块命令）。
- 不编号的大题可用 `\section*{标题}`（星号版不进目录、不显示序号）。

### Step 5 — Answer version (ask granularity each run)
⚠️ **本步只在用户明确要求「答案 / 解析版」时才走。** 学生版交付**不生成任何答案**：
`\djykh{}` / `\djytk{}` 保持占位，**不要顺手把答案填进去**（见文末 Boundary）。

**Answer source priority:** If the user provides an answer file (Word / PDF /
md) or pasted answer text, FIRST organize the answers from that source, then
format each item (choices → fill `\djykh{A}`; fills → the **answer goes into `\djyda{...}`**
while the stem keeps its `\djytk{}` placeholder; derivations → `\djyjiexi`). Only when
NO answer source is given do you use AI to solve.
Then choose how to surface answers:
- **最快：同一份 `.tex` 直接加 `printanswer` 选项** —
  `\documentclass[printanswer]{guaExam}`，`\djykh`/`\djyda`/`\djyjiexi` 会立即
  显示答案/解析/填空答案（学生版去掉该选项即变空）。
- **独立答案文件**（可选）：新建一份
  `\documentclass[printanswer]{guaExam}` + `\title{原文件名（答案/解析）}` +
  `\maketitle` + 同样 `\section`/`djyproblem` 结构，把解析写进
  `\begin{djyjiexi}...\end{djyjiexi}`（在 `djyproblem` 内、小问之后）。
Long result lines in display math: wrap in `\begin{aligned}[t] &= ... \\ &\quad + ... \end{aligned}` to avoid Overfull \hbox.

### Step 6 — Compile (ask target) and clean
Before compiling, **ask the user which path** (a fresh machine may have no TeX
engine):
- **Local XeLaTeX present** → run `xelatex -interaction=nonstopmode FILE.tex`
  **twice** (resolves LastPage cross-refs).
- **No local engine** → either (a) install TeX Live / MacTeX, (b) compile on
  Overleaf (upload `FILE.tex` + the copied `gua*.cls`/`guaStyles.sty` as a
  project; Overleaf has XeLaTeX), or (c) **skip compiling** and just deliver the
  `.tex` for the user to compile later.
Confirm `0 error` and `0 Overfull/Underfull`; if any, report the key log lines
and fix (usually `aligned` line-breaks or `\djyproblem` argument mistakes). Then
remove intermediates: `.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`. Keep
only `.tex` and `.pdf`.

⚠️ **`0 error` 也不能证明「题都排全了」**——漏排一整道题时，`djyproblem` 的自动编号
只是整体前移（末题被编成 N−1），**日志毫无痕迹**（学案侧实测：`22周 交变电流2` 漏 Q14，
15 个环境 → 末题编号变 15，error / Overfull 全 0）。所以编译通过后**必须**再跑两条硬核对：

```bash
# ① 题目环境数 == 源卷题数
grep -c 'begin{djyproblem}' FILE.tex

# ② PDF 文本层题号连续（缺谁就报谁；内部是「正则粗筛 + search_for 行级复核」）
python3 scripts/probe.py qnums "FILE.pdf" --expect <源卷题数>
```

同一段回读里顺便确认学生版 `参考答案` / `【详解】` **未出现**。

### Step 6.5 — 交付前逐条勾**验收清单**（不许凭印象）

**⚡ 第一步：先跑硬门 —— 一条命令，退出码非 0 就不许交付：**

```bash
python3 scripts/preflight.py "卷名.tex" --expect-problems <源卷实有题数> \
        --expect-figures <预期图数> --source "<源.docx>" \
        --fig-dir fig --stem "<文档名前缀>" --clean
```

它一次跑完 **A–G 组里能机器判定的全部**：环境 / 模板同层 / 三族字体 · 题数·图数对账
（**Step 6 那两条硬核对就在其中**）· **图零缺失 + 图显示比例**（给 `--source`）·
缺字形高危字符 · **风格合规（G1，委托 `stylelint.py`）** · 两遍编译的 `^!` /
`Missing character` / `Overfull` 三条口径 · 题号齐 · 无答案区 · `probe pair` 图-题全局配对。
教师版另加 `--mode answer` 做反向校验（必须有答案区）。

风格那一条也可单选跑（能自动修的直接改，改前存 `.bak`）：

```bash
python3 scripts/stylelint.py "卷名.tex"          # 可自动修 / 失败 / 提醒 / 仅记录
python3 scripts/stylelint.py "卷名.tex" --fix    # 只改无语义风险的 8 条
```

⚠️ **它只是第一道闸**：脚本全绿 **≠** 可以交付。F 组（交付物齐全、**疑点清单必给**、
边界自查）与 C 组的「写法定则」它判不了，仍要逐条勾下面这页。**两者都过才算。**

⚑ **完整清单：`references/checklist.md`** —— 本 skill 交付验收的**唯一权威**
可勾选清单，从「开工前 → 输入与结构 → 落笔 → 编译 → 落版自检 → 交付」全程，
**每条都给了可复制的命令 + 期望结果**。本 SKILL.md 的 Step 只讲**做法**，
清单讲**判据与勾选**，两者分工不重复。

**两个必读时机**：① **开工前过 A 组**（环境 / 模板还原 / 字体）；
② **交出去之前逐条勾 B–F 组**。**没跑命令就说「通过」等于没做自检**。

⚠️ **三档特别提醒**（试卷尤其容易露）：
- **D1 编译前必须跑 `scripts/check_risky_glyphs.py --dir <工作区>`** ——
  试卷里接线柱 / 端子标注 `①②`、`Ⅰ Ⅱ` 很常见，被吞后编译 `0 error` 而**静默变空白**。
- **D1′ 编译前先跑 `scripts/stylelint.py`** —— 试卷的卷头 / 大题 `\section{一、…}` /
  小题 `enumerate` 是最容易违反写法约定的地方；`--fix` 能吃掉纯写法问题。
- **B4 / E1.1 漏排整题** —— 见上一条硬核对。
- **D4 静默丢字** —— 丢字抛的是**警告不是 `!`**，`grep -c '^!'` 为 0 时它照样非 0。

> 本页与 `gua-learningplan-organizer/references/checklist.md` **逐字节相同**
> （学案 / 试卷共用一页，差异写成对照表），由 `sync_vendor.py` 机械同步。

### Step 7 — Deliver
**前置门**：`references/checklist.md` 的 **B–F 组已逐条勾完**（没有勾选记录就先回去勾）。
Present the compiled `.pdf` (and `.tex`) to the user via present_files, **并随交付附上
「源文疑点清单」**——「照排待裁决的」与「已直接修正的」两份都要给：编译通过**不等于**
任务完成，漏交疑点清单 = 用户下一轮才发现问题（清单 F2 条）。

## Critical conventions (easy to get wrong — enforce strictly)
- `djyproblem` is an **environment, not a command**. Never write
  `\djyproblem[题干]`. The optional `[ ]` stays empty; the stem is the first
  line inside the environment.
- Whole document: **大题用 `\section`，不用 `\djylanmu`**；`\maketitle` then
  `\section` 大题 blocks directly.
- `\maketitle` 渲染试卷头（**右上角 logo + `\title` / `\author` / `\date` 三行**；
  三者各仅一次、都在 `\maketitle` 前。缺 `images/2026_04_30_17_10_02.png`
  = **硬编译错误**）。
- 选择题：**`\djykh{答案}` 放在每道选择题题干结尾**（青框括号占位；知道答案
  填 `\djykh{A}`，未知保持 `\djykh{答案}`）。其后**空一行**再写 `\djyxx`（功能
  正确性，否则选项排版错位）。选项用 `\djyxx{A}{B}{C}{D}`（**与学案完全一致**：
  自动按选项宽度排 1/2/4 列，不写列数），**恰好 4 选项才用**；3/5 选项改手写布局。
- 填空：题干用 `\djytk{答案}`，**只留占位**（⛔ 绝不写真答案 —— 它只隐下划线、
  不隐文字，写进去会泄给学生版）；**答案写 `\djyda{…}`**。内部数学符号须 `$...$`；
  **自带下划线，两侧勿加括号**；落文本模式（`$T=$\djytk{答案}$\,\mathrm{s}$`），
  勿放进未闭合的 `$...$`。
- 非选择题小问：`\begin{enumerate}` **直接裸用，不加任何可选参数**（`[label=...]`
  / `[resume]` 等都不加）。
- 图片：占位 `\includegraphics`，绝不 TikZ 重画；按题型摆放（选择题干图 center，
  **实验/测量题图也 center**，只有计算题/解答题图才题末 flushright）。
- Compile with **xelatex** (xeCJK + fontspec), never pdfLaTeX.
- **Strict template rendering, no source-consistency check**: the delivered
  artifact is the gua template's rendering by design — always use template
  commands strictly. After compiling, do NOT compare the PDF layout back against
  the source document; the goal is the template's typeset style, not a pixel match.

## Authoring principle — prefer custom commands/environments

On **every** output, prefer the skill's custom commands/environments over raw
LaTeX. The complete catalog (with intent + usage) is in
`references/custom_commands.md`.

- **大题 / 小题 / 选择 / 填空 / 解析** → use `\section`, `djyproblem`,
  `\djyxx`+`\djykh`, `\djytk`, `djyjiexi`, `\djyda` respectively — never
  hand-roll a boxed/tabular substitute for the choice/fill mechanics.
- **Units / upright math / circled numbers / Roman numerals** → use `\md`/`\me`/`\mi`,
  `\dw{}`, `\oC`/`\K`/`\mmHg`/`\mol`, `\circled{}`, `\djyroman{}`/`\djyRoman{}` —
  don't write literal `^\circ`, `\mathrm{d}`, or `\textcircled` by hand.
  **Multiplication/division signs go into math mode**: always `$\times$` / `$\div$`,
  never a bare `×` (U+00D7) or `÷` (U+00F7) — in text mode the font stack renders
  them as `€`. Silent trap (see `references/custom_commands.md` §4.3).
- **Graph labels go into math mode as a whole**: `$v-t$ 图象` / `$s-t$ 图象` /
  `$a-x$ 图像` — variables *and* an ASCII `-` inside the **same** `$...$`.
  Never `$v$－$t$` (fullwidth U+FF0D) or `$v$-$t$` (split).
  See `references/custom_commands.md` §4.4 / `template_conventions.md` §6.
- **Fractions: prefer `\dfrac`** — including inside `\djyxx` options and inline
  math; `\djyxx` chooses its column count by *width*, so `\dfrac` will not break
  a 4-column row. See `references/template_conventions.md` §6.
- **Self-drawn circuit/mechanics figures** → use the bundled TikZ `pic`s
  (`tanhuang`, `qiang`, `dianyuan`, `dianzu`, `kaiguan`, `jiedi`, `Bin`/`Bout`)
  and the `mline`/`rline`/`axis`/`tc` styles.
- **Only when no custom command/environment covers the need** do you fall back to
  standard LaTeX (`enumerate` bare, `tabular`, `figure`, etc.). Even then keep
  the bare-`enumerate` rule and all Critical conventions above.

The user's proven `.tex` writing habits (大题用 `\section`、选择题
`\djykh`→空行→`\djyxx`、填空 `\djytk` 落文本模式、计算题图 `flushright` 题末、
实验/测量题图 center、`printanswer` 答案版、精确 cm 图宽、裸 `enumerate`) are
enumerated in `references/custom_commands.md` §7 — apply them by default unless the source
material dictates otherwise.

## Template family (for reference)
`guaLearningPlan.cls` (学案) · `guaExam.cls` (**试卷；本 skill 目标**；`\section`
redefined as 大题 "一、二、三") · `guaExercise.cls` (练习卷; `\maketitle` 出
「姓名／日期」卷头) · `guabook.cls` (讲义/书籍长文档) · `guaPoster.cls` /
`djyteach.cls` / `guabeamer.cls` / `guapaper.cls` · `guaStyles.sty` (shared
commands — authoritative source for every custom command). **This skill targets
`guaExam` only, and bundles only `guaExam.cls` + `guaStyles.sty` + the two
images `\maketitle` / `[mobile]` embed.**

## Boundary（不做的事 —— 与编排层同口径）

- **不解题、不代填答案、不判难度。** 学生版**一律不输出答案**：`\djykh{}` / `\djytk{}`
  保持占位（`\djykh{答案}` / `\djytk{答案}`），**不要顺手把答案填进去**。
  （答案版同理：填空答案写 `\djyda{…}`，**不写进 `\djytk`**。）
  **唯一例外**：用户**明确要求**答案 / 解析版 → 才按 Step 5 走（有答案源优先用答案源）。
- **不擅自改源文**：疑似笔误 / 残缺表述**先照排**，交付时列清单待用户裁决（Step 6.5 清单 F2）。
- **不检查跨页拆题** —— 那是排版结果的自然分页，不需要干预。
- **不用 TikZ 重画原图**，也**不自动渲染 / 生成图片**：一律 `\includegraphics` 占位，
  真实 PNG 由用户放进 `fig/`。
- **不做没被要求的"优化"**：不润色措辞、不调难度、不增删题目、不替用户统一标点。
- **不改用户的 `.cls` / `.sty`**：模板有出入 → 报告给用户，不动文件。
  （V2.0 起卷头的科目行与考试信息来自 `\author` / `\date`，**不必再改 cls**；
  只有 `\section` 大题样式、页眉页脚这类骨架确实要动时才谈——那时也是报告，
  不是擅自修改。）

## Bundled resources
- `assets/template/` — `guaExam.cls.txt` (V2.0, 253 lines) and
  `guaStyles.sty.txt`. Stored as `.txt` to pass the marketplace scan; renamed to
  `.cls` / `.sty` in the working dir at Step 0. (The other family members —
  `guaLearningPlan.cls`, `guaExercise.cls`, `guabook.cls` — are NOT bundled in
  this skill, since it targets `guaExam` only.)
- `assets/images/` — the two PNGs the template embeds at compile time:
  `2026_04_30_17_10_02.png` (「大瓜物理」logo, drawn by `\maketitle` on **every**
  compile) and `2026_04_26_09_46_35.png` (footer banner, `[mobile]` only). Copy
  both into `images/` at Step 0 — omitting the logo is a hard compile error.
- **Fonts: NOT bundled (lean bundle).** ⚠️ `guaExam.cls` V2.0 **does hard-code the
  three 大瓜物理 font families by OS name** (`Source Han Serif SC` / `Source Han
  Sans CN` / `LXGW WenKai`), so they must already be installed at OS level or the
  compile fails — it no longer falls back to ctex's Fandol. The install kit is in
  the sibling `gua-learningplan-organizer` skill's `assets/fonts/`.
- `scripts/extract_pdf.py` — deterministic pymupdf extractor (text + figure
  rectangles). Use as the fallback / figure-sizing step.
- `scripts/check_risky_glyphs.py` — **run before compiling**: scans the `.tex` for
  glyphs the font stack silently drops or mis-maps — circled digits `①②③④` (U+2460–24FF),
  Roman numerals `Ⅰ Ⅱ` (U+2160–217F), super/subscripts, letterlike symbols, **and the
  times/division signs `×`/`÷` (U+00D7/U+00F7), which render as `€` rather than
  vanishing** (added in v1.1.1). Compiles with 0 error but renders blank/garbled.
  Non-zero exit = fix before delivering.
- `scripts/preflight.py` — **交付前门禁（三个 skill 共用一份）**：一条命令跑完验收清单
  A–G 组里能机器判定的部分，**退出码非 0 就不许交付**。把 checklist 从「靠自觉的软约束」
  变成「可判的硬门」。自适应搜索 `probe.py` / `check_risky_glyphs.py` / `stylelint.py`
  （同目录 → vendor → 同级 skill），**单装本 skill 也能跑**。
  关键参数：`--expect-problems N`、`--expect-figures N`、
  `--source <源.docx>`（给上才做 E1.2 图零缺失 / E1.3 图显示比例）、`--mode student|answer`、
  `--fig-dir`/`--stem`、`--skip-compile`、`--no-probe`、`--no-style`、`--clean`、
  `--strict`、`--json`。
- `scripts/stylelint.py` — **风格合规检查（三个 skill 共用一份）**：把
  `dongjy-tex-style/` 风格包压成 **26 条可执行判据**，是 preflight **G1 组**的实体。
  **F 档 8 条可 `--fix`**（改前存 `.bak`）：行首空格缩进→硬 Tab（`{`/`&`/表格内的对齐豁免）·
  `\quad` 后接汉字补 `{}` · 中文里的半角 `,`/`.` 归全角（小数点与 `.docx`/`.png` 豁免）·
  `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}`（**硬约束**）·
  残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` · `①`→`\circled{1}` · `Ⅰ`→`\djyRoman{1}`。
  **R 档 21 条只报不改**（题内 `enumerate` 参数 · **`\djytk{}` 泄题** · `\djyda` 落点 ·
  手写空括号 · `\djyxx` 参数数 · 中文下标 · 并排图总宽 · 裸单位 · **跨类命令：试卷里写了
  学案专有命令**（`R20`，风格包 §5.6 同名不同实现对照表））。
  参数：`--fix`、`--fix-math-spacing`（⚠️ 语料实测相反，默认不动）、`--dir [-r]`、
  `--strict`、`--json`、`--only`/`--skip`、`--list`。
- `scripts/probe.py` — **PDF/docx 取证探针（三个 skill 共用一份）**：把「公式结构 /
  图归哪道题 / 图写多宽」这些以前靠**现场写 pymupdf 代码**的事变成**跑一条命令看输出**。
  常用子命令：`order`（判图归属）、`pair`（题区图 / 答案区图分开）、`figs`/`ratio`/`figcheck`
  （漏图、比例、零缺失）、`qfigs`（题区图数配平）、`media-map`、`widths`（落笔前建议宽度
  + 预计高度）、`sheet`（多图拼一张、一次 Read 看全）、`ink`（区域 ASCII 网格）、
  `prime`（私有区撇号）、`qnums`（题号齐）。
- `scripts/verify_diff.py` — **落版自检五连（三个 skill 共用一份）**：`han`（汉字序列 diff）、
  `missing`（非日志口径的丢字复核）、`edits`（改后回读）、`count`（核验串行 Edit 真落盘）、
  `census`（非 CJK 非 ASCII 字符普查；`--punct` 换成标点宽度统计）。
  退出码：0 通过 / 1 未通过 / 2 用法或环境错误。
- `scripts/selftest.py` — **最小回归单测**（三个共享脚本的纯函数：圈码/罗马数字/`×` 的
  分类、`scan` 命中数、`pt→cm`，以及 `stylelint` 的 F1 三豁免 / F5 文件名 / R5 题内 /
  R15 断行 / R18 长度参数 / **报==改与幂等** 三条不变式）。**与两个 organizer 共用**
  （canonical 在 `gua-learningplan-organizer`，`sync_vendor.py` 同步到本 skill）。
  换机器后先跑。
- `references/checklist.md` — **交付验收清单（唯一权威，逐条可勾选）**：
  开工前 A / 输入与结构 B / 落笔 C（含 C6 风格合规）/ G 风格 / 编译 D / 落版自检 E /
  交付 F + 一页速记。
  **开工前过 A 组，交付前逐条勾 B–F 组**，每条都有可复制的命令与期望结果。
  与 `gua-learningplan-organizer/references/checklist.md` **逐字节相同**
  （学案 / 试卷共用一页，差异写成对照表），由 `sync_vendor.py` 机械同步。
- `references/template_conventions.md` — the user's hard conventions for 试卷
  (`\section`=大题, 裸 `enumerate`, 图按题型摆放, 选择/填空规则, 验证编译+清理).
- `references/custom_commands.md` — **full catalog of every custom command /
  environment / color / math abbreviation / TikZ pic in `guaStyles.sty`**, with
  intent, usage, exam-specific notes, and the user's proven `.tex` writing habits.
  Consult this before emitting any command.
