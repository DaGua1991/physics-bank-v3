#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""校验（并尽量修复）模型返回的 JSON。

用法
----
    python3 validate.py result.txt              # 校验，通过 exit 0
    python3 validate.py result.txt --fix -o ok.json   # 尝试修复并另存
    python3 validate.py - < result.txt          # 从标准输入读

它挡的是模型最常见的四类错：
  1. 外面包了 ```json 围栏或"好的，如下"这类前后缀；
  2. LaTeX 反斜杠没双写 → JSON 解析直接报非法转义（`\frac` 里的 `\f`）；
  3. 用了禁写形式（`$$…$$`、裸 `①`、带参数的 enumerate）；
  4. 字段缺失 / 类型不对 / 选择题却给了 \djyda。
"""

import argparse
import json
import re
import sys
from pathlib import Path

FIELDS = ["id", "type", "answer", "analysis", "tex_answer", "tex_jiexi", "warn"]

# 裸圈号 ①-⑳
CIRCLED = re.compile("[\u2460-\u2473]")

# ---- 数学模式里的裸中文 ----
# 2026-10-26 实测：`$q_{内}$` 这种写法在 ctex + xelatex 下**编译不报错**，
# 但渲染出来下标是空的（数学模式的 CJK 字缺字形），肉眼只在成品 PDF 里才看得出来。
# gua 规范要求中文下标走 `\text{}`，因此这里把它当硬错误。
CJK = re.compile(r"[\u4e00-\u9fff]")
CJK_SUB = re.compile(r"([_^])\{([\u4e00-\u9fff]+)\}")
INLINE_MATH = re.compile(r"(?<!\\)\$(.+?)(?<!\\)\$", re.S)
DISPLAY_MATH = re.compile(r"\\\[(.+?)\\\]", re.S)
# $$$…$$$ 或 $$…$$
DOLLAR2 = re.compile(r"\$\$(.+?)\$\$", re.S)
# 带参数的 enumerate（模板要求裸环境）
ENUM_OPT = re.compile(r"\\begin\{enumerate\}\s*\[")

# ---- tex_jiexi 规范化（与 gua-scoring-key/scripts/split.py 同一规则）----
# 只清「包装/排版」：enumerate/itemize 等文本环境与 \item 标记；数学段原样保留。
_JIEXI_TOKEN = re.compile(
    r"\\begin\{enumerate\}(?:\s*\[[^\]]*\])?"
    r"|\\end\{enumerate\}"
    r"|\\item(?![A-Za-z])(?:\s*\[[^\]]*\])?"
    r"|\\(?:begin|end)\{(?:itemize|flushright|flushleft|center|minipage|figure|tikzpicture|djyproblem)\}(?:\[[^\]]*\])?"
)
_SUB_HEAD_LINE = re.compile(r"(?m)^\s*（\d+）")
_MATH_ENV_NAMES = frozenset((
    "cases", "aligned", "align", "align*", "array", "matrix", "pmatrix",
    "bmatrix", "vmatrix", "Vmatrix", "Bmatrix", "smallmatrix", "split",
    "gathered", "subarray",
))


def canonicalize_jiexi(text, expected_subs=None):
    r"""规范化 tex_jiexi 的包装结构，返回 (new_text, info)。

    - enumerate/itemize 等文本环境的 begin/end 与 \item 一律剥除；
    - 顶层 enumerate 的 item 仅在「无 （n） 标题且 item 数 == expected_subs(≥1)」
      时转成 （1）（2）… 小问标题，避免把单问的步骤列表误切成多小问；
    - 其余情况只去标记、保留文字行；不丢公式、不改写题干/答案。
    幂等：已规范化文本不含这些标记，原样返回。
    """
    if not isinstance(text, str) or not text:
        return text, {"changed": False, "items": 0, "promoted": False}
    matches = list(_JIEXI_TOKEN.finditer(text))
    if not matches:
        return text, {"changed": False, "items": 0, "promoted": False}
    chunks = []
    cur_text = []
    items = None
    item_buf = None
    depth = 0

    def flush_text():
        nonlocal cur_text
        s = "".join(cur_text).strip("\n")
        if s.strip():
            chunks.append(("text", s))
        cur_text = []

    def append(chunk):
        nonlocal item_buf
        if not chunk:
            return
        if depth == 0:
            cur_text.append(chunk)
            return
        if item_buf is None:
            if not chunk.strip():
                return
            item_buf = []
        item_buf.append(chunk)

    pos = 0
    for m in matches:
        append(text[pos:m.start()])
        pos = m.end()
        tok = m.group(0)
        if tok.startswith("\\begin{enumerate}"):
            if depth == 0:
                flush_text()
                items, item_buf, depth = [], None, 1
            else:
                depth += 1
                if item_buf is not None:
                    item_buf.append("\n")
        elif tok.startswith("\\end{enumerate}"):
            if depth <= 0:
                continue
            if depth == 1:
                if item_buf is not None:
                    items.append("".join(item_buf))
                chunks.append(("list", items or []))
                items, item_buf, depth = None, None, 0
            else:
                depth -= 1
                if item_buf is not None:
                    item_buf.append("\n")
        elif tok.startswith("\\item"):
            if depth == 1 and items is not None:
                if item_buf is not None:
                    items.append("".join(item_buf))
                item_buf = []
            elif depth > 1:
                if item_buf is not None:
                    item_buf.append("\n")
            else:
                cur_text.append("\n")
        else:  # 其它文本环境标记 → 断行，不丢内部文字；嵌套 itemize 计深度
            if tok.startswith("\\begin{") and tok[7:].startswith("itemize}") and depth > 0:
                depth += 1
            elif tok.startswith("\\end{") and tok[5:].startswith("itemize}") and depth > 1:
                depth -= 1
            append("\n")
    append(text[pos:])
    if depth > 0 and items is not None:
        if item_buf is not None:
            items.append("".join(item_buf))
        chunks.append(("list", items))
        flush_text()
    else:
        flush_text()
    total_items = sum(len(val) for kind, val in chunks if kind == "list")
    has_head = bool(_SUB_HEAD_LINE.search(text))
    promote = (not has_head and expected_subs is not None
               and 1 <= total_items == int(expected_subs))
    parts = []
    n = 0
    for kind, val in chunks:
        if kind == "text":
            parts.append(val)
            continue
        rendered = []
        for raw in val:
            body = raw.strip()
            if promote:
                body = re.sub(r"^（\d+）\s*", "", body)
                n += 1
                rendered.append(("（%d）%s" % (n, body)) if body else ("（%d）" % n))
            elif body:
                rendered.append(body)
        if rendered:
            parts.append("\n\n".join(rendered) if promote else "\n".join(rendered))
    out = "\n\n".join(p for p in parts if p.strip())
    if text.endswith("\n") and not out.endswith("\n"):
        out += "\n"
    return out, {"changed": out != text, "items": total_items, "promoted": promote}


def expected_subs_from_qtex(path):
    """从题干 q.tex 的 enumerate 数出小问数；与 split.parse_asks 同口径。"""
    try:
        raw = Path(path).read_text(encoding="utf-8")
    except Exception:
        return None
    m = re.search(r"\\begin\{enumerate\}(.*?)\\end\{enumerate\}", raw, re.S)
    if not m:
        return None
    n = len(re.split(r"\\item\s*", m.group(1))[1:])
    return n if n > 0 else None

# JSON 的合法转义里，有四个会被 LaTeX 命令"借用"首字母而悄悄吃掉反斜杠：
#   \frac  → \x0c + "rac"（换页符）   \begin → \x08 + "egin"（退格）
#   \tag   → \x09 + "ag"（制表符）    \right → \x0d + "ight"（回车）
# 这种解析**不报错**，但内容已经坏了，必须按控制字符还原。
CTRL_BACK = {"\x08": "\\b", "\x0c": "\\f", "\x0d": "\\r", "\x09": "\\t"}
# \n 不用还原：LaTeX 没有 \n 命令，真换行反而是提示词要求的写法
CTRL_PROBE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f]")


def unescape_controls(s):
    """把被 JSON 当成转义吃掉的 LaTeX 命令首字母还原，返回 (新串, 还原处数)。"""
    n = 0
    for ch, esc in CTRL_BACK.items():
        c = s.count(ch)
        if c:
            n += c
            s = s.replace(ch, esc)
    return s, n


def strip_wrapper(text):
    """剥掉 markdown 围栏和 JSON 之外的前后缀。"""
    t = text.strip()
    # ```json ... ``` / ``` ... ```
    m = re.search(r"```(?:json|JSON)?\s*\n?(.*?)\n?```", t, re.S)
    if m:
        t = m.group(1).strip()
    # 从第一个 { 到最后一个 }（应对"好的，结果如下：{...} 希望有帮助"）
    i, j = t.find("{"), t.rfind("}")
    if i != -1 and j > i:
        t = t[i:j + 1]
    return t


def fix_backslashes(text):
    """只把**非法**转义的反斜杠补成双写，合法转义（\\" \\/ \\uXXXX \\n换行）原样保留。

    LaTeX 的 \\frac/\\begin/\\tag/\\right 会撞上 JSON 的 \\f \\b \\t \\r：
      · 若解析阶段就失败 → 说明存在 \\d、\\c 这类彻底非法的转义，走本函数；
      · 若解析成功但内容坏了 → 走控制字符还原（见 unescape_controls）。
    `\\n` 后跟小写字母才可能是 LaTeX 命令；后跟中文/标点/大写字母一律当换行保护。
    """
    stash = []

    def keep(m):
        stash.append(m.group(0))
        return "\x01%d\x01" % (len(stash) - 1)

    text = text.replace("\\\\", "\x00")              # 已成对，先隔离
    text = re.sub(r'\\["/]', keep, text)             # \" \/
    text = re.sub(r"\\u[0-9a-fA-F]{4}", keep, text)  # \uXXXX
    text = re.sub(r"\\n(?![a-z])", keep, text)       # 真换行
    text = text.replace("\\", "\\\\")                # 其余单反斜杠全部双写
    text = text.replace("\x00", "\\\\")
    for i, s in enumerate(stash):
        text = text.replace("\x01%d\x01" % i, s)
    return text


def math_segments(text):
    """抽出文本里所有的数学段（行内 $…$ 与展示 \\[…\\]）。"""
    return INLINE_MATH.findall(text) + DISPLAY_MATH.findall(text)


def bare_cjk_in(seg):
    """返回数学段中**未被 \\text{} 保护**的中文字符列表。"""
    out, i, n = [], 0, len(seg)
    while i < n:
        if seg.startswith("\\text{", i) or seg.startswith("\\mbox{", i):
            i += 6
            depth = 1
            while i < n and depth:
                if seg[i] == "{":
                    depth += 1
                elif seg[i] == "}":
                    depth -= 1
                i += 1
            continue
        if CJK.match(seg[i]):
            out.append(seg[i])
        i += 1
    return out


def find_bare_cjk(text):
    """找出所有数学段里的裸中文，返回 [(字符, 所在段片段)]。"""
    hits = []
    for seg in math_segments(text):
        for ch in bare_cjk_in(seg):
            hits.append((ch, seg.strip()[:60].replace("\n", " ")))
    return hits


def load_json(text):
    """依次尝试：原样 → 剥壳 → 修反斜杠。返回 (obj, 用了哪一招, 错误)。"""
    raw = text
    for label, candidate in (
            ("原样", raw),
            ("剥围栏", strip_wrapper(raw)),
            ("修反斜杠", fix_backslashes(strip_wrapper(raw))),
    ):
        try:
            return json.loads(candidate), label, None
        except json.JSONDecodeError as e:
            err = "%s: %s" % (label, e)
    return None, None, err


def normalize(obj, expected_subs=None):
    """把常见偏差拉回模板要求，返回 (新对象, 修改说明列表)。"""
    fixes = []
    o = dict(obj)

    for f in FIELDS:
        if f not in o:
            o[f] = ""
            fixes.append("补齐缺失字段 %s" % f)
        if o[f] is None:
            o[f] = ""
            fixes.append("字段 %s 由 null 改为空串" % f)
        if not isinstance(o[f], str):
            o[f] = str(o[f])
            fixes.append("字段 %s 转成字符串" % f)

    # 先把被 JSON 误解析的控制字符还原（这一步必须在其他替换之前）
    total_fixed = 0
    for f in ("answer", "analysis", "tex_answer", "tex_jiexi"):
        if CTRL_PROBE.search(o[f]):
            o[f], n = unescape_controls(o[f])
            if n:
                total_fixed += n
    if total_fixed:
        fixes.append("还原 %d 处被 JSON 误吃的 LaTeX 反斜杠（如 \\frac、\\begin）"
                     % total_fixed)

    # $$…$$ → \[…\]
    for f in ("tex_answer", "tex_jiexi"):
        if "$$" in o[f]:
            o[f] = DOLLAR2.sub(lambda m: "\\[" + m.group(1).strip() + "\\]", o[f])
            o[f] = o[f].replace("$$", "")
            fixes.append("字段 %s 的 $$…$$ 改为 \\[…\\]" % f)

    # 裸圈号 → \circled{}
    for f in ("tex_answer", "tex_jiexi"):
        if CIRCLED.search(o[f]):
            o[f] = CIRCLED.sub(lambda m: "\\circled{%d}"
                               % (ord(m.group(0)) - 0x245F), o[f])
            fixes.append("字段 %s 的裸圈号改为 \\circled{}" % f)

    # 带参数的 enumerate → 裸环境
    for f in ("tex_answer", "tex_jiexi"):
        if ENUM_OPT.search(o[f]):
            o[f] = ENUM_OPT.sub("\\\\begin{enumerate}", o[f])
            fixes.append("字段 %s 的 enumerate 去掉可选参数" % f)

    # 中文下标/上标直接写在数学模式里 → 包 \text{}（否则渲染成空白）
    n_cjk = 0
    for f in ("answer", "analysis", "tex_answer", "tex_jiexi"):
        o[f], c = CJK_SUB.subn(lambda m: "%s{\\text{%s}}" % (m.group(1), m.group(2)), o[f])
        n_cjk += c
    if n_cjk:
        fixes.append("中文上下标补 \\text{}（%d 处，否则数学模式下渲染为空白）" % n_cjk)

    # tex_jiexi 的 enumerate/\item 等包装 → 与 split.py 同口径规范化
    before = o["tex_jiexi"]
    after, info = canonicalize_jiexi(before, expected_subs)
    if info["changed"]:
        o["tex_jiexi"] = after
        fixes.append("tex_jiexi 的 enumerate/\\item 规范为（1）（2）…小问标题/清理标记")

    return o, fixes


def validate(obj, strict=True):
    """返回 (问题列表, 警告列表)。问题为阻塞项。"""
    bad, warn = [], []

    for f in FIELDS:
        if not obj.get(f, "").strip() and f not in ("tex_answer", "warn"):
            bad.append("字段 %s 为空" % f)

    if not obj.get("id"):
        bad.append("id 缺失")

    is_choice = "选择" in obj.get("type", "")
    ta, tj = obj.get("tex_answer", ""), obj.get("tex_jiexi", "")

    if is_choice:
        if ta.strip():
            bad.append("选择题不该有 tex_answer（答案应在 \\djykh{} 里），请留空串")
        letters = obj.get("answer", "").strip()
        if letters and not re.fullmatch(r"[A-H]+", letters):
            warn.append("选择题 answer 建议只写选项字母，当前为 %r" % letters[:20])
    else:
        if ta.strip():
            if not ta.lstrip().startswith("\\djyda{"):
                bad.append("tex_answer 必须以 \\djyda{ 开头（当前：%r）" % ta[:24])
            elif not ta.rstrip().endswith("}"):
                bad.append("tex_answer 的 \\djyda{ 没有闭合")
        else:
            bad.append("非选择题必须有 tex_answer（\\djyda{…}）")

    if tj.strip():
        s = tj.strip()
        if not s.startswith("\\begin{djyjiexi}"):
            bad.append("tex_jiexi 必须以 \\begin{djyjiexi} 开头")
        if not s.endswith("\\end{djyjiexi}"):
            bad.append("tex_jiexi 必须以 \\end{djyjiexi} 结尾")
    else:
        bad.append("tex_jiexi 为空")

    # analysis 必须是纯文本 + 行内公式，不能塞 LaTeX 环境
    ana = obj.get("analysis", "")
    for env in ("djyproblem", "djyjiexi", "enumerate", "itemize", "minipage"):
        if "\\begin{%s}" % env in ana:
            bad.append("analysis 里不该出现 %s 环境（应纯文本 + $…$）" % env)
    if "\\[" in ana or "\\]" in ana:
        warn.append("analysis 里出现了 \\[…\\]，建议改行内 $…$")

    if "$$" in ta or "$$" in tj:
        bad.append("仍存在 $$…$$（模板要求 \\[…\\]）")
    if CIRCLED.search(ta + tj):
        bad.append("仍存在裸圈号（模板要求 \\circled{n}）")
    if tj:
        envs = sorted(set(re.findall(r"\\(?:begin|end)\{([^}]+)\}", tj)))
        bad_envs = [x for x in envs if x not in _MATH_ENV_NAMES and x != "djyjiexi"]
        if bad_envs or re.search(r"\\item(?![A-Za-z])", tj):
            bad.append("tex_jiexi 仍含文本环境/\\item：%s（应转为（1）（2）…小问标题）"
                       % ("、".join(bad_envs) if bad_envs else "\\item"))

    # 数学模式里的裸中文：编译不报错，但成品里是空白
    for f in ("answer", "analysis", "tex_answer", "tex_jiexi"):
        hits = find_bare_cjk(obj.get(f, ""))
        if hits:
            ch, ctx = hits[0]
            bad.append("字段 %s 的数学模式里有裸中文 %r（%d 处），须包 \\text{}，"
                       "否则渲染成空白；例：%s" % (f, ch, len(hits), ctx))

    return bad, warn


def main(argv=None):
    ap = argparse.ArgumentParser(description="校验模型返回的解题 JSON")
    ap.add_argument("path", help="模型输出文件，或 - 表示标准输入")
    ap.add_argument("--fix", action="store_true", help="自动修复可修的项")
    ap.add_argument("-o", "--out", help="把（修复后的）JSON 写到该文件")
    ap.add_argument("-q", "--quiet", action="store_true", help="只输出结论")
    ap.add_argument("--qtex", default="", help="题干 q.tex 路径（用于确定应有小问数；缺省尝试 ./q.tex）")
    args = ap.parse_args(argv)

    if args.path == "-":
        text = sys.stdin.read()
    else:
        p = Path(args.path).expanduser()
        if not p.exists():
            print("✗ 文件不存在：%s" % p, file=sys.stderr)
            return 2
        text = p.read_text(encoding="utf-8", errors="ignore")

    obj, how, err = load_json(text)
    if obj is None:
        print("✗ JSON 解析失败：%s" % err, file=sys.stderr)
        return 1
    if not args.quiet:
        print("解析方式：%s" % how)

    qpath = args.qtex or ("q.tex" if Path("q.tex").exists() else "")
    expected = expected_subs_from_qtex(qpath) if qpath else None
    obj, fixes = normalize(obj, expected_subs=expected)
    if fixes and not args.quiet:
        for f in fixes:
            print("  · 已修：%s" % f)

    bad, warn = validate(obj)
    if warn and not args.quiet:
        for w in warn:
            print("  ! 提醒：%s" % w)

    if args.out:
        Path(args.out).write_text(json.dumps(obj, ensure_ascii=False, indent=2),
                                  encoding="utf-8")

    if bad:
        print("✗ 不合格（%d 项）：" % len(bad))
        for b in bad:
            print("   - %s" % b)
        return 1

    print("✓ 通过" if args.quiet else "✓ 通过：7 字段齐全，LaTeX 规范检查无误")
    return 0


if __name__ == "__main__":
    sys.exit(main())
