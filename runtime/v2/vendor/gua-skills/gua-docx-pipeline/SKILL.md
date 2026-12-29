---
name: gua-docx-pipeline
description: 'Orchestration entry point that turns one or several Word documents (.docx) into finished gua LaTeX documents in a single run: extract body images, stage them into the working directory fig/, read the docx text directly from OOXML, recover ALL formulas (Word-native OMML / MathType OLE / image-encoded) via a strict source cascade — same-name PDF first, else ask the user for one manual Save-As, else render the docx-embedded formula metafiles to PNG and transcribe visually — then build a verified figure-to-problem mapping, hand off to the gua template skill for typesetting, xelatex compile and clean up, and finally run a source-level / render-level / PDF-level acceptance checklist. Triggers include "把这份 word 整理成学案", "word 转 gua 学案", "docx 一条龙整理", "提取图片并整理成学案", "把 word 的图片和正文一起排版", "word2tex 全流程", or whenever the user supplies a .docx together with a request to produce a gua 学案/试卷/周测卷/练习卷 and does not want to run the atomic skills by hand. Use it INSTEAD of manually invoking docx-image-extractor and gua-learningplan-organizer in sequence. It is a thin SOP layer: it owns only the seams (figure staging, source-of-truth choice, formula recovery cascade, figure-to-problem mapping, per-type figure alignment) and delegates all template conventions to the atomic skills. STRUCTURE — READ THIS FILE FIRST: it is the main SOP and holds only the decisions, the command lines and the pre-delivery acceptance checklist. The deep technique catalogs (formula-recovery cascade, the figure-to-problem mapping toolbox 5a/5a′/5a-补1-16, typesetting policy, rework procedure) and their empirical case notes live in references/*.md and are read ON DEMAND — every step in the main SOP states exactly when to open which reference, so do NOT read the references up front.'
version: 3.5.0
author: 大瓜物理
description_zh: gua 学案流水线编排入口。一份或几份 .docx 进来（可附同名 PDF），一次跑完：提取正文图片 → 落到工作区 fig/ → OOXML 直读正文 → **按优先级瀑布恢复公式（PDF 视觉 → 请用户另存一次 → 渲染 docx 内嵌位图兜底，覆盖 Word 原生/MathType/图片三种编码）** → 建图-题映射表 → 排版编译清理 → 跑落版验收清单。**自包含**：内置 `vendor/` 镜像了三个原子 skill（提图 / 学案 / 试卷）的脚本与规范，**只装这一个 skill 就能全流程跑通**；三个原子 skill 保持独立可用，且仍是规范的权威源。**结构**：本 SKILL.md 是主线（决策 / 命令 / 验收清单），技法全谱与实证案例在 `references/` 五份分册，**按需读取**，不要开局通读。
description_en: 'One-shot orchestration pipeline from one or several .docx files (optionally with same-name PDFs) to finished gua LaTeX documents — extract images, stage into fig/, read OOXML text, recover formulas through a strict cascade (PDF visual read → one manual Save-As request → render docx-embedded formula metafiles as a fallback, covering Word-native, MathType and image-encoded formulas alike), verify the figure-to-problem mapping, then typeset, compile, clean up and run the acceptance checklist. SELF-CONTAINED: it bundles a vendor/ mirror of the three atomic skills it orchestrates (image extractor / learning-plan / exam), so installing this single skill is enough; the atomic skills remain independently usable and stay the authoritative source of the conventions. STRUCTURE: this SKILL.md is the main SOP plus acceptance checklist; technique catalogs and case notes live in references/ and are read on demand.'
agent_created: true
---

# gua Word→LaTeX 流水线 (gua docx Pipeline)

> ## 读法（先读这三行，别跳过）
>
> - **本文件是主线 SOP**，只装**决策 / 命令 / 摘要**，约 590 行，**从头读到尾**。
> - ⚑ **验收清单已独立成页 → `references/checklist.md`**。它是**唯一**的完整可勾选清单，
>   覆盖「开工前 → 输入侧 → 公式与图 → 编译 → 落版自检 → 交付」全程。
>   **两个必读时机**：① **开工前过 A 组**（确认环境与模板）；② **交出去之前逐条勾完 B–F 组**。
>   **不许凭印象勾** —— 没跑命令就说"通过"等于没做自检。
> - **技法全谱与实证案例在 `references/` 其余五份分册** —— **不要开局通读**。
>   主线每一步末尾都有 `→ 详见 references/…` 一行，**只有走到那一步、或那一步出异常时才展开**。
> - 分册索引见下节；不确定读哪份就先看那张表。

## Purpose

把**几份 .docx**（通常是 1–2 份）各自一路送到**成品 gua LaTeX 文档**，一次跑完，
中间不需要用户手工 @ 两个 skill、手工拷图片、手工贴片段。

这个 skill 是**编排层（薄 SOP）+ 自包含发行包**。它只拥有五道**接缝**：

1. 图片**落点**（提取产物在 `<docx同名目录>/fig/`，学案要求 `<工作区>/fig/`）
2. **文本源**选择（docx OOXML 直读 > PDF 文本层）
3. **公式缺口**（公式在 Word 里可能是**原生 OMML / MathType OLE / 图片**三种编码，`w:t` 里**全部消失**；按 **PDF 优先 → 请用户另存一次 → docx 内嵌位图渲染兜底** 的瀑布取源）
4. **图-题映射**（提取序号按 `word/media/` 文件名字典序排，**不是**题目序；归属以 **docx 文档结构**为基准，但**浮动图的锚点段落会整体提前一题**，须用 PDF 实测 y 坐标回正）
5. **图片对齐**按题型二次判断（提取片段默认全 center；实验/测量题保持 center，
   只有**计算题/解答题**才改 flushright）

模板命令规范、字体、编译清理的**细则仍归原子 skill**；但本 skill 通过 `vendor/`
把它们的脚本与规范**镜像进来**，所以**只装这一个 skill 即可跑通全程**。

## 分册索引（不确定读哪份就查这张表）

| 分册（`references/` 下） | 内容 | 什么时候读 |
|---|---|---|
| ⚑ `checklist.md` | **交付验收清单（独立成页，唯一权威）**：开工前 A · 输入 B · 公式与图 C · 编译 D · 落版自检 E · 交付 F + 一页速记 | **开工前过 A 组**（环境/模板）；**交付前逐条勾 B–F 组**。主线 Step 7.4 与 Step 8 都指回本页 |
| `step1-3-input.md` | Step 1 提图 / 2 搬图 / 2b 半角 `~` / 3 正文直读 + **3a run 级斜体与上标** | 每次开工都过一遍；**3a 是高频丢分点**（不读就会整份排成正体） |
| `step4-formula.md` | Step 4 公式恢复全谱：**P0 / P1 / P1′ / P1″ / P1‴ / P2 / P3** + 完整性校验 | 正文/选项里有公式、且主线的优先级导航表判定需要取源时 |
| `step5-figmap.md` | Step 5 图-题映射全谱：**5a / 5a′ / 5a-补1–16 / 5b / 5c** | **每次必读 5a 主键与 5a-补3c**；其余按编号跳读 |
| `step6-typeset.md` | Step 6 排版全谱：内容自检 5 条 · 标点统计 · **A/B 档政策** · 数学写法 · 选项图列数实测 | 落笔前做内容自检、需要 A/B 档判据、或遇到标点/写法取舍时 |
| `step7-verify-rework.md` | 落版自检**详解**（题号陷阱 / 汉字序列 diff / 丢字两条路径的完整代码）· 7.5 返工 · 7.6 图内字形替换 | `checklist.md` 的 E 组报异常、要跑具体代码时；用户裁决疑点要返工时读 7.5 / 7.6 |

## When to use

- 用户给**一份或几份** `.docx`（作业 / 讲义 / 试卷 / 周测卷 / 练习卷），要求整理成 gua 文档。
  **多份时逐份独立跑完整流水线**（每份各自出 `.tex` + `.pdf`），**不要**合并成一份文档；
  图片落同一个工作区 `fig/` 没问题——文件名自带文档名前缀（`<docx名>_NN.png`），不会撞名。
- 用户给 `.docx` + 同名 `.pdf` —— **这是最优输入**：docx 出正文，PDF 补公式、核版式。
- 用户明确说「一条龙」「顺便把图也提了」「别让我分两步」。
- **环境里只装了本 skill、没装三个原子 skill** —— 没关系，本 skill 自包含
  （`vendor/` 内有等价镜像），照常走完整条流水线。

**不要用**（直接走原子 skill 更省事）：
- 输入是 PDF / md / IMA 链接，没有 docx → 走 `gua-learningplan-organizer`。
- 用户**只要**提图、不要排版 → 走 `docx-image-extractor`。
- 用户已自己提好图、只让排版 → 走 `gua-learningplan-organizer`。

注意：上面只按**任务类型**判断，跟原子 skill 装没装无关——没装原子 skill 时，
那几个任务在 `vendor/` 里也有等价副本，只是少了图-题映射等编排接缝。

**只给 docx、没有 PDF 时**：先跑 Step 3 的公式盘点。只要盘出公式（三种编码任一），
就按 **Step 4 的优先级瀑布**取源——先问用户能否另存一次 PDF（拿不到也不要阻塞），
否则直接跑 `scripts/formula_fallback.py` 渲染 docx 内嵌位图兜底。**绝不猜公式**。


## 运行前提（换机器 / 换模型前先过一遍）

| 项 | 要求 | 缺了会怎样 |
|---|---|---|
| **Agent 能力** | 必须能**执行 shell + Python**。本流水线的图-题映射、公式坐标重建、编译自检**全部靠脚本** | 纯对话模型只能照抄排版片段，Step 1/5/7 三步整体落空，且**不会自知** |
| Python | ≥ 3.9（仅用 `pathlib` / f-string，无 3.10+ 语法） | 语法 / 导入错误 |
| `pymupdf` | **必需** —— `probe.py`（全部子命令）、`map_figures.py` 与 Step 4/5 全部坐标法 | `ModuleNotFoundError: fitz` |
| `Pillow` | **必需** —— 提图、`probe.py pair` 全量配对 | `ModuleNotFoundError: PIL` |
| `xelatex` | **必需** —— TeX Live / MacTeX，需 `ctex` | Step 7 无法编译 |
| `wmf2gd` | 可选，仅「无 PDF 兜底路径」用；缺时 `formula_fallback.py --fetch` 自动取到 `~/.cache`（**不装系统**） | 只给 docx 且公式为 MathType 时卡住 |
| 中文字体 | 思源宋体 / 思源黑体 + 霞鹜文楷；整包分发用 `--with-fonts` 带 `assets/fonts/` | **最阴的一条**：编译 0 error，但输出空白/方块（xeCJK 对缺字形是静默丢字） |

```bash
python3 -m pip install pymupdf pillow     # Python 侧一次装齐
python3 scripts/selftest.py               # 脚本导入冒烟 + 打包规则自检
```

> **换机器后第一件事**：`sync_vendor.py --check`（内置镜像没漂移）+ `selftest.py`（脚本可导入）。
> 两步 5 秒，省掉后面全部返工。


## 原子 skill 的内置镜像（`vendor/`）

本 skill **自包含**：`vendor/` 内镜像了三个原子 skill 的脚本与规范，
所以**只安装 gua-docx-pipeline 就能跑完整条流水线**，不必再单独装它们。

| 角色 | 内置镜像 | 权威源（若已安装，优先用） |
|---|---|---|
| 提图引擎 | `vendor/docx-image-extractor/` | `~/.workbuddy/skills/docx-image-extractor/` |
| 学案排版 | `vendor/gua-learningplan-organizer/` | `~/.workbuddy/skills/gua-learningplan-organizer/` |
| 试卷排版 | `vendor/gua-exam-organizer/` | `~/.workbuddy/skills/gua-exam-organizer/` |

镜像内原子 skill 的 `SKILL.md` 改名为 **`GUIDE.md`**——防止被 skill 加载器
当成重复的独立 skill 扫到。原子 skill **保持独立可触发**，本 skill 不删不改它们。

**路径解析规则（三态，按序判断）**：

1. `~/.workbuddy/skills/<原子 skill>/` 存在 → **优先用它**（权威源，用户可能刚手工更新过）
2. 不存在 → 用 `vendor/<原子 skill>/`（单装场景）
3. 两处都没有 → 停下报错，提示跑 `scripts/sync_vendor.py`

排版阶段**必须实际读取**解析到的**原子 skill**的
`<原子 skill>/references/template_conventions.md` 与 `<原子 skill>/references/custom_commands.md`
后再落笔，不要凭记忆写模板命令；
单装时读 `vendor/<原子 skill>/references/...`（内容等价）。

### 同步与漂移体检

`vendor/` 是副本，会随原子 skill 更新而**过期**。规律：

```bash
# 体检：vendor 是否仍等于已装的原子 skill（只读，秒级）
python3 scripts/sync_vendor.py --check

# 重新同步（原子 skill 更新后跑这个）
python3 scripts/sync_vendor.py

# 连 112 MB 字体一起镜像 → 真·零依赖，可整包分发给别人
python3 scripts/sync_vendor.py --with-fonts
```

**默认不镜像 `assets/fonts/`**（112 MB，三个 skill 的体积大头）：目标机器通常已装同款
系统字体（思源宋体 / 思源黑体 / 霞鹜文楷），或工作区自带 `fonts/`；
只有要**打包发给别人**时才用 `--with-fonts` 生成全量自包含版。

每次同步写 `vendor/MANIFEST.json`（逐文件 sha256 + 源 skill 版本号）。
**开工前顺手跑一次 `--check`**：报「已漂移」就先同步再干活，
或明确按已装原子 skill 的最新版执行——别拿过期副本排版。

## 自带脚本

| 脚本 | 作用 | 关键参数 |
|---|---|---|
| **`scripts/probe.py`** | **取证探针 —— 15 个子命令，本流水线最常用的工具**。PDF 侧：`order`（按 y 排题号/选项/图框；`--all-blocks` 连文字块 x0..x1）、`chars`（文字坐标表）、`ink`（区域渲染成 ASCII 网格；`--png` 可吃图）、`vec`（分数线/根号）、`pair`（全页图-文件配对）、`figs`（内嵌图清单+答案区分区）、`ratio`（宽高比清单，源↔成品终检）、`prime`（私有区撇号）、`qnums`（题号连续，含 `search_for` 复核）。docx 侧：`census`（公式编码普查）、`media-map`（媒体↔fig md5 配平）、`qfigs`（逐题数 ⟦图⟧）、`figcheck`（图零缺失+显示比例）、`widths`（**落笔前的建议宽度 + 预计高度**，docx 显示宽 × 0.8 并封顶）、`sheet`（拼版）。**判公式结构、定图归属、定图宽、数图/题一律先跑它，不要现场再写 pymupdf 代码**（现场写的代码每个模型都会写出点不一样的东西，这正是出错之源） | `python3 scripts/probe.py <子命令> -h` 看每个的判读口诀。高频用法：<br>`census "<源.docx>"`<br>`qfigs "<源.docx>"`<br>`widths --src "<源.docx>" --fig-dir fig --stem "<文档名>"`<br>`chars <pdf> --page N --kw "匝数比" --dy 12`<br>`ink <pdf> --page N --bbox x0,y0,x1,y1`<br>`pair <pdf> --fig-dir fig --stem "<文档名>"`<br>`order <pdf> --all-blocks`<br>`sheet --fig-dir fig --stem "<文档名>"` |
| **`scripts/verify_diff.py`** | **落版自检五连（固化 step7 与 template_conventions 里几段现写代码，全部并入本节）**。`han` 汉字序列 diff（查漏字/漏句，清单 E3.5）；`missing` 丢字复核（非日志口径的字符级第二枪，清单 E2.1）；`edits` 改后回读（去空白归一化 + 正反串配对，Step 7.5 第 4 条）；`count` **tex 正反串计数**（核验「串行 Edit 是否真的都落盘」，Step 7.5 第 2 条）；`census` 字符普查（非 CJK 非 ASCII 全表；`--punct` 换成标点宽度统计）。**三个 skill 共用一份** | `han --src <题区.txt> --tex <tex> [--min-ratio 0.97] [--drop 词…]`<br>`missing --tex <tex> --pdf <pdf>`<br>`edits --pdf <pdf> --new "<应存在串>" --old "<应无串>"`<br>`count --tex <tex> --new "<应 >=1>" --old "<应 ==0>"`<br>`census --text <题区.txt> [--punct] [--all]` |
| `scripts/map_figures.py` | **图 → 题权威映射（5a′）**：按段落顺序数遍所有 drawing（含 `wp:anchor`），经 `r:embed` 解回 media 名 | `python3 scripts/map_figures.py "<源.docx>"` |
| `scripts/formula_fallback.py` | **无 PDF 时的公式兜底**：把 docx 内嵌公式渲染成 PNG。MathType（`w:object`）→ 取 WMF 回退图用 `wmf2gd` 渲染；图片式公式（小 `wp:inline`）→ 直接导出原图；Word 原生（`m:oMath`）→ 登记位置 + 导出 `m:t` 文本提示 | `-o <目录>`、`--fetch`（缺 `wmf2gd` 时自动 `brew fetch` 到 `~/.cache`，**不装系统**）、`--wmf2gd <路径>`、`--maxwidth`、`--upmin` |
| `scripts/mtef_extract.py` | **MathType 公式字符级真值**：解析 docx 的 MathType OLE（CFB → `Equation Native` 流），dump 公式字符序列（ASCII 可见 + 其余 `\xNN`），用于 PDF 文本层存疑时确认「某符号到底在不在」（如度数符号 °）。仅标准库，无第三方依赖 | `<docx>`、`--keyword <正文关键词>`（只 dump 含该词的段落） |
| `scripts/swap_glyph_in_figure.py` | **图内字形替换**（Step 7.6）：配图里画的符号与题干不一致时（题干 α / 图里 θ），擦旧字形 → 同字体按正确 x-height 比例渲染新字形 → 按基线贴回；自动备份 + 4× 预览 | `--image`、`--roi x0,y0,x1,y1`、`--old`/`--new`、`--at x,y`（推荐）、`--font`、`--preview` |
| `scripts/sync_vendor.py` | **内置镜像的同步与漂移体检**：把三个原子 skill 的脚本/规范镜像进 `vendor/`，或 `--check` 比对是否仍一致。**兼管跨 skill 共享文件**（`SHARED_FILES`：`probe.py`、`preflight.py`、`stylelint.py`、`verify_diff.py`、`check_risky_glyphs.py`、`extract_pdf.py`、`selftest.py`，以及两个 organizer **共用**的排版验收清单 `references/checklist.md`）——canonical → consumers 单源复制，杜绝多份拷贝漂移 | `--check`（只读体检）、`--with-fonts`（连 112 MB 字体一起镜像）、`--skills-root`、`--dest`、`--force` |
| **`scripts/preflight.py`** | **交付前门禁 —— 一条命令跑完清单 A–G 组，退出码非 0 就不许交付**。把 `references/checklist.md` 从「靠自觉的软约束」变成「可判的硬门」：A 环境/模板同层/三族字体 · B 题数·环境配对·图数·档位开关 · **E-1 源码层：图零缺失 + 图显示比例** · C 缺字形高危字符 + `\djyproblem[题干]` 误用 · **G 风格合规（委托 `stylelint.py`）** · D 两遍编译 + `^!`/`Missing character`/`Overfull` 三条日志口径 · E 题号连续·无答案区·probe 图-题全局配对。**三个 skill 共用一份**（自适应搜索 `probe.py` / `check_risky_glyphs.py` / `stylelint.py`，单装也能跑） | `--expect-problems N`（**强烈建议给**：源卷实有题数，不给则 B1/E1 跳过）、`--expect-figures N`、`--source <源.docx>`（给上才做 E1.3 显示比例）、`--mode student\|answer`、`--fig-dir`、`--stem`、`--skip-compile`（复检已有 PDF、不重编译）、`--no-probe`、`--no-style`、`--clean`、`--strict`（SKIP 也算失败）、`--json` |
| **`scripts/stylelint.py`** | **风格合规检查 —— 把 `dongjy-tex-style/` 风格包压成 26 条可执行判据，能 `--fix`**。F 档 8 条自动修：`F1` 行首空格缩进→硬 Tab（`{`/`&`/表格内的对齐豁免）· `F4` `\quad` 后接汉字补 `{}` · `F5` 中文里的半角 `,`/`.` 归全角（小数点与 `.docx` 文件名豁免）· `F6` `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}`（**硬约束**）· `F7` 历史残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` · `F8` `①`→`\circled{N}`、`Ⅰ`→`\djyRoman{n}`。R 档 21 条只报不改（`R5` 题内 `enumerate` 可选参数 · `R7` **`\djytk{}` 泄题** · `R8` `\djyda` 落点 · `R15` 并排图总宽 · `R18` 裸单位 · `R20` 跨类命令…）。**三 skill 共用一份** | `--fix`（改前存 `.bak`）· `--fix-math-spacing`（⚠️ 连 F2/F3 一起改，语料实测相反，默认不动）· `--dir <工作区> [-r 递归]`（整册书稿的 `.tex` 在 `ch/*/sec/` 下，要 `-r`）· `--strict` · `--json` · `--only`/`--skip` · `--list` |
| `scripts/selftest.py` | 打包/同步规则单测 + 脚本导入冒烟（含 `verify_diff.py` 与 `stylelint.py` 的纯函数：汉字骨架/剥 tex/去空白/差异块、F1 三豁免、F5 文件名、R5 题内、R15 断行、R18 长度参数、报==改/幂等）+ `SHARED_FILES` 断言（无参数） | — |

> `qmap.py` / `pdf_image_info.py` 的功能**已全部并入 `probe.py`**，仅保留作向后兼容，新流程不要用。

`formula_fallback.py` 产出 `formula_contact_sheet.png` + `formula_manifest.md` + 逐张
`formula_NNN_pNNN_*.png`，清单里用 `⟦#N⟧` 标出公式在**句子中的原位**。
实测 2.3：72/72 全部渲染成功，0 失败。

## Workflow（主线）

> 每步只给**要做什么、跑什么命令、判据是什么**。标了「→ 详见」的地方才去翻分册。

### Step 1 — 提图，落到**源 docx 同目录**

```bash
# <EXTRACTOR> 按三态规则解析：优先 ~/.workbuddy/skills/docx-image-extractor/，
# 未安装则用 <本 skill>/vendor/docx-image-extractor/
python3 \
  "<EXTRACTOR>/scripts/extract_docx_images.py" \
  "<源.docx>" -o "<源.docx 所在目录>" --align center --json > /tmp/_extract.json
```

- `-o` 指到**源 docx 所在目录**（脚本会自动再建一层 `<docx同名目录>/`，内含 `fig/` +
  `_图片预览.html`）。中间产物与源文件同处，**工作区只留 `.tex` + `.pdf` 交付物**——
  用户明确在意工作区整洁，别把提取目录留在工作区。
- `--json` **顺手产出 Step 5 要的归属表**（`seq/file/doc_order/stem_no/i_in_para/width_cm/snippet`），
  **不要**为了拿这张表再跑一遍脚本。`/tmp/_extract.json` 是临时文件，不进交付物。
- PDF 在本流水线里只干三件事：**公式恢复**（Step 4）、**版式核对**、**图-题映射的交叉校验**（Step 5）。
  **不要**用 PDF 替代 docx 取正文。

→ 详见 `references/step1-3-input.md`（提图三态解析、路径口径、`--json` 全字段释义）

### Step 2 — 把图片搬进工作区 `fig/`

```bash
cp "<源目录>/<docx同名目录>/fig/"*.png "<工作区>/fig/"
```

`guaStyles.sty` 的 `\graphicspath` 含 `fig/`，所以 `\includegraphics` 里**只写文件名、不写路径**。
同名文件已存在时**不要静默覆盖**——先比对，有冲突就问用户。

### Step 2b — ⚠️ 主文件名含**半角 `~`**（U+007E）必须先改**全角 `～`**（U+FF5E）

用户周测源文件名常用 `~` 表周次范围（`04周 01~03周滚动测试1` 等）。**半角 `~` 在 TeX 里是
active character**，`.tex` **主文件名**里含它会让 xelatex 直接报
`! I can't find file \`"04周 01"'` 并 Emergency stop。**引号包裹、空格转义、python 传参数列表
都救不了**（三种方式 2026-09-11 实测全失败）。

**解法**：开工时把工作区这**三处**的 `~` 统一换成**全角 `～`（U+FF5E）**：
① `.tex` 主文件名；② `fig/` 里所有该前缀图片名；③ `.tex` 内容里的图片引用与 `\title{}` 里的 `~`。
改完核对：`ls` 应显示全角，且 `fig/` 下无残留半角 `~` 的该前缀图。

→ 详见 `references/step1-3-input.md`（完整报错形态与「别混淆：`\includegraphics` 内部的 `~` 无害」）

### Step 3 — 读正文 + 公式盘点（OOXML 直读，这是权威文本源）

```bash
python3 scripts/read_docx_text.py "<源.docx>"
```

图片节点的位置也从 `document.xml` 的段落顺序读出来（正文里每张图留一个 `⟦图⟧` 标记），
用来确认「这张图紧跟在第几题之后」。

**逐题数 `⟦图⟧`**（定题区应有图数的**最快判据**，5a-补6）也是同源的一条命令：

```bash
python3 scripts/probe.py qfigs "<源.docx>"
```

**同一遍必须做公式盘点**（决定 Step 4 走哪条路）——三种编码都要认：

| 节点 | 含义 | `w:t` 里 | 处理 |
|---|---|---|---|
| `m:oMath` / `m:oMathPara` | Word 原生公式（OMML） | 消失 | 计入 N，走 Step 4 |
| `w:object`（内含 `o:OLEObject ProgID="Equation.DSMT4"`） | **MathType 公式** | **彻底消失**，只剩 WMF 回退位图 | 计入 N，走 Step 4 |
| `wp:inline` / `wp:anchor` | 题图 **或图片式公式** | 消失 | 高度 <0.6cm 或（宽<3cm 且高<1cm）→ 计入 N，归 Step 4；否则走 Step 1 提图 |

**三种形式可能在同一份文档里共存**，不要假设「只会有一种」。

⚠️ **只读 `w:t` 会丢掉 run 级格式**——斜体与上标是 `w:rPr` 属性、不在字符里。
不查就会把 `从C到D` / `位移为x1` / `1m/s2` 整份排成正体。**落笔前必须先处理这一步**。
加一个开关即可拿到格式标记（斜体 `~x~` / 上标 `^x^` / 下标 `_x_`），**不要现写判定代码**：

```bash
python3 scripts/read_docx_text.py "<源.docx>" --mark-runs
```

（默认**不加**标记 —— 纯文本输出要拿去跑汉字序列 diff，混进 `~ ^ _` 会污染骨架；
两个用途各用各的开关。）

→ 详见 `references/step1-3-input.md`（3a 判据、仪器正体 vs 物理量斜体的区分、中文下标写法）

### Step 4 — 公式恢复（**优先级瀑布**）

**为什么必须处理**：Word 里的公式有三种互不相同的编码，`w:t` 里**一律读不出**。
而且 **PDF 文本层对图片式公式是静默失败**（读不出 ≠ 不存在），所以文本层只降级为
**字符级交叉校验**，不作主路径。

**先做一次「公式编码普查」（10 秒，决定后面走哪条路）—— 跑固化好的命令，别现写**：

```bash
python3 scripts/probe.py census "<源.docx>"
```

它按**开标签**数 `m:oMath` / `m:f` / `w:object` / `o:OLEObject` / `v:imagedata` /
`wp:inline` 等，并直接给结论。旧内联版是 `open(...).count('wp:inline')`（连 `</wp:inline>`
一起数、结果翻倍），已弃用。

| 序 | 走法 | 何时用 | 成本 |
|---|---|---|---|
| ① | **P0** MTEF 精确确认 | 源 docx 有 MathType OLE 时**先跑它**：10 秒拿字符级真值，希腊字母 / 度数 / 括号一次到位。⚠️ `mtef_extract.py` 吐的是**原始 `\xNN` 记录流**（不是可读字形串），必须对着 `references/step4-formula.md` 的「MTEF 字符记录速判」表解码（`\x88 D`→数字、`\x83T`→`T`、`\x02\x00\x82X`→标点/运算符）——不查表会以为脚本坏了 | 1 条命令 + 1 次查表 |
| ② | **P1** PDF 视觉读取 | 模型视觉可用 | 渲染 + `Read` |
| ③ | **P1″** 免视觉快刀 | 视觉不可用 → 先试 TeX Input Language / MT Extra 私有区映射 | 1 段代码 |
| ④ | **P1′** 坐标重建 | 上两步没覆盖到的 | 1 条 `probe.py chars` |
| ⑤ | **P1‴** 区域墨迹渲染 | 分式上下 / 根号范围 / 括号跨度拿不准时的**终极手段** | 1 条 `probe.py ink` |
| — | **P2** 请用户另存一次 PDF | 只有 docx；**脚本自动另存必被沙箱拦死** | 1 句询问（**不阻塞**） |
| — | **P3** 渲染 docx 内嵌位图 | 用户不方便另存 / 无 PDF | 1 条命令 |

⭐ **每一步拿到确定答案就停，不必走完。** 另有两条免费外挂：
- **同一公式在「题干」与「详解」里各出现一次** → 去答案区用同一套坐标法再读一遍，两者一致才落笔；
- **完整性校验**：docx 侧先数出公式位置下界 `N` = `m:oMath` + `w:object` + 疑似图片式公式，
  **转写数量必须 ≥ N**，并逐题确认选项 `A．B．C．D．` 无空缺。

**铁律**：
- 数量级指数（`10^n`）与 CJK 上下标**最易被低 dpi 读错**，必须高 dpi 或直接读 MTEF；
- `√` **从不进文本层**（是填充多边形），「没看到 √」**绝不等于**源文没有根号；
- **MTEF 落 `( )` 就照原样保留**，别按数学惯例"化简"掉；
- **绝不猜公式**；文本层与 MTEF 都没有的字符 → 判为源稿缺，**先照排 + 交付点明待裁决**。

→ 详见 `references/step4-formula.md`（P1 的核验粒度与三类低 dpi 陷阱、P1′ 坐标判据表、
P1″ 的 PUA 映射表与 MTEF 字节表、P1‴ 的判读口诀与实证、P2 的四次失败记录、P3 产物三件套）

### Step 5 — 建图-题映射表（**强制，不可跳过**）

**严禁按 `_01.._NN` 序号直接配对题目**——序号来自 `word/media/` 的**文件名字典序**
（Word 保存时的内部命名），与图片在文档里出现的先后无关。

**每次必做的四步**：

1. **`--json` 表**（Step 1 已产出）——先用 `stem_no` / `i_in_para` / `width_cm` 粗定归属。
   `stem_no` 只是**启发式**，多板块卷子上误判率高。
2. **`map_figures.py` 段落序硬映射**（更硬）：
   ```bash
   python3 scripts/map_figures.py "<源.docx>"
   ```
   ⚠️ 两个必查坑：**浮动图是 `wp:anchor`**（只数 `wp:inline` 会静默漏掉一大半）；
   **`wp:anchor` 的锚定段落会整体提前一题**——段落序与 PDF 实测 y 若差**恒为 1 题**，
   **以 PDF 实测位置为准**。选项即图的卷子上这条是**高频而非例外**：
   *最快判据 —— 某个"选项段"的 drawing 数是 5 而不是 4 → 里面混进了下一题的题干图。*
3. **`probe.py pair` 全页全量配对**（**最硬，能一次把「题区图 / 答案区图」分开**）：
   ```bash
   python3 scripts/probe.py pair "<源.pdf>" --fig-dir fig --stem "<源名>"
   ```
   判据五条：倍率口径是 `docx/PDF`、**必须全局一对一**、**答案区图不参与匹配**、
   页眉 logo 自动剔除、配平张数要等于「题干说'如图所示'的题数」。
   **落在「参考答案」页之后的一律不拷**（详解里常给每道题再配一次受力图 / v-t 图）。
4. **`5b` 逐张 `Read` 确认内容与角色**（题干图 vs 选项图、图内甲乙对应哪侧）——
   **批量看图用「拼版」读一次，别逐张 Read**（省的是 N 次 `Read` 调用）：

   ```bash
   python3 scripts/probe.py sheet --fig-dir fig --stem "<源名>" --out /tmp/sheet.png
   # 再 Read /tmp/sheet.png 一次即可；--names 08,09,13 可只拼指定几张
   ```

**配平判据（三数必须相等）**：题区 `⟦图⟧` 总数 == 题区实际图数 == 题干「如图所示」的题数。
对不平就先怀疑自己删多了/拷多了。

**图落在正文哪一行**（`prev_text` 会骗人，浮动图被拖走时失真）：以 **PDF 文本块的 y 区间**
为准。落位口径：

| 图的锚定情形 | 落笔位置 |
|---|---|
| 锚在题干/器材列表（图在 PDF 里排在器材列表右边） | **器材列表之后、(1) 之前** |
| 锚在小问之后、下一小问之前 | 该小问之后、下一小问之前 |
| 锚在题末 | 题末（其后即下一题号） |
| 一图内含「待画方框 + 方案电路图」 | 整图放它在 PDF 里的那一行之后，**别拆** |

**显示宽度取 docx 的 `wp:extent`**（`--json` 的 `width_cm` 字段直接可用，**没有 PDF 时同样拿得到**）。
⚠️ **绝不能拿 PNG 像素数 ÷ 某个固定 dpi 当 cm**（同一份文档内像素密度不一致）。
宽高比一致而宽度差 >5% → 仍取 `wp:extent`（docx 与正文同源、且 B5 更窄）；宽高比也不一致 →
说明 docx 与 PDF 不是同一版，**内容以 docx 为准**并在交付说明里告知用户。

**交付前必跑的收尾校验**（成品侧，10 秒）：对**成品** PDF 再跑一次 `pair`——
成品里没有答案区，所以全部图都算题区。期望**张数等于你拷进 `fig/` 的张数、且零未配对**；
少一张 = 漏排，多一张 = 多拷。

→ 详见 `references/step5-figmap.md`（5a 全字段释义、5a′ 三坑、5a-补1–16 逐个技法：
版本不一致 / 宽高比兜底 / md5 内容级配平 / 题干行右边界拍板 / 并排与居中写法 /
`srcRect` 裁两次 / 四周型环绕 / 数 `⟦图⟧` / 缺图自检 …）

### Step 6 — 交棒排版

按目标产物选**解析到的**原子 skill 目录（见「内置镜像」三态规则），先读**该原子 skill** 的
`<原子 skill>/references/template_conventions.md` + `<原子 skill>/references/custom_commands.md`
再落笔（单装时在 `vendor/<原子 skill>/references/` 下，内容等价；**不是**本 skill 自己的
`references/`），然后按它的 `GUIDE.md`（已安装原子 skill 时即其 `SKILL.md`）里的 Workflow 执行：

| 目标 | 目录（已装 / 单装兜底） | 关键提醒 |
|---|---|---|
| **周测卷 / 滚动测试（默认档）** | `gua-learningplan-organizer` / `vendor/gua-learningplan-organizer` | 同下一行；板块名写成 `\djylanmu{一、单选题}` / `{二、多选题}` / `{三、实验题}` / `{四、解答题}` |
| 学案 | `gua-learningplan-organizer` / `vendor/gua-learningplan-organizer` | `\title`+`\maketitle`+`\djylanmu`，**不用 `\section`** |
| 试卷 | `gua-exam-organizer` / `vendor/gua-exam-organizer` | `\section` 被重定义为中文大题「一、二、…」 |

#### ⚠️ 产物分流：**默认走学案（`guaLearningPlan`）**（实证 84 份）

**这一档极易选错**——周测卷的**内容是卷面**，但**壳是学案**，两边关键词都命中，
而 `gua-exam-organizer` 的触发词（「整理试卷」「用 gua 模板重排」）会先抢到它。

判据（按序）：
1. 产物要的是**卷面内容 + 学案壳**（分单选/多选/实验/解答板块、学生版不带答案、
   `\maketitle` 出的是学案页眉）→ **`guaLearningPlan` + `\djylanmu{一、单选题}`**，即**默认档**。
2. **仅当用户明确说**「做成试卷 / 考试卷 / 自编卷 / 要试卷头 + 注意事项 + 分值」→ 才走 `guaExam`。
3. 拿不准 → **按第 1 条走**，并在交付说明里点一句「按学案形态排，若你要的是 guaExam 试卷头请说一声」。

**实证**：`01周周测` 42 期 × 2 份 = **84 份成品全是 `\documentclass{guaLearningPlan}` +
`\djylanmu{一、单选题}…`，无一例外**。用户**从未**用 `guaExam` 排周测。
选错档 = 与 84 份既有成品版式分叉，且用户要手工返工。

**图片摆放按题型定**（与源 PDF 版式无关）：

- 选择题**题干图** → `\begin{center}` 居中
- **实验 / 测量题**的装置图、数据图、读数图 → **一律 `\begin{center}`**，就源文的自然位置
  （用户 2026-09-10 定死）。**不要**挪到题末、**不要** flushright
- **计算题 / 解答题**的配图 → 题末小问之后 `\begin{flushright}` 右对齐
- **选项本身是图** → `\includegraphics` 直接塞进 `\djyxx` 四个参数，不手搭 tabular。
  预期结果：`djyxuanxiang` 判列看**四张图的合计宽度**，源 PDF 常 1 行 4 列、落笔后可能掉成
  **2 列**——**这是模板自动决策，不是 bug**，不要改模板去凑列数。
  （想要一行 4 列，单张 width 收到 ≤3.0cm；3.4cm 以上不必强求。）

**⚠️ 三类字符必须走自定义命令 / 数学模式**（不写则**编译 0 error 却静默出错**）：

| 源里字符 | 必须写成 | 不写的后果 |
|---|---|---|
| 乘号 `×`（U+00D7）/ 除号 `÷`（U+00F7） | `$\times$` / `$\div$` | **静默变 `€`**（更隐蔽） |
| 带圈数字 `①②③④`（U+2460–2473） | `\circled{1}\circled{2}…` | **静默变空白** |
| 罗马数字 `Ⅰ Ⅱ`（U+2160–217F） | `\djyRoman{1}`（大）/ `\djyroman{1}`（小） | **静默变空白** |

**⚠️ 数学写法三条定则**：**图象名称整体进数学模式**（`$v-t$ 图象`，别写 `$v$－$t$` 或 `v-t图象`）；
**分式**：学案 / 试卷（B5 10pt）**一律 `\dfrac`**（含选项内部与行内，仅极窄四列 overfull 时才回退 `\frac`）；
**书 / 题库**（A4 11pt）按分档——展示式 `\dfrac`、行内与推导链 `\frac`；
**向量一律 `\bm{}`**（`\bm{v}` / `\bm{F}`），**不用 `\vec{}` / `\overrightarrow{}`**（旧稿遗留）。

**并排图 / 宽图的总宽上限**（B5 `\textwidth` **= 15.60cm**，别靠试编译）：

| 落笔位置 | 总宽上限 |
|---|---|
| `djyproblem` 顶层正文（题干 / 选项之间） | **≤15.4 cm** 安全 |
| `djyproblem` 内嵌 `enumerate` 里 | **≤14.3 cm** 安全 |

超了就**不缩宽**（缩了与原版式比例失调），改**显式叠两行**。单张图宽 >14.3cm 又必须留在
`enumerate` 项里 → 收到 14.4cm 或提到题干层。**凡 >14cm 的图，编译后必须 `grep Overfull` 复核。**

**落笔前后顺手做的内容自检**（源稿真实笔误，不是提取失真）：四选项两两比对 / 上下角标漏字 /
同一符号两种写法 / 漏虚词漏命名 / 漏标点。**A/B 档政策**：有**同卷内部证据**的明显错误
**直接改对**并在交付时列「已修正清单」；**无内部证据、可能是有意为之的**照排 + 交付点明待裁决。

→ 详见 `references/step6-typeset.md`（内容自检 5 条的实证、标点宽度统计命令与统一口径、
A/B 档判据的边界对照、数学写法定则的完整说明、选项图列数实测表）

### Step 7 — 编译 + 清理

**编译前先跑高危字形自检**（`0 error` ≠ 渲染正确，三类字符会静默出错，见 Step 6）：

```bash
python3 "<解析到的原子 skill>/scripts/check_risky_glyphs.py" --dir <工作区>
# 单装时：python3 vendor/gua-learningplan-organizer/scripts/check_risky_glyphs.py --dir <工作区>
```

非 0 退出即表示有雷（圈码 / 罗马数字 / `×` `÷` / **西里尔同形字母**），逐条改完再编译。
西里尔一类与其它三类性质不同：思源宋体 **有**这些字形，渲染肉眼无异、`Missing character`
也为 0，只有字符级比对才暴露；脚本 v2.6.0 起已覆盖 U+0400–U+04FF。

`xelatex -interaction=nonstopmode FILE.tex` 跑**两次**（解 `LastPage` 交叉引用）。
查错时**必须** `grep -c '^!' FILE.log`——LaTeX 的错误行以 `!` 开头，
只 grep `Error|Overfull|Underfull` 会漏掉 `Undefined control sequence`。
目标：0 error / 0 overfull（**硬口径**）；`Underfull` 一并看，建议消掉（多为排版松紧，非阻断）。
判据全文见 `references/checklist.md` 的 D3–D5。

**另加一条硬口径**：`grep -c 'Missing character' FILE.log` **必须为 0**。
`check_risky_glyphs.py` 是**源码层**拦截，日志层这一条是**渲染层**兜底——
两者可能不同步（23周 T2 实证：8 处 `Missing character` 而 `0 !` 全绿，肉眼看是"静默丢字"）。
稳的做法是**先跑脚本再编译**，编译后再 grep 一次交叉确认。

清理中间文件：`.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，只留 `.tex` + `.pdf`。

### Step 7.4 — 编译后**落版自检**（交出去之前必过）

**① 先跑硬门 —— 一条命令，退出码非 0 就不许交付：**

```bash
python3 scripts/preflight.py "<成品>.tex" --expect-problems <源卷实有题数> \
        --expect-figures <预期图数> --fig-dir fig --stem "<文档名前缀>" --clean
```

它一次跑完 A–G 组（环境 / 模板同层 / 三族字体 / 题数·图数对账 / 缺字形高危字符 /
**风格合规（`stylelint.py`）** / 两遍编译的三条日志口径 / 题号齐 / 无答案区 /
probe 图-题全局配对）。
**先把它跑到退出码 0，再往下做人工复核** —— 能机器判定的都在它那儿了，
人工只剩它判不了的部分（下②③）。`--expect-problems` 就是本步的"源卷实有题数"，
**必须自己把题号点一遍，别套别卷的经验值**。

> **G1 风格合规**若报「可自动修 N」，直接 `python3 scripts/stylelint.py <成品>.tex --fix`
> 再重跑门禁 —— 那批是纯写法（缩进/半角标点/`\vec`→`\bm`/残留命令/圈码），无语义风险。
> 报「失败 M」的多是**需要人判断**的（题内 `enumerate` 参数、`\djytk{}` 泄题、
> `\djyda` 落点、并排图超宽），逐处看 `--list` 里的来源条款。
> 「仅记录」那栏是**语料实测与风格包相反**的条目（行内数学空格），不计入成败。

**② 再逐条勾人工项：**

⚑ **完整清单已独立成页 → `references/checklist.md`（E 组）**。
那一页是**唯一权威**的可逐条勾选清单（含命令与期望结果），本步不再重复。
**交付前必须逐条勾完，不许凭印象跳过** —— 自检不落地的典型表现就是"编译绿了就交"。

三道过一遍（判据全文在该页）：

| 层 | 查什么 |
|---|---|
| 源码 | 题量 == **源卷实有题数**（自己把题号点一遍，**别套别卷的经验值**——`27周` 16 题、`42周` 15 题）· 图片零缺失 · 图显示比例 |
| 渲染 | 静默丢字 · 高危字形零残留 · 两类已知假阳性 |
| PDF | 无答案区 · 题号齐 · 图真的落上版 · 表格/关键数据 · 汉字序列 diff |

**四条必须知道的判据陷阱**（否则会报假故障、甚至去改对的内容）：

> **第 1–3 条都已固化成命令，别现写代码**：
> ```bash
> python3 scripts/probe.py qnums "<成品>.pdf" --expect <源卷实有题数>       # 第 1 条（含 search_for 复核）
> python3 scripts/verify_diff.py han --src /tmp/t<卷>.txt --tex "F.tex" \
>     --drop 大瓜物理 答案                                                # 第 2 条
> python3 scripts/verify_diff.py missing --tex "F.tex" --pdf "F.pdf"        # 第 3 条（非日志口径）
> ```

1. **题号连续性别写死单一码位** —— 正则只当粗筛线索，**必须再用 `search_for('%d.' % n)` 行级复核**。
   命中数不足时**先怀疑判据、再怀疑文档**。（`probe.py qnums` 已把两步都做了。）
2. **漏字/漏句要跑「汉字序列 diff」** —— `相似度 ≥ 0.97` 且所有差异块都是噪声才算过；
   **只要出现"源有 tex 无"的实义汉字块，就是漏字**。
3. **「丢字」有两条独立路径，都要跑** —— 日志层 `grep -c 'Missing character'` **＋** 一次与日志无关的
   字符级复核（换字体/换引擎时日志口径会变）。已记两条**假阳性，别误改**：`…`（U+2026）、
   `\circled{n}`（圆圈是绘制图元，文本层只剩裸数字，**不能用文本计数判断**）。
   （`verify_diff.py missing` 已内置这两条假阳性的说明。）
4. **高危字形不看语义角色** —— `①②③④` 也常作**接线柱/端子标注**，被吞会让语义全坏
   （「短接**①②**」→「**短接**」）。**凡 ①②③④ 一律 `\circled{1}`；凡 Ⅰ Ⅱ Ⅲ 一律 `\djyRoman{1}`。**

**自检跑完，才允许进入交付**；且**必须**把「需用户裁决的源文疑点清单」与交付物一起给出
（见 Step 7.5 / 边界，清单 F2 条）。

→ 清单：`references/checklist.md` ｜ 完整代码与实证（题号陷阱两次假报警、汉字 diff、丢字两路径）：`references/step7-verify-rework.md`

### Step 7.5 — 用户裁决源文疑点后的返工（多轮）

**适用范围**：只收 **B 档**（拿不准、首轮照排待裁决的）。**A 档**明显错误落笔时已直接修正，
无需返工——只需在交付回复里给「已修正清单」供用户核对。

返工五条：
1. **按裁决逐处改 `.tex`**（只改工作区 `.tex`，源 `.docx`/`.pdf` 一律不动）。
   - 补字/补符号时**格式服从该处的 run 属性**（正体 run 就写纯文本，斜体 run 才写 `$X$`）；
   - ⚠️ **"疑似笔误"必须先查配图再定性**；**源文"残缺表述"按配图补全，不借机做物理纠错**；
   - **最小干预**：只补该补的字，不顺手规范全句；
   - ⚠️ **提疑点前先"回源双查"**（`word/document.xml` 纯文字流 + 源 PDF 文本层各查一次），
     确认**确实源文没有**、而非自己提取环节丢的，再列入疑点。
2. ⚠️ **同一文件绝不并行发多个 `Edit`**——并行是 read-modify-write 竞态，会**假报成功但只落盘一次**。
   **必须串行逐条 Edit，改完立刻核验磁盘文件**（旧串应全 0、新串应全 ≥1）。**不要只信 Edit 的返回值。**
   核验跑固化的回读命令（去空白归一化 + 正反串配对，含单位/希腊字母也安全）：

   ```bash
   python3 scripts/verify_diff.py edits --pdf "F.pdf" \
       --new "改后应有的串" --new "另一处" --old "改掉的旧串"
   ```
3. **重编译两遍** + `grep -c '^!'`，再渲染页面**目视核验改动处**。
4. **字符级回读**做最后一道。⚠️ **凡改动串里含数学符号或单位符号，一律不按字面串搜**
   （xeCJK 自插空格、`⊥` 两侧空隙、`Ω` 的 U+2126/U+03A9 双码位都会造成假阴性）——
   改用**「去空白归一化」后整串搜**，且**正串（应为 1）与反串（应为 0）配对同查**。
5. 改完照旧清理中间文件、`present_files` 交付，并把"已处置实例"回写
   `gua-learningplan-organizer/references/template_conventions.md` §8。

→ 详见 `references/step7-verify-rework.md`（每次踩坑的完整实证与核验代码）

### Step 7.6 — 裁决涉及「配图里的符号与题干不一致」时：做**字形级替换**

```bash
python3 scripts/swap_glyph_in_figure.py \
    --image fig/<源名>_NN.png \
    --roi 60,50,145,112 --old θ --new α --at 98,78 --preview /tmp/prev.png
```

`\includegraphics` 改不了图内文字，但**不必重画整张图**。要点：字体同谱系（默认 TeX Gyre
Termes Italic）；**不能"等高"**（α 只有 x-height，实测 `h(α)/h(θ)≈0.676`）；**基线对齐**；
擦除时**跳过饱和像素**（保护彩色元素）；墨色取旧字形**最深 10% 像素均值**；自动写
`<name>_orig.png` 备份 + **Read 4× 预览**核字形/基线。
⚠️ **重新提图会覆盖改好的图**——改完别再重跑 Step 1。
改完**必须重编译两遍 + 目视成品页**。

→ 详见 `references/step7-verify-rework.md`

### Step 8 — 交付

**前置门**：`references/checklist.md` 的 **B–F 组已逐条勾完**（一次都没跑就交付 = 未完成）。

`present_files` 给出 `.pdf` + `.tex`，正文里附上**图-题映射表**、编译状态，
以及**必须有的两份清单**：「已修正清单（A 档）」与「**源文疑点待裁决清单（B 档）**」
（＝ `checklist.md` 的 F2 条，**这是任务完成的一部分，不是可选项**）。

## 五道接缝（本 skill 存在的唯一理由）

| # | 接缝 | 正确做法 | 常见错法 |
|---|---|---|---|
| 1 | 图片落点 | 拷进 `<工作区>/fig/` | 留在 `<docx同名目录>/fig/`，编译时找不到图 |
| 2 | 文本源 | **正文**用 docx `w:t`（权威） | 全文改用 PDF 文本层，连字/断行噪声污染正文 |
| 3 | 公式缺口 | **优先级瀑布**：有 PDF 走 PDF 视觉 → 无 PDF 问用户另存一次（**不阻塞**）→ 都不行走 `formula_fallback.py` 渲染 docx 内嵌位图 | 想让脚本自动另存（沙箱必拦 `-10004`）；只信 docx（公式整段消失）；只信 PDF 文本层（图片式公式静默漏掉）；没 PDF 时瞎猜 |
| 4 | 图-题映射 | **`--json` + `map_figures.py` + `probe.py pair` 三路交叉**；再逐张 Read 确认题干图/选项图 | 按提取序号硬配（序号是 media 文件名字典序）；拿 PNG 像素 ÷固定 dpi 当 cm；把 PDF 返回的 24×24 斜线填充碎片当成图；对 docx/PDF 版本不同的图按长宽比硬配；**把答案区（详解）的配图当题图写进 tex** |
| 5 | 图片对齐 | 按题型判 center / flushright | 照抄提取片段的全 center |

## 边界（不做的事）

- **不解题、不代填答案、不判难度。** 学生版不输出答案。
- **不检查跨页拆题。**
- **不用 TikZ 重画原图**——一律 `\includegraphics` 占位。
- **不修改原子 skill 的规范**；发现规范有出入 → 改原子 skill，不改这里。
- 用户交付后会**手工编辑 `.tex`**；学习到的新约定要回写到原子 skill 的
  `<原子 skill>/references/template_conventions.md`，而不是写进本文件。
- **改了原子 skill 的 `references/` 或 `SKILL.md` 后，记得 `python3 scripts/sync_vendor.py`
  重同步 `vendor/`**——否则单装场景仍在用旧规范（`--check` 会报「已漂移」）。
  ⚠️ `SKILL.md` 也被镜像（改名 `GUIDE.md`），所以**连改文档措辞都会造成漂移**。
- 三个原子 skill 的 `SKILL.md` 里各有一节「相关 skill：一条龙编排入口」**指回本 skill**
  （分工表 + vendor 兜底说明 + 重同步提醒）。改那些**原子 skill 的触发面或分工**时，
  四个文件的说法要一起对齐。

### ⚠️ 模板家族边界：本系列**只覆盖 2 个 `cls`**

本流水线 + 两个 organizer **只携带 `guaLearningPlan.cls` 与 `guaExam.cls`**（+ 共享
`guaStyles.sty`）。用户的 gua 模板家族实际还有 6 个 `cls`，**本系列一律不带**：

| 模板 | 用途 | 本系列 |
|---|---|---|
| `guaExercise.cls` | 练习卷（`\maketitle` 出「姓名／日期」卷头；`\section` 同样重定义为中文大题） | **需用户自备** |
| `guabook.cls` | 讲义 / 书籍长文档（含边注、边栏目录，999 行） | **需用户自备** |
| `guaPoster.cls` | 海报 | 需用户自备 |
| `djyteach.cls` | 教学文档类（1093 行） | 需用户自备 |
| `guabeamer.cls` | Beamer 幻灯片 | 需用户自备 |
| `guapaper.cls` | 题库 / 论文类 | 需用户自备 |

**遇到这些目标时**：不要照字面写下 `\documentclass{guaExercise}` 就直接编译——**先向用户
确认模板文件位置**（模板目录常见于 `~/Documents/gua/Latex模板/gua的模板/`，
以及各教学子目录如 `27级竞赛作业/`、`讲义-dongjy/` 系列）。拿到 `.cls` 后，
**本流水线的接缝 1–5 与全部自检照常适用**，只有**文档骨架与板块命令**按该 `cls` 自己的
`\maketitle` / `\section` 定义走。⚠️ **不要**用 `guaLearningPlan` 顶替 `guaExercise`
（卷头形态不同），也**不要**改用户的 `cls`。

⚠️ **旧族模板已弃用**（2026-10-16 用户确认）：`djyJY` / `djyBOOK` / `djyXT` / `djyLecture`
及其配套命令（`\djyyd` / `\djyydzj` / `\djygglx` / `djyparacol` / `djyxiti` / `\mrm` /
`djyCJK` / `\jiexitrue` / `\daantrue` + 每份正文的「七件套」）**本系列不为它维护任何规范**。
现行模板**一律 gua 开头**。遇到旧族文件**不要照字面编译**，先问用户是否已迁移。

## Troubleshooting

> 按主题查，不要通读。多数条目的**完整技法**在对应分册里（列在末列或行内）。

### 输入 / 提图

| 现象 | 原因 | 处理 |
|---|---|---|
| 提取出 0 张图 | 图在页眉/页脚/脚注，或 docx 实为 `.doc` 改名 | 确认是 `.docx`；确需页眉图加 `--include-header-footer` |
| 找不到提图脚本 / `references/` | 既没装原子 skill，`vendor/` 又被删了 | 跑 `python3 scripts/sync_vendor.py` 重建镜像 |
| `sync_vendor.py --check` 报「已漂移」 | 原子 skill 更新过，`vendor/` 副本过期 | 跑 `sync_vendor.py` 重同步后再干活 |
| 单装环境下编译缺字体 | 默认不镜像 `assets/fonts/`（112 MB） | 机器装字体，或用 `sync_vendor.py --with-fonts` 生成全量版 |
| xelatex 报 `! I can't find file \`"04周 01"'` | `.tex` **主文件名**含**半角 `~`**，TeX 视其为 active char | 三处统一改**全角 `～`**（Step 2b） |

### 公式恢复（Step 4）

| 现象 | 原因 | 处理 |
|---|---|---|
| 正文公式不见了 / 选项 `A．B．C．D．` 全空 | 公式在 Word 里是 OMML / MathType / 图片，`w:t` 一律读不出 | 走 Step 4 优先级瀑布 |
| 公式转写拿不准（`l`/`1`、分式归属） | 形近字符；分式在文本层平铺 | `probe.py chars --raw` + `probe.py ink`；**P0 MTEF 兜底** |
| **整页目视把分式结构读错** | 整页渲染在 `Read` 时按长边下采样，小字号分子分母被糊掉 | `search_for` 定位后裁**单行小块**（高 ~30pt、dpi 230）再读 |
| **分子分母读反 / 根号覆盖范围拿不准** | `√` 是矢量化多边形、分数线是线段，**都不进文本层** | **P1‴ 区域墨迹渲染**（`probe.py ink`）+ `probe.py vec` 的 `f` 型图元；两者一致才落笔 |
| 怀疑漏了公式 | 文本层对**图片式**公式静默失败 | 用「完整性校验」的 N 回填，转写数必须 **≥ N** |
| 公式里某符号「在不在」拿不准（度数 °、某希腊字母） | PDF 文本层会**静默丢字符** | `mtef_extract.py --keyword`（P0），别只信文本层 |
| 用户没给 PDF，但有公式 | 沙箱禁止脚本另存（四种写法全部 `-10004`） | 先问用户另存一次（**不阻塞**）；不方便就跑 `formula_fallback.py --fetch` |
| `formula_fallback.py` 报未找到 wmf2gd | libwmf 未装 | 加 `--fetch`（取到 `~/.cache`，**不装系统**）；或 `brew install libwmf` |
| 运行模型 `Read` 图片报 "does not support reading images" | 模型视觉能力不可用 | 走 **P1′** 坐标重建，存疑处用 P0 兜底 |

### 图-题映射与图位（Step 5）

| 现象 | 原因 | 处理 |
|---|---|---|
| 按 `_01.._NN` 配题全错位 | 序号是 `word/media/` 文件名字典序，与文档顺序无关 | `map_figures.py` / `probe.py pair`，别按序号硬配 |
| **所有图整体错位一题** | `wp:anchor` 浮动图的锚点段被挂到**上一题的选项段** | 段落序与 PDF 实测 y 的偏移**恒为同一常数** → **以 PDF 位置回正** |
| **图被放到题末 / 放错小问** | 只信了 `--json` 的 `prev_text`（锚定段落，会失真） | 用 `page.get_text('blocks')` 的 y 区间定「自然位置」 |
| **答案区（详解）的配图被当成题图写进 tex** | `stem_no` / 题干行右边界等启发式会把详解里"再画一次"的图算给题号 | **`probe.py pair` 全页全量配对**，落在「参考答案」页之后的一律不拷 |
| 某张图 docx 与 PDF 的尺寸/内容对不上 | 用户改了 docx 后没重新导出 PDF | 内容以 **docx 为准**；交付说明里告知用户；**别按长宽比硬配** |
| 排出来的图偏大/偏小 | 用 PNG 像素数 ÷固定 dpi 当 cm | 改用 docx `wp:extent` 的 `cx÷360000`（Step 5c） |
| **不知道 media 名对应 `fig/_NN`** | 按序号猜 | 用 **md5 内容级配平**（5a-补3） |
| `get_image_info()` 返回几百条、全是 24×24 | 装饰性斜线填充图案 | 过滤 `宽>25pt 且 高>25pt`（`probe.py pair` 已内置） |
| **三图/两图本该同排却排成上下三行** | 原件同排多图，逐个 `center` 落笔了 | 单 `center` + `\hspace` 并排（5a-补4）；**先算总宽 ≤15.4 / ≤14.3 cm** |
| 同行两图**对齐方式**不对 | `\includegraphics` 基线=底边，写 `\hspace` 只能底对齐 | 若源 PDF 是 `cy`（中心线）重合 → 高的一张套 `\raisebox{-(h高−h矮)/2}`（5a-补13） |
| 并排图或宽图触发 `Overfull \hbox` | 源 PDF 是 A4，B5 排不下；`djyproblem` / `enumerate` 还有左缩进 | 按 Step 6 的分档表定上限；**凡 >14cm 的图编译后必 `grep Overfull`** |

### 排版与编译（Step 6 / 7）

| 现象 | 原因 | 处理 |
|---|---|---|
| **源里 `A`/`x1`/`P` 等单字母排成正体、`m/s2` 的 2 没上标** | 斜体与上标是 run 级 `w:rPr` 属性，不读就没有 | 按 3a 查 `w:rPr/w:i` 与 `w:rPr/w:vertAlign` |
| 正文写「参数如下表所示」，但 `w:tbl` 数 = **0** | 该「表」是**图片的一部分** | 直接整图 `\includegraphics`，**不要**另建 `tabular` |
| 选项排版错位 | `\djykh` 后没留空行 | `\djykh{...}` 与 `\djyxx` 之间加空行 |
| 图位置不对 | 照抄了提取片段的 center | 按 Step 6 的题型规则改 |
| `! Undefined control sequence` | 命令名粘连，如 `\muF` 应为 `\mu F` | `grep '^!' FILE.log` 定位后逐个修 |
| 编译 **0 error**，但某字符渲染成空白（`（Ⅰ）`→`（）`） | 缺字形**静默丢失** | 改 `\djyRoman{1}` / `\circled{1}`；**编译前跑** `check_risky_glyphs.py --dir <工作区>` |
| 编译 **0 error**，但 `×` 印成了 `€` | `×`（U+00D7，Latin-1 区）被映射到错误符号位；旧版脚本不含它 | 改 `$\times$` / `$\div$`；脚本 **v2.5.0 起已覆盖** U+00D7/U+00F7 |
| PDF 里出现「活塞和活塞之间」这类**丢词** | 同上，全角罗马数字被吞 | 见上两行；并把「丢字两条路径」都跑一遍（Step 7.4） |
| `grep 'A\|B'` 这类多模式检索**静默返回空**（退出码还是 0） | macOS 自带 **BSD grep 的 BRE 不支持 `\|` 或**——不报错，只是永远匹配不上 | 多模式一律写 **`grep -E 'A|B'`**（或 `grep -e A -e B`）；**本文件里的单模式命令（`grep -c '^!'`、`grep -c 'Missing character'`）不受影响**。⚠️ 这类静默空结果会让人误判「日志里没有 X」而放过自检 |
