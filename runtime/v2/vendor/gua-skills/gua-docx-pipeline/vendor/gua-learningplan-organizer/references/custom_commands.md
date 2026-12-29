# guaLearningPlan 自定义命令 / 环境完整清单

本文件是 `gua-learningplan-organizer` skill 的**权威命令字典**，覆盖用户自研
`guaLearningPlan.cls` + `guaStyles.sty` 中的全部自定义命令、环境、颜色、数学缩写
与 TikZ 元件，并附**使用意图与方式**、以及用户已验证的 `.tex` 编写习惯。

> 改命令/环境的最终依据：`guaStyles.sty`（sty 定义全部自定义命令/环境）；
> 文档类选项、`\maketitle`、字体、页脚在 `guaLearningPlan.cls`。

## 0. 使用原则（最关键 — 生成时一律遵守）

**优先用自定义命令 / 环境去实现。** 凡下列需求，先查本清单有没有现成命令 / 环境：

- 板块 → `\djylanmu` ｜ 知识点 → `\djyzsd` ｜ 子知识点 → `\djysubzsd` ｜ 技能点 → `\djyjnd`
- 例题 → `djyexample` ｜ 题目 → `djyproblem` ｜ 小练习 → `djyexercise` ｜ 思考 → `djysikao`
- 选择 → `\djyxx` + `\djykh` ｜ 填空 → `\djytk` ｜ 答案 → `\djyda` ｜ 解析 → `djyjiexi`
- 单位/正体 → `\md` / `\dw` / `\oC` / `\K` / `\mmHg` / `\mol` … ｜ 圈码 → `\circled`
- 自绘元件 → `tanhuang` / `qiang` / `dianyuan` … 等 pic

**只有当本清单没有任何命令 / 环境能覆盖该需求时，才退回 LaTeX 标准写法**
（如标准 `enumerate`、`tabular`，标准 `figure` 等），且同样遵守"题目内 `enumerate`
一律裸用、不加可选参数"的约定（见 `template_conventions.md` §3）。

---

## 1. 文档级（guaLearningPlan.cls）

### 1.1 类选项
- `printanswer`：显示答案与解析（独立答案文件必加此选项）。
- `mobile`：手机竖屏 10×22cm + 护眼渐变背景。

### 1.2 标题与字体
- `\maketitle`：渲染标题页——右上角 Logo（`2026_04_30_17_10_02.png`）、居中大标题、
  姓名/日期栏、双横线；自动重置页码并把标题写入目录。
  **`\title` 只能调用一次，且必须在 `\maketitle` 之前。**
- 字体切换（重定义了 ctex 字体命令）：
  - `\songti` → 思源宋体 SC（正文，等同 `\rmfamily`）
  - `\heiti` → 思源黑体 CN（标题，等同 `\sffamily`）
  - `\kaishu` → 霞鹜文楷（注释/例题/解析，等同 `\CJKfamily{kai}`）

### 1.3 主题色（xcolor 名，可直接用于 `\textcolor{...}` / `\fill[...]`）
- 主色：`djycyan`（青）、`djyred`（红）、`djymidnight`（暗）、`djypurple`（紫）、`djywhite`（白）
- 辅助 UI 色：`uigreen` / `uiblue` / `uired` / `uigray` / `uilink` / `pkured`

### 1.4 页脚
由 `fancyhdr` + `lastpage` 渲染"标题·第 X 页（共 Y 页）"（`LastPage`）。

---

## 2. 板块 / 知识点（guaStyles.sty）

| 命令 | 意图 | 用法 |
|------|------|------|
| `\djylanmu{文本}` | 板块标签盒（青框白底） | 接受**任意文字**作板块名，不局限于 5 个标准名。如 `\djylanmu{筑基篇：考点梳理训练}`、`\djylanmu{巩固练习（详解）}` |
| `\djydljx` | 快捷插入"典例精析"板块 | 直接调用，等价于 `\djylanmu{典例精析}`（带间距修正） |
| `\djylxt` | 快捷插入"练习题"板块 | 同上 |
| `\djyzsd{知识点}` | 知识点标签盒（青色"知识点N"） | 自动计数 + 进目录；正文写知识内容 |
| `\djysubzsd{...}` | 子知识点 | 暗色加粗编号 |
| `\djyjnd{...}` | 技能点 | 青色"技能点N" |
| `\djykeypoint{文字}` / `\djykp{文字}` | 关键句加粗强调 | 行内强调，二者等价 |
| `\djysidenote[偏移]{文字}` | 边注 | 依赖 `marginnote`，可选偏移参数 |

> 注：用户实际常直接用 `\noindent\textcolor{djyred}{\textbf{【考点名】}}` 这类
> 红色加粗【】小标题标注考点，**不一定每次都用 `\djyzsd`**；二者可并存。

---

## 3. 题目环境（guaStyles.sty）

| 环境 / 命令 | 意图 | 用法要点 |
|------|------|------|
| `djyexample` | 例题 | 计数"例N."，内部已包 enumerate；题干写首行，可选参数留空 |
| `djyproblem` | 题目/练习 | 计数"N."，内部已包 enumerate；题干写首行，可选参数留空 |
| `djyexercise` | 小号练习 | 同结构、字号较小 |
| `djysikao` | 思考题 | "思考N"标签 |
| `djyxuanxiang` | 四选项布局环境（底层） | 一般**不直接用**，由 `\djyxx` 调用 |
| `\djyxx{A}{B}{C}{D}` | 选择题选项 | **仅限恰好 4 选项**；自动按选项宽度排 1/2/4 列；参数可为文字 / `$...$` / `\includegraphics`（选项即图时直接传入）；3 或 5 选项**勿用** `\djyxx`，改手写布局 |
| `\djykh{答案}` | 选择题括号 | 青框；`printanswer` 时显答案否则空框；**MCQ 题干结尾必用**，不要手写 `( )`；其后与 `\djyxx`/选项/图之间**留一空行**。✅ 2026-09-29 起定义已内置「掉行仍右对齐」兜底（`\hfill\null\hspace*{\fill}`，见 `template_conventions.md` §3） |
| `\djytk{答案}` | 填空下划线 | 楷体下划线，自带下划线（两侧勿加括号）；**只留占位，绝不写真答案**（只隐下划线、不隐文字 → 泄题）；**填空/实验/解答题的答案一律走 `\djyda{}`**；内部数学符号须 `$...$`；落文本模式（`$T=$\djytk{答案}$\,\mathrm{s}$`） |
| `\djyda{答案}` | 答案 | 简短答案，累积进汇总；`printanswer` 显"答案："；**填空 / 实验 / 解答题的答案落这里** |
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
- `\ra`(`\,⇒\,`)、`\RA`(`\quad⇒\quad`)、`\djyroman` / `\djyRoman`（罗马数字）

### 4.2 圈码与罗马数字
- `\cir{×}`：TikZ 圈（通用）
- `\cirr{×}`：公式 tag 圈（配合 `\tag*`）
- `\circled{×}`：**行内圈码**（实验步骤①…④ 用这个）
- `\djyroman{1}` → 小写罗马数字 `i`/`ii`；`\djyRoman{1}` → 大写 `I`/`II`
  （底层 `\romannumeral`，只吃数字 1–3999）。
  ⚠️ **不要直接写全角罗马数字字符 `Ⅰ`（U+2160）/`Ⅱ`（U+2161）**——当前字体栈
  （思源宋体 SC + xeCJK）**没有该字形，编译不报错、但输出里静默变成空括号**
  （见过 `（Ⅰ）用图钉将白纸固定…` 渲染成 `（）用图钉…`）。源文里写 `（Ⅰ）（Ⅱ）`
  的，一律转写成 `（\djyRoman{1}）（\djyRoman{2}）`（user 2026-09-10，2.7 Q5 实证）。
  同类高危字符：`ⅰⅱⅢⅣ` 等罗马数字区、部分全角数字/单位符号；拿不准的冷门字符
  落笔后**必须目视核一遍渲染页**。
- ⚠️ **带圈数字 `①②③④`（U+2460–U+2473）同样会静默丢失**（User 2026-09-10 二次实证）。
  思源宋体 SC 无该区字形，xeCJK 直接吞掉：编译 0 error、`grep -c '^!'` 为 0，
  渲染出来只是**空白**。见过的实例：
  - 3.1 Q1 选项 `顺序②①③④，①是事实…` → 渲染成 `顺序，是事实…`（选项全空）
  - 14.2 「重复步骤②③」→ 渲染成「重复步骤，」
  - 每日一题红标题 `【① 沿 AB 方向的加速度】` → 渲染成 `【沿 AB 方向的加速度】`

  一律改 `\circled{1}`（正文、选项里都一样），**不要**图省事敲裸字符。
- 🛠 **交付前自检**（一条命令，扫全套高危区）：
  ```bash
  python3 scripts/check_risky_glyphs.py <工作区>/*.tex
  # 或 python3 scripts/check_risky_glyphs.py --dir <工作区>
  ```
  覆盖 U+2460–24FF（圈码）、U+2160–217F（罗马数字）、U+2070–209F（上下标）、
  U+2100–214F（字母式符号），逐行报位置并给改法，退出码非 0 即表示有雷。

### 4.3 乘号 / 除号：**一律进数学模式**（用户 2026-09-12 明确）

- **乘号 `×` 必须写 `$\times$`，除号 `÷` 必须写 `$\div$`**，**不要**在文本模式里敲裸字符
  `×`（U+00D7）/`÷`（U+00F7）。
  ⚠️ 这不是美观问题：`×` 是 **Latin-1** 字符，当前字体栈（思源宋体 SC + xeCJK）
  **缺的不是字形的"位"、而是映射错了**——文本模式渲染出来是 **`€`**
  （实证：`05周曲线运动1` Q9 表格 `555mm×510mm×870mm` → 印成 `555mm€510mm€870mm`）。
  它与 §4.2 那两类"静默变空白"是**同一族坑**，但更阴——**编译 0 error、
  `check_risky_glyphs.py` 旧版扫不到**（该区不在原扫描范围，现已补入），
  只能靠**目视成品页**或新脚本命中。
- 正确写法（量 → 数学模式，与 `template_conventions.md` §9 同口径）：

  | 源里形态 | 错（渲染成 €） | 对 |
  |---|---|---|
  | 二维/三维尺寸连乘 | `555mm×510mm×870mm` | `$555\,\mathrm{mm}\times510\,\mathrm{mm}\times870\,\mathrm{mm}$` |
  | 数字相乘 | `4×5=20` | `$4\times5=20$` |
  | 除以 | `6÷2` | `$6\div2$` |

- 判据：`×`/`÷` 两侧只要出现数字（含带单位量），就是**数学表达式**，整体套 `$...$`；
  若确在正文语句里作分隔符（极罕见），也走 `$\times$` 而非裸字符。

### 4.4 其它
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

## 6. 用户已验证的 .tex 编写习惯（生成时默认采用）

1. **类与标题**：`\documentclass{guaLearningPlan}`（答案版加 `[printanswer]`）；
   `\title{...}`+`\author{大瓜物理}`+`\date{}`+`\maketitle`，**不用 `\section`**。
2. **板块名常自定义**：`\djylanmu{筑基篇：考点梳理训练}`、`\djylanmu{进阶篇：211能力训练}`、
   `\djulanmu{巩固练习（详解）}` 等，不局限于 5 个标准名。
3. **考点小标题**：用 `\noindent\textcolor{djyred}{\textbf{【考点名】}}`（红色加粗【】），
   与 `\djyzsd` 并存使用。
4. **进阶篇前**可手加 `\newpage` 分页。
5. **选择题**：题干末 `\djykh{答案}` →（有图则 `center` 插图）→ **空一行** →
   `\djyxx{A}{B}{C}{D}`。
6. **选项形态**：可为纯文字、`$...$` 数学、或直接 `\includegraphics`（选项即图）。
7. **填空**：`$T=$\djytk{答案}$\,\mathrm{s}$`（djytk 落文本模式，数学包两侧）。
   ⛔ **`\djytk{}` 只留占位**；真答案写 `\djyda{…}`（写进 `\djytk` 会泄给学生版）。
8. **"哪些说法正确"类**：选项用 `\noindent\textbf{A.}~...\hfill\textbf{B.}~...` 布局 +
   `\circled{1}` 圈码编号。
9. **实验数据表**：`tabular` 放进 `minipage`，与图并排（如 `0.66\linewidth` 表 +
   `0.32\linewidth` 图，`\hfill` 隔开）。
10. **实验步骤**：用 `\circled{1}`…`\circled{4}` **独立成段**（同 14.2），
    其后可接"完成下列填空："/"回答下列问题：" + `enumerate` 装小问（同 1.6/14.2/2.6）。
11. **实验/测量题配图**：一律 `\begin{center}...\end{center}` 居中，就源文的自然位置
    （**规则，非特例**；用户 2026-09-10 定死。实证：14.2、1.6、2.6 全部 center）。
    **不要**挪到题末、**不要** flushright——flushright 只给计算题/解答题。
12. **独立答案文件**：`\documentclass[printanswer]{guaLearningPlan}`、
    `\title{原文件名（答案）}`、`\djylanmu{巩固练习（详解）}`；每题
    `\begin{djyproblem}`+题干+`\begin{djyjiexi}`+逐小题完整推导+`\end{djyjiexi}`+`\end{djyproblem}`。
13. **数学规范**：用 `\md`/`\me`/`\mi`、`\displaystyle`、`\dfrac`、`\Bigl/\Bigr`；
    长式用 `aligned`，溢出时改 `aligned[t]` 折行。
    **分数一律优先 `\dfrac`**（含选项与行内，见 `template_conventions.md` §10）——
    本口径只覆盖**学案 / 试卷**（B5 10pt）；**书 / 题库**按分档（展示 `\dfrac`、行内 `\frac`）。
    **向量一律 `\bm{}`**（`\bm{v}` / `\bm{F}`），**不用 `\vec{}` / `\overrightarrow{}`**（2026-10-16 硬约束）。
14. **图片**：文件名 `<源文件名（学生版定稿）>_NN.png`，放 `fig/`；宽度用 cm 精确匹配
    源显示宽度（如 `14.66cm`、`2.50cm`）；**只** `\includegraphics` 占位。
15. **题目内 `enumerate`**：一律裸用，不加任何可选参数（见 `template_conventions.md` §3）。
16. **题干末 `\djykh{答案}` 外侧不要再加中文 `（）`** —— `\djykh` 自带青框括号占位，
    外面再包 `（）` 会重复（user 2026-09-06 复核）。
17. **填空 `\djytk` 紧贴前后**：单位/数值包进数学、`\djytk` 落文本，如
    `$v_G=$\djytk{答案}$\,\mathrm{m/s}$`（**只留占位，答案走 `\djyda`**）；
    题干内原有的字面 `（ ）` 留空写作 `（~~）`，**不要**在那里用 `\djykh`。
18. **图象名称**：整体进数学模式 —— `$v-t$ 图象`、`$s-t$ 图象`、`$a-x$ 图像`，
    **不要**写 `$v$－$t$`（全角）或 `$v$-$t$`（拆分）。见 §4.4。
