# gua-learningplan-organizer · SkillHub 上传与安装须知

> 本文件是给**上传者**和**下载者**看的配套说明。技能本体用法见 `SKILL.md`，
> **交付验收清单（逐条可勾选，开工前 A 组 / 交付前 B–F 组）见 `references/checklist.md`**，
> 学案排版规则速查见 `references/template_conventions.md`，自定义命令全集见
> `references/custom_commands.md`。本须知只讲「怎么传、怎么装、缺什么」。

---

## 1. 这是什么技能

用自研的 **guaLearningPlan LaTeX 学案模板**，把「图片式/文本式 PDF、docx、已有 `.md`
文件、IMA 知识库笔记链接」等零散原始作业/讲义，重新排版成规范、可编译的 **gua 学案**
`.tex/.pdf`；可选生成独立的详解答案文件。

- 整份学案**不用 `\section`**：`\title{}` + `\maketitle` 充当标题，其后直接进入功能板块
- 功能板块 = `\djylanmu{知识精要 / 典例精析 / 巩固练习 / 方法提炼}`
- 选择题 `\djykh{答案}`、填空题 `\djytk{答案}`、恰好 4 选项用 `\djyxx{A}{B}{C}{D}`
- 编译用 `xelatex`，两次；清理中间文件，只留 `.tex` + `.pdf`

> 易混：试卷 → `guaExam`（用 `\section`）由 `gua-exam-organizer` 负责；
> 练习卷 → `guaExercise`。**本技能只管学案。**

---

## 2. 两个发行版本（**上传前必读**）

本技能有两种发行形态，**区别只在于要不要带字体**：

| 版本 | 下载体积（zip） | 解压后 | 含字体 | 适用场景 |
|---|---|---|---|---|
| **lean（精简版）** | **218 KB** | 382 KB | ✗ | 目标机器**已装**那三款系统字体（自用、同机重装、或将字体已装好的团队） |
| **full（完整版）** | **78.1 MB** | 112.8 MB | ✓ 6 个字重 | 全新机器 / 分发给别人 —— 从包里取字体装一次即可 |

> 表内为 2026-09-27 实测值。**下载体积 = 上传到 SkillHub 的那个 zip 的大小**，
> 解压后会变大（字体本身是接近不可压缩的二进制）。两者都以打包脚本当次输出为准。

> ⚠️ **字体对本技能是硬依赖，不是可选项。** `guaLearningPlan.cls` 里写死了
> `\setCJKmainfont{Source Han Serif SC}` 等三款**系统字体名**；目标机器没装这
> 三款字体时，**编译会直接报错**（fontspec 找不到字体）。
> ⚠️ 试卷技能 `gua-exam-organizer` 的 `guaExam.cls` **V2.0 起同样硬绑这三族**
> （两边同构），所以**它也是硬依赖**——只是**字体安装包仍只由本技能携带**，
> 试卷包不重复背 112 MB。

**怎么选**：自己用、本机已装过字体 → 发 **lean**（218 KB，秒传秒下）；
要给别人用、对方是干净环境 → 发 **full**（78.1 MB）或让对方向你索取字体安装包。
**两个版本可以同时上传**，在描述里写清区别即可。

---

## 3. 打包清单（上传 zip 的内容）

两个版本的公共部分：

```
gua-learningplan-organizer/
├── SKILL.md                          # 技能总流程与硬约定（必读）
├── skillhub-README.md                # 本须知
├── references/
│   ├── checklist.md                  # ★ 交付验收清单（逐条勾，交付前必过）
│   ├── template_conventions.md       # 学案骨架与排版规则速查
│   └── custom_commands.md            # 全部自定义命令/环境/合成命令全集
├── scripts/
│   ├── preflight.py                  # ★★ 交付前门禁：一条命令跑完清单 A–E 组（三技能共用）
│   ├── extract_pdf.py                # pymupdf 提取文本 + 配图尺寸（兜底/配图定位）
│   ├── check_risky_glyphs.py         # ★ 编译前高危字形自检（圈码/罗马数字/×÷/西里尔）
│   ├── probe.py                      # PDF 取证探针（题号排序/文字坐标/墨迹网格/图-题配对）
│   └── selftest.py                   # 最小回归单测（与试卷技能共用同一份）
└── assets/
    ├── template/
    │   ├── guaLearningPlan.cls.txt   # 学案类（.txt 伪装，Step 0 还原为 .cls）
    │   └── guaStyles.sty.txt         # 共享样式（.txt 伪装，Step 0 还原为 .sty）
    ├── images/
    │   └── 2026_04_30_17_10_02.png   # \maketitle 用的 logo（保持 .png 名，不改）
    └── fonts/                        # ← 只有 full 版有这一层
        ├── SourceHanSerifSC-Regular.otf
        ├── SourceHanSerifSC-Bold.otf
        ├── SourceHanSansCN-Regular#1.otf
        ├── SourceHanSansCN-Bold#1.otf
        ├── LXGWWenKai-Regular.ttf
        └── LXGWWenKai-Medium.ttf
```

- **不含其它模板家族**：`guaExam.cls` / `guaExercise.cls` / `guabook.cls` 不在此包，
  本技能只发学案所需的 `guaLearningPlan.cls` + 共享的 `guaStyles.sty`。
- 打包时请排除 `.DS_Store` 与 `__pycache__`。

---

## 4. 上传 SkillHub

1. 上传打包好的 zip：`gua-learningplan-organizer-skillhub.zip`（lean）与
   `gua-learningplan-organizer-skillhub-full.zip`（full），已排除 `.DS_Store`。
2. **为什么模板是 `.cls.txt` / `.sty.txt`**：平台对 `.cls` / `.sty` 等特殊扩展名
   有扫描限制，故以 `.txt` 伪装。**使用前必须还原扩展名**（见第 5 节 Step 0），
   否则 LaTeX 找不到文档类。
3. 元数据（名称/描述/版本/作者）已写在 `SKILL.md` 开头的 frontmatter：
   - `name: gua-learningplan-organizer` ｜ `version: 1.7.0` ｜ `author: 大瓜物理`
   - 描述已含中英文，触发词覆盖"用 gua 模板整理学案 / 把这份 PDF 重排成 gua 学案 /
     整理我的作业为学案 LaTeX"。
4. OCR 连接器（扫描全能王 / TextIn）**可选**；未连接时脚本自动走 pymupdf 文本层兜底。

---

## 5. 安装后初始化（Step 0：还原模板扩展名）

下载解压到本地技能目录后，**首次使用前**把伪装文件还原为真实扩展名：

```bash
cd ~/.workbuddy/skills/gua-learningplan-organizer/assets/template
mv guaLearningPlan.cls.txt  guaLearningPlan.cls
mv guaStyles.sty.txt        guaStyles.sty
```

之后每次生成学案时，技能会把 `assets/` 里的模板与 logo **复制到工作目录**
（去掉尾随 `.txt`；logo 保持 `.png` 名不改），与待编译的 `.tex` 放在一起，
LaTeX 才能相对解析。

- 工作目录已有同名文件时，技能会**跳过复制**，不会覆盖你手工改过的模板。
- full 版还会把 `assets/fonts/` 复制到工作目录作**暂存**（真正的安装见第 6 节）。
- 通用规则：`assets/template/` 下凡以 `.txt` 结尾的文件，复制时一律去掉 `.txt`。

---

## 6. 字体安装（一次性，装到**操作系统**）

字体必须装进系统，LaTeX 才能按字体名找到它们。full 版里的 `assets/fonts/` 就是安装原料。

| 系统 | 装法 |
|---|---|
| macOS | 打开「字体册」，把 6 个字体文件拖进去 |
| Windows | 全选 → 右键 → 「为所有用户安装」 |
| Linux | 复制到 `~/.fonts/`，然后执行 `fc-cache -f` |

装完后可在系统里搜到这三款字体验证：

| 字体 | 学案里的用途 |
|---|---|
| 思源宋体 SC（Regular + Bold） | 正文（`\setCJKmainfont`） |
| 思源黑体 CN（Regular + Bold） | 标题（`\setCJKsansfont`） |
| 霞鹜文楷（Regular + Medium） | 注释 / 例题（`\kaishu` / `\setCJKfamilyfont{kai}`） |

> 小提示：`SourceHanSansCN-*.otf` 文件名里的 `#1` 是下载重名时留下的后缀
> （`#` 在个别系统上算特殊字符）。装之前删掉 `#1` 更干净——字体名取自文件内部，
> 与文件名无关，改名不影响识别。

---

## 7. 编译与依赖

| 依赖 | 要求 | 说明 |
|---|---|---|
| TeX 引擎 | **XeLaTeX**（xeCJK + fontspec） | 不可用 pdfLaTeX。无本地引擎时可在 Overleaf 编译（上传 `.tex` + 复制过去的 `gua*.cls`/`guaStyles.sty` + `fonts/`）。 |
| 三款中文字体 | **必需**（见第 6 节） | 未安装 → 编译报错。lean 版假定目标机器已装。 |
| 图片 | 由用户放入 `fig/` | 技能只写 `\includegraphics{文件名.png}` 占位（`\graphicspath` 含 `fig/`），**不用 TikZ 重画原图**。 |

编译命令（在工作目录、模板已就位后）：

```bash
xelatex -interaction=nonstopmode 学案名.tex   # 跑两次以解析交叉引用
```

目标：`0 error` / `0 Overfull`，最后清理 `.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，
只留 `.tex` + `.pdf`。

---

## 8. 如何触发使用

- "用 gua 模板整理学案"
- "把这份 PDF 重排成 gua 学案"
- "整理我的作业为学案 LaTeX"
- "出一份学案的答案版"

---

## 9. 与其它技能的关系

| 技能 | 管什么 | 是否自带字体 |
|---|---|---|
| **`gua-learningplan-organizer`（本技能）** | **学案**（`\djylanmu` 板块，不用 `\section`） | ✓ **是**（字体安装包在此） |
| `gua-exam-organizer` | 试卷（用 `\section`，重定义为"一、二、…"） | ✗ 不带包，但 `guaExam.cls` V2.0 **同样硬依赖**这三族 |
| `docx-image-extractor` | 只提 docx 里的图片 | ✗ 与字体无关 |
| `gua-docx-pipeline` | **编排层**：一份 `.docx` 一次跑完「提图 → 公式恢复 → 图-题映射 → 排版编译」 | ✗ 字体按需从本技能取 |

- **字体安装包只在本技能里**，其它技能按需复用（这是刻意的：112 MB 只让它背一次）。
- 三个原子技能**并存、各管一类**；只想排学案就单装本技能，要一条龙用 `gua-docx-pipeline`。
- 改了本技能的 `SKILL.md` 或 `references/` 后，**记得让编排层重同步**：
  `python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py`（`--check` 可体检）。

---

## 10. 已知限制 & 注意

1. **`djyproblem` / `djyexample` 是环境不是命令**：可选参数 `[ ]` 留空，题干写进环境首行，
   不要写 `\djyproblem[题干]`。
2. **`\djyxx` 仅限恰好 4 选项**；3 选项（ABC）或 5 选项（ABCDE）请手写布局，勿用 `\djyxx`。
3. **`\djykh{...}` 后要留一个空行**再接 `\djyxx`／选项／图，否则选项排版会错位。
4. **图片只占位**：技能写 `\includegraphics` 占位，真实 PNG 由用户放入 `fig/`；
   选择题题干图居中、实验/测量题配图也居中、计算题配图题末右对齐（按题型，不按原 PDF 版式）。
5. **严格模板渲染**：交付物即 gua 模板的排版效果，不与原稿逐页像素比对。
6. 本包**不含** `guaExam.cls` / `guaExercise.cls` / `guabook.cls`。

---

## 11. 版本与作者

- 名称：`gua-learningplan-organizer`
- 版本：`1.8.0`　（顺带把本 README 里滞后的 `1.7.0` 与 `SKILL.md` 的 `1.7.3` 对齐）

> `1.8.0` 的变更：**风格合规检查 `scripts/stylelint.py` + 三处口径订正**。
>
> ① **新增 `scripts/stylelint.py`（三个 skill 共用一份）**：把 `dongjy-tex-style/`
> 风格包压成 **26 条机械可判据**，也是交付门禁 `preflight.py` **G1 组**的实体。
> **F 档 8 条可 `--fix`**（改前存 `.bak`）：行首空格缩进→硬 Tab（`{`/`&`/表格内的对齐豁免）·
> `\quad` 后接汉字补 `{}` · 中文里的半角 `,`/`.` 归全角（小数点与 `.docx`/`.png` 豁免）·
> `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}` · 残留 `\par\djykh` / `\djyxx[N]` /
> `\mathrm{~x}` · `①`→`\circled{1}` · `Ⅰ`→`\djyRoman{1}`。
> **R 档 21 条只报不改**：题内 `enumerate` 参数 · **`\djytk{}` 泄题** · `\djyda` 落点 ·
> 手写空括号 · `\djyxx` 参数数 · 中文下标 · 并排图总宽 · 裸单位 · 跨类命令。
> 实测把一批判据按全量语料**收窄**过（`--fix` 不会动 `\djyxx{}{}{}{}` 续行那 5 个空格的
> 对齐、表格里的空格缩进、注释里引用的反例、文件名里的点；R5 只判题内；R15 先按断行标志切排）。
> 2026 整册 37 文件实测：首轮 332 处 → 定稿 **可修 0 / 失败 1 / 提醒 1 / 仅记录 629**。
>
> ② **填空答案落点统一（2026-10-08）**：**实验题 / 填空题 / 解答题一律走 `\djyda{}`，
> `\djytk{}` 只留占位**。写进 `\djytk{}` 的真答案**藏不住**（它只把下划线设成
> `\CJKunderline*[hidden=true]`，文字照印），学生版直接露答案 —— 泄题级，`R7` 拦这条。
> `template_conventions.md` / `custom_commands.md` / `checklist.md` 三处口径已同步。
>
> ③ **分式口径分档 + `\bm{}` 硬约束（2026-10-16）**：**「一律 `\dfrac`」只管学案 / 试卷
> （B5 10pt）**；**书 / 讲义 / 题库（A4 11pt）走分档** —— 展示式 / 答案 / `\boxed{}` → `\dfrac`，
> **行内与推导链 → `\frac`**。向量一律 `\bm{}`（不用 `\vec{}` / `\overrightarrow{}`）。
> `checklist.md` 的 C3 由「四条写法定则」扩为**五条**。
>
> ④ **版心笔误订正**：`\textwidth ≈ 16.0cm` → **`= 15.60cm`**（B5 176−10−10mm = 443.863pt）。
>
> ⑤ `preflight.py` 同步加 **G 组**（A–E → A–G），新增 `--no-style` 跳组；
> `selftest.py`（两 organizer 共用）加 stylelint 纯函数单测与「报==改 / 幂等」不变式。
> `custom_commands.md` / `checklist.md` / `template_conventions.md` 的 `\djytk`·`\djyda`·分式·
> `\bm` 四处表述均已改写。

> `1.7.0` 的变更：**把「每次现写代码」固化成命令（省 token、也杜绝实现漂移）** ——
> 规范文档里原本让模型**每次现抄**的十来段 Python 全部并入两个共享脚本，
> 文档改为「跑哪条命令 + 读什么输出」：
> ① `verify_diff.py` 从三连扩成**五连**：新增 **`count`**（tex 正反串计数，核验「串行 Edit
> 是否真的都落盘」——这条之前已复发两次）与 **`census`**（非 CJK 非 ASCII 字符普查；
> `--punct` 换成标点宽度四格统计）；
> ② `probe.py` 新增 **`widths`**（落笔前逐张给建议宽度 = docx 显示宽 × 0.8、封顶 15.2cm，
> 并估高标出 >8cm 的竖长图），`figcheck` / `media-map` / `qnums` / `prime` / `figs` /
> `ratio` / `qfigs` / `sheet` / `ink --png` 也已在 `template_conventions.md` 里替换掉原地代码；
> ③ **验收清单 E 组编号与全集页对齐**（此前同一 `E1.2` 在两页指的不是同一件事，
> 而脚本注释引用的是全集页的号），并补上 **E1.2/E1.3**（图零缺失 / 图显示比例）与
> `--source` 参数说明。
> 三个技能共用一份脚本，`sync_vendor.py` 机械同步，改一处即可。
- 作者：大瓜物理
- 基于：`guaLearningPlan.cls` + `guaStyles.sty`（共享样式）

> `1.5.0` 的变更：**健壮性收口（三处）** ——
> ① 新增 **`## Boundary`（不做的事）**：不解题 / 不代填答案 / 不判难度、不擅自改源文、
> 不检查跨页拆题、不自动渲染图片、不做没被要求的"优化"、不改用户 `cls`；
> 并把 Step 5 的条件**收紧为「仅当用户明确要求答案 / 详解时」**（原先读起来像是默认会解题）；
> ② `When to use` 增 **三档分流表**（学案 / 周测卷默认档 / 试卷 / 练习卷与讲义须自备模板），
> 让弱模型也能选对档；
> ③ 新增 **`scripts/selftest.py`**（与 `gua-exam-organizer` **共用一份**，canonical 在本技能，
> `sync_vendor.py` 机械同步）—— 两个共享脚本的纯函数回归。
> `1.4.0` 的变更：新增 **`references/checklist.md`（交付验收清单，逐条可勾选）** ——
> 开工前 A / 输入与结构 B / 落笔 C / 编译 D / 落版自检 E / 交付 F + 一页速记，
> 每条都带可复制的命令与期望结果；`SKILL.md` 增 Step 6.5（清单指针 + 两条"编译全绿也会中"
> 的坑）、Step 7 增加前置门与"随交付附疑点清单"的硬要求。
> 该清单与 `gua-exam-organizer/references/checklist.md` **逐字节相同**（学案 / 试卷共用一页），
> canonical 在本技能，由 `gua-docx-pipeline/scripts/sync_vendor.py` 机械同步。
> `1.3.x` 的变更：周测卷默认档澄清（走学案、不走 `guaExam`）；接入 `probe.py`
> 与高危字形自检脚本。
