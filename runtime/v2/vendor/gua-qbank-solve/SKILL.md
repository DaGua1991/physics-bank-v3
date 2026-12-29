---
name: gua-qbank-solve
description: 'Solve one item from the 物理题库 (physics-bank) and return a strict JSON object containing the answer, the worked solution, and gua-template LaTeX. Built for batch-filling meta.yml (answer / analysis) and q.tex across a 1790-item bank, so it is prompt-first: a single self-contained prompt in prompts/solve.md works with any model, and no extra prose is ever emitted. Triggers include "题库批处理求解", "给题库回填答案", "批量解题库", "生成答案解析 JSON", "fill physics-bank answers", "solve bank items to json", or any request to turn physics-bank q.tex items into answer + analysis + LaTeX without human review. Ships prompt builder, JSON validator (auto-repairs code fences and unescaped LaTeX backslashes), and a backup-first writer that patches q.tex and meta.yml.'
version: 1.0.4
author: 大瓜物理
description_zh: 题库单题求解。用一段固定提示词（prompts/solve.md）让任意模型只回一个 JSON，含 answer / analysis / tex_answer / tex_jiexi / warn 七个字段；配套提示词组装、JSON 校验修复（自动剥围栏、还原被 JSON 吃掉的 LaTeX 反斜杠）、备份优先的 q.tex + meta.yml 回写。不返回任何多余文字。
description_en: Solve one physics-bank item into a strict 7-field JSON (answer, analysis, gua-template LaTeX). Prompt-first so any model works; includes prompt builder, self-repairing JSON validator, and a backup-first writer for q.tex and meta.yml.
agent_created: true
---

# 题库单题求解 · JSON 契约 (gua-qbank-solve)

## 用途

`~/Documents/物理题库/physics-bank/bank/` 下有 1790 道题，每道一个文件夹：

```
PHY-2026-1788/
  q.tex      题干（gua 的 djyproblem 环境，可能已带 \djykh{} / \djyda{} 占位）
  meta.yml   answer / analysis 等元数据（多数还是空的）
  fig/       题图
```

本技能负责其中**求解**这一环：把 `q.tex`（＋图）变成

1. 纯文本 `answer`、`analysis` → 回填 `meta.yml`
2. 符合 gua 模板的 `\djyda{}` 与 `djyjiexi` → 回填 `q.tex`

**只输出 JSON，不输出任何解释、前言、结语。** 不评审题目（那走 `gua-physics-item-reviewer`），
不做排版（那走 `gua-learningplan-organizer`）。

## 和 `gua-physics-solver` 的分工

| | `gua-physics-solver` | 本技能 |
|---|---|---|
| 面向 | 人在对话里问一道题 | 脚本批量过一遍题库 |
| 输出 | 五～六块 Markdown（含关键条件表、知识点表） | **一个 JSON**，7 个字段 |
| 提示词 | 一整套 SKILL.md（6000+ 字） | `prompts/solve.md`（**1890 字**） |
| 后处理 | 人工看 | `validate.py` 校验 + `apply.py` 回写 |
| 图 | 多模态直读 | 调用方附图（纯文本模型也能跑，会降级并在 `warn` 标注缺图） |

同一个物理判断标准，两种交付形态。**不要**在批处理里加载 solver，那会把 token 翻三倍。

## 三步走

```bash
S=~/.workbuddy/skills/gua-qbank-solve/scripts
Q="~/Documents/物理题库/physics-bank/bank/PHY-2026-1788"

# ① 组装提示词（自包含，可直接贴给任何模型）
python3 $S/build_prompt.py "$Q" --out /tmp/p.md
python3 $S/build_prompt.py "$Q" --json --with-images > /tmp/req.json   # 给 API 用

# ② 把 p.md（+ 图）发给模型，把返回存成 /tmp/r.json

# ③ 校验 → 回写
python3 $S/validate.py /tmp/r.json --fix -o /tmp/r_ok.json
python3 $S/apply.py "$Q" /tmp/r_ok.json --dry-run     # 先看落点
python3 $S/apply.py "$Q" /tmp/r_ok.json               # 真写（自动备份）
```

## 编译核验（写回后必做，四道闸缺一不可）

```bash
xelatex -interaction=nonstopmode q.tex
grep -c '^!'                  q.log   # ① 硬错误        必须 0
grep -c 'Missing character'   q.log   # ② 缺字形丢字    必须 0  ← 最容易漏
grep -c 'Overfull\|Underfull' q.log   # ③ 排版溢出      应为 0
sips -s format png q.pdf --out /tmp/preview.png        # ④ 渲一页，肉眼过
```

> ② 是 2026-10-26 第三轮踩出来的：`$q_{内}$` 让 19 处下标变成空白，
> ①②③④ 里只有 ② 能抓到，而 ④ 是最后兜底。**只跑 ① 等于没验。**

## 输出 JSON（唯一真源）

```json
{"id":"","type":"","answer":"","analysis":"","tex_answer":"","tex_jiexi":"","warn":""}
```

| 字段 | 内容 | 去哪 |
|---|---|---|
| `id` / `type` | 原样回填 | — |
| `answer` | 纯文本。选择题只写字母（`AD`）；计算题写结果，多小问 `（1）…；（2）…` | `meta.yml: answer` |
| `analysis` | 纯文本，段落 `\n`，公式只用 `$…$`，**不含任何 LaTeX 环境** | `meta.yml: analysis` |
| `tex_answer` | 计算/填空/实验题写 `\djyda{…}`；**选择题写 `""`** | `q.tex` 的 `\end{djyproblem}` 前 |
| `tex_jiexi` | 完整 `\begin{djyjiexi}…\end{djyjiexi}` | `q.tex` 末尾 |
| `warn` | 缺图 / 数据矛盾 / 与题面标注冲突；无则 `""` | 人工看 |

选择题的答案落在 `\djykh{AD}`（改题干），所以 `tex_answer` 必须留空 —— `validate.py`
会拦下"选择题却给了 `\djyda`"这种错。

## 三个脚本

### `build_prompt.py`
读 `q.tex` + `meta.yml`（只取 id/type，**不依赖 PyYAML**），把 `prompts/solve.md`
里的 `{{ID}}` / `{{TYPE}}` / `{{Q_TEX}}` 替换掉，去掉题库系统的
`% >>> physics-bank` 标记行。`--json --with-images` 直接给 base64。

### `validate.py`
挡五类错，并尽量修：

| 错 | 修法 |
|---|---|
| 外面包了 ```` ```json ```` 或"好的，如下" | 剥围栏、截取首个 `{` 到末个 `}` |
| LaTeX 反斜杠没双写 | 见下节，**这是最大的坑** |
| `$$…$$`、裸 `①`、带参数的 `enumerate` | 换成 `\[…\]`、`\circled{n}`、裸环境 |
| 数学模式里有裸中文（`$q_{内}$`） | `_{中文}`/`^{中文}` 自动包成 `\text{}`；包不了的一律判不合格 |
| 字段缺失 / 选择题给了 `\djyda` | 补齐字段或直接判不合格 |

### `apply.py`
`q.tex`：题块前插 `\djyda{}`（选择题改 `\djykh{}`），末尾追加 `djyjiexi`（已有则整块替换）。
`meta.yml`：只改 `answer`、`analysis` 两个字段，其余一字不动。
**默认先备份**到 `<题库>/backups/apply-<时间戳>/<题号>/`。

## 最大的坑：JSON 会把 LaTeX 反斜杠吃掉，而且不报错

JSON 的合法转义里有四个字母，恰好是 LaTeX 命令的首字母：

| 模型写 | JSON 解析成 | 结果 |
|---|---|---|
| `\frac` | `\f` + `rac` | 换页符 + rac，**静默损坏** |
| `\begin` | `\b` + `egin` | 退格 + egin |
| `\tag` | `\t` + `ag` | 制表符 + ag |
| `\right` | `\r` + `ight` | 回车 + ight |

**这比报错更危险**：解析成功、字段齐全，内容已经烂了。处理分两条路：

1. **解析成功** → 扫描字符串里的控制字符（`\x08 \x0c \x0d \x09`），按表还原回 `\b \f \r \t`。
   `\n` 不还原——LaTeX 没有 `\n` 命令，真换行正是想要的。
2. **解析失败**（说明还存在 `\d`、`\c` 这种彻底非法的转义）→ 只把非法转义双写，
   并保护 `\"` `\/` `\uXXXX` 和"后跟非小写字母的 `\n`"这三种合法情形。

实测：一份带 ```` ```json ```` 围栏、且所有反斜杠都单写的样本，修复后与规范样本
**逐字段完全一致**。

> 提示词里已经把"反斜杠双写"写成铁律并给了示例，多数模型会照做。
> 但不要指望它——`validate.py` 是最后一道闸。

## 第二大的坑：数学模式里的裸中文会被静默丢掉

```latex
$q_{内}=-q$        % ← 编译 0 error、0 Overfull，PDF 里下标是空的
$q_{\text{内}}=-q$ % ← 正确
```

原因：数学模式用 `lmroman` 等数学字体，没有中文字形，`内` 就成了一个空盒子。

**日志里其实有痕迹 —— 藏在 Warning 里**（2026-10-26 实测）：

```
Missing character: There is no 内 (U+5185) in font [lmroman7-regular]:mapping=tex-text;
```

所以「`grep -c '^!' log` = 0」**完全抓不到它**，`Overfull/Underfull` 也抓不到。
唯一能抓的是：

```bash
grep -c 'Missing character' *.log    # 必须为 0
```

> 这条规则在 gua 模板规范里早就有（§「缺字形与字符规范化」），**这一轮是我自己没执行**。
> 技能原来的说法"xelatex 不报错、不警告"是错的 —— 它不报 **error**，但报 **Warning**。

2026-10-26 第三轮实测踩到：10 道题里 3 道（1595 / 1704 / 1728）共 **19 处**中文下标，
`validate.py` 全部放行，编译日志里也有 19 行 `Missing character`，我没查；
直到把 PDF 渲成图，看见 `q = -q`、`φ_O = φ_q + φ + φ` 才发现。

现在 `validate.py` 的处置（把检查前移到 JSON 层，不等编译）：
- `_{汉字}` / `^{汉字}` → 自动包成 `_{\text{汉字}}`（能救）；
- 其余形态（如 `$v=风$`、散落在数学段里的汉字）→ **判不合格**，因为机器无法判断
  该不该包 `\text{}`，只能退回给模型重写。

> **通用教训**：`exit code = 0` + `grep '^!'` = 0 + 0 Overfull **≠ 渲染正确**。
> 交付前必须同时做两件事：**扫日志的 `Missing character`**，以及**渲一页出来看**。

## 实测记录（2026-10-26，5 道真机）

临时目录跑通，真实题库零改动。选题覆盖：选择题 2（1 无图 1 有图）+ 计算题 3（1 无图 1 有图 1 无图）。

| 题号 | 题型 | 答案 | 首轮校验 | xelatex |
|---|---|---|---|---|
| PHY-2026-1779 | 选择题·无图 | A | 原样通过 | ✓ |
| PHY-2026-1586 | 选择题·有图 | D | 原样通过 | ✓ |
| PHY-2026-1591 | 计算题·无图 | （1）15 min（2）6 km/h（3）$v_2>6$ km/h | 原样通过 | ✓ |
| PHY-2026-1633 | 计算题·有图 | $x=0.10\cos(\frac{5\pi}{24}t-\frac{\pi}{3})$ / 相位 0 / 1.6 s | 原样通过 | ✓ |
| PHY-2026-1593 | 计算题·无图 | $\alpha=90^\circ-2\beta$ / $v=v_0\tan2\beta$ / 3:1 | 原样通过 | ✓ |

**5/5 原样通过 `validate.py`**——没有一份触发"剥围栏"或"修反斜杠"分支，说明提示词里的
双写铁律对这批题型是够用的。编译 5/5 通过真实 `guaStyles.sty`，0 处 Overfull/Undefined。

> ⚠️ **实测暴露的落点 bug（已修）**：`apply.py` 原来把 `djyjiexi` 追加到**文件末尾**，
> 落在 `\end{djyproblem}` **之外**，脱离 `printanswer` 开关管理。已改为插入
> `\end{djyproblem}` 之前；自检断言从「已追加 djyjiexi」这种弱检查，改成位置检查
> `begin < end < \end{djyproblem}`。**凡是"往里插东西"，断言必须查位置，不能只查存在。**

> ⚠️ **选题必须筛"真干净"**：`q.tex` 里既无 `\djyda`、也无 `djyjiexi`，选择题还要
> `\djykh{}` 为空。1588/1589/1590 这类题 `\djyda` 和解析都已排好，只有 `\djykh` 留占位
> ——拿它们测试等于把答案随题干送进提示词。全库满足条件的只有 **188 道**
> （选择 8 + 计算 180，实验题 0）。

### 第二轮（同日，5 道，带 token 计量）

覆盖：选择题 2（1 无图 1 有图）+ 计算题 3（2 有图 1 无图），形态上补齐了
**`\dw` 宏 / 4 小问嵌套 enumerate / 题干笔误 / 题意歧义** 四种。

| 题号 | 题型 | 输入 tok | 输出 tok | 合计 | 首轮校验 | xelatex |
|---|---|---|---|---|---|---|
| PHY-2026-1592 | 计算题·4 小问 | 2048 | 1688 | **3736** | 原样通过 | ✓ |
| PHY-2026-1596 | 计算题·有图 | 1551 | 1170 | 2721 | 原样通过 | ✓ |
| PHY-2026-1604 | 计算题·`\dw` 宏 | 1499 | 1322 | 2821 | 原样通过 | ✓ |
| PHY-2026-1780 | 选择题·有图 | 1739 | 819 | 2558 | 原样通过 | ✓ |
| PHY-2026-1783 | 选择题·无图 | 1573 | 1214 | 2787 | 原样通过 | ✓ |

两轮累计 **10/10 原样通过**、**10/10 编译通过**、**0 Overfull**、**0 次修复分支**。

> ⚠️ **实测暴露的正则 bug（已修，v1.0.3）**：替换 `\djyda{…}` 原本用
> `re.sub(r"\\djyda\{.*?\}(?=\s*\\end\{djyproblem\})", …)`。`.*?` 虽非贪婪，但要一直
> 走到「后接 `\end{djyproblem}`」处，而 `\end{djyjiexi}` 里正好有一个 `}` —— 于是**整个解析块
> 被一起吃掉**。首次写入看不出（那时 `\djyda` 后面直接就是 `\end{djyproblem}`），
> 重复写入或 `tex_jiexi` 为空时才炸。已改为花括号配对扫描 `find_brace_arg()` 与
> 环境边界查找 `find_env_span()`。**LaTeX 里任何"匹配一段括号内容"都不能用非贪婪正则，
> `\end{xxx}` 自带 `}` 必然误配。**

### 第三轮（同日，**随机抽 10 道**，seed=20261026）

不再人工挑题，直接从 178 道「干净题」里 `random.sample(10)`，**撞上什么算什么**——
这样才测得出真实分布下的表现。抽样结果 9 计算 + 1 选择，其中 3 道带图。

| 题号 | 内容 | 输入 tok | 输出 tok | 合计 | 首轮校验 | xelatex |
|---|---|---|---|---|---|---|
| PHY-2026-1728 | 介质球壳·三段场·极化电荷 | 1478 | 2219 | **3697** | 原样通过 | ✓ |
| PHY-2026-1617 | 点的合成运动·5 个运动学量 | 1723 | 2057 | **3780** | 原样通过 | ✓ |
| PHY-2026-1704 | 球壳腔内置点电荷·镜像法 | 1837 | 1898 | **3735** | 原样通过 | ✓ |
| PHY-2026-1658 | 波动方程反演 + 波形特征 | 1542 | 1916 | **3458** | 原样通过 | ✓ |
| PHY-2026-1705 | 定性分析·静电屏蔽 | 1604 | 1816 | **3420** | 原样通过 | ✓ |
| PHY-2026-1624 | 劈自由滑动·惯性力 | 1659 | 1329 | **2988** | 原样通过 | ✓ |
| PHY-2026-1629 | 绳上圆柱滑动·摩擦力 | 1781 | 1373 | **3154** | 原样通过 | ✓ |
| PHY-2026-1784 | 选择题·逆向等效（带图） | 1680 | 1056 | **2736** | 原样通过 | ✓ |
| PHY-2026-1595 | 风速合成·双航向 | 1487 | 1005 | **2492** | 原样通过 | ✓ |
| PHY-2026-1744 | 导体球·能量密度 | 1432 | 709 | **2141** | 原样通过 | ✓ |

三轮累计 **20/20 原样通过**、**20/20 编译通过**、**0 Overfull**、**0 次修复分支**。

> ⚠️ **随机抽样撞出的两类问题（都是题库侧，不是技能侧）**：
> 1. **PHY-2026-1784 再次确认 A、C 双真**（`a=2 m/s²` 与 `t=30 s` 由同一组数据同时推出），
>    而 `\djykh` 只有一个空。同一道题两轮独立撞上，说明它是稳定的坏题面。
> 2. **PHY-2026-1658 / 1595 题干笔误**：`距远点 O` 应为`距原点`、`住相对绳` 应为`柱相对绳`。
>    这类错 `warn` 能报，但报不出来就必须靠人看——**说明"逐题读一遍题干"这一步不能省**。

### token 基线（cl100k_base 口径，2026-10-26）

| 项 | 数值 | 说明 |
|---|---|---|
| 固定骨架 | **1356 tok**（±1） | `solve.md` 1,915 字；跨 20 道完全不同的题只差 1 |
| 题干 | 100 ~ 716 tok | 由题库决定，压不动 |
| 输入合计 | 1456 ~ 2048 tok | 固定骨架 + 题干 |
| 输出 | 709 ~ 2219 tok | 小问越多越贵 |
| 每题合计 | **2141 ~ 3780 tok**，均 3184（第三轮 10 题） | 三轮 20 题：均约 2960 |

> v1.0.4 为「中文必包 `\text{}`」加了 1 行，骨架 1332 → 1356（+24 tok），
> 同时精简了 4 处措辞（模板正文 1,929 → 1,915 字），净增很小。

- 批量 188 道 ≈ **60 万 tok**（输入 31 万 + 输出 29 万），不含视觉 token。
- 图片按分辨率分块另计，一张 3~10 cm 题图约 85~400 tok，**不进上表**。
- 口径说明：cl100k 对中文偏保守（约 1 token/汉字），DeepSeek 系词表通常再省
  0.6~0.8 倍。**用于题间比较可靠，用于对账单不可靠。**
- **输出已与输入同量级**：第三轮输出 15,378 tok ≈ 输入 16,463 tok 的 93%。
  想省钱只有两条路——减小问（不行）或压解析篇幅（可行但伤质量），**压提示词已经到顶**。

## 已知边界

- **纯文本模型跑不了带图的题**。`q.tex` 里 `\includegraphics{fig/q1.png}` 只给出文件名，
  `build_prompt.py` 把图片路径列在 `--json` 的 `images` 里，要不要附图由调用方决定。
  不附图时模型应把"缺图"写进 `warn`，而不是猜。
- **`type` 字段不完全可靠**。实测有 `type: 选择题` 却是计算题的条目。碰到这种，
  `validate.py` 会因"选择题却有 `\djyda`"报错——**以报错为准，回去核 `meta.yml`**。
- **`[[EQ:nnn]]` 不归本技能管**。那是题库导入时给公式分配的引用号，模型不该输出；
  提示词里已明令禁止。真要用，交给题库自己的导入流程。
- **不做数值 CAS 复核**。批量场景下逐题开 Wolfram 不现实；靠提示词里的
  "结果带单位、有效数字以题面为准"，以及人工抽查。
- **选项被 OCR 弄坏的题，模型救不回来**。实测 PHY-2026-1778 四个选项逐项算下来**全错**
  （应为 5:3:1 却写成 1:3:5、应为 $v_0/3$ 却写成 $2v_0/3$），PHY-2026-1784 则 **A、C 同时正确**
  而 `\djykh` 只有一个空（两轮独立撞上，已确定为稳定坏题面）。这类题无论模型多强都只能给出
  "某个"答案。`warn` 字段能报「数据矛盾」，但报不出「全选项为假」——**批量回填前应先跑一遍
  "四选项全假 / 多选项同真"的自动筛查**，把这类题剔出来人工处理。
- **双真题填空要写全，不能二选一**。1784 本轮填的是 `\djykh{AC}` 并写明"建议回源核对"，
  而不是随便选一个字母——**错填一个字母比填 `AC` 更难被发现**。

## 自检

```bash
S=~/.workbuddy/skills/gua-qbank-solve/scripts
python3 $S/selftest.py        # 不需要联网、不需要模型
```

覆盖：提示词模板占位符是否替换干净、示例 JSON 是否合法、坏样本修复是否无损、
选择题/计算题的落点是否分流、**重复写回是否幂等**、**只给答案时原有解析是否被删**、
**数学模式里的裸中文是否被包 `\text{}` / 是否被拦下**、`meta.yml` 往返是否保真。

**验收基线**（2026-10-26 实测）：

| 解释器 | 结果 | 说明 |
|---|---|---|
| `/usr/bin/python3` | **32 / 32** | 系统 Python 无 PyYAML，跳过 6 项 YAML 往返检查 |
| `envs/default/bin/python`（PyYAML 6.0.3） | **38 / 38** | 全量，含 YAML 往返 |

> **坑：占位符断言不能笼统查 `"{{"`**。合法 LaTeX 的嵌套花括号天然含 `}}`
> ——提示词里的 `T_{\text{月}}`、`\bm{F}}` 都会命中，导致 26/27 常驻假失败。
> 正确写法是只查「大写标识符形态」：
> ```python
> left = re.findall(r"\{\{[A-Z][A-Z0-9_]*\}\}", prompt)
> ```

> **坑：写回类断言必须加"跑两遍"**。v1.0.3 那个正则 bug 单遍永远测不出来——
> 现在自检里固定要求「同一 JSON 连写两次，q.tex 的 md5 必须一致」，以及
> 「`tex_jiexi` 置空再写一次，原解析必须仍在」。**任何"替换某块内容"的逻辑，
> 都要有一个「第二次还对不对」的测试，否则破坏性操作会伪装成正常。**

