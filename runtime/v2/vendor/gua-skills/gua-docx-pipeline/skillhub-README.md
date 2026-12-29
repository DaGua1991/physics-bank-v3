# gua-docx-pipeline · SkillHub 上传与安装须知

> 本文件是给**上传者**和**下载者**看的配套说明。技能本体用法见 `SKILL.md`。
> 本须知只讲「怎么传、怎么装、缺什么」。

---

## 1. 这是什么技能

**gua 系列的编排入口（一条龙）**：给一份 `.docx`（最好附同名 `.pdf`），一次跑完
「提取正文图片 → 落到工作区 `fig/` → OOXML 直读正文 → 按优先级瀑布恢复公式 →
建图-题映射表 → 排版 → `xelatex` 编译 → 清理」，直接产出成品 gua 学案 / 试卷 / 练习卷。

它是一层**很薄的 SOP**，只拥有五道接缝（图片落点、文本源选择、公式缺口、图-题映射、
按题型的图片对齐），**模板命令规范与排版细则全部交棒给原子技能**。

- 输入：`.docx`（推荐再给一份同名 `.pdf` —— docx 出正文，PDF 补公式、核版式）
- 输出：`.tex` + `.pdf`（工作区只留这两样，提图中间产物移回源文件同目录）
- 体积：**约 664 KB**（zip 下载体积；解压后约 1.2 MB）

> **什么时候不用它**（直接走原子技能更直接）：
> 只有 PDF / md / IMA 链接 → `gua-learningplan-organizer`；
> 只要提图 → `docx-image-extractor`；已自己提好图、只让排版 → 原子排版技能。

---

## 2. 打包清单（上传 zip 的内容）

```
gua-docx-pipeline/
├── SKILL.md                                    # ★ 主线 SOP：决策 / 命令 / 摘要（必读，约 590 行）
├── skillhub-README.md                          # 本须知
├── references/                                 # ★ 清单 + 技法分册：按需读取，不要开局通读
│   ├── checklist.md                            #   ★ 交付验收清单（独立成页，唯一权威）：开工前 / 交付前各用一次
│   ├── step1-3-input.md                        #   Step 1–3 输入侧（提图 / 搬图 / 半角 ~ / 正文直读 + 3a run 级格式）
│   ├── step4-formula.md                        #   Step 4 公式恢复全谱 P0/P1/P1′/P1″/P1‴/P2/P3
│   ├── step5-figmap.md                         #   Step 5 图-题映射全谱 5a / 5a′ / 5a-补1–16 / 5b / 5c
│   ├── step6-typeset.md                        #   Step 6 排版全谱（内容自检 / 标点政策 / A-B 档 / 数学写法）
│   └── step7-verify-rework.md                  #   落版自检详解（题号陷阱 / 汉字 diff / 丢字两路径）/ 返工 / 图内字形替换
├── scripts/
│   ├── probe.py                                # PDF/docx 取证探针（15 个子命令，最常用）
│   ├── verify_diff.py                          # 落版自检五连（汉字diff / 丢字 / 回读 / 计数 / 字符普查）
│   ├── preflight.py                            # 交付前门禁（一条命令跑完清单 A–G 组）
│   ├── stylelint.py                            # 风格合规（风格包 → 26 条可执行判据，F 档 8 条可 --fix）
│   ├── map_figures.py                          # 图 → 题权威映射（5a′）
│   ├── read_docx_text.py                       # OOXML 正文直读（Step 3；--mark-runs 标斜体/上下标）
│   ├── mtef_extract.py                         # MathType 公式字符级真值（Step 4 P0）
│   ├── formula_fallback.py                     # 无 PDF 时的公式兜底渲染（Step 4 P3）
│   ├── swap_glyph_in_figure.py                 # 图内字形替换（Step 7.6）
│   ├── sync_vendor.py                          # vendor 镜像的同步 / 漂移体检
│   ├── selftest.py                             # 打包规则单测 + 脚本导入冒烟
│   └── qmap.py / pdf_image_info.py             # 已并入 probe.py，仅保留向后兼容
└── vendor/                                     # 三个原子技能的镜像（自包含用）
    ├── MANIFEST.json                           # 逐文件 sha256 + 源技能版本号
    ├── docx-image-extractor/
    │   ├── GUIDE.md                            # ← 由原子技能的 SKILL.md 改名而来
    │   ├── references/  scripts/
    ├── gua-learningplan-organizer/
    │   ├── GUIDE.md
    │   ├── references/  scripts/  assets/{template,images}
    └── gua-exam-organizer/
        ├── GUIDE.md
        ├── references/  scripts/  assets/template
```

### 关于 `references/`（v3.0.0 起）

主线 `SKILL.md` 只放**决策表、命令行与摘要**；技法全谱、代码块与实证案例按 Step 切成五份分册。
**读法**：先把主线从头读到尾（约 590 行），走到某一步、或该步出异常时，再按主线末尾的
`→ 详见 references/…` 展开对应分册。**不要开局把分册全读一遍**——那是把 2300 行重新压回上下文，
等于没瘦身。

其中 `checklist.md` 是**唯一例外，也是唯一必读**：它不属"按需展开"，而是**独立成页的交付验收清单**，
两个固定时机要用 —— **开工前过 A 组**（环境 / 模板 / 规范）、**交出去之前逐条勾完 B–F 组**
（输入 → 公式与图 → 编译 → 落版自检 → 交付）。主线的 Step 7.4 与 Step 8 都指回它。
它是**可逐条打勾的一页**（含命令与期望结果），目的是让任何模型都不靠记忆做自检。

> 注：**`check_risky_glyphs.py` 不在本技能目录下**——它属学案技能，按第 5 节的三态规则解析
> （已装 → `~/.workbuddy/skills/gua-learningplan-organizer/scripts/`；单装 → `vendor/…`）。
> 本技能的 Step 7 就是这么写的。

### 两个刻意的设计，下载/上传时都请留意

1. **`vendor/` 内的 `SKILL.md` 一律改名为 `GUIDE.md`。**
   否则平台会把它当成额外的独立技能扫到，一次装出 4 个技能来。
   `GUIDE.md` 仅供本技能的流程**读取参考**，不是可触发的技能入口。
2. **`vendor/` 默认不含 `assets/fonts/`。**
   那是三个原子技能里唯一的大块头（112 MB）。本技能的精简发行包因此只有约 664 KB。
   需要真·零依赖分发时见第 5 节。

---

## 3. 上传 SkillHub

1. 上传打包好的 zip：`gua-docx-pipeline-skillhub.zip`（已排除 `.DS_Store` / `__pycache__`）。
2. 元数据（名称/描述/版本/作者）已写在 `SKILL.md` 开头的 frontmatter：
   - `name: gua-docx-pipeline` ｜ `version: 3.5.0` ｜ `author: 大瓜物理`
   - 描述已含中英文，触发词覆盖"把这份 word 整理成学案 / word 转 gua 学案 /
     docx 一条龙整理 / 提取图片并整理成学案 / word2tex 全流程"。
3. 描述里已写明"用本技能**取代**手工依次调用 `docx-image-extractor` 与
   `gua-learningplan-organizer`"，路由时更容易命中。
4. 无需额外配置连接器；公式兜底所需的 `wmf2gd` 会在缺失时自动取到用户缓存目录
   （见第 6 节），**不往系统里装东西**。

---

## 4. 安装后初始化

**无需手工初始化。** 与原子技能不同，本技能不做 Step 0，而是把模板就位的活儿
交棒给排版技能——单装时会读 `vendor/gua-learningplan-organizer/GUIDE.md`，
那里的 Step 0 会负责：

- 把 `assets/template/guaLearningPlan.cls.txt` 复制成工作目录里的 `guaLearningPlan.cls`
- 把 `assets/template/guaStyles.sty.txt` 复制成 `guaStyles.sty`
- 把 `assets/images/…png`（logo）复制过去（保持 `.png` 名）

即 `vendor/` 里模板同样是 `.txt` 伪装，但**由流程自动还原**，你不需要手动 `mv`。

> 想自己核对的话：`ls vendor/gua-learningplan-organizer/assets/template/`
> 应看到两个 `.txt` 文件——这是正常的，不是打包错误。

---

## 5. 与三个原子技能的关系（**两者都装也不冲突**）

本技能**自包含**，但**不取代**原子技能——原子技能保持独立可触发，且仍是规范的**权威源**。

**路径解析是三态，按序判断**：

1. `~/.workbuddy/skills/<原子技能>/` 存在 → **优先用它**（你刚手工更新过的就是最新的）
2. 不存在 → 用 `vendor/<原子技能>/`（单装场景）
3. 两处都没有 → 停下报错，提示跑 `scripts/sync_vendor.py`

| 角色 | 内置镜像 | 权威源（若已安装则优先） |
|---|---|---|
| 提图引擎 | `vendor/docx-image-extractor/` | `~/.workbuddy/skills/docx-image-extractor/` |
| 学案排版 | `vendor/gua-learningplan-organizer/` | `~/.workbuddy/skills/gua-learningplan-organizer/` |
| 试卷排版 | `vendor/gua-exam-organizer/` | `~/.workbuddy/skills/gua-exam-organizer/` |

### 字体怎么解决

`vendor/` 里**没有字体**，而 `guaLearningPlan.cls` 按**系统字体名**引用三款中文字体
（思源宋体 SC / 思源黑体 CN / 霞鹜文楷），缺了**编译会报错**。两条路：

- **推荐**：让用户装 `gua-learningplan-organizer` 的 **full 版**（含 6 个字重），
  照那份的 `skillhub-README.md` 第 6 节把字体装到系统（一次性）。
- **或**要一个真·零依赖的整包分发时，在本技能目录下跑：

  ```bash
  python3 scripts/sync_vendor.py --with-fonts   # 把 112 MB 字体也镜像进 vendor/
  ```

  之后重新打包即可得到自包含全量版（体积约 113 MB）。

---

## 6. 依赖

| 依赖 | 要求 | 说明 |
|---|---|---|
| Python | 3.9+ | 提图脚本零第三方依赖；公式兜底需 `pillow`，PDF 视觉转写需 `pymupdf` |
| TeX 引擎 | **XeLaTeX**（xeCJK + fontspec） | 排版编译阶段必需 |
| 三款中文字体 | **必需**（见第 5 节） | `guaLearningPlan.cls` 按系统字体名引用 |
| `wmf2gd`（libwmf） | 可选，仅在**无 PDF** 且公式为 MathType 时用到 | 缺失时 `formula_fallback.py --fetch` 自动 `brew fetch` 解到 `~/.cache/gua-docx-pipeline/`，**不装系统**；也可 `--wmf2gd <路径>` 手动指定 |
| OCR 连接器 | 可选 | 扫描全能王 / TextIn，未连接时走 pymupdf 兜底 |

---

## 7. 改了原子技能后：重同步

`vendor/` 是副本，会随原子技能更新而**过期**。规律是：

```bash
python3 scripts/sync_vendor.py --check   # 体检：vendor 是否仍等于已装的原子技能（只读，秒级）
python3 scripts/sync_vendor.py           # 重新同步（原子技能更新后跑这个）
```

- 每次同步会重写 `vendor/MANIFEST.json`（逐文件 sha256 + 源技能版本号）。
- ⚠️ **改原子技能的 `SKILL.md` 也会造成漂移**——因为它被镜像成 `GUIDE.md`，
  连改文档措辞都算。任何原子技能的改动都要跟一次同步。
- **上传前建议先跑一次 `--check`**：若报「已漂移」，同步后再打包，
  否则发出去的包内副本是旧的。
- 同步是**逐文件增删改**（不是整目录删除重建），所以可重复执行、失败可重跑；
  若怀疑副本被手工改坏，`--check` 只比对「源是否比上次同步时变了」，
  **不校验 vendor 内文件的完整性**，此时把 `vendor/<skill>/` 整个删掉再同步一次最干净。

---

## 8. 如何触发使用

- "把这份 word 整理成学案"
- "word 转 gua 学案"
- "docx 一条龙整理"
- "提取图片并整理成学案"
- "把 word 的图片和正文一起排版"
- "word2tex 全流程"

---

## 9. 已知限制 & 注意

1. **公式绝不猜**：公式在 Word 里可能是原生 OMML / MathType OLE / 图片三种编码，
   `w:t` 里读不出。技能按「PDF 视觉转写 → 请用户另存一次 PDF（拿不到也不阻塞）→
   渲染 docx 内嵌位图兜底」的瀑布取源，并用盘点出的公式总数 N 做完整性校验。
   要最好的效果，**请尽量附一份同名 PDF**。
2. **提取序号不是题号**：`_01.._NN` 按 `word/media/` 文件名**字典序**编，与文档出现顺序、
   题号都无关。图-题映射**三路交叉**，不接受按序号硬配：
   ① 提图脚本 `--json` 的文档序与就近题号（`doc_order` / `stem_no` / `i_in_para`，仅供提示）；
   ② `map_figures.py` 的段落序硬映射（注意 `wp:anchor` 浮动图会整体提前一题）；
   ③ **`probe.py pair` 全页全量配对**——把源 PDF 所有页的内嵌图与 `fig/` 逐张配对，
   **落在「参考答案」页之后的一律不拷**（详解里常给每道题再配一次受力图 / v-t 图，
   长得和题干图很像，是最容易多拷的地方）。最后再逐张目视确认题干图还是选项图。
3. **图片只占位**：真实 PNG 由用户放入 `fig/`，技能不用 TikZ 重画原图。
4. **工作区整洁**：提图中间产物会移回源文件同目录，工作区只留 `.tex` + `.pdf`。
5. 本包**不含字体**（见第 5 节），也**不含** `guaExercise.cls` / `guabook.cls`。

---

## 10. 版本与作者

- 名称：`gua-docx-pipeline`
- 版本：`3.5.0`
- 作者：大瓜物理
- 编排：`docx-image-extractor` + `gua-learningplan-organizer` + `gua-exam-organizer`

> `3.5.0` 的变更：**新增风格合规检查 `scripts/stylelint.py`（把风格包压成可执行判据）+
> 三处口径订正**。
>
> ① **`stylelint.py`（新脚本，`preflight.py` 的 G1 组就是它）**：把 `dongjy-tex-style/`
> 风格包（44 条规范）压成 **26 条机械可判据**。**F 档 8 条可 `--fix`**（改前存 `.bak`）：
> 行首空格缩进→硬 Tab · `\quad` 后接汉字补 `{}` · 中文里的半角 `,`/`.` 归全角 ·
> `\vec`/`\overrightarrow`/`\boldsymbol`→`\bm{}` · 残留 `\par\djykh` / `\djyxx[N]` /
> `\mathrm{~x}` · `①`→`\circled{1}`、`Ⅰ`→`\djyRoman{1}`。**R 档 21 条只报不改**：
> 题内 `enumerate` 参数 · **`\djytk{}` 泄题** · `\djyda` 落点 · 手写空括号 · `\djyxx` 参数数 ·
> 中文下标 · 并排图总宽 · 裸单位 · 跨类命令。**多条判据按全量语料实测收窄过**（详见脚本
> docstring 的「实测收敛记录」）：`--fix` 不会动 `\djyxx{}{}{}{}` 续行那 5 个空格的**对齐**、
> 表格里的空格缩进、注释里引用的反例、`.docx`/`.png` 文件名里的点；
> R5 只判**题内**（正文 69 处 `[label=(\arabic*)]` 是既有写法）；R15 先按**断行标志**
> （空行 / `\\` / `\vspace`…）切排，不把竖排堆叠当并排；R18 屏蔽 LaTeX 长度参数。
> 实测：2026 速通整册 37 文件首轮 332 处 → 定稿 **可修 0 / 失败 1 / 提醒 1 / 仅记录 629**。
>
> ② **`preflight.py` 加 G 组（A–E → A–G）**：`G1 风格合规`委托 `stylelint.py`，解析其
> `# SUMMARY` 行。口径：可自动修 >0 或 R 档 FAIL → **FAIL**；WARN → WARN 不阻塞；
> **INFO（「仅记录」）不计入** —— 这类是**语料实测与风格包相反**的条目（`F2`/`F3`：
> 行内数学 `$ x $` 紧不紧写、中文与 `$` 之间要不要空格；2026 书实测带空格 1557 : 紧写 25），
> 脚本如实报出冲突但**不替作者裁决**。新增 `--no-style` 跳组。
>
> ③ **三处口径订正**（2026-10-16 用户裁决）：
> **a. 填空答案落点统一** —— **实验题 / 填空题 / 解答题一律走 `\djyda{}`，
> `\djytk{}` 只留占位**。此前有稿件把真答案写进 `\djytk{}`：它只靠
> `\CJKunderline*[hidden=true]` 藏**下划线**，**藏不住文字**，学生版直接露答案（泄题级）。
> `stylelint.py` 的 `R7` 就是拦这条。
> **b. 版心笔误** —— `\textwidth ≈ 16.0cm` 订正为 **`= 15.60cm`**（B5 176−10−10mm = 443.863pt）；
> 顺带订正书侧右边距的对称性描述。
> **c. 旧族 4 个文档类废弃** —— `djyJY` / `djyBOOK` / `djyXT` / `djyLecture` 已不再使用，
> 最新一律 `gua*` 开头（`guaLearningPlan` / `guaExam` / `guaExercise` / `guabook`）；
> 文档里不再为旧族留兼容分支。
>
> ④ **分式口径分档 + `\bm{}` 硬约束**（同批裁决）：**「一律 `\dfrac`」只管学案 / 试卷
> （B5 10pt）**；**书 / 讲义 / 题库（A4 11pt）走分档** —— 展示式 / 答案 / `\boxed{}` → `\dfrac`，
> **行内与推导链 → `\frac`**（语料比：速通2025 278:1192、竞题库2025 12:269、27届 8:101）。
> 向量一律 `\bm{}`（`\bm` 即 `\bm = \boldsymbol`），**不用 `\vec{}` / `\overrightarrow{}`**。
>
> ⑤ 机制侧：`stylelint.py` 入 `SHARED_FILES`（canonical 在 pipeline，两个 organizer 各持副本），
> `selftest.py` 加 **27 条** `stylelint` 纯函数单测 + 「报 == 改 / 幂等 / F 档归零」三条不变式；
> `stylelint.py` 新增 `-r/--recursive`（书稿 `.tex` 在 `ch/*/sec/` 下，整册自检必须递归）。
>
> `3.4.0` 的变更：**把「每次现写代码」固化成命令（省 token、也杜绝实现漂移）** ——
> 规范与分册里原本让模型**每次现抄**的十来段 Python（散在 `SKILL.md`、
> `step4-formula.md`、`step5-figmap.md`、`step6-typeset.md`、`step7-verify-rework.md`、
> `checklist.md` 与两个 organizer 的 `template_conventions.md`）全部并入三个共享脚本，
> 文档改为「跑哪条命令 + 读什么输出」。**同一份稿件、不同模型不再各写一版实现。**
>
> 新增/扩充：
> ① **`verify_diff.py` 从三连扩成五连** —— 新增 `count`（tex 正反串计数，核验「同一文件
> 串行 Edit 是否真的都落盘」，这条此前**已复发两次**）与 `census`（非 CJK 非 ASCII 字符
> 普查，`--punct` 换成标点宽度四格统计）；
> ② **`probe.py` 从 14 个扩到 15 个子命令** —— 新增 `widths`（落笔前逐张给建议宽度 =
> docx 显示宽 × 0.8、封顶 15.2cm，并估高标出 >8cm 的竖长图）；另补齐上一轮固化的
> `census` / `media-map` / `ratio` / `qfigs` / `figs` / `prime` / `qnums` / `sheet` /
> `figcheck` / `ink --png` / `order --all-blocks` 在文档中的命令化替换；
> ③ **`preflight.py` 补 E-1 组**（E1.2 图零缺失 + E1.3 图显示比例，给 `--source` 才跑），
> 委托 `probe.py figcheck`，并在报告里输出稳定的 `# SUMMARY missing=/bad=/shown=` 小结行；
> ④ **`read_docx_text.py` 增 `--mark-runs`**（段内 run 的斜体/上下标标注），
> 顶掉 `step1-3-input.md` 里那段现写的 `p.iter(W+'r')` 判定代码；
> ⑤ **验收清单 E 组编号与全集页对齐** —— 此前同一个 `E1.2` 在编排层清单与排版侧清单里
> 指的不是同一件事，而三个脚本的注释引用的是编排层的号，现已统一。
>
> 机制侧：「跨 skill 共享文件」`SHARED_FILES` 增加 `verify_diff.py`（canonical 在 pipeline，
> 两个 organizer 各持副本），`selftest.py` 同时验它的纯函数与清单断言。
>
> `3.3.0` 的变更：`probe.py` 扩子命令（`census`/`media-map`/`ratio`/`qfigs`/`figs`/
> `prime`/`qnums`/`sheet`/`figcheck`、`ink --png`、`order --all-blocks`），
> 并把散落的现场代码逐处换成命令；`read_docx_text.py` 增 `--mark-runs`。
>
> `3.2.0` 的变更：**交付门禁 `preflight.py`（把验收清单从软约束变成硬门）** ——
> 新增 `scripts/preflight.py`，一条命令跑完 checklist 的 A–E 组里**能机器判定**的部分，
> **退出码非 0 就不许交付**。此前 checklist 全靠模型自觉逐条勾，弱模型完全可能跳过
> B–E 组直接交付 —— 这是当时最大的杠杆点，现在补上了。
> 分组：A 环境/模板同层/三族字体 · B 题数·环境配对·图数·档位开关 ·
> C 缺字形高危字符 + `\djyproblem[题干]` 误用 · D 两遍编译 + `^!`/`Missing character`/
> `Overfull` 三条日志口径 + PDF 有效 · E 题号连续·无答案区·`probe pair` 图-题全局配对。
> 设计守三条：**不跑不许交 / 不静默假通过（每项都打印实测值，SKIP 必带原因） /
> 只读为主（中间件只有 `--clean` 才删）**；`--skip-compile` 可复检历史成品、
> `--strict` 让 SKIP 也算失败（CI 用）、`--json` 机器可读。
> 作为共享文件分发到两个 organizer（canonical 在 pipeline），**三个 skill 单装都能跑**；
> Step 7.4 / 两 organizer 的 Step 6.5 / `references/checklist.md` 均已改为
> "先跑硬门 → 再人工勾 F 组与写法定则"，并写明**脚本全绿 ≠ 可以交付**。
> 「模板实物与文档对齐」另见 `gua-exam-organizer` v1.5.0（本编排层随之同步 vendor）。
>
> `3.1.1` 的变更：**跨 skill 共享文件机制升级** —— `SHARED_SCRIPTS` → `SHARED_FILES`
> （语义从"共享脚本"扩为"共享文件"），新增一条：两个 organizer **共用**的排版验收清单
> `references/checklist.md`（canonical 在 `gua-learningplan-organizer`，
> `sync_vendor.py` 机械同步到 `gua-exam-organizer`，两份逐字节相同），
> 覆盖「不经 pipeline、直接用原子 skill」的交付场景；`selftest.py` 增加两条断言
> （清单已入 `SHARED_FILES` + 两份副本逐字节一致）。
> 随后又纳入一条共用文件：**`scripts/selftest.py`（排版侧单测，两个 organizer 共用）** ——
> ⚠️ 与 pipeline **自己的** `scripts/selftest.py` 同名不同物（那个测打包/同步规则），
> 所以 **pipeline 绝不能作为它的 consumer**，否则会被覆盖（已在 `SHARED_FILES` 注明）。
> 另在 Troubleshooting 补一条
> **免静默踩坑**：macOS 自带 BSD grep 的 BRE 不支持 `\|`，多模式检索会**静默返回空**
> （退出码仍 0）→ 一律写 `grep -E 'A|B'`。
> `3.1.0` 的变更：**验收清单独立成页** → 新增 `references/checklist.md`（可逐条打勾，覆盖
> 开工前 / 输入 / 公式与图 / 编译 / 落版自检 / 交付六组 + 一页速记），主线 Step 7.4 只留三层摘要
> 与四条判据陷阱、改为指回该页，Step 8 增加"清单 B–F 组已勾完"的前置门；
> 顺手统一了 `Underfull` 的口径（原主线写"0 underfull"、清单写"顺带看"，现统一为"建议消掉、非阻断"）。
> `3.0.0` 的变更：主线 `SKILL.md` 从 1757 行瘦身到约 590 行，技法全谱与实证案例切成
> `references/` 五份分册（按需读取）；`5a-补` 三处重复编号改为 `5a-补14/15/16`。
