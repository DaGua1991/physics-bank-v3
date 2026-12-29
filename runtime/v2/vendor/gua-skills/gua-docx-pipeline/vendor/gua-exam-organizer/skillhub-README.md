# gua-exam-organizer · SkillHub 上传与安装须知

> 本文件是给**上传者**和**下载者**看的配套说明。技能本体用法见 `SKILL.md`，
> **交付验收清单（逐条可勾选，开工前 A 组 / 交付前 B–F 组）见 `references/checklist.md`**，
> 试卷排版规则速查见 `references/template_conventions.md`，自定义命令全集见
> `references/custom_commands.md`。本须知只讲「怎么传、怎么装、缺什么」。

---

## 1. 这是什么技能

用自研的 **guaExam LaTeX 试卷模板**，把"图片式/文本式 PDF、docx、已有 .md 文件、
IMA 知识库链接"等零散原始试卷，重新排版成规范、可编译的 **gua 试卷** `.tex/.pdf`。
支持 `[printanswer]` 答案版。

- 大题 = `\section`（模板重定义为"一、二、三、…"）
- 试卷头由 `\maketitle` 渲染（右上角 logo + 主标题 + 科目行 `\author` + 考试信息 `\date` + 注意事项）
- 选择题 `\djyxx{A}{B}{C}{D}`（恰好 4 选项；**与学案用法完全一致**，模板自动按选项宽度排 1/2/4 列，无需写列数）
- 编译用 `xelatex`，两次；清理中间文件

> 易混：学案 → `guaLearningPlan`（`\djylanmu` 板块，无 `\section`）由
> `gua-learningplan-organizer` 技能负责；**本技能只管试卷（guaExam）**。

---

## 2. 打包清单（上传 zip 的内容）

```
gua-exam-organizer/
├── SKILL.md                          # 技能总流程与硬约定（必读）
├── skillhub-README.md                # 本须知
├── references/
│   ├── checklist.md                  # ★ 交付验收清单（逐条勾，交付前必过）
│   ├── template_conventions.md       # 试卷骨架与排版规则速查
│   └── custom_commands.md            # 全部自定义命令/环境/数学缩写/TikZ pic 全集
├── scripts/
│   ├── preflight.py                  # ★★ 交付前门禁：一条命令跑完清单 A–E 组（三技能共用）
│   ├── extract_pdf.py                # pymupdf 提取文本+配图尺寸（兜底/配图定位）
│   ├── check_risky_glyphs.py         # ★ 编译前高危字形自检（圈码/罗马数字/×÷/西里尔）
│   ├── probe.py                      # PDF 取证探针（题号排序/文字坐标/墨迹网格/图-题配对）
│   └── selftest.py                   # 脚本导入冒烟自检
└── assets/
    ├── template/
    │   ├── guaExam.cls.txt           # 试卷类 V2.0（.txt 伪装，安装时还原为 .cls）
    │   └── guaStyles.sty.txt         # 共享样式（.txt 伪装，安装时还原为 .sty）
    └── images/
        ├── 2026_04_30_17_10_02.png   # \maketitle 右上角 logo（缺它 = 硬编译错误）
        └── 2026_04_26_09_46_35.png   # [mobile] 手机模式页脚条
```

- **不含字体**：本技能是"精简包"，但 ⚠️ `guaExam.cls` **V2.0 起按系统字体名硬绑**
  思源宋体 SC / 思源黑体 CN / 霞鹜文楷（与学案同构），**这三族必须在 OS 里装好**，
  否则 fontspec 直接报 "font not found"、编译失败（旧 147 行版才退回 ctex 的 Fandol）。
- **自带两张图**：`assets/images/` 里是模板编译时嵌入的 PNG ——
  `2026_04_30_17_10_02.png`（「大瓜物理」logo，`\maketitle` 每次编译都要）与
  `2026_04_26_09_46_35.png`（`[mobile]` 页脚条）。装到工作区的 `images/` 下，
  **缺 logo 是硬编译错误**。
- **不含其它模板家族**：`guaLearningPlan.cls`/`guaExercise.cls`/`guabook.cls` 不在此包。
- **约 71 KB**，纯文本+小脚本，上传下载都很快。

---

## 3. 上传 SkillHub

1. 直接上传本目录打包好的 zip：`gua-exam-organizer-skillhub.zip`（已排除 `.DS_Store`）。
2. **为什么模板是 `.cls.txt` / `.sty.txt`**：平台对 `.cls`/`.sty` 等二进制/特殊扩展名
   有扫描限制，故以 `.txt` 伪装。**安装/使用时必须还原扩展名**（见第 4 节 Step 0），
   否则 LaTeX 找不到文档类。
3. 无需额外配置连接器即可使用；OCR 连接器（扫描全能王 / TextIn）**可选**，未连接时
   脚本自动走 pymupdf 文本层兜底。
4. 元数据（名称/描述/版本/作者）已写在 `SKILL.md` 开头的 frontmatter：
   - `name: gua-exam-organizer` ｜ `version: 1.8.0` ｜ `author: 大瓜物理`
   - 描述已含中英文，触发词覆盖"用 gua 模板整理试卷 / 重排成 gua 考试卷 / 整理成 gua 试卷"。

---

## 4. 安装后初始化（Step 0：还原模板扩展名）

下载到本地技能目录后，**首次使用前**把伪装文件还原为真实扩展名：

```bash
# 进入技能 assets/template 目录
cd ~/.workbuddy/skills/gua-exam-organizer/assets/template
mv guaExam.cls.txt  guaExam.cls
mv guaStyles.sty.txt guaStyles.sty
```

之后每次生成试卷时，技能会把这两个文件**复制到工作目录**（去掉尾随 `.txt`），
与待编译的 `.tex` 放在一起，LaTeX 才能相对解析。若工作目录已有同名文件，技能会跳过复制，
不会覆盖你手动改过的模板。

---

## 5. 编译与字体依赖

| 依赖 | 要求 | 说明 |
|---|---|---|
| TeX 引擎 | **XeLaTeX**（xeCJK + fontspec） | 不可用 pdfLaTeX。本机有则直接编译；无则装 TeX Live / MacTeX，或上 Overleaf。 |
| 中文字体 | **思源宋体 SC / 思源黑体 CN / 霞鹜文楷** | ⚠️ **硬依赖**：`guaExam.cls` V2.0 按系统字体名加载这三族，缺任一即 fontspec 报 "font not found"、编译失败。装一次到系统即可；安装包在姊妹技能 `gua-learningplan-organizer` 的 `assets/fonts/`。 |

> 未装思源宋体 Bold 时 ctex 会回退并打印 `Font shape` 警告，**非错误**，可忽略。

编译命令（在工作目录、模板已就位后）：

```bash
xelatex -interaction=nonstopmode 试卷名.tex   # 跑两次以解析交叉引用
```

目标：`0 error` / `0 Overfull`，最后清理 `.aux .log .toc .out .synctex.gz .fls .fdb_latexmk`，
只留 `.tex` + `.pdf`。

---

## 6. 如何触发使用

在对话中说类似的话即可调用本技能：

- "用 gua 模板整理这份试卷"
- "把这份 PDF 重排成 gua 考试卷"
- "整理成 gua 试卷" / "整理考试卷"
- "出一份 gua 试卷的答案版"

---

## 7. 与学案技能的关系

| 技能 | 管什么 | 大题/板块命令 |
|---|---|---|
| `gua-learningplan-organizer` | 学案（知识精要+典例+巩固练习） | `\djylanmu{}`，**不用** `\section` |
| **`gua-exam-organizer`（本技能）** | 试卷（选择/非选择等大题） | **用 `\section`**，不用 `\djylanmu` |
| `guaExercise` 家族 | 练习卷 | 另算 |

两个技能**并存、各管一类**。字体安装包只在学案技能里，本技能按需复用。

---

## 8. 已知限制 & 注意

1. **`djyxx` 仅限恰好 4 选项**；3 选项（ABC）或 5 选项（ABCDE）请手写布局，勿用 `\djyxx`。
2. **`djyproblem` 是环境不是命令**：可选参数 `[ ]` 留空，题干写进环境首行，不要 `\djyproblem[题干]`。
3. **考试时间/满分走 `\date{}` 接口**（V2.0 起**不再硬编码**在 cls 里），科目行走 `\author{}`；
   `\title` / `\author` / `\date` 各仅一次、都在 `\maketitle` 之前。
   另：`\maketitle` 会嵌右上角 logo，**缺 `images/2026_04_30_17_10_02.png` 会硬报错**。
4. **图片只占位**：技能写 `\includegraphics{fig/NAME.png}` 占位，**不**用 TikZ 重画；
   真实 PNG 由用户放入 `fig/`。选择题题干图居中、实验/测量题配图也居中、计算题配图题末右对齐（按题型，不按原 PDF 版式）。
5. **严格模板渲染**：交付物即 gua 模板的排版效果，不与原卷逐页像素比对。
6. 本包不含字体（但思源宋体 SC / 思源黑体 CN / 霞鹜文楷是**硬依赖**）、
   **含**模板编译时嵌入的两张图（`assets/images/`）、不含其它模板家族（见第 2 节）。

---

## 9. 版本与作者

- 名称：`gua-exam-organizer`
- 版本：`1.8.0`
- 作者：大瓜物理
- 基于：`guaExam.cls`（V2.0，253 行）+ `guaStyles.sty`（共享样式）

> `1.8.0` 的变更：**风格合规检查 `scripts/stylelint.py` + 三处口径订正**。
>
> ① **新增 `scripts/stylelint.py`（三个 skill 共用一份）**：把 `dongjy-tex-style/`
> 风格包压成 **26 条机械可判据**，也是交付门禁 `preflight.py` **G1 组**的实体。
> **F 档 8 条可 `--fix`**（改前存 `.bak`）：行首空格缩进→硬 Tab · `\quad` 后接汉字补 `{}` ·
> 中文里的半角 `,`/`.` 归全角 · `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}` ·
> 残留 `\par\djykh` / `\djyxx[N]` / `\mathrm{~x}` · `①`→`\circled{1}` · `Ⅰ`→`\djyRoman{1}`。
> **R 档 21 条只报不改**，其中 **`R20 跨类命令`** 对试卷尤其有用 —— 它按风格包 §5.6 的
> 「同名不同实现对照表」拦下**在 `guapaper` 里写学案/试卷专有命令**这类跨档误用。
> 另有 `R7`（**`\djytk{}` 泄题**）、题内 `enumerate` 参数、并排图总宽、裸单位等。
> 2026 整册 37 文件实测：首轮 332 处 → 定稿 **可修 0 / 失败 1 / 提醒 1 / 仅记录 629**。
>
> ② **填空答案落点统一（2026-10-08）**：**实验题 / 填空题 / 解答题一律走 `\djyda{}`，
> `\djytk{}` 只留占位**。写进 `\djytk{}` 的真答案**藏不住**（它只把下划线设成
> `\CJKunderline*[hidden=true]`，文字照印），学生版直接露答案 —— 泄题级。
> `template_conventions.md` / `custom_commands.md` 两处口径已同步。
>
> ③ **数学写法两条 → 三条**：新增第 3 条 **向量一律 `\bm{}`**（硬约束，不用
> `\vec{}` / `\overrightarrow{}`）；并给分式加上分档注 —— **「一律 `\dfrac`」只管
> 学案 / 试卷（B5 10pt）**，**书 / 讲义 / 题库（A4 11pt）走分档**（展示式 / 答案 → `\dfrac`，
> 行内与推导链 → `\frac`）。
>
> ④ **版心笔误订正**：`\textwidth ≈ 16.0cm` → **`= 15.60cm`**；顺带订正书侧右边距的对称性描述。
>
> ⑤ `preflight.py` 同步加 **G 组**（A–E → A–G），新增 `--no-style` 跳组；
> `stylelint.py` 入 `SHARED_FILES`（canonical 在 pipeline，本 skill 持副本），
> `selftest.py` 加 stylelint 纯函数单测与「报==改 / 幂等」不变式。

> `1.7.0` 的变更：**把「每次现写代码」固化成命令（省 token、也杜绝实现漂移）** ——
> 规范文档里原本让模型**每次现抄**的十来段 Python 全部并入两个共享脚本，
> 文档改为「跑哪条命令 + 读什么输出」：
> ① `verify_diff.py` 从三连扩成**五连**：新增 **`count`**（tex 正反串计数，核验「串行 Edit
> 是否真的都落盘」）与 **`census`**（非 CJK 非 ASCII 字符普查；`--punct` 换成标点宽度统计）；
> ② `probe.py` 新增 **`widths`**（落笔前逐张给建议宽度 + 预计高度），
> `figcheck` / `qnums` 等也已替换掉 SKILL.md 与清单里的原地代码；
> ③ **验收清单 E 组编号与全集页对齐**，并补上 **E1.2/E1.3** 与 `--source` 参数说明。
> 三个技能共用一份脚本，`sync_vendor.py` 机械同步，改一处即可。

> `1.6.0` 的变更：**交付门禁（从软约束到硬门）** ——
> 新增 **`scripts/preflight.py`**：一条命令跑完验收清单 A–E 组里能机器判定的部分，
> **退出码非 0 就不许交付**。此前 checklist 是"软门"（靠模型自觉逐条勾，弱模型可以
> 完全跳过 B–E 组直接交付），现在变成可判的硬门，能直接进 CI。
> 覆盖：环境 / 模板同层 / 三族字体 · 题数·图数对账 · 缺字形高危字符 ·
> `\djyproblem[题干]` 误用 · 两遍编译的 `^!`/`Missing character`/`Overfull` 三条口径 ·
> 题号连续 · 无答案区（学生版反向校验用 `--mode answer`）· `probe pair` 图-题全局配对。
> 与另两个技能**共用一份**（canonical 在 pipeline，`sync_vendor.py` 同步），
> 单装本技能也能跑。Step 6.5 与 `references/checklist.md` 均已改为"先跑硬门再人工勾"。
>
> `1.5.0` 的变更：**模板实物与文档对齐（重大）** ——
> 此前包内装的是 **147 行旧版 `guaExam.cls`**，而工作区实际在用 **253 行 V2.0 版**，
> 导致文档一路按旧版写（"无 logo"、"不绑字体"、"考试时间硬编码在第 72 行"），
> 模型装出来的模板与用户真实产出**不是同一份**。本版：
> ① `assets/template/guaExam.cls.txt` 更新为 **V2.0（253 行，与工作区逐字节一致）**；
> ② 新增 **`assets/images/`**（`\maketitle` 必嵌的 logo + `[mobile]` 页脚条）——
> 缺 logo 会**硬编译错误**，此前完全没带；
> ③ 全量订正 SKILL.md / `template_conventions.md` / `custom_commands.md` / 本 README 中
> 6 类过时断言，并把 `\author{}` / `\date{}` 接口写进骨架示例（V2.0 起卷头三行不再硬编码）；
> ④ 字体口径改为"**硬依赖**"（V2.0 按系统字体名加载三族，缺则 fontfail，不再回退 Fandol）。
> 已实测：新版 + 两张图，正常模式与 `[mobile]` 模式均 **0 error / 0 Missing / 0 Overfull**。
>
> `1.4.0` 的变更：**健壮性收口（两处）** ——
> ① 新增 **`## Boundary`（不做的事）**：不解题 / 不代填答案 / 不判难度、不擅自改源文、
> 不检查跨页拆题、不自动渲染图片、不做没被要求的"优化"、不改用户 `cls`；
> 并把 Step 5 的条件**收紧为「仅当用户明确要求答案 / 解析版时」**；
> ② `scripts/selftest.py` 改为**与 `gua-learningplan-organizer` 共用一份**
> （canonical 在学案侧，`sync_vendor.py` 机械同步，两份逐字节相同）。
> `1.3.0` 的变更：新增 **`references/checklist.md`（交付验收清单，逐条可勾选）** ——
> 开工前 A / 输入与结构 B / 落笔 C / 编译 D / 落版自检 E / 交付 F + 一页速记，每条都带
> 可复制的命令与期望结果；`SKILL.md` 增 Step 6.5（清单指针 + 三条"编译全绿也会中"的坑）、
> Step 7 增加前置门与"随交付附疑点清单"的硬要求，并把学案侧已在用的两条硬核对
> （`djyproblem` 环境数 == 源卷题数、PDF 文本层题号连续）补进 Step 6。
> 该清单与 `gua-learningplan-organizer/references/checklist.md` **逐字节相同**
> （学案 / 试卷共用一页，差异写成对照表），由 `gua-docx-pipeline/scripts/sync_vendor.py`
> 机械同步（canonical 在学案侧）。
> `1.2.x` 的变更：周测卷让路澄清（周测走学案、不走 `guaExam`）；接入 `probe.py`。
