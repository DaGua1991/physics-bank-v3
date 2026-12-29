# 算法与实现参考

本文件记录 `docx-image-extractor` 背后的格式细节，以及它与浏览器版
`word2LaTex.html` 的对应关系。需要改脚本或排查异常 docx 时看这里。

## 1. 为什么"提取 Word 图片"= 解压 ZIP

`.docx` 是 OOXML（ECMA-376）格式，**本身就是一个 ZIP 包**（Open Packaging
Conventions）。把 `学案.docx` 改名成 `学案.zip` 直接解压，会看到：

```
[Content_Types].xml
_rels/.rels
word/document.xml            ← 正文排版数据（含图片尺寸）
word/_rels/document.xml.rels ← 正文关系表（rId → 目标文件）
word/header1.xml             ← 页眉（不处理）
word/_rels/header1.xml.rels  ← 页眉关系表（不处理）
word/media/image1.png        ← 图片实体，全在这里
word/styles.xml
docProps/app.xml
...
```

所以整个流程是：`读 ZIP → 从 XML 取尺寸 → 从 media 取图片 → 写成一个同名文件夹`。
**图片不会先落地再读回**，全程在内存里以 bytes 流转（浏览器版是 blob），
最后一次性写进 `<文档名>/fig/`。

`.doc`（Word 97-2003）是 OLE2 二进制复合文档，不是 ZIP，**没有这条捷径**——
这是脚本直接拒绝 `.doc` 的原因。

## 2. 范围界定：为什么"只提取正文"

**所有图片实体都堆在同一个 `word/media/` 目录里**，正文、页眉、页脚、脚注、批注
的图片混在一起，没有按来源分目录。所以"只提取正文图片"不能靠目录区分，
只能靠**引用关系**：

| 图片来源 | 引用它的部件 | 是否提取 |
|---|---|---|
| 正文（含文本框） | `word/document.xml` | ✅ 提取 |
| 页眉 / 页脚 | `word/header*.xml` / `word/footer*.xml` | ❌ 排除 |
| 脚注 / 尾注 | `word/footnotes.xml` / `word/endnotes.xml` | ❌ 排除 |
| 批注 | `word/comments*.xml` | ❌ 排除 |
| 孤立文件 | 无人引用 | ❌ 排除 |

判定逻辑（`main()` 里的顺序很关键）：

```python
if simple not in body_refs:      # 先判来源
    # 页眉页脚图 / 孤立图，一律跳过，--keep-unknown-width 也救不回来
    continue
w = width_map.get(simple)        # 再判宽度
if w is None and not keep_unknown_width:
    continue
```

即：**来源判定优先于宽度判定**。`--keep-unknown-width` 只救"正文已引用但宽度缺失"的图，
不会把页眉页脚图捞回来。这一点有专门的回归用例守着。

`body_refs` 收集的是**正文引用到的所有图片文件名**，不论宽度能否解析——
所以一张既出现在正文、又出现在页眉的图，仍会被正确提取（它确实是正文图）。

`collect_non_body_media()` 只用于生成过滤原因文案，把"页眉页脚图"和"孤立图"
区分开，方便定位问题。

## 3. EMU 换算推导

DrawingML 里所有长度用 **EMU**（English Metric Unit），它的定义刻意选了整数：

```
1 英寸 = 914400 EMU        （914400 = 2^5 × 3^2 × 5^2 × 127）
1 英寸 = 2.54 厘米
=> 1 厘米 = 914400 / 2.54 = 360000 EMU
```

所以脚本里写的是**推导式**而非硬编码结果，避免手滑写错量级：

```python
EMU_PER_CM = 914400.0 / 2.54   # == 360000.0
width_cm = cx / EMU_PER_CM
```

> 踩坑记录：曾误写成 `EMU_PER_CM = 914400.0`（漏掉 `/ 2.54`），
> 结果所有宽度缩到 1/2.54（11.43cm 变 4.50cm）。回归测试当场抓住。
> 教训：换算常数写成推导式，别写结果。

**VML 路径**（旧式 `<w:pict>`）用的是 pt：

```
1 英寸 = 72 pt
=> 1 厘米 = 72 / 2.54 = 28.3465 pt
=> width_cm = pt / 28.3465
```

对照验证（`scripts/selftest.py` 内置样例）：

| 声明值 | 单位 | 换算 | 期望 cm |
|---|---|---|---|
| `cx=4114800` | EMU | 4114800 / 360000 | 11.43 |
| `cx=9000000` | EMU | 9000000 / 360000 | 25.00 |
| `cx=36000` | EMU | 36000 / 360000 | 0.10（应被过滤） |
| `cx=2000000` | EMU | 2000000 / 360000 | 5.56 |
| `style="width:283.465pt"` | pt | 283.465 / 28.3465 | 10.00 |
| `cx=1440000`（页眉） | EMU | 1440000 / 360000 | 4.00（默认排除） |

## 4. 图片与尺寸的关联链路

尺寸和图片是**分开存放**的，必须靠 `rId` 串起来：

```
word/document.xml
  └─ <w:drawing>
       ├─ <wp:inline> / <wp:anchor>
       │    └─ <wp:extent cx="4114800" cy="2057400"/>      ← 尺寸在这里
       └─ <a:graphic>/.../<pic:blipFill>
            └─ <a:blip r:embed="rId5"/>                    ← 只是引用 ID
                  ↓ 查关系表
word/_rels/document.xml.rels
  └─ <Relationship Id="rId5"
                    Type=".../image"
                    Target="media/image1.png"/>            ← 真实文件名
```

要点：

- 要取 **`wp:extent`**（`wp` = wordprocessingDrawing 命名空间），不是
  `a:ext`/`a:xfrm`——后者是形状自身的变换，`wp:extent` 才是最终版面尺寸。
- `r:embed` 是内嵌图，`r:link` 是外链图（包里没有实体，脚本跳过）。
- `TargetMode="External"` 的关系也跳过。
- 关系表路径规则固定：`word/document.xml` → `word/_rels/document.xml.rels`。
- 关系表缺失或 XML 损坏时返回空表（不致命）；但 `word/document.xml` 本身解析失败
  属致命错误，直接报错退出。

## 5. 命名空间对照

| 前缀 | URI | 用途 |
|---|---|---|
| `w` | `.../wordprocessingml/2006/main` | Word 主命名空间 |
| `wp` | `.../drawingml/2006/wordprocessingDrawing` | 图片在版面中的定位与尺寸 |
| `a` | `.../drawingml/2006/main` | DrawingML 图形本体 |
| `r` | `.../officeDocument/2006/relationships` | 关系引用 ID |
| `v` | `urn:schemas-microsoft-com:vml` | 旧式矢量标记（VML） |

注意 `wp:extent` 与 `a:blip` 在**同一个 `<w:drawing>` 子树内**，但命名空间不同，
所以脚本用 `drawing.find(f".//{{ns}}tag")` 全子树查找，而不是逐层下钻——
这样对 `wp:inline` 和 `wp:anchor` 两种布局都适用。

## 6. 输入校验设计

"只能接受 docx"不是只查扩展名，而是**四道关卡**，每道都给出可操作的提示：

| 关卡 | 检查方式 | 拦下的情况 |
|---|---|---|
| 1. 存在性/可读性 | `exists` / `isfile` / `access` | 不存在、是目录、无权限、0 字节 |
| 2. 扩展名 | `endswith('.docx')` | `.doc`、`.docm`、`.dotx`、`.rtf` |
| 3. 文件头魔数 | 前 8 字节 | OLE2 头（假 docx / 加密 docx）、非 ZIP |
| 4. ZIP 内部结构 | `is_zipfile` + `namelist` + `testzip` | 损坏 ZIP、缺 `word/document.xml`（改名的 xlsx） |

```python
ZIP_MAGIC  = b"PK\x03\x04"
OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
```

先看魔数再看 ZIP，是因为"OLE2 头 + .docx 扩展名"有两种截然不同的成因
（老格式改名 / 文档加密），提示语需要分开写，用户才知道下一步做什么。

所有可预期错误统一走 `UserError` 异常，由 `cli()` 捕获转成 `[错误] ...` 单行提示，
**不向用户抛 Python 堆栈**。未预期异常兜底为退出码 2。

## 7. 输出契约：为什么只有一个文件夹

早期版本输出的是"散件组合"（ZIP + 散文件 + `.tex` + `.csv` + 预览页），
实际用起来有三个问题：

1. **ZIP 与散文件重复**：用户最终要用的是散文件（拷进工程的 `fig/`），ZIP 是多余的中间层；
2. **`.tex` 片段与题目脱节**：片段单独一个文件，还要回到 Word/PDF 里对"第几张图对应哪道题"；
3. **目录被污染**：一次提取在 docx 旁边丢 4 个文件 + 1 个目录，做 80 讲就是几百个碎文件。

现在收敛为**一个与文档同名的文件夹**：

```
<文档名>/
├── fig/                     图片散文件，直接可用
└── <文档名>_图片预览.html    预览 + 清单 + 可复制 LaTeX 片段（三合一）
```

预览页把原来 CSV 的列（序号 / 新名 / 原名 / 宽度）和 `.tex` 的片段都搬进卡片，
并且**像素尺寸**也一并算出来放在卡片上——这是 CSV 里原来没有、但实际排查很需要的信息
（用像素尺寸反查 PDF 里的图）。

`image_px()` 直接从图片字节里读像素尺寸，只做 PNG / GIF / BMP / JPEG 四种，
**纯展示用途，不参与任何筛选逻辑**，所以读不出来就返回 `None`，绝不因它中断提取：

| 格式 | 取法 |
|---|---|
| PNG | 固定偏移 `[16:24]` 大端双字（签名 8B + 长度 4B + `IHDR` 4B 之后） |
| GIF | `[6:10]` 小端双字 |
| BMP | `[18:26]` 小端双字（取绝对值，高度可能为负表示自上而下） |
| JPEG | 逐段扫描找 `SOFn`（0xC0–0xCF 去掉 DHT 0xC4 / DAC 0xCC），读段内 `[5:9]` |

## 8. 预览页的可复制片段实现

片段文本要满足两个约束：**页面上显示正确** + **复制出来是纯 LaTeX**。做法：

- HTML 里的 `<pre class="code">` 存**转义后**的片段（`html.escape`）；
  浏览器渲染时自动解码，用户看到的和选中复制的都是原始 LaTeX。
- 每张卡片的 `data-file` / `data-width` / `data-align` 存原始值（同样转义存储，
  `dataset` 读取时自动解码），JS 据此**重新生成**片段，所以切换对齐方式时文本实时刷新。
- 复制优先走 `navigator.clipboard.writeText`；该 API 要求安全上下文，
  虽然 `file://` 在 Chrome 里算安全上下文，但为稳妥仍保留
  `textarea + document.execCommand("copy")` 的兜底路径，两条都失败才提示手动复制。

JS 里的片段模板必须写成 `"\\begin{center}\n"` —— 双反斜杠是 JS 字符串转义，
单反斜杠会被 JS 吃掉（`\b` 是退格符），`\n` 才是换行。
自测里专门有一条断言守着这个转义。

## 9. 与浏览器版 `word2LaTex.html` 的对照

浏览器版（`LaTeXTools/word2LaTex.html`）逻辑等价，差异如下：

| 环节 | 浏览器版 | 本脚本 |
|---|---|---|
| 解压/打包 | JSZip 3.10.1（CDN） | `zipfile`（标准库） |
| 输入校验 | 仅查扩展名 | 四道关卡（含魔数与 ZIP 结构） |
| 提取范围 | 正文 | 正文（可选 `--include-header-footer`） |
| 旧式 VML | 不支持（取不到尺寸 → 丢弃） | 支持（解析 `style` 的 pt 宽度） |
| 多次引用同一图 | 后写覆盖前写（宽度不确定） | 取最大宽度 |
| 宽度未知的图 | 一律丢弃 | 默认丢弃，`--keep-unknown-width` 可保留 |
| 序号 | 按 media 顺序，跳过的留空档 | 按保留顺序连续编号 |
| 输出 | ZIP + 页面卡片 + LaTeX 片段 | 同名文件夹（`fig/` + 预览页） |
| 错误处理 | `catch` 后 toast 提示 | 分类中文提示 + 退出码 0/1/2 |
| 依赖 | 需浏览器 + 网络（CDN） | 离线，仅标准库 |
| 自测 | 无 | `scripts/selftest.py`（110 项） |

浏览器版对应代码位置（便于回溯）：

- 依赖引入：第 34 行
- 尺寸解析 `getImageDimensionsFromDocx()`：1696–1746 行
- 主流程（解压 → 过滤 → 打包 → 下载）：1822–1916 行
- 卡片渲染 `createImageCard()`：1749–1802 行

## 10. 自测覆盖

`scripts/selftest.py` 在临时目录自建样例并逐项断言，共 **147 项**：

**输入校验（21 项）**：`.doc`、`.docm`、假 docx（OLE2）、加密文档、纯文本改名、
改名的 xlsx、截断 ZIP、空文件、不存在的文件、目录 —— 每项断言「退出码 = 1」且
「提示含指定关键词」，并额外断言**校验失败不产生任何产物文件夹**。

**产物结构（9 项）**：产物是单个同名文件夹；内部恰为 `fig/` + 预览页；
不再出现 `.zip` / `.csv` / `.tex`；`fig/` 内张数、序号连续、前缀为文档名。

**过滤规则（5 项）**：页眉图 / 孤立图 / 噪声小图各有正确原因文案；
矢量图默认不进候选。

**宽度精度（4 项）**：11.43 / 25.00 / 10.00 精确匹配；`EMU_PER_CM == 360000`。

**预览页（18 项）**：是完整 HTML；标题、张数、范围标注、`fig/` 提示；
相对路径引用；卡片数与复制按钮数；片段宽度与文件名；JS 转义（双反斜杠、
`\n` 未被吞）；clipboard 与 execCommand 两条复制路径；全局对齐与复制全部控件；
像素尺寸与原文件名展示；无未替换占位符。

**参数与边界（约 40 项）**：`--align` 三种取值的片段包裹（只看 `<pre>`，
不看 `<script>` 里的字面量）；`--keep-unknown-width` 不放行非正文图；
`--include-header-footer` 才含页眉（4.00cm）；`--include-vector` 收录 emf；
纯矢量文档默认报"未找到图片"且不建文件夹；重复运行的遗留清理（且不动非编号文件）；
`--quiet` 单行输出；非法主名清洗；输出父目录是文件时报错；产物路径被文件占用时报错；
无图 docx 退出码 0；坏 XML 退出码 1。

**单元测试（13 项）**：`image_px` 对 PNG / GIF / BMP / JPEG 与乱码；
`latex_snippet` 三种对齐与宽度未知兜底；文件名含 `<>&"` 时的 HTML 转义与解码还原。

**`--json`（26 项）**：stdout 是合法 JSON；顶层 `ok/tool/version` 与路径字段；
不再打印人类可读报告；`counts` / `doc_image_total` / `stats` / `skipped` 透出；
每张图的宽度、像素、`doc_order`、`occurrences`、`snippet` 与宽度一致；
`--json` 优先于 `--quiet`；无图文档也给可解析 JSON（`images: []` + `note`）；
出错时退出码 1 **且** stdout 给出 `ok: false` + 可读 `error`。

**文档序与题号启发式（11 项，单元）**：现造含"题干段 → 图段 → 选项段 → 同段两图 → 图段"
的文档，断言正文图片总数、首现位置、重复引用计数、`i_in_para/n_in_para`（同段两图 = 1/2）、
题号跨选项段回溯、`prev_text` 取最近非空段、超长文字截断到 `JSON_TEXT_LIMIT`。

回归验证命令：

```bash
python3 scripts/selftest.py     # 期望：147 通过 / 0 失败
```

## 11. `--json` 与"文档序归属"

### 为什么需要它：`_01.._NN` 天生不能用来对号

编号来自 `sorted(zf.namelist())` 过滤出的候选列表，即 **`word/media/` 文件名的字典序**。
而 media 文件名是 Word 保存时的内部命名（`image1.png`、`image15.png`、`image4.png`…），
**与图片在文档里出现的先后完全无关**。实测 2.5：提取序 `_02` 其实是文档里的第 5 张图。

所以"把图放回题目"必须靠**文档结构**，而这段解析（读 `document.xml`、遍历 `w:p`、
取 `w:t`、反查 `.rels`）本来就是提图流程的既有动作，索性一次算清并输出。

### 三个派生量怎么算

| 字段 | 算法 |
|---|---|
| `doc_order` | 按 `root.iter(w:p)` 的顺序遍历，段内 `w:drawing` / `w:pict` 按文档序计入，累加得到"正文里第几张图"。**统计口径是"正文中所有被引用的图"**，含因宽度过小/矢量格式被过滤而未进 `fig/` 的，所以与 `_01.._NN` 可能跳号 |
| `i_in_para` / `n_in_para` | 同一个 `w:p` 内图片的序号与总数。同一段并列 4 张，通常就是某题 A/B/C/D 四个选项图 |
| `stem_no` / `stem_text` | 从当前段**向前回溯**，取第一个匹配 `^\s*(\d{1,3})\s*[．.、]` 的段落（`3．` / `12.` / `7、`），其捕获组即位题号。题号在段首，故只回溯不向后看 |
| `prev_text` | 向前取最近一个**非空**段落文字（题干与图常常分处两段，图在独立段里） |
| `text` / `prev_text` 截断 | 300 字符（`JSON_TEXT_LIMIT`）。题号在段首，截尾不影响判归属 |

### 为什么是"启发式"而不是"结论"

- 题号写法不统一：`例8`、`（3）`、`第 5 题` 都匹配不到；
- 图与题干之间可能隔着大段文字（此时回溯到的"最近题号"可能属于上一题）；
- 少数文档把图做成浮动对象（`wp:anchor`），其段落归属与视觉位置会有出入。

因此 `stem_no` 的定位是**给人和下游程序一个高置信度的起点**，
真正落到成品里仍要对原文确认——这也是 `gua-docx-pipeline` 仍保留
「逐张 Read 确认题干图 / 选项图」这一步的原因。

### 出错也走 JSON

`--json` 时错误同样写一份 `{"ok": false, "error": ...}` 到 stdout（另在 stderr 保留
人类可读提示，退出码仍为 1/2）。这样调用方**解析一次 stdout 就能判定成败**，
不必先查退出码再决定去读哪个流。`cli()` 里通过预扫 `argv` 判断是否处于 JSON 模式——
因为解析参数失败的路径（如 `--align` 取值非法）由 `argparse` 直接 `sys.exit(2)`，
拿不到 `args`。
