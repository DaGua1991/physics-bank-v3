# guaExam 试卷模板约定（权威速查）

本文件是 `gua-exam-organizer` skill 的配套参考，浓缩用户（大瓜物理）对
`guaExam` 试卷模板的全部硬约定。改模板时以 `guaStyles.sty` 为最终依据。

> 试卷与学案的关键区别：**学案用 `\djylanmu` 板块、不用 `\section`；试卷反过来——
> 用 `\section` 表示大题（一、二、三、…），不用 `\djylanmu`。** 题目环境
> `djyproblem` 二者通用。

## 0. 适用范围 —— **周测卷不属于本模板**（2026-09-24 补）

本文件只覆盖 `guaExam`（试卷形态：`\maketitle` 出「考试时间·满分·注意事项」试卷头）。

| 产物 | 模板 | 说明 |
|---|---|---|
| **周测卷 / 滚动测试 / 周周练** | **`guaLearningPlan`**（**不是** `guaExam`） | 内容是卷面、壳是学案；板块用 `\djylanmu{一、单选题}…`。实证 84 份成品**无一例**用 `guaExam` → 见 `gua-learningplan-organizer/references/template_conventions.md` §1bis |
| 自编卷 / 考试卷（要试卷头、分值、注意事项） | `guaExam` | 本文件 |
| 练习卷 | `guaExercise` | 模板**需自备**（本系列不携带）；`\maketitle` 出「姓名／日期」卷头，`\section` 同样重定义为中文大题 |
| 讲义 / 书籍 | `guabook` | 模板**需自备** |
| 海报 / 幻灯片 / 题库 | `guaPoster` / `guabeamer` / `guapaper` | 模板**需自备** |

⚠️ **判据**：只有用户**明确要求试卷头**（考试时间、满分、注意事项）时才用 `guaExam`。
仅凭「整理试卷」「用 gua 模板重排」「重排这份卷子」这类措辞**不足以**判定 ——
用户历次这么说时，产出的其实全是 `guaLearningPlan` 学案形态。

## 1. 文档骨架（必须遵守）

```latex
\documentclass{guaExam}
\title{27届竞赛班自编卷01-A}   % 仅一次，且在 \maketitle 之前
\author{物~~理}                % 科目行（V2.0 起走 \author，不再硬编码）
\date{考试时间 75 分钟，满分 100 分}   % 卷头括号里那一行
\begin{document}
\maketitle                     % 渲染试卷头（右上角 logo + 标题 + 科目 + 考试信息）
\section{单项选择题：本题共7小题，每题4分，共28分。…}   % 大题一
\begin{djyproblem}
题干…\djykh{答案}
\begin{center}\includegraphics[width=4.0cm]{fig/NAME.png}\end{center}
\djyxx{A}{B}{C}{D}
\end{djyproblem}
\section{非选择题，共54分。}   % 大题三
\begin{djyproblem}
题干…
\begin{enumerate}
\item 小问1
\item 小问2
\end{enumerate}
\begin{flushright}\includegraphics[width=4.6cm]{fig/NAME.png}\end{flushright}
\end{djyproblem}
\end{document}
```

- **大题用 `\section`，不用 `\djylanmu`**：`guaExam.cls` 把 `\section` 重定义为
  中文大写序号"一、二、三、…" + 黑体大题标题，并自动进目录。
- **`\maketitle` 渲染试卷头**：右上角 logo（`images/2026_04_30_17_10_02.png`）+
  主标题（`\title`）+ 科目行（`\author`）+ 考试信息（`\date`，cls 自动补全角括号）
  + "注意事项"三条。三行内容全部走**标准接口**，**不再硬编码在 cls 里**；
  换时长/满分只改 `\date{…}`，不要动 `.cls`。
- **`\title` / `\author` / `\date` 各只调用一次，且必须在 `\maketitle` 之前**
  （maketitle 内对四者 `\global\let…\relax`）。不想要某行就传空（`\author{}`），
  不要删命令——删掉会让 `\@author` / `\@date` 保留默认值。
- 不编号的大题：`\section*{标题}`（星号版不进目录、不显示序号）。

## 2. 大题与环境

- **大题标题 → `\section{大题题干}`**（如"单项选择题：本题共7小题，每题4分，
  共28分。在每小题给出的四个选项中，只有一项符合题目要求。"）。
- **小题 → `\begin{djyproblem} ... \end{djyproblem}`**（题目环境，
  **不是命令**）：
  - 可选参数 `[ ]` **默认留空**，不要把题干写进 `[ ]`。`djyproblem` 定义内部
    自带 `\begin{enumerate}\item{\bfseries #1}\ignorespaces`，题干若塞进
    `[题干]` 会破坏结构与计数。正确写法：题干作为环境**首行内容**写出（自动
    成为第一个 `\item` 正文）。
    - 正确：`\begin{djyproblem}` 换行 `如图所示为甲、乙两质点…\djykh{答案}` 换行
      `\begin{center}…\end{center}` 换行 `\djyxx{…}{…}{…}{…}` 换行 `\end{djyproblem}`
    - 错误：`\begin{djyproblem}[如图所示为甲、乙两质点…]`
- 一道大题下可含多个 `djyproblem`（如"非选择题"大题下含若干计算/实验题，每题
  一个 `djyproblem`）。

## 3. 答案 / 解析配套

- `\djykh{答案}`：选择题括号。知道答案填 `\djykh{A}`，未知保持 `\djykh{答案}`
  （学生版青框空括号，教师版/答案版显示占位）。
  ⚠️ **每道选择题题干结尾必须用 `\djykh{答案}`，不要直接写 `(　　)` 字面空括号。**
  ⚠️ **`\djykh` 与下一行 `\djyxx`/选项之间必须空一行**，否则选项排版错位。
- `\djyxx{A}{B}{C}{D}`：选择题四选项，**与学案 `gua-learningplan-organizer` 用法
  完全一致**——直接写四个选项，**模板自动按选项宽度排 1/2/4 列，无需也不写列数
  参数**。**恰好 4 选项才用**；3 选项（ABC）或 5 选项（ABCDE）改手写布局。
  参数可为文字 / `$...$` / `\includegraphics`（选项即图时直接传入，模板自动排）。
- `\djytk{答案}`：填空下划线。**只留占位**——`\djytk{答案}`（或空 `\djytk{}`）。
  ⛔ **绝不把真答案写进 `\djytk`**（2026-10-08 用户裁决，**推翻此前"已知填内容"的旧口径**）：
  `\djytk` 只隐下划线、**不隐文字** → 学生版 PDF 里答案直接可见 = 泄题。
  → **填空题（及实验题、解答题）的答案一律走 `\djyda{...}`**；
  与 `gua-answer-filler` 同口径。
  内部数学符号必须包在 `$...$`（如 `\djytk{$\sim$}`）。
  ⚠️ **`\djytk` 自带下划线，两侧不要加括号**。
  ⚠️ **不要把 `\djytk` 放进一个未闭合的 `$...$` 数学跨度内**：正确写法让
    `\djytk` 落在**文本模式**，前后数学内容各自成段——
    `$g=$\djytk{答案}$\,\mathrm{m/s^2}$`、`$T=$\djytk{答案}$\,\mathrm{s}$`。
- `\djyda{答案}`：简短答案。**填空题 / 实验题 / 解答题的答案一律落这里**（落点 = 该题块
  末尾、`\end{djyproblem}` 之前），**不要**写进题干里的 `\djytk{}`（见上文泄题警告）。
- `\begin{djyjiexi} ... \end{djyjiexi}`：解析环境，楷体，受 `printanswer` 开关控制。
- **答案版**：同一份 `.tex` 把 `\documentclass{guaExam}` 改为
  `\documentclass[printanswer]{guaExam}` 即可显示全部 `\djykh`/`\djyda`/`\djyjiexi`
  内容；或新建独立答案文件同样用 `printanswer` 选项。

## 4. 小题排版与图片

- 非选择题小问：`\begin{enumerate}`（**不带任何可选参数**，编号样式模板已设好）。
  ⚠️ **`djyproblem` 环境内部已包一层 `enumerate`**（渲染题号），所以内容里再写
    `\begin{enumerate}` 属于**嵌套列表**（计数器 `enumii`）。任何时候、任何题目
    里使用 `enumerate`，都**直接裸用，不加 `[label=...]`/`[start=N]`/`[resume]`**。
- 多小问两列：`align*`（`& &` 分隔、`\qquad` 隔开）；大量短选项可用 `hlist`。
- **图片**：用 `\includegraphics[width=...]{fig/<name>.png}` 作占位，**不要**
  TikZ 重画原图。文件名形如 `27届竞赛班自编卷01-A_XX.png`。
  ⚠️ **图摆放一律按题目类型定，不要依据源 PDF 的版式推断**；规则：
  - 选择题题干配图（题干有"如图所示"，非选项图）→ `\begin{center}` 居中放题干后、
    `\djykh` 与 `\djyxx` 之间。
  - **实验/测量题配图（装置图、数据图、读数图，含作答子图）→ `\begin{center}`
    居中**，就源文的自然位置（**规则，非特例**；用户 2026-09-10 定死，与学案同口径）。
    **不要**挪到题末、**不要** flushright。
  - 计算题 / 解答题（非实验的非选择题）配图 → **题目最后、所有小问结束后、
    `\end{djyproblem}` 之前**，用 `\begin{flushright}` 右对齐。
  - 题目本身无图 → 直接 `\end{djyproblem}`，**不要写空的 `flushright`**。
  - 选项即图 → 把 `\includegraphics` 直接作为 `\djyxx` 的四个参数。
  - 数据表格 → 用 `tabular` 重现；表+小图并排用 `minipage`。
- 图片与题目的精确对应：用 pymupdf `get_image_rects` 取图在原 PDF 显示宽度
  (pt→cm)，对照 `fig/` 像素尺寸匹配，不要臆猜。`extract_pdf.py` 报告的 image
  blocks 绝大多数是 <1mm 文字栅格碎片，过滤 `宽>20pt && 高>20pt`（≈0.7cm）才剩
  真实配图；图多为内嵌 JPEG（`doc.extract_image` 取出）。

## 5. 编译与清理（必做）

- 编译：`xelatex -interaction=nonstopmode 文件.tex` 跑**两次**（解决 `LastPage`
  交叉引用）。
- 清理：编译后删除 `.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，只留
  `.tex` 与 `.pdf`。
- 目标：0 error / 0 Overfull / 0 Underfull。
- 必须用 **XeLaTeX**（xeCJK + fontspec），不要用 pdfLaTeX。
- ⚠️ `guaExam.cls` **V2.0 起按系统字体名硬绑** 思源宋体 SC / 思源黑体 CN /
  霞鹜文楷（与 `guaLearningPlan.cls` 完全同构）——**这三族必须在 OS 里装好**，
  否则 fontspec 直接报 "font not found" 编译失败（旧 147 行版会退回 ctex 的
  Fandol，现用版不会）。安装包见学案技能的 `assets/fonts/`。
- `.tex` 主文件 + `cls` + `sty` 必须**同层**（LaTeX 相对被编译的 `.tex` 所在目录
  解析）。skill 的 Step 0 会自动把这些从 `assets/template/` 拷到工作目录。
- `guaStyles.sty` 已加载 `enumitem` 与 `hlist`，直接用即可。

## 6. 字体与依赖（易踩坑）

- 按**系统字体名**加载（无路径）：正文思源宋体 `Source Han Serif SC`、标题
  思源黑体 `Source Han Sans CN`、楷体 `霞鹜文楷 LXGW WenKai`（用于 `\kaishu`）。
  `guaExam.cls` **V2.0 自己就 `setCJKmainfont` / `setCJKsansfont` /
  `setCJKfamilyfont{kai}`**（与 `guaLearningPlan.cls` 同款），不再依赖 ctex
  默认字体集——所以三族缺失 = 编译失败，不是"观感变差"。
- 换机/新环境：装一次上述字体即可（cls 不改）。
- 常用宏：`` \md = \mathrm{d} ``、`\me = \mathrm{e}`、`\mD = \mathrm{D}`。
- ⚠️ **三类字符必须走自定义命令 / 数学模式，否则编译 0 error 也出错**（用户 2026-09-12 明确）：
  - 带圈数字 `①②③④`（U+2460–2473）→ `\circled{1}`（如 `\djyxx{\circled{1}...}`）；
  - 罗马数字 `Ⅰ Ⅱ`（U+2160–217F）→ `\djyRoman{1}` / `\djyroman{1}`；
  - 乘号 `×`（U+00D7）→ `$\times$`，除号 `÷`（U+00F7）→ `$\div$`
    （前两类**静默变空白**，乘号**静默变 `€`**，后者最隐蔽）。
  **编译前跑** `python3 scripts/check_risky_glyphs.py --dir <工作区>` 一次全扫
  （v2.5.0 起已覆盖 `×`/`÷`），别只看 `grep -c '^!'` 为 0。
- **数学写法三条定则**（用户 2026-09-12 定稿，与学案同口径；第 3 条 2026-10-16 加）：
  1. **图象名称整体进数学模式**：`$v-t$ 图象` / `$s-t$ 图象` / `$a-x$ 图像` ——
     变量与 ASCII `-` 同在数学模式内。**不要** `$v$－$t$`（全角 U+FF0D）或 `$v$-$t$`（拆分）。
     详见 `custom_commands.md` §4.4。
  2. **分式优先 `\dfrac`**：**包括选择题选项内部与行内公式**。
     `\djyxx` 按**宽度**判列，`\dfrac` 增加的高度不会让四列掉成两列
     （实证：`05周曲线运动2` Q6 四选项用 `\dfrac` 仍一行四列）。
     只在极窄四列下 `\dfrac` 造成 overfull 时才回退 `\frac`，且回退前先看渲染页。
     ⚠️ **本口径只覆盖试卷 / 学案（B5 10pt）**；**书 / 讲义 / 题库**（`guabook` /
     `guapaper`，A4 11pt）按**分档**：展示式 / 答案 → `\dfrac`，**行内与推导链 → `\frac`**
     （2026-10-16 用户裁决，见 `gua-book-scaffold/references/book_conventions.md`）。
  3. **向量一律 `\bm{}`**（**硬约束**，2026-10-16）：`\bm{v}` / `\bm{F}` / `\bm{a}`。
     **不用 `\vec{v}` / `\overrightarrow{v}`**（旧稿遗留写法）——`\bm` 已在 `guaStyles.sty`
     定义为 `\boldsymbol`（加粗、不斜）。`stylelint.py` 会把 `\vec{...}` / `\overrightarrow{...}`
     自动提升为 `\bm{...}`。
- 路径规则：见 §5。
