# guaExam 自定义命令 / 环境完整清单（考试卷专用）

本文件是 `gua-exam-organizer` skill 的**权威命令字典**，覆盖用户自研
`guaExam.cls` + `guaStyles.sty` 中的全部自定义命令、环境、颜色、数学缩写与
TikZ 元件，并附**使用意图与方式**、以及用户已验证的试卷 `.tex` 编写习惯。

> 改命令/环境的最终依据：`guaStyles.sty`（sty 定义全部自定义命令/环境）；
> 文档类选项、`\maketitle`、字体、页脚在 `guaExam.cls`。

## 0. 使用原则（最关键 — 生成时一律遵守）

**优先用自定义命令 / 环境去实现。** 凡下列需求，先查本清单有没有现成命令 / 环境：

- 大题 → `\section` ｜ 小题 → `djyproblem` ｜ 例题 → `djyexample`
- 选择 → `\djyxx` + `\djykh` ｜ 填空 → `\djytk` ｜ 答案 → `\djyda` ｜ 解析 → `djyjiexi`
- 单位/正体 → `\md` / `\dw` / `\oC` / `\K` / `\mmHg` / `\mol` … ｜ 圈码 → `\circled`
- 自绘元件 → `tanhuang` / `qiang` / `dianyuan` … 等 pic

**只有当本清单没有任何命令 / 环境能覆盖该需求时，才退回 LaTeX 标准写法**
（如标准 `enumerate`、`tabular`，标准 `figure` 等），且同样遵守"题目内 `enumerate`
一律裸用、不加可选参数"的约定（见 `template_conventions.md` §4）。

---

## 1. 文档级（guaExam.cls）

### 1.1 类选项
- `printanswer`：显示答案与解析（答案版必加此选项；同一份 `.tex` 加/去该选项
  即在学生版/教师版之间切换）。
- `mobile`：手机竖屏 10×22cm + 护眼渐变背景（试卷一般不用）。

### 1.2 标题与字体
- `\maketitle`：**渲染试卷头**——右上角 logo（`images/2026_04_30_17_10_02.png`）、
  主标题（`\title`）、科目行（`\author`）、考试信息（`\date`，自动补全角括号）、
  以及"注意事项"三条。**无硬编码**：时长/满分写在 `\date{}` 里。
  **`\title` / `\author` / `\date` 各只调用一次，且必须在 `\maketitle` 之前。**
- 字体切换（重定义了 ctex 字体命令）：
  - `\songti` → 思源宋体 SC（正文，等同 `\rmfamily`）
  - `\heiti` → 思源黑体 CN（标题/大题标题，等同 `\sffamily`）
  - `\kaishu` → 霞鹜文楷（注释/解析/填空下划线，等同 `\CJKfamily{kai}`）

### 1.3 `\section` 重定义为"大题"
`guaExam.cls` 把 `\section` 重定义为中文大写序号大题：
- `\section{大题题干}` → 渲染"一、二、三、…" + 黑体大题标题，进目录。
- `\section*{标题}` → 不编号、不进目录。
- **试卷用 `\section` 表示大题；不要用学案的 `\djylanmu` 板块命令。**

### 1.4 主题色（xcolor 名，可直接用于 `\textcolor{...}` / `\fill[...]`）
- 主色：`djycyan`（青）、`djyred`（红）、`djymidnight`（暗）、`djypurple`（紫）、`djywhite`（白）
- 辅助 UI 色：`uigreen` / `uiblue` / `uired` / `uigray` / `uilink` / `pkured`

### 1.5 页眉页脚
由 `fancyhdr` + `lastpage` 渲染"标题·物理·试卷第 X 页（共 Y 页）"（`LastPage`）。

---

## 2. 板块 / 知识点（guaStyles.sty）

| 命令 | 意图 | 用法要点 |
|------|------|------|
| `\djylanmu{文本}` | 板块标签盒（青框白底） | **试卷一般不用**；这是学案板块命令。试卷大题用 `\section`。仅在个别试卷需要插入"知识精要"类提示盒时才用。 |
| `\djyzsd{知识点}` | 知识点标签盒 | 试卷少见；若需标注考点可用 |
| `\djyjnd{...}` | 技能点 | 少见 |
| `\djysidenote[偏移]{文字}` | 边注 | 依赖 `marginnote`，可选偏移参数 |

> 试卷常用红色加粗【】小标题标注考点：`\noindent\textcolor{djyred}{\textbf{【考点名】}}`。

---

## 3. 题目环境（guaStyles.sty）

| 环境 / 命令 | 意图 | 用法要点 |
|------|------|------|
| `djyproblem` | 小题/题目 | **环境，不是命令**。计数"N."，内部已包 enumerate；题干写首行，可选参数留空 |
| `djyexample` | 例题 | 计数"例N."，内部已包 enumerate；试卷中少见（多作例题卷用） |
| `djyxuanxiang` | 四选项布局环境（底层） | 一般**不直接用**，由 `\djyxx` 调用 |
| `\djyxx{A}{B}{C}{D}` | 选择题选项 | **与学案 `gua-learningplan-organizer` 用法完全一致**：**仅限恰好 4 选项**；直接写四个选项，**模板自动按选项宽度排 1/2/4 列，无需也不写列数参数**；参数可为文字 / `$...$` / `\includegraphics`（选项即图时直接传入，模板自动排）；3 或 5 选项**勿用** `\djyxx`，改手写布局 |
| `\djykh{答案}` | 选择题括号 | 青框；`printanswer` 时显答案否则空框；**每道选择题题干结尾必用**，不要手写 `( )`；其后与 `\djyxx`/选项/图之间**留一空行** |
| `\djytk{答案}` | 填空下划线 | 楷体下划线，自带下划线（两侧勿加括号）；**只留占位，绝不写真答案**（只隐下划线、不隐文字 → 泄题）；**填空/实验/解答题的答案一律走 `\djyda{}`**；内部数学符号须 `$...$`；落文本模式（`$T=$\djytk{答案}$\,\mathrm{s}$`） |
| `\djyda{答案}` | 答案 | 简短答案 |
| `djyjiexi` | 解析环境 | 楷体；受 `printanswer` 开关控制 |
| `\djydatiqu[内容]{高度}` | 答题区虚线框 | 高度 `-1` 表示延展到页底 |
| `\printallanswers` | 答案汇总页 | 收集所有 `\djykh`/`\djyda`，在文档末尾输出 |

---

## 4. 数学 / 排版辅助（guaStyles.sty）

### 4.1 数学正体缩写与单位
- 微分/常数：`\md=\mathrm{d}`、`\mD=\mathrm{D}`、`\me=\mathrm{e}`、`\mi=\mathrm{i}`
- `\dw{量}` = `\,\mathrm{量}`（单位前小间隔正体）
- `\degree` = `^\circ`；`\oC` = `\,^\circ\mathrm{C}`；`\K` = `\,\mathrm{K}`
- `\mmHg`、`\mol`、`\ptr`(p_tr)、`\Vtr`(V_tr)、`\Ctr`(C_tr)
- `\dbar`（dbar 符号）、`\bm{向量}`（加粗）、`\ee`（mathscr{E}）
  ⚠️ **向量一律 `\bm{}`**（`\bm{v}` / `\bm{F}`）—— **硬约束**（2026-10-16）；
  不再用 `\vec{}` / `\overrightarrow{}`（旧稿遗留），stylelint 会把它们提升为 `\bm{}`。
- `\ra`(`\,⇒\,`)、`\RA`(`\quad⇒\quad`)、`\djyroman` / `\djyRoman`（罗马数字，试卷轨道编号常用 `\djyRoman{1}`）

### 4.2 圈码
- `\cir{×}`：TikZ 圈（通用）
- `\cirr{×}`：公式 tag 圈（配合 `\tag*`）
- `\circled{×}`：**行内圈码**（实验步骤①…④、选项序号 `\circled{1}` 用这个）
  ⚠️ **别写裸的圈码字符 `①②③④`（U+2460–U+2473）**：思源宋体 SC 无该区字形，
  xeCJK **静默吞掉**——编译 0 error，渲染出来是空白（实证：3.1 Q1 选项
  `顺序②①③④` 整段渲染成空白；14.2「重复步骤②③」丢成「重复步骤，」）。
  一律用 `\circled{1}`。同类还有全角罗马数字 `Ⅰ Ⅱ`（U+2160/2161）→ `\djyRoman{1}`。
  交付前用 `gua-learningplan-organizer` 的 `scripts/check_risky_glyphs.py --dir <工作区>`
  扫一遍（跨 skill 通用，扫的是 `.tex`）。
- 罗马数字**一律走自定义命令**：`\djyroman{1}` → `i`/`ii`，`\djyRoman{1}` → `I`/`II`
  （底层 `\romannumeral`，只吃 1–3999）。试卷大题/轨道编号用大写 `\djyRoman{n}`。

### 4.3 乘号 / 除号：**一律进数学模式**（用户 2026-09-12 明确）
- **乘号 `×` 必须写 `$\times$`，除号 `÷` 必须写 `$\div$`**，不要敲裸字符 `×`（U+00D7）/`÷`（U+00F7）。
  ⚠️ 这不是美观问题：`×` 是 Latin-1 字符，当前字体栈把它**映射错**——文本模式渲染成 **`€`**
  （实证：`05周曲线运动1` Q9 表格 `555mm×510mm×870mm` → 印成 `555mm€510mm€870mm`）。
  **编译 0 error、旧版 `check_risky_glyphs.py` 也扫不到**（该区不在原扫描范围，v2.5.0 起已补入），
  只能靠**目视成品页**或新脚本命中。
- 写法：`4×5=20` → `$4\times5=20$`；`6÷2` → `$6\div2$`；
  `555mm×510mm×870mm` → `$555\,\mathrm{mm}\times510\,\mathrm{mm}\times870\,\mathrm{mm}$`。
  判据：`×`/`÷` 两侧出现数字（含带单位量）即数学表达式，整体套 `$...$`。

### 4.4 图象名称：**整体**进数学模式（用户 2026-09-12 明确）

「$v-t$图象」「$s-t$图象」「$a-x$图像」这类引用，变量**和**连字符写进**同一个** `$...$`，
连字符用 **ASCII `-`**：

| 错 | 对 |
|---|---|
| `$v$－$t$ 图象`（全角 U+FF0D，拆两段数学） | `$v-t$ 图象` |
| `$v$-$t$ 图象`（ASCII，但拆两段数学） | `$v-t$ 图象` |
| `v-t图象`（纯文本，变量无斜体） | `$v-t$ 图象` |

理由：$v$、$t$ 是斜体变量、`-` 是数学减号，整体是**一个关系式**；拆分会连字体和间距都错。
详见 `template_conventions.md` §6。

### 4.5 其它
- `\boxed{...}`：被重定义为**青色填充框**（替换默认黑框）
- `\figcaption{...}` / `\tabcaption{...}`：在 `figure`/`table` 环境外给图/表加标题
- `\tcell{...}`：表格单元格内换行（`\begin{tabular}{c}...\end{tabular}`）

---

## 5. TikZ 元件（guaStyles.sty，需自绘电路/力学图时用）

### 5.1 样式（tikzstyle / tikzset）
- `mline` = 粗青实线 ｜ `rline` = 粗暗色虚线 ｜ `axis` = 带箭头粗线 ｜ `tc` = 斜线填充图案
- `global scale=<n>`：整体缩放（含 node）
- `mid arrow=<col>`：路径中点加箭头装饰

### 5.2 预定义 pic（用法：`pic [可选变换] {名字=参数}`）
- `tanhuang=长度`：弹簧（例 `pic [xscale=-1,rotate=90] {tanhuang=1}`）
- `qiang=长度`：墙（带斜线填充）
- `jiedi`：接地符号
- `kaiguan`：开关
- `dianyuan`：电源
- `dianzu`：电阻
- `Bin` / `Bout`：二进制输入 / 输出点

> 注意：这些是"**你要自己画图**"时才用（自绘电路/弹簧等）。与"不 TikZ 重画
> 原 PDF 配图"是两回事——源文件截图一律只插 `\includegraphics` 占位。

---

## 6. 用户已验证的试卷 .tex 编写习惯（生成时默认采用）

1. **类与标题**：`\documentclass{guaExam}`（答案版加 `[printanswer]`）；
   `\title{...}`+`\maketitle`，**大题用 `\section`，不用 `\djylanmu`**。
2. **大题标题即 `\section` 参数**：如
   `\section{单项选择题：本题共7小题，每题4分，共28分。…}`、
   `\section{多项选择题：本题共3小题，每题6分，共18分。…}`、
   `\section{非选择题，共54分。}`。
3. **小题即 `djyproblem` 环境**：可选参数留空，题干写首行。一道大题下多个
   `djyproblem`（每个计算/实验大题一个）。
4. **选择题**：题干末 `\djykh{答案}` →（有图则 `center` 插图）→ **空一行** →
   `\djyxx{A}{B}{C}{D}`（与学案完全一致：自动按选项宽度排 1/2/4 列，不写列数）。
5. **选项形态**：可为纯文字、`$...$` 数学、或直接 `\includegraphics`（选项即图）。
6. **填空**：`$T=$\djytk{答案}$\,\mathrm{s}$`（djytk 落文本模式，数学包两侧）。
   ⛔ **`\djytk{}` 只留占位**；真答案写 `\djyda{…}`（写进 `\djytk` 会泄给学生版）。
7. **实验器材列表**：用 `hlist`（如
   `\begin{hlist}[label=\Alph{hlisti}.,...]N \hitem ... \end{hlist}`）。
8. **实验步骤**：用 `\circled{1}`…`\circled{4}` **独立成段**。
9. **非选择题小问**：`\begin{enumerate}` 裸用（不加 `[label=...]`），小问
   `\item` 直接写。
10. **实验/测量题配图**：一律 `\begin{center}\includegraphics...\end{center}`
    居中，就源文的自然位置（**规则，非特例**；用户 2026-09-10 定死，与学案同口径）。
11. **计算题/解答题配图**：题目最后、`\end{djyproblem}` 之前用 `\begin{flushright}
    \includegraphics...\end{flushright}`；无图则不写 `flushright`。
12. **选择题题干配图**：`\begin{center}\includegraphics...\end{center}` 放题干后、
    `\djykh` 与 `\djyxx` 之间。
13. **独立/同文件答案版**：同份 `.tex` 加 `printanswer` 选项即显示答案；或新建
    `\documentclass[printanswer]{guaExam}` + `\title{原文件名（答案）}` +
    `\maketitle` + 同样 `\section`/`djyproblem` 结构，解析写进 `djyjiexi`。
14. **数学规范**：用 `\md`/`\me`/`\mi`、`\displaystyle`、`\dfrac`、`\Bigl/\Bigr`；
    长式用 `aligned`，溢出时改 `aligned[t]` 折行。
    **分数一律优先 `\dfrac`**（含选项与行内，见 `template_conventions.md` §6）——
    本口径只覆盖**试卷 / 学案**（B5 10pt）；**书 / 题库**按分档（展示 `\dfrac`、行内 `\frac`）。
    **向量一律 `\bm{}`**（`\bm{v}` / `\bm{F}`），**不用 `\vec{}` / `\overrightarrow{}`**（2026-10-16 硬约束）。
15. **图片**：文件名 `<源文件名>_NN.png`，放 `fig/`；宽度用 cm 精确匹配源显示
    宽度（如 `4.0cm`、`14.66cm`）；**只** `\includegraphics` 占位。
16. **题目内 `enumerate`**：一律裸用，不加任何可选参数（见 `template_conventions.md` §4）。
17. **题干末 `\djykh{答案}` 外侧不要再加中文 `（）`** —— `\djykh` 自带青框括号占位。
18. **填空 `\djytk` 紧贴前后**：单位/数值包进数学、`\djytk` 落文本，如
    `$v_G=$\djytk{答案}$\,\mathrm{m/s}$`（**只留占位，答案走 `\djyda`**）；
    题干内原有的字面 `（ ）` 留空写作 `（~~）`，**不要**在那里用 `\djykh`。
19. **图象名称**：整体进数学模式 —— `$v-t$ 图象`、`$s-t$ 图象`、`$a-x$ 图像`；
    **不要**写 `$v$－$t$`（全角）或 `$v$-$t$`（拆分）。见 §4.4。
