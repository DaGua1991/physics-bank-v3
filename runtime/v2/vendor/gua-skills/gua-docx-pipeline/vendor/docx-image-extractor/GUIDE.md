---
name: docx-image-extractor
description: 'Extract images from the BODY of a .docx Word file, recover each image true display width in centimetres from the OOXML layout data, and write everything into a single folder named after the document (fig/ for the images plus one preview HTML page carrying copy-ready LaTeX \includegraphics snippets). Header, footer, footnote and comment images are deliberately excluded. Triggers include "提取 word 里的图片", "提取文档中的图片", "把 docx 的图片提取出来", "提取图片并生成 includegraphics 代码", "word 图片提取", "docx image extract", or any request to pull figures out of a Word document for LaTeX use. Strictly accepts .docx only (rejects .doc, .docm, encrypted, and mislabelled files with actionable messages). Pure Python standard library, offline, no third-party dependencies. Handles DrawingML and legacy VML images, filters noise figures by width, ships with a self-test.'
version: 2.2.0
author: 大瓜物理
description_zh: 从 .docx 的**正文**中提取图片（页眉/页脚/脚注/批注的图片不提取），按 Word 中的实际显示宽度换算成厘米，统一输出到一个与文档同名的文件夹：`fig/` 放图片，一个预览页 HTML 内置可直接复制的 LaTeX \includegraphics 片段。可用 `--json` 输出机器可读清单（含正文文档序、就近题号、段内第几张），便于下游程序把图片放回对应题目。严格只接受 .docx，非法输入给出可操作提示。仅用 Python 标准库，离线可跑，自带回归测试。
description_en: Extract BODY images from .docx only (header/footer/footnote images excluded), recover true display widths in cm from OOXML, and write a single folder named after the document containing fig/ plus one preview HTML page with copy-ready LaTeX \includegraphics snippets. `--json` emits a machine-readable manifest (document order, nearest question number, index within paragraph) so downstream tools can map figures back to their questions. Strict .docx-only validation. Standard library only, ships with a self-test.
agent_created: true
---

# docx 图片提取 (docx Image Extractor)

## Purpose

把 Word 文档**正文**里的图片连同**它在 Word 里的实际显示宽度**一起提取出来，
统一放进一个与文档同名的文件夹，并生成一个自带**可一键复制的 LaTeX 片段**的预览页。

这是 `word2LaTex.html`（浏览器版，基于 JSZip）的**离线命令行等价实现**，
用 Python 标准库重写，可在没有浏览器、没有网络的环境里批量处理。

一句话原理：**`.docx` 本身就是一个 ZIP 包**。图片躺在 `word/media/`，
而宽度写在 `word/document.xml` 的 `wp:extent` 里，单位是 EMU。

## 产出物：只有一个文件夹

```
<docx 所在目录>/
└── 2.2摩擦力训练（学生版定稿）/                        ← 唯一产物文件夹，与 docx 同名
    ├── fig/                                           ← 图片，已按 _01.._NN 连续重命名
    │   ├── 2.2摩擦力训练（学生版定稿）_01.png
    │   └── ...
    └── 2.2摩擦力训练（学生版定稿）_图片预览.html        ← 预览 + 可复制的 LaTeX 片段
```

**不再输出 ZIP / CSV / TEX**：

- ZIP 与散文件重复 → 只保留散文件，直接落在 `fig/` 里，取用即用；
- 清单信息（序号 / 原文件名 / 宽度 / 像素尺寸 / 体积）全部并入预览页卡片；
- LaTeX 片段直接放进预览页，**逐张复制**或**整批复制**都可以。

预览页是自包含的单个 HTML：图片用相对路径 `fig/xxx.png` 引用，
把它和 `fig/` 一起拷走即可，不依赖网络、不依赖任何外部资源。

## 两条硬性范围约定

1. **只接受 `.docx`**。`.doc` / `.docm` / `.dotx` / `.rtf`，以及"扩展名是 .docx
   但内容其实是 OLE2、xlsx、损坏 ZIP"的文件，一律拒绝，并给出具体到操作步骤的提示
   （见下方「输入校验」）。
2. **只提取正文图片**。只扫描 `word/document.xml`。页眉、页脚、脚注、尾注、批注里的
   图片（学校 logo、页脚装饰之类）不提取——它们在正文里查不到引用关系，会被统一过滤，
   并在「过滤明细」里标注 `仅出现在页眉/页脚等非正文区域`。
   确需连同页眉页脚导出时，加 `--include-header-footer` 显式开启。

## When to use

- 用户给出一个 `.docx`，要求"把里面的图片提取出来""导出图片""提取文档中的图片"。
- 需要把 Word 里的图搬到 LaTeX 工程里，且**宽度要跟原文一致**——这是本 skill 的核心价值，
  手工截图或右键另存会丢掉宽度信息。
- 批量处理多份 docx 的配图。

不适用：`.doc` 老格式（先用 Word/WPS 另存为 `.docx`）、PDF 里的图片（用 PDF 工具链）、
`.docx` 里的**公式**（那是 OMML/EMF，默认按矢量图过滤掉）。

## 相关 skill：一条龙编排入口

本 skill 只负责「提图」这一件事，**永远可以独立使用**。但如果输入是
**一份 `.docx` 且目标是成品 gua 文档**（学案 / 试卷），别手工串两个 skill——
直接走编排层 **`gua-docx-pipeline`**：

| 你要做的事 | 用哪个 |
|---|---|
| 只要提图 / 只想把图搬进已有 LaTeX 工程 | **本 skill**（更直接、更快） |
| `.docx`（可附同名 PDF）→ 成品 gua 文档一条龙 | **`gua-docx-pipeline`**（编排层） |

编排层通过 `vendor/docx-image-extractor/` 内置了本 skill 的**等价副本**，
所以**只装它一个也能跑通提图**；本 skill 仍是提图规范的**权威源**
（编排层优先调用已安装的本 skill，vendor 副本只是单装场景的兜底）。

编排层构「图-题映射」时用的正是本 skill 的 **`--json`**（`doc_order` / `stem_no` /
`i_in_para` / `width_cm`）——所以这几个字段是**对外契约**，改脚本时不要动它们的语义。

⚠️ **改本 skill 的脚本或 `references/` 后，编排层的 vendor 副本就会过期**，
它会拿旧副本干活。改完记得同步一次：

```bash
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py --check   # 只读体检
python3 ~/.workbuddy/skills/gua-docx-pipeline/scripts/sync_vendor.py           # 重同步
```

## Prerequisites

- Python 3.9+（只用 `zipfile` / `xml.etree` / `argparse` / `struct`，**无第三方依赖**）。

## Quick start

```bash
# 最常用：提取正文图片，产出 <文档名>/ 文件夹
python3 scripts/extract_docx_images.py 学案.docx

# 解答题配图（预览页里片段默认用 flushright 右对齐）
python3 scripts/extract_docx_images.py 学案.docx --align right

# 给下游程序消费：JSON 到 stdout（含文档序、题号启发式、宽度、片段）
python3 scripts/extract_docx_images.py 学案.docx --json > _extract.json

# 验证脚本本身可用
python3 scripts/selftest.py
```

跑完打开 `<文档名>/<文档名>_图片预览.html`，在浏览器里逐张点「复制」即可。

## CLI reference

| 参数 | 默认 | 作用 |
|---|---|---|
| `docx` | 必填 | 输入 `.docx` 路径（仅接受 `.docx`） |
| `-o, --out-dir` | docx 同目录 | 输出**父**目录；产物为 `<父目录>/<文档名>/` |
| `-n, --name` | docx 主名 | 产物文件夹名（非法字符会自动清洗） |
| `--align` | `center` | 预览页里片段的默认对齐：`center`（选择题配图）/ `right`（解答题配图）/ `none` |
| `--min-width` | `0.2` | 最小有效宽度(cm)，低于此值判为噪声图丢弃 |
| `--keep-unknown-width` | 关 | 正文引用了但宽度解析失败的图也保留，用 `\linewidth` 兜底 |
| `--include-header-footer` | 关 | 连同页眉/页脚/脚注/批注里的图片一起提取 |
| `--include-vector` | 关 | 同时提取 EMF/WMF/SVG/GIF/BMP/TIF |
| `-j, --json` | 关 | **JSON 输出到 stdout**（见下节），不打印人类可读报告；优先级高于 `--quiet` |
| `--quiet` | 关 | 静默，仅打印产物文件夹路径 |

**退出码**：`0` 成功（含 0 张图）；`1` 输入/参数错误；`2` 未预期的内部错误。

## 机器可读输出（`--json`）

**为什么需要**：图片在 `fig/` 里的 `_01.._NN` 序号是按 `word/media/` 文件名**字典序**
编的，**与图片在文档里出现的先后、与题号都无关**（word 内部命名为
`image1.png`/`image15.png`/`image4.png`…）。想把图正确放回题目里，光有文件名不够，
还需要「这张图在第几段、就近的题号是几」。这些信息脚本解析 `document.xml` 时本来就要过一遍，
所以直接一次性输出，调用方不必再自己写脚本解析 docx。

```bash
python3 scripts/extract_docx_images.py 学案.docx --json > _extract.json

# 只看归属关键列（需要 jq；没有就直接读 JSON）
jq -r '.images[] | [.seq, .doc_order, .stem_no, .n_in_para, .width_cm, .file] | @tsv' _extract.json
```

顶层字段：`ok` `tool` `version` `source` `out_dir` `figs_dir` `preview_html`
`align` `scope` `counts{candidates,kept,skipped}` `doc_image_total` `stats` `images[]`
`skipped[]` `note`。

`images[]` 每张图：

| 字段 | 含义 |
|---|---|
| `seq` / `file` / `media` | 提取序号 / 产物文件名 / 原 `word/media/` 名 |
| `width_cm` | **Word 中的显示宽度**（`wp:extent` 直接换算，可直接写进 `\includegraphics`） |
| `width_px` / `height_px` / `bytes` | 原生像素与体积 |
| `doc_order` | 在正文里第几张图（**这才是文档序**，与 `seq` 无关） |
| `para` | 段号（`document.xml` 里第几个 `w:p`） |
| `i_in_para` / `n_in_para` | 段内第几张 / 该段共几张 —— `1..4` 配 `n=4` 通常就是 A/B/C/D 选项图 |
| `occurrences` | 被引用次数（>1 = 同一张图在文中重复使用） |
| `stem_no` / `stem_text` | 就近的"题号段"给到的题号与原文（启发式：识别 `3．` / `12.` / `7、`） |
| `text` / `prev_text` | 本段文字、最近的上文段落（各截断至 300 字符） |
| `snippet` | 现成的 `\includegraphics` 片段（含 `--align` 的对齐包裹） |

**几条边界**：

- `stem_no` 是**启发式**，用于快速定位归属，**不是**权威结论；题号写法特殊（如
  `例8`、`（3）`）或题干与图隔得远时会取不到空值。真要用在成品里，仍应对照原文档确认。
- `doc_order` / `i_in_para` 数的是正文里**所有被引用的图**（含因过小、矢量格式等
  没进 `fig/` 的），因此与 `_01.._NN` 可能跳号；`doc_image_total` 是总数。
- 失败时（退出码 1/2）stdout 也会给 `{"ok": false, "error": "..."}`，
  调用方解析一次即可判定成败，不必先看退出码。
- `--json` 不影响落盘：`fig/` 与预览页照常生成。

## 预览页用法

打开 HTML 后：

| 控件 | 作用 |
|---|---|
| 顶部「全部片段对齐方式」 | 一次把**所有**卡片切成 居中 / 右对齐 / 纯命令，卡片里的片段实时刷新 |
| 顶部「复制全部片段」 | 把当前所有片段拼成一份（每段前带 `% 文件名` 注释）一次性复制 |
| 卡片内三段小按钮 | 只改**这一张**的对齐方式 |
| 卡片内「复制」 | 复制这一张的片段 |

复制走 `navigator.clipboard`；若浏览器不给权限（例如某些环境下直接双击 `file://` 打开），
自动退回到 `document.execCommand("copy")` 的老办法，两条路都失败才提示手动复制。

卡片上除了文件名，还标了 **宽度(cm)**、**像素尺寸(px)**、**体积(KB)** 和**原文件名**——
其中像素尺寸是给"用像素尺寸反查 PDF 里的图"这类核对用的。

## 输入校验（严格，全部实测覆盖）

任何不满足的输入都会以退出码 1 结束，并打印**可操作**的中文提示，不抛 Python 堆栈：

| 输入情形 | 提示要点 |
|---|---|
| `.doc` / `.docm` / 其它扩展名 | 只接受 `.docx`，请另存为 `.docx` |
| 扩展名是 `.docx` 但内容为 OLE2 | 可能是 `.doc` 改了名，或文档被**密码保护** |
| 扩展名是 `.docx` 但不是 ZIP | 文件可能被截断或非 OOXML |
| ZIP 损坏 / `testzip()` 报错 | 结构损坏，请重新另存 |
| ZIP 内无 `word/document.xml` | 可能是改了扩展名的 `.xlsx` / `.pptx` |
| `word/document.xml` XML 语法错误 | 文档已损坏 |
| 文件为空 / 不存在 / 不可读 | 直接指出 |
| 输入是目录而非文件 | 直接指出 |
| 输出父目录已存在但是个文件 | 直接指出 |
| 产物文件夹路径被同名文件占用 | 直接指出，提示改名或删除 |

校验失败时**不会创建任何产物文件夹**。

## 宽度提取原理（本 skill 的关键）

Word 不把显示尺寸写进图片本身，而是写在排版 XML 上，单位是 **EMU**：

```
1 英寸 = 914400 EMU
1 英寸 = 2.54 厘米
=> 1 厘米 = 360000 EMU
=> 宽度cm = cx / 360000
```

图片文件名要通过关系表反查：

```xml
<!-- word/document.xml -->
<w:drawing><wp:inline>
  <wp:extent cx="4114800" cy="2057400"/>
  <a:blip r:embed="rId5"/>
</wp:inline></w:drawing>

<!-- word/_rels/document.xml.rels -->
<Relationship Id="rId5" Type=".../image" Target="media/image1.png"/>
```

于是 `4114800 / 360000 = 11.43 cm`。

脚本支持两条取宽度路径：

1. **DrawingML**（现代，主流）：`w:drawing` → `wp:extent@cx` + `a:blip@r:embed`
2. **VML**（旧式/兼容模式）：`w:pict` → `v:shape@style="width:283.465pt"` + `v:imagedata@r:id`
   （`pt / 28.3465 = cm`）

**同一张图被多次引用**时取**最大宽度**。原因：Word 里常把同一张图既放大又缩小显示，
取最大更接近原始意图，也避免被缩小显示的重复引用把尺寸压小。

> ⚠️ 换算常数一律写成**推导式**（`914400.0 / 2.54`），不要写成结果值。
> 历史教训：曾误写成 `914400.0`（漏了 `/ 2.54`），导致所有宽度缩到 1/2.54，
> 是回归测试当场抓出来的。

## 过滤规则

默认只保留 `.png` / `.jpg` / `.jpeg`，其余一律过滤——目的是顺手滤掉 Word 里
粘贴公式产生的 **EMF/WMF 矢量图**（这类图在 LaTeX 里也不能直接用）。
需要时加 `--include-vector`。

**判定顺序**：先看正文有没有引用，再看宽度。所以非正文图片无论宽度是否解析得出，
都不会被提取——包括加了 `--keep-unknown-width` 也不会（该参数只救"正文已引用但宽度缺失"的图）。

| 情形 | 原因文案 |
|---|---|
| 仅被页眉/页脚/脚注/批注引用 | `仅出现在页眉/页脚等非正文区域` |
| 在 `word/media/` 但正文未引用 | `正文未引用（孤立图片）` |
| 正文引用了但缺 `wp:extent` | `正文已引用，但宽度无法解析` |
| 宽度 < `--min-width` | `宽度 0.100cm < 0.2cm` |
| 条目 0 字节 | `文件内容为空（0 字节）` |

序号按**实际保留的图片**连续编号，不留空档。

**重复运行**：`fig/` 里上一次留下的编号图片（匹配 `<主名>_NN.<ext>`）会被清掉，
避免新旧混在一起；用户自己放进去的非编号文件不动。清理数量会在报告里写明。

## 与 gua 学案模板的配合

预览页的片段与 `gua-learningplan-organizer` 的图片约定直接对齐：

- **选择题配图**（题干里"如图所示"）→ 片段用 `\begin{center}`，居中放题干后。
- **实验/测量题配图**（装置图、数据图、读数图）→ 也保持 `\begin{center}` 居中，
  就源文自然位置（用户 2026-09-10 定死，与学案同口径）。
- **计算题/解答题配图** → 片段用 `\begin{flushright}`，右对齐置题干后。
- 图片放入工程的 `fig/` 目录即可，`\graphicspath` 已包含该目录，
  `\includegraphics` 里**只写文件名，不要写路径**（预览页生成的片段正是如此）。
- 生成的是**占位代码**，不是最终定稿——按既有约定，图片由用户自己确认放置位置。

典型串联流程：

```bash
python3 scripts/extract_docx_images.py 作业.docx --align center
# 打开 作业/作业_图片预览.html，按题目位置逐段复制片段
# 把 作业/fig/ 里的图片拷进 LaTeX 工程的 fig/
```

> 若这份 docx 还要**顺带排版成 gua 文档**，上面的手工串联就是
> `gua-docx-pipeline` 自动做的事（外加公式恢复与图-题映射），优先用编排层。

## Troubleshooting

| 现象 | 原因与处理 |
|---|---|
| 「未找到图片」 | `word/media/` 下确实没有 png/jpg；若图是 EMF/WMF 需加 `--include-vector` |
| 有图但全被过滤 | 看「过滤明细」。若多为"仅出现在页眉/页脚"，说明图确实在页眉页脚里，符合预期 |
| 想要页眉页脚里的图 | 加 `--include-header-footer` |
| 宽度全是"未知" | 该 docx 用了旧式 VML 且无 `style` 宽度，或图片不在 `w:drawing`/`w:pict` 里 |
| 宽度比 Word 里看着大 | 该图在文中被多次引用，脚本取了最大值；属预期行为 |
| 预览页图片显示不出来 | 确认 `fig/` 与 HTML 在同一层，且 HTML 是**原地打开**（没被单独挪走） |
| 点「复制」没反应 | 页面提示手动复制时，选中片段框里的文本 `Cmd+C` 即可 |
| `.doc` 报错 | 老格式，先另存为 `.docx` |
| 提示"密码保护" | 文档已加密，先解除密码再另存为 `.docx` |

## 自测

```bash
python3 scripts/selftest.py
```

会在临时目录里现造各种 docx（含页眉图片、矢量图、孤立图片、噪声小图、旧式 VML，
以及 `.doc` / 加密 / 表格改名 / 截断 / 空文件 / 坏 XML 等非法输入），
逐项断言并输出 `PASS/FAIL` 汇总。**110 项全部通过**为健康状态。
改脚本后请先跑它再交付。

## Limitations

- **不做图片转码**：不把 EMF 转成 PNG/PDF。EMF 在 LaTeX 里本就不能直接用，
  要么在 Word 里另存为图片，要么先转 PDF。
- **不判断图片该放哪里**：只输出片段，题目与配图的对应关系由用户决定。
- **不处理浮动锚定（anchor）的层叠顺序**：只取尺寸，不管叠放。
- 宽度取自 XML 声明的**显示尺寸**，不是图片像素尺寸；两者通常不同。
- 文本框（`w:txbxContent`）内的图片属于 `document.xml` 的一部分，会被视为正文图片提取。
- 预览页里的对齐切换只改**片段文本**，不改图片在 Word 里的实际位置。

## Reference

- `references/algorithm.md` —— OOXML 结构详解、EMU 换算推导、与浏览器版 JSZip 实现对照。
