<!-- 本页是 gua-docx-pipeline 的**交付验收清单**（v3.1.0 起独立成页）。
     它是**唯一**的完整清单，主线的 Step 7.4 只留指针。
     什么时候读：**开工前过一遍 A 组**（确认环境），**交出去之前逐条勾 B–F 组**。 -->

# 交付验收清单（逐条勾，一条不落）

> **用法**：把本页复制到工作笔记，先用 §0 填本次的实际值，然后**逐条打勾**。
> **不许凭印象勾** —— 每条都给了一个可复制的命令或一个可执行的检查；
> 没跑就说"通过"等于没做，这是本清单存在的唯一理由。
>
> **判据细节与代码**：
> - 输入侧 → `step1-3-input.md`　公式 → `step4-formula.md`
> - 图-题映射 → `step5-figmap.md`　排版 → `step6-typeset.md`
> - 自检代码 / 返工 / 字形替换 → `step7-verify-rework.md`
>
> **主线的 Step 摘要与决策表**在 `../SKILL.md`。

---

## ⚡ 硬门：一条命令跑完排版侧 A–G 组（先跑它，再回头勾本页）

本页里**排版侧**（A 环境 / B 结构 / C 落笔 / G 风格 / D 编译 / E 落版）**能机器判定**的部分，
已固化成 `scripts/preflight.py`。**退出码非 0 就不许交付。**

```bash
python3 scripts/preflight.py "产物.tex" --expect-problems <源卷实有题数> \
        --expect-figures <题区图张数> --source "<源.docx>" \
        --fig-dir fig --stem "<文档名前缀>" --clean

# 只查风格（G1 单项）；能自动修的直接 --fix（改前存 .bak）
python3 scripts/stylelint.py "产物.tex"
python3 scripts/stylelint.py "产物.tex" --fix
```

| 组 | 门禁项 |
|---|---|
| A | XeLaTeX / 模板同层 / 三族字体 |
| B | 题数对账 / 环境配对 / 图数对账 / 档位开关 |
| **E-1** | **E1.2 图零缺失 / E1.3 图显示比例**（源码层，需 `--source`） |
| C | 缺字形高危字符 / `\djyproblem[题干]` 误用 |
| **G** | **风格合规**（委托 `stylelint.py`）：可自动修项 + R 档结构失败项 → FAIL；提醒 → WARN；**「仅记录」不计入** |
| D | 两遍编译 / `^!`==0 / Missing character==0 / Overfull==0 / PDF 有效 |
| E | 题号连续 / 无答案区 / `probe pair` 图-题全局配对 |

**`--expect-problems` / `--expect-figures` 就是下面 §0 那两格**（源卷实有题数、题区图张数）——
**必须自己点一遍，不要抄上一卷的**。

**它替代不了本页的哪几组**（别把脚本当全部）：

- **输入侧**：提图完整性、公式恢复的真值、图-题映射的归属 —— 见 B 组与
  `step1-3-input.md` / `step4-formula.md` / `step5-figmap.md`，脚本判不了"对不对"；
- **F 组**：交付物齐全、**源文疑点清单必给**、边界自查；
- **G 组只判「写法」不判「内容」**：图该放哪（C4 图位按题型）、哪个字是不是笔误
  （C5 疑点照排）、表格数据对不对 —— 这些 `stylelint.py` 判不了；
- **目视类**：表格关键数据、汉字序列 diff（E3.5）、两类已记假阳性 —— 这三项尚未固化，仍靠命令 + 人看。

标准流程：**先 preflight 到退出码 0 → 再把本页逐条勾完**。
**脚本全绿 ≠ 可以交付**，两者都过才算。

> **G 组的「仅记录」是什么**：`stylelint.py` 里有一类条目（`F2`/`F3`：行内数学 `$ x $`
> 要不要紧写、中文与 `$` 之间要不要空格）**风格包明写、全量语料实测却相反**
> （2026 书里带空格 1557 : 紧写 25；2026 整册 37 文件命中 629 处）。
> 脚本**如实报出冲突但不计入成败**，也不自动改（要改需显式 `--fix-math-spacing`）。
> 这条归作者裁决，工具不替人定 —— 详见 `scripts/stylelint.py` 模块 docstring。

---

## 0. 本次任务上下文（先填，防止套用别的卷的经验值）

| 项 | 值 |
|---|---|
| 源 `.docx` | `____________` |
| 同名 `.pdf`（有 / 无） | `____________` |
| 产物 `.tex` / `.pdf` | `____________` |
| **源卷实有题数**（自己点一遍题号，**不要抄上一卷的**） | `______` |
| 题区图预期张数（= 题干说"如图所示"的题数） | `______` |
| 目标模板（学案 `guaLearningPlan` / 试卷 `guaExam`） | `____________` |

> ⚠️ 「题量」这一格的坑有实证：`27周` 是 16 题、`42周` 是 15 题。写死一个经验值会让自检
> **报假故障**，甚至去改本来是正确的内容。

---

## A. 开工前（确认环境，缺一就是静默失败）

- [ ] **A1 运行前提全过**：`python3 -c "import pymupdf, PIL; print('ok')"` 打印 ok；`which xelatex` 有路径。
      缺 `pymupdf` → 所有坐标法/图配对全部不可用；缺 `xelatex` → 无法编译。
- [ ] **A2 模板解析到位**：确认走的是**已安装的原子 skill**还是 `vendor/` 兜底三态之一，
      且 `assets/template/guaStyles.sty.txt` 实际存在。**取不到模板就不要往下走**，
      先把解析结果告诉用户（模板家族边界见主线）。
- [ ] **A3 先读规范再落笔**：实际打开 `<原子 skill>/references/template_conventions.md`
      + `<原子 skill>/references/custom_commands.md`。
      **注意 `references/` 前面必须带技能名前缀** —— 本 skill 自己也有 `references/`，
      写裸 `references/template_conventions.md` 会指向错目录。
- [ ] **A4 字体可用**：编排用的中文字体在本机存在。
      **字体缺失是静默丢字**：编译 `0 error`，输出却是空白。

---

## B. 输入侧（Step 1–3）

- [ ] **B1 主文件名无半角 `~`**：含 U+007E 的必须先改成全角 `～`（U+FF5E），**改完再动手**（Step 2b）。
- [ ] **B2 提图完成**：`"<EXTRACTOR>/scripts/extract_docx_images.py" "<源.docx>" -o "<源.docx 所在目录>"
      --align center --json > /tmp/_extract.json`（`<EXTRACTOR>` 按三态规则解析：优先
      `~/.workbuddy/skills/docx-image-extractor/`，未装则用 `<本 skill>/vendor/docx-image-extractor/`）。
      图落在**源 docx 同目录**，并保留 `--json` 的文档序（`doc_order` / `stem_no` / `i_in_para`）
      —— 它是 Step 5 的输入之一，**不要为了拿这张表再跑一遍脚本**。
- [ ] **B3 正文以 OOXML 直读为准**：`read_docx_text.py` 出的正文是**权威文本源**；
      PDF 文本层只作交叉校验（对图片式公式会**静默失败**：读不出 ≠ 不存在）。
- [ ] **B4 题区图已搬进工作区 `fig/`**，**答案区图一律不搬**（详细判据在 C2）。

---

## C. 公式与图（Step 4–5，最容易糊过去的一组）

- [ ] **C1 每处公式都有源，零猜测**：按主线 Step 4 的**优先级导航表**（①P0 MTEF → ②P1 视觉
      → ③P1″ → ④P1′ → ⑤P1‴ 墨迹渲染）取源，**拿到答案就停**。
      该表**编号不是执行顺序**，按表走，别按编号大小走。
- [ ] **C2 图-题映射逐张配平**：`python3 scripts/probe.py pair "<源.pdf>" --fig-dir fig --stem "<源名>"`
      - 期望：**题区张数 == §0 的预期张数**，且**零未配对**；
      - 「答案区」那一列的图**一张都不许拷**（详解里每道题都可能再配一次受力图，长得和题干图极像）；
      - 有未配对 → 先放宽 `--ratio-lo/--ratio-hi` 再试；仍不中就是**漏提**，回 B2 重提。
- [ ] **C3 存疑公式用墨迹渲染终核**：分式上下、根号覆盖范围、`×`/`·`、上下标这些**文本层会读反**的地方，
      用 `probe.py ink "<pdf>" --page N --bbox x0,y0,x1,y1` 看二维网格；
      必要时 `probe.py vec` 列分数线/根号图元交叉印证。
      ⚠️ 已知踩坑：`grid`/坐标字符表曾把 `\dfrac{R_A+R_B}{R_A}` 的**分子分母读颠倒**，
      只有墨迹渲染能定案。
- [ ] **C4 照排不变通**：源文有疑问但**不是明显错误**的，**照排 + 列入待裁决清单**（见 F2），
      不擅自改源文。

---

## D. 编译与清理（Step 6–7）

- [ ] **D1 编译前先跑高危字形自检**：
      `python3 "<原子 skill>/scripts/check_risky_glyphs.py" --dir <工作区>`
      **非 0 退出即表示有雷**：圈码（U+2460–2473）/ 罗马数字（U+2160–217F）/
      `×` `÷` / **西里尔同形字母**（U+0400–04FF）。逐条改完再编译。
- [ ] **D1′ 编译前先跑风格合规**（G 组的单项入口；preflight 的 G1 就是它）：
      `python3 scripts/stylelint.py FILE.tex`
      —— 把 `dongjy-tex-style/` 风格包压成 26 条可执行判据。

  ```bash
  python3 scripts/stylelint.py FILE.tex          # 只检查（自动忽略注释里的引用反例）
  python3 scripts/stylelint.py FILE.tex --fix    # 改前存 .bak，只改无语义风险的 8 条
  python3 scripts/stylelint.py --list            # 26 条判据 + 各自来源条款
  python3 scripts/stylelint.py --dir <书稿根> -r # 整册（书稿 .tex 在 ch/*/sec/ 下）
  ```

  **可直接 `--fix` 的 8 条**：行首空格缩进→硬 Tab（`{`/`&`/表格内的对齐豁免）·
  `\quad` 后接汉字补 `{}` · 中文里的半角 `,`/`.` 归全角（小数点与 `.docx`/`.png` 文件名豁免）·
  `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}`（**硬约束**）·
  残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` · `①`→`\circled{1}` · `Ⅰ`→`\djyRoman{1}`。

  **只报不改（需人判断）**：题内 `enumerate` 带可选参数 · **`\djytk{}` 里写了真答案（泄题级）** ·
  `\djyda` 落在 `\end{djyproblem}` 之后 · 手写空括号 `（　　）` · `\djyxx` 参数不是 4 个 ·
  数学模式里的中文下标 · 并排图总宽超限 · 裸单位 · 跨类命令。

  > ⚠️ `--fix` **默认不动**「行内数学紧写 / 中文与 `$` 去空格」（`F2`/`F3`）——
  > 风格包明写但全量语料实测相反，要一起改需显式 `--fix-math-spacing`。
- [ ] **D2 `xelatex -interaction=nonstopmode FILE.tex` 跑两遍**（第二遍解 `LastPage` 交叉引用）。
- [ ] **D3 错误数**：`grep -c '^!' FILE.log` == **0**。
      **必须用 `^!`** —— 只 grep `Error|Overfull` 会漏掉 `Undefined control sequence`。
- [ ] **D4 静默丢字**：`grep -c 'Missing character' FILE.log` == **0**。
      丢字抛的是警告不是 `!`，**这条最常被跳过**（实证：`^!` = 0 而 `Missing character` = 5）。
- [ ] **D5 溢宽/溢高**：`grep -c 'Overfull' FILE.log` == **0**（**硬口径**）；
      `Underfull` 一并看，建议消掉但非阻断（多为排版松紧）。
      超宽图**按档试**微缩：题内 `center` 单图上限经验值 **15.2 cm**，别停在 15.4。
- [ ] **D6 中间文件已清**：`.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，
      工作区只留 `.tex` + `.pdf` 和 `fig/`。

---

## E. 落版自检（Step 7.4，按源码层 → 渲染层 → PDF 层三道）

### E-1 源码层

- [ ] **E1.1 题量**：`grep -c 'begin{djyproblem}' F.tex` == **§0 填的源卷实有题数**。
- [ ] **E1.2 图片零缺失**：`python3 scripts/probe.py figcheck --tex F.tex --src "<源.docx>" --fig-dir fig`
      的 `missing=` 必须为 **0**（等价于把 `\includegraphics[...]{X}` 的 X 集合逐个 `os.path.exists` 判空）。
- [ ] **E1.3 图显示比例**：**同一条命令**的 `bad=` 必须为 **0**：逐张比 docx `wp:extent` 的 ar 与
      media 原图像素 ar；`abs(Δar) > 0.05` 说明源文**手工拖拽拉伸过**，改用 `width=Xcm,height=Ycm` 还原。
      （`figcheck` 只读源码层，与 E3.3 的成品 PDF 复核互补。）

### E-2 渲染层

- [ ] **E2.1 无静默丢字**：D4 已跑日志层；**再跑一次与日志无关的字符级复核**——
      `python3 scripts/verify_diff.py missing --tex F.tex --pdf F.pdf`
      （换字体/换引擎时日志口径会变，这条永远有效；两条已知假阳性见 E2.2）。
- [ ] **E2.2 两类已知假阳性别误改**：
      `…`（U+2026）在文本层被提取成 `· · ·`；`\circled{n}` 的圆圈是**绘制图元**、
      文本层只剩裸数字 → **计数必然不等，不能用文本计数判断**，改用 `rawdict` 确认与相邻汉字**同行**。
- [ ] **E2.3 高危字形零残留**：成品里 `①②③④` / `Ⅰ Ⅱ Ⅲ` 一律已换成 `\circled{1}` / `\djyRoman{1}`。
      **判据不看语义角色** —— 它们也常作**接线柱/端子标注**（源文「短接 ①②」丢了会变「短接」，语义全坏）。

### E-3 PDF 层

- [ ] **E3.1 无答案区**：压平文本后 `'参考答案' not in flat and '详解' not in flat`。
- [ ] **E3.2 题号齐**：`python3 scripts/probe.py qnums "<成品.pdf>" --expect <源卷实有题数>`
      —— 脚本**先正则粗筛、再对每个疑似缺号用 `search_for` 行级复核**，最后只报**经复核仍缺**的号。
      命中不足时**先怀疑判据、再怀疑文档**（题号后可能是半角 `.` 或全角 `．`；
      上一题选项的 `s²`、`0.36` 会把紧跟的题号吞掉 → 两次实证假报警）。
- [ ] **E3.3 图真的落上版**：`python3 scripts/probe.py pair "<成品.pdf>" --fig-dir fig --stem "<源名>"`
      **期望零未配对、张数与源题区相等**。少一张 = **漏排**，多一张 = **多拷了答案区图**。
      ⚠️ **扁长图会被 probe 的碎片阈值误伤（2026-09-25 排 3.5 Q6 实证）**：`probe.py` 默认
      `--min-fig 25.0`（pt），**宽或高 < 25 pt 的图元直接丢弃**。像「水平木板+物块+速度箭头」
      这类**宽高比 > 6** 的示意图，按 docx 原宽落版后高度只有 ~19 pt，会被静默滤掉 →
      probe 报「PDF 题区图 17 张」而 tex 侧 `\includegraphics` 18 处，差 −1。
      **这时的正确动作**：先按 y 坐标把该页 `get_image_info()` 全部列出（含 <25 pt 的），
      确认那张图确实**渲染在版面上、位置也在题干与选项之间**，再判定为**误报**，
      在交付说明里写清「probe 计数差 = 碎片阈值误伤」；**不要**去改 tex 补图，也**不要**
      把 probe 的阈值当硬门。判据：`src figs == out figs`（源 PDF 与成品 PDF 各按同一阈值取图，
      两边同时被滤 → 张数仍相等）＋ 目视落版正确。
- [ ] **E3.4 表格/关键数据**：表格里的数字串（如 `10.50`、`200/21`、`9.8`）在 PDF 文本层抽查。
- [ ] **E3.5 汉字序列 diff**：
      `python3 scripts/verify_diff.py han --src /tmp/<卷>.txt --tex F.tex --drop 大瓜物理 答案 "<卷名残留>"`
      —— **相似度 ≥ 0.97** 且所有差异块都是噪声（卷名残留、板块名规范化、`\djykh{答案}` 的"答案"）即为通过；
      **只要出现"源有 tex 无"的实义汉字块，就是漏字**（退出码 1）。
      两边都有 `…`(U+2026) 与全角空格两处**已内置白名单**，不必再手工排除。

---

## F. 交付（Step 8）

- [ ] **F1 交付物齐全**：`.tex` + 编译好的 `.pdf`（＋ 如用户要，附 `fig/` 图清单）。
- [ ] **F2 「源文疑点」清单必须随交付物一起给** —— 这是**验收的一部分，不是可选项**：
      - **照排未改的**（待用户裁决）：位置（卷 / 题号 / 选项）+ 源文原样 + 存疑点；
      - **已直接修正的**（A 档明显错误）：位置 + 原样 + 改法，供用户核对。
      编译通过**不等于**任务完成；漏交疑点清单 = 用户下一轮才发现问题。
- [ ] **F3 边界自查**：本 skill 只做排版/编译/清理 —— **不解题、不代填答案、不擅自改源文、
      不自动渲染图片**（图片由用户放入 `fig/`）。

---

## 一页速记（打印版）

```
开工前  A1 环境  A2 模板  A3 读规范  A4 字体
输入    B1 无半角~  B2 提图  B3 OOXML正文  B4 fig/只放题区图
公式图  C1 有源不猜  C2 pair 配平  C3 ink 终核  C4 存疑照排
风格    G1 stylelint（可 --fix 的 8 条 + 需人判断的 R 档；「仅记录」不计入）
编译    D1 字形自检  D1′ stylelint  D2 两遍  D3 ^!==0  D4 Missing char==0  D5 Overfull==0  D6 清中间件
落版    E1 源码：题量/图缺/比例(figcheck)
        E2 渲染：丢字(missing)/假阳性/高危字形
        E3 PDF：无答案/题号齐(qnums)/图落版(pair)/数据/汉字diff(han)≥0.97
交付    F1 tex+pdf  F2 疑点清单（必给）  F3 守边界
```
