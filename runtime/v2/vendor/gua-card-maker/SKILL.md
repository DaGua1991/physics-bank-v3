---
name: gua-card-maker
description: 'Generate printable one-question-one-card (一题一卡) A4 answer cards from the physics-bank question library, using the self-developed guaCard LaTeX class built on the gua template family. Triggers include "出题卡", "生成答题卡", "一题一卡", "把这几道题做成答题卡", "批量印答题卡", "make answer cards", or any request to turn physics-bank items into printable scanner-ready cards. Handles per-question typesetting (gwua djyproblem environment preserved), automatic answer-area layout (same/split/next/multipage rules), 9-digit student-ID fill-in grid, 4-box self-assessment bar, fiducial markers and per-page QR code carrying the answer-rectangle geometry for the scanning pipeline.'
version: 0.1.0
author: 大瓜物理
description_zh: 从物理题库（physics-bank）批量生成可印刷的「一题一卡」A4 答题卡：自动判定答题区落点、印 9 位学号填涂区与四档自评框、四角定位块、每页二维码携带答区矩形；产物直接进扫描端预处理。
description_en: Batch-generate printable one-question-one-card A4 answer sheets from physics-bank with automatic answer-area layout, student-ID grid, self-assessment bar, fiducials and per-page QR geometry.
agent_created: true
---

# gua 一题一卡出卡（gua Card Maker）

## 用途

把题库里的一道题变成一张（或两张）**可直接印刷、可被扫描端还原**的答题卡：

- 题面按 gua 学案的 `djyproblem` 环境原样排版（题号、小问缩进与学案逐位一致）
- 答题区按剩余空间自动落位（同页 / 同页+整页 / 整页 / 题面跨页）
- 每张卡带 9 位学号填涂区、四档自评框、四角定位块、每页一个二维码
- 二维码里存的是**本页答题区在卡坐标系下的矩形**，扫描端不靠猜

产物是 PDF，打印即用；扫描回来交给 M2 预处理管线（见下「衔接」）。

## 前置检查（缺一个就跑不起来）

| 依赖 | 默认位置 | 覆盖方式 |
|---|---|---|
| `xelatex` | PATH | — |
| 题库索引 `index.json` + `bank/<id>/q.tex` | `~/Documents/物理题库/physics-bank` | `BANK_ROOT` |
| gua 模板（`guaLearningPlan.cls` / `guaStyles.sty`） | `~/Documents/gua/Latex模板/gua的模板` | `GUA_TEMPLATE` |
| `node` | PATH | — |
| `pymupdf`（仅合并 PDF 时用） | skill 脚本会调 `$PYTHON` 或 workbuddy 内置 python | `PYTHON` |

`guaCard.cls` 与本 skill 自带在 `cls/` 下，不需要另外安装。

开跑前先自检：

```bash
which xelatex node
ls "$HOME/Documents/物理题库/physics-bank/index.json"
ls "$HOME/Documents/gua/Latex模板/gua的模板/guaLearningPlan.cls"
```

## 快速开始

```bash
# 按题号出卡（最常用）
node scripts/make_cards.mjs --ids PHY-2026-4334,PHY-2026-4333 --track 高考 \
  --points 16,14 --minutes 16,15 --out ./出卡-摸底三题

# 按来源批量（先 --limit 试 5 道看排版，再放开）
node scripts/make_cards.mjs --source "原子复习卷（2）" --track 竞赛 --limit 5 --out ./试印

# 教研用答案版（显示 \djyda 与 djyjiexi）
node scripts/make_cards.mjs --ids PHY-2026-4122 --answer
```

产物默认落在 `当前目录/出卡-<时间戳>/`。

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--ids A,B,C` | — | 指定题号（逗号分隔），优先于筛选 |
| `--track` | `竞赛` | `竞赛` / `高考` / `强基`，**同时决定卡头赛道文字** |
| `--type` | `计算题` | 选择题 / 计算题 / 实验题 |
| `--source` | — | 来源包含该字符串（如「原子复习卷（2）」） |
| `--limit` | 0（全部） | 只取前 N 道 |
| `--start` | 1 | 首题题号 |
| `--points` | 自动 | 逗号表或单值；**不传时自动从题面「（20分）」取** |
| `--minutes` | 空 | 逗号表或单值；卡头「· N 分钟」 |
| `--answer-pages` | 0 | 0 = 半页规则自动；N = 强制追加 N 张整页答区 |
| `--min-answer` | 30 | 同页画答区的最低剩余高度（mm），3cm≈3 行 |
| `--id-grid` | `first` | `first` 只首题印学号填涂区 / `all` 每题印 / `none` 不印 |
| `--answer` | 关 | 答案版（`printanswer`，显示答案与解析，不印填涂区） |
| `--force-next` | 关 | 强制每题另起整页答区（不画同页答区） |
| `--out` | `./出卡-<时间戳>` | 批次目录 |
| `--title` | 目录名 | 报告标题 |

环境变量：`BANK_ROOT`、`GUA_TEMPLATE`、`GUA_CARD_OUT`（产物根）、`PYTHON`（合并 PDF 用）。

## 判定规则（答题区怎么落）

| 题面末页剩余 | 判定 | 结果 |
|---|---|---|
| ≥ 半页（≈107.5mm） | `same` | 剩余空间直接画答区，不追加页 → 1 页 |
| 30mm ≤ 剩余 < 半页 | `split` | 同页画一块，**再追加 1 整页** → 2 页 |
| < 30mm | `next` | 不画碎片框，答区整页另起 → 2 页 |
| 题面本身 > 215mm | `multipage` | 题面跨页（每页带续页条），末页再按上面口径定 |

两条配套规则：

- **自评条门槛**：只在「扣掉自评条（12mm 条 + 5mm 空隙）后净答区仍 ≥3 行」时才放；
  窄答区不放条，答区直接铺到版心底。
- **窄答区行距**：净高 < 27mm 时虚线按 3 等分自适应，避免底部留一条几毫米的窄缝。

## 产物结构

```
<out>/
  cards/card-01-PHY-xxxx.pdf     每题一份（含 -body.tex / .tex / .log 便于复查）
  <批次名>.pdf                    合集，整批打印用
  report.md                       人读：题号、来源、小问数、判定、题面高、剩余、答区高、总页
  report.json                     同上，机读
```

## 质量闸门（出完必跑）

```bash
python3 scripts/check_cards.py <out>
```

检查五件事：编译无 `!` 错误、Overfull 不过阈值（默认 15pt≈5mm）、
PDF 页数与报告一致、每页有页脚、正文不越版心下沿（越了就是压页脚）。

全绿再拿去印。若报溢出，看 `cards/*.log` 里的行号，多半是并排图或长公式——见 `references/踩坑记录.md`。

## 与扫描端 / 判分的衔接

出卡只是上游，下游两条：

1. **扫描端（M2）**：用配套 skill **`gua-card-scan`**（`~/.workbuddy/skills/gua-card-scan/`），
   项目里的原件在 `card/pipeline/preprocess.py`。
   认四角定位块 → 单应还原 → 解二维码拿答区矩形 → 裁块 → 认学号填涂 → 读自评框。
   二维码协议 `KC3|题号|题库ID|页|Q/A|x0,y0,x1,y1|纸幅|自评1/0`，
   坐标原点 = 左上定位块中心，单位 mm。**改卡面尺寸必须同步改 `preprocess.py` 的版面常量**
   （两边常量对照表见 `gua-card-scan/references/二维码协议与几何.md`）。
2. **判分（M3）**：裁块 + 学号 + 自评一起进判分链路，契约见项目 `judge/`。

一张卡能不能被扫描端正确还原，关键在：二维码矩形必须**不含自评条**（裁块外扩 2.5mm 会切到它）、
定位块离纸边 13mm、版心四边留 11mm（定位块不压正文）。

## 已知坑（都是踩过的）

1. **并排多图**：题库里 `\begin{tabular}{ccc}` 塞 3 张 `\includegraphics` 时，`max width`
   是相对 `\linewidth`（tabular 单元格不改它），三张并排溢出 256pt。出卡器已自动把该表的
   `\CardImgMaxW` 局部压到「版心/列数 −5mm」，但**改清洗逻辑时别把这段去掉**。
2. **题面分值**：题库首行常是 `[（20分）《新概念电磁学》习题1-26]`，紧跟 `\begin{djyproblem}`
   会被吃成可选参数，渲染成「11．(20 分) 标题」。卡头有分数时出卡器会剥掉「（N分）」保留标题；
   卡头没分数（没传 `--points` 且题面也没写）则不剥。
3. **题面跨页的卡**：连续两页都是 Q 时，扫描端必须按二维码里的页号并回同一张卡；
   否则一道题被切成两张卡（3496 实测变 2 张）。
4. **混赛道不要一起出**：`--track` 是整批一个值，会把卡头赛道印错。竞赛与高考分两批跑。
5. **本机 python 没有 numpy/pymupdf**：跑预处理/合并要用
   `~/.workbuddy/binaries/python/envs/default/bin/python3`。
6. `--id-grid first` 在「一题一份独立 PDF」时等于**只该批第一张印**；要每题都印用 `all`。
7. **一卡一 tex 是硬约束**：页眉是 `\fancyhead`，shipout 时才展开 `\gcard@no / \gcard@id`，
   并用「page=1」区分卡头与续页条。把多道题塞进同一个 tex，第 2 张起会印成续页条 +
   上一张的题号（实测「第 3 题（续）· 答题区」下面排着第 2 题正文，二维码也跟着错）。
   出卡器每题单独生成 `.tex` 正是为此，别为了省文件合并。

## 样板卡（自测用）

要造一张「带标准答案」的卡去考扫描端时，用 cls 的两个钩子：

```latex
\def\CardIDSample{1/0,2/1,3/2,4/3,5/4,6/5,7/6,8/7,9/8}  % 第1列涂0、第2列涂1…… = 012345678
\def\CardSelfSample{2}                                   % 涂黑第 2 个自评框；0 = 不涂
```

涂块内缩 0.55mm / 0.9mm 模拟学生没涂满边——**别改成满格**，满格测不出边界误差。
标准答案来自排版端、识别在扫描端，两边独立才叫验证。

## 维护约定

本 skill 是**自包含快照**：`cls/guaCard.cls` 与 `scripts/make_cards.mjs` 的 master 在
`~/WorkBuddy/科研科工作台/card/`（那里有完整实验线：多图清洗、版式回归样本、扫描端）。
改完 master 记得回灌到这里，两处不要各改各的。

改任何卡面尺寸（卡头高、版心、定位块、自评条位置）必须同步三处：
`cls/guaCard.cls` → `pipeline/preprocess.py` 的版面常量 → `references/卡面规格.md`。
