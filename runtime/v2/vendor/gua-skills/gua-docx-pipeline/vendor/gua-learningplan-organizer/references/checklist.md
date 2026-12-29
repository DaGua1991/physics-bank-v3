<!-- 本页是 gua 学案 / 试卷排版技能的**交付验收清单（排版侧）**。
     canonical = gua-learningplan-organizer/references/checklist.md
     echo      = gua-exam-organizer/references/checklist.md
     两份**逐字节相同**，由 gua-docx-pipeline/scripts/sync_vendor.py 机械同步
     —— 只改 canonical 这一份，单独改另一份会被覆盖。
     什么时候读：**开工前过 A 组**；**交出去之前逐条勾 B–F 组**。 -->

# 排版交付验收清单（学案 / 试卷通用，逐条勾）

> **用法**：把本页复制到工作笔记，先用 §0 填本次的实际值，然后**逐条打勾**。
> **不许凭印象勾** —— 每条都给了一个可复制的命令或一个可执行的检查；
> 没跑就说「通过」等于没做，这是本清单存在的唯一理由。
>
> **本页的射程**：只覆盖**排版侧**（内容与图已到手 → 落笔 → 编译 → 落版 → 交付）。
> 若本次是**一条龙 `gua-docx-pipeline`**（`.docx` 进来），
> **提图 / 公式恢复 / 图-题映射**那几组归编排层的清单
> （`gua-docx-pipeline/references/checklist.md`，那是全集，本页是它的排版侧子集）。
>
> **先读这两份再落笔**：`references/template_conventions.md`（骨架与硬约定）
> + `references/custom_commands.md`（命令全集）。**不要凭记忆写模板命令。**

---

## ⚡ 更快的路：一条命令跑完 A–G 组（推荐先用它，再回头勾本页）

A–G 组里**可机器判定**的部分已固化成 `scripts/preflight.py`。它把「靠自觉逐条勾」
变成**退出码可判的硬门**：任一项 FAIL → 退出码 1 → **不许交付**。

```bash
# 学生版（最常用）
python3 scripts/preflight.py "42周 滚动测试2.tex" --expect-problems 15 --expect-figures 13

# 全套（含 E3 图-题配对 + E1.2/E1.3 源码图自检，需源卷 docx/PDF + fig/），并顺手清中间件
python3 scripts/preflight.py "卷名.tex" --expect-problems 15 --expect-figures 13 \
        --source "源卷.docx" --fig-dir fig --stem "卷名前缀" --clean

# 教师版（反向校验：必须有答案区）
python3 scripts/preflight.py "卷名.tex" --expect-problems 15 --mode answer

# 复检历史成品（不重编译，直接读已有 PDF 跑 E 组）
python3 scripts/preflight.py "卷名.tex" --expect-problems 15 --skip-compile

# 只查风格（G1 单项），能自动修的跑 --fix
python3 scripts/stylelint.py "卷名.tex"
python3 scripts/stylelint.py "卷名.tex" --fix

# CI / 严格模式（SKIP 也算失败）
python3 scripts/preflight.py "卷名.tex" --expect-problems 15 --strict
```

| 组 | 门禁项 | 判据 |
|---|---|---|
| A | XeLaTeX / 模板同层 / 三族字体 | 找不到即 FAIL |
| B | 题数对账 / 环境配对 / 图数对账 / 档位开关 | 不等即 FAIL |
| **E-1** | **图零缺失 / 图显示比例**（源码层，给 `--source` 才跑） | 缺图·比例不符即 FAIL |
| C | 缺字形高危字符 / `\djyproblem[题干]` 误用 | 命中即 FAIL |
| **G** | **风格合规**（`stylelint.py`：可自动修项 + 结构失败项） | 可修>0 或 R 档 FAIL 即 FAIL；提醒项只 WARN；**「仅记录」不计入** |
| D | 两遍编译 / `^!`==0 / Missing==0 / Overfull==0 / PDF 有效 | 非 0 即 FAIL |
| E | 题号连续 / 答案区 / 图-题全局配对 | 缺号·串答案·未配对即 FAIL |

**人机分工（别把脚本当全部）**：
- `preflight.py` 管 **A–G 组里能机器判定的部分** —— 它验的是「有没有明显错误」；
- **F 组全部**（交付物齐全、**疑点清单必给**、边界自查）它管不了；
- **C 组的「写法定则」**（`\djykh` 后空行、图位按题型、`enumerate` 不加参数…）它只管
  到 **C6 风格合规**能机械判的那几条 —— 哪张图该放哪、哪个字是不是笔误，它判不了。
- 所以标准流程是：**先跑 preflight 到退出码 0 → 再回头把本页 B–F 组逐条勾一遍**。
  脚本全绿 ≠ 可以交付；**两者都过**才算。

> **G 组的「仅记录」是什么**：`stylelint.py` 里有一类条目（`F2`/`F3`：行内数学
> `$ x $` 要不要紧写、中文与 `$` 之间要不要空格）**风格包明写、全量语料实测却相反**
> （书里带空格 1557 : 紧写 25）。脚本**如实报出冲突但不计入成败**，也不自动改
> （要改得显式 `--fix-math-spacing`）。这条归作者裁决，工具不替人定。

> 只装了某一个原子技能时：`preflight.py` / `stylelint.py` 也在**该技能自己的 `scripts/`** 下
> （三个 skill 共用一份，`sync_vendor.py` 同步），直接 `python3 scripts/preflight.py` 即可。

---

## 0. 本次任务上下文（先填，防止套用别的卷的经验值）

| 项 | 值 |
|---|---|
| 源文件 | `____________` |
| 产物 `.tex` / `.pdf` | `____________` |
| **源卷实有题数**（自己把题号点一遍，**不要抄上一卷的**） | `______` |
| 题区图预期张数（= 题干说「如图所示」的题数） | `______` |
| 目标模板档 | ☐ 学案 `guaLearningPlan`　☐ 试卷 `guaExam` |
| 版本 | ☐ 学生版（不带答案）　☐ 教师版 / `printanswer` |

> ⚠️ **题量这一格有实证坑**：`27周` 是 16 题、`42周` 是 15 题。写死一个经验值会让自检
> **报假故障**，甚至去改本来是正确的内容。
>
> ⚠️ **档位别选错**：**周测卷 / 滚动测试 = 学案档**（内容是卷面、壳是学案，
> 板块写 `\djylanmu{一、单选题}…`）。实证 84 份成品**无一例**用 `guaExam`。
> 只有用户明确说「做成试卷 / 考试卷 / 自编卷 / 要试卷头」才走试卷档。

---

## A. 开工前（确认环境，缺一就是静默失败）

- [ ] **A1 运行前提全过**：`python3 -c "import pymupdf, PIL; print('ok')"` 打印 ok；
      `which xelatex` 有路径。缺 `pymupdf` → 配图尺寸 / 题号复核全部不可用；
      缺 `xelatex` → 无法编译（改走 Overleaf 或只交 `.tex`，**要告诉用户**）。
- [ ] **A2 模板已 provision 到工作区**（`.txt` 伪装要**还原扩展名**，否则 LaTeX 直接找不到文档类）：

  | 档 | 要落到工作区的文件 |
  |---|---|
  | 学案 | `guaLearningPlan.cls` + `guaStyles.sty` + **logo `2026_04_30_17_10_02.png`**（保持 `.png` 名） |
  | 试卷 | `guaExam.cls` + `guaStyles.sty` + **logo `2026_04_30_17_10_02.png`**（放 `images/`，**缺它 = 编译硬报错**）；编译手机模式再带 `2026_04_26_09_46_35.png` |

  ⚠️ 工作区已有同名模板时**先比对再决定**，**不要静默覆盖**用户改过的版本。
- [ ] **A3 先读规范再落笔**：实际打开 `references/template_conventions.md`
      + `references/custom_commands.md`（**指本 skill 自己的 `references/`**）。
- [ ] **A4 字体可用（学案档是硬依赖）**：
      学案 `guaLearningPlan.cls` 按**系统字体名**引用 思源宋体 SC / 思源黑体 CN / 霞鹜文楷，
      三者缺任一 → 编译 `0 error` 而输出**空白/方块**（xeCJK 对缺字形是**静默丢字**）。
      试卷 `guaExam.cls` **V2.0 起同样按系统字体名硬绑这三族**（与学案同构）——
      缺任一即 fontspec "font not found"、**编译直接失败**（旧 147 行版才退回 ctex
      的 Fandol，现用版不会）。

---

## B. 输入与结构

- [ ] **B1 内容源已定且已到手**：`.md` 直读 / IMA 链接走连接器 / 文本 PDF 或 docx 走
      `scripts/extract_pdf.py` / 图片式 PDF 走 OCR 连接器、否则渲染页面**逐页读图转写**。
      **不要假设模型能直接读 PDF 内的图**。
- [ ] **B2 配图已就位**：PNG 全部落在工作区 `fig/`（`\graphicspath` 含它，
      故 `\includegraphics` **只写文件名、不写路径**）；**每张图归属哪道题已确定**，
      顺序不靠猜（走编排层时由 `probe.py pair` 定案）。
- [ ] **B3 板块映射（两档写法不同，别混）**：

  | 档 | 板块 → 命令 |
  |---|---|
  | 学案 | `\djylanmu{知识精要 / 典例精析 / 巩固练习 / 方法提炼}`；**整份文档不用 `\section`**，`\title`+`\maketitle` 就是总标题 |
  | 试卷 | **`\section{大题题干}`**（模板重定义为中文大题「一、二、…」）；**不用 `\djylanmu`** |

  源文没有显式板块标签时按线索词归类，并在交付时标 `（待复核）`。
- [ ] **B4 题目环境数 == §0 的源卷实有题数**：
      `grep -c 'begin{djyproblem}' FILE.tex`
      ⚠️ 漏排一整道题时，`djyproblem` 自动编号只是整体前移，**日志毫无痕迹**
      （实测 `22周 交变电流2` 漏 Q14 → 末题变 15，error / Overfull 全 0）。

---

## C. 落笔（命令与内容，最容易糊过去的一组）

- [ ] **C1 命令优先用 custom**：`\djylanmu` / `\djyzsd` / `djyexample` / `djyproblem` /
      `\djyxx`+`\djykh` / `\djytk` / `djyjiexi` / `\circled` / `\djyRoman` / `\md` `\me` `\mi`
      —— 查 `references/custom_commands.md`，**不要手搓 boxed/tabular 替身**。
- [ ] **C2 三类字符必须改写，否则编译 0 error 却静默出错**：

  | 源里 | 写成 | 不改的后果 |
  |---|---|---|
  | `×`(U+00D7) `÷`(U+00F7) | `$\times$` / `$\div$` | **静默变 `€`** |
  | `①②③④`(U+2460–2473) | `\circled{1}\circled{2}…` | **静默变空白** |
  | `Ⅰ Ⅱ Ⅲ`(U+2160–217F) | `\djyRoman{1}`（大）/ `\djyroman{1}`（小） | **静默变空白** |

- [ ] **C3 五条写法定则**：① 图象名整体进数学模式 `$v-t$ 图象`（**别** `$v$－$t$`）；
      ② 分式优先 `\dfrac`（含行内与选项内，仅极窄四列 overfull 才回退 `\frac`；
         ⚠️ **此档只管学案 / 试卷**——书 / 题库（A4 11pt）走分档：展示 `\dfrac`、行内 `\frac`）；
      ③ `\djykh{答案}` 与 `\djyxx` 之间**必须空一行**（功能正确性，否则选项错位）；
      ④ `\djytk` 落**文本模式**、**两侧不加括号**（自带下划线），且**只留占位**——
         真答案走 `\djyda{}`（写进 `\djytk` 会泄给学生版，2026-10-08 裁决）；
      ⑤ 向量一律 `\bm{}`（`\bm{v}`/`\bm{F}`），**不用 `\vec{}` / `\overrightarrow{}`**（2026-10-16）。
- [ ] **C4 图位按题型判（与源 PDF 版式无关）**：

  | 题型 | 落笔位置 |
  |---|---|
  | 选择题**题干图** | `\begin{center}` 居中，题干后、`\djykh` 与 `\djyxx` 之间 |
  | **实验 / 测量题**图（装置 / 数据 / 读数 / 含作答子图） | **`\begin{center}`，就源文的自然位置**（规则，非特例；**不要**挪题末、**不要** flushright） |
  | **计算 / 解答题**配图 | 题末、所有小问之后 `\begin{flushright}`；**无图就不要写空的 flushright** |
  | **选项本身是图** | `\includegraphics` 直接作为 `\djyxx` 的四个参数（模板自动定列数） |

  并排图 / 宽图先算总宽：`djyproblem` 顶层 ≤15.4 cm、内嵌 `enumerate` 里 ≤14.3 cm；
  超了**显式叠两行**，别硬缩。**凡 >14 cm 的图，编译后必须 `grep Overfull` 复核。**
- [ ] **C5 源文疑点一律照排**：疑似笔误 / 残缺表述**先照排**，**不擅自改、不借机做物理纠错**；
      逐条记进 F2 清单待用户裁决。**A 档**（有同卷内部证据的明显错误）才直接改，并列入「已修正清单」。
- [ ] **C6 风格合规**：`python3 scripts/stylelint.py "FILE.tex"`
      —— 把 `dongjy-tex-style/` 风格包压成 26 条可执行判据（preflight 的 **G1** 就是它）。

  ```bash
  python3 scripts/stylelint.py "FILE.tex"          # 只检查
  python3 scripts/stylelint.py "FILE.tex" --fix    # 改前存 .bak，只改无语义风险的 8 条
  python3 scripts/stylelint.py --list              # 看全部判据 + 各自来源条款
  ```

  **可自动修（F 档，直接 `--fix`）**：行首空格缩进→硬 Tab · `\quad` 后接汉字补 `{}` ·
  中文里的半角 `,`/`.` 归全角（小数点与 `.docx`/`.png` 文件名不误伤）·
  `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}` · 残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` ·
  `①`→`\circled{1}`、`Ⅰ`→`\djyRoman{1}`。

  **需人判断（R 档，只报不改）**：题内 `enumerate` 带可选参数 · **`\djytk{}` 里写了真答案（泄题）** ·
  `\djyda` 落在 `\end{djyproblem}` 之后 · 手写空括号 `（　　）` · `\djyxx` 参数不是 4 个 ·
  数学模式里的中文下标 · 并排图总宽超限 · 裸单位 · 跨类命令（学案里写试卷专有命令）。

  > ⚠️ `--fix` **默认不动**「行内数学紧写 / 中文与 `$` 去空格」这两条
  > （`F2`/`F3`）—— 风格包明写，但全量语料实测相反。要一起改需显式
  > `--fix-math-spacing`，**先想清楚再敲**。

---

## D. 编译与清理

- [ ] **D1 编译前先跑高危字形自检**：
      `python3 scripts/check_risky_glyphs.py --dir <工作区>`
      **非 0 退出即表示有雷**：圈码 / 罗马数字 / `×` `÷` / **西里尔同形字母**（U+0400–04FF）。
      逐条改完再编译。**两档都要跑**（学案 + 试卷通用）。
- [ ] **D2 `xelatex -interaction=nonstopmode FILE.tex` 跑两遍**（第二遍解 `LastPage` 交叉引用）。
- [ ] **D3 错误数**：`grep -c '^!' FILE.log` == **0**。
      **必须用 `^!`** —— 只 grep `Error|Overfull` 会漏掉 `Undefined control sequence`。
- [ ] **D4 静默丢字**：`grep -c 'Missing character' FILE.log` == **0**。
      丢字抛的是**警告不是 `!`**，`^!` 为 0 时它照样可能非 0（实证：`^!`=0 而 `Missing character`=5）。
- [ ] **D5 溢宽**：`grep -c 'Overfull' FILE.log` == **0**（**硬口径**）；
      `Underfull` 一并看，**建议消掉但非阻断**（多为排版松紧）。
- [ ] **D6 中间文件已清**：`.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，
      工作区只留 `.tex` + `.pdf` 和 `fig/`。

---

## E. 落版自检（交出去之前必过，三道：源码层 → 渲染层 → PDF 层）

> **编号与全集页 `gua-docx-pipeline/references/checklist.md` 的 E 组逐条一致**
> （脚本注释里引用的 `E1.2` / `E2.1` / `E3.2` / `E3.5` 指的就是这套号）。
> 本页少了输入侧那几组，所以 **E 组里带 ∎ 的条目前置依赖在编排层**（见每条的说明）。

### E-1 源码层

- [ ] **E1.1 题量**：`grep -c 'begin{djyproblem}' FILE.tex` == §0 的源卷实有题数。
- [ ] **E1.2 图片零缺失**：`python3 scripts/probe.py figcheck --tex FILE.tex --src "<源.docx>" --fig-dir fig`
      的 `missing=` 必须为 **0**（等价于逐个判 `os.path.exists('fig/'+X)`；
      编译不报缺图，只在 PDF 里缺一块）。
- [ ] **E1.3 图显示比例**：**同一条命令**的 `bad=` 必须为 **0**：逐张比 docx `wp:extent` 的 ar
      与 media 原图像素 ar；`abs(Δar) > 0.05` 说明源文**手工拖拽拉伸过**，
      改用 `width=Xcm,height=Ycm` 还原。∎ 需要源 `.docx`。

### E-2 渲染层

- [ ] **E2.1 无静默丢字**：D4 已跑日志层；**再跑一次与日志无关的字符级复核**——
      `python3 scripts/verify_diff.py missing --tex FILE.tex --pdf FILE.pdf`
      （换字体/换引擎时日志口径会变，这条永远有效）。
- [ ] **E2.2 两类已知假阳性别误改**：
      `…`（U+2026）在文本层被提取成 `· · ·`；`\circled{n}` 的圆圈是**绘制图元**、
      文本层只剩裸数字 → **计数必然不等，不能用文本计数判断**，改用 `rawdict` 确认与相邻汉字**同行**。
      （`verify_diff.py missing` 已内置这两条白名单。）
- [ ] **E2.3 高危字形零残留**：成品里 `①②③④` / `Ⅰ Ⅱ Ⅲ` 一律已换成 `\circled{1}` / `\djyRoman{1}`。
      **判据不看语义角色** —— 它们也常作**接线柱 / 端子标注**（源文「短接 ①②」丢了会变「短接」，语义全坏）。

### E-3 PDF 层

- [ ] **E3.1 学生版无答案区**：

  ```bash
  python3 -c "
  import pymupdf
  t=''.join(p.get_text() for p in pymupdf.open('FILE.pdf'))
  print('参考答案' in t, '详解' in t)"   # 学生版期望 False False
  ```
- [ ] **E3.2 题号齐**：`python3 scripts/probe.py qnums "FILE.pdf" --expect <源卷实有题数>`
      —— 脚本**先正则粗筛、再对每个疑似缺号用 `search_for` 行级复核**，最后只报**经复核仍缺**的号。
      ⚠️ **正则只当粗筛线索**：题号后可能是半角 `.` 或全角 `．`；上一题选项的 `s²`、`0.36`
      会把紧跟的题号吞掉（**两次实证假报警**）。命中不足时**先怀疑判据、再怀疑文档**。
- [ ] **E3.3 图真的落上版**：
      `python3 scripts/probe.py pair "FILE.pdf" --fig-dir fig --stem "<源名>"`
      期望 **零未配对**、张数**等于 §0 的题区图预期张数**。
      少一张 = **漏排**，多一张 = **多拷了答案区图**。
- [ ] **E3.5 汉字序列 diff**：
      `python3 scripts/verify_diff.py han --src /tmp/<卷>.txt --tex FILE.tex --drop 大瓜物理 答案 "<卷名残留>"`
      —— **相似度 ≥ 0.97** 且所有差异块都是噪声（卷名残留、板块名规范化、`\djykh{答案}` 的「答案」）
      即为通过；**只要出现「源有 tex 无」的实义汉字块，就是漏字**（退出码 1）。∎ 需要源文题区 txt。

---

## F. 交付

- [ ] **F1 交付物齐全**：`.tex` + **已编译的 `.pdf`**（`present_files` 一起给出）。
- [ ] **F2 「源文疑点」清单必须随交付物一起给** —— 这是**验收的一部分，不是可选项**：
      - **照排未改的**（待用户裁决）：位置（题号 / 选项）+ 源文原样 + 存疑点；
      - **已直接修正的**（A 档明显错误）：位置 + 原样 + 改法，供用户核对。
      编译通过**不等于**任务完成；漏交疑点清单 = 用户下一轮才发现问题。
- [ ] **F3 边界自查**：只做**排版 / 编译 / 清理** —— **不解题、不代填答案、不擅自改源文、
      不自动渲染图片**（图片由用户放入 `fig/`）。

---

## 一页速记

```
⚡ 一条命令  python3 scripts/preflight.py 卷.tex --expect-problems N ...   → 退出码 0 才可交
开工前  A1 环境  A2 模板还原  A3 读规范  A4 字体(学案/试卷均硬依赖)
输入    B1 内容源  B2 图进 fig/ 且归属已定  B3 学案 djylanmu / 试卷 section  B4 环境数==题数
落笔    C1 custom 优先  C2 ×÷/圈码/罗马数字  C3 四条写法定则  C4 图位按题型  C5 疑点照排
        C6 风格合规(stylelint，可 --fix)
风格    G1 stylelint：可自动修 + R 档失败 → FAIL；提醒 → WARN；仅记录不计入
编译    D1 字形自检  D2 两遍  D3 ^!==0  D4 Missing char==0  D5 Overfull==0  D6 清中间件
落版    E1 源码：题量/图缺/比例(figcheck)  E2 渲染：丢字(missing)/假阳性/字形
        E3 PDF：无答案/题号齐(qnums)/图落版(pair)/汉字diff(han)≥0.97
交付    F1 tex+pdf  F2 疑点清单（必给）  F3 守边界
```
