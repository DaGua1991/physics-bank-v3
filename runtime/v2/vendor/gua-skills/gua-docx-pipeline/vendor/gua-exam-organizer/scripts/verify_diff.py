#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""落版自检：把三段「每次现抄」的 Python 固化成三条命令。

为什么要有这个脚本
------------------
`references/step7-verify-rework.md` 里原本让模型**每次现写**三段代码：

  1) 汉字序列 diff —— 查「抄漏一整句/漏字」（清单 E3.5）
  2) 丢字复核     —— 与日志无关的字符级比对（清单 E2.1，日志层由 preflight D3 兜）
  3) 改后回读     —— 去空白归一化后核验 Edit 是否真的落盘（Step 7.5 第 2/4 条）

同一份稿件，不同模型抄出来的实现细节不一样（正则、清噪白名单、归一化口径各异），
于是「同一条判据」得到多种结果、甚至互相矛盾。本脚本把三段固化成子命令：
**任何模型只要会跑命令、会读输出，就拿到同一份事实。**

子命令
------
  han      汉字序列 diff（源文题区 vs 成品 tex）—— 相似度 + 差异块 + 漏字判定
  missing  丢字复核（tex 字符 vs 成品 PDF 文本层）—— 非日志口径的独立第二枪
  edits    改后回读（成品 PDF 文本层）—— 去空白归一化后，「新串应在、旧串应无」
  count    tex 文件正反串计数 —— 核验「串行 Edit 是否真的都落盘了」
  census   文本字符普查 —— 非 CJK 非 ASCII 字符全表；`--punct` 换成标点宽度统计

约定
----
* 只用标准库；`missing` / `edits` 需要 pymupdf 读 PDF（缺则提示安装）。
* 输出只用 ASCII 与中文 —— 本流水线的核心教训是「缺字形会静默丢字」，
  工具自己不该制造这种风险。
* 退出码：0 = 判据通过；1 = 未通过；2 = 用法 / 环境错误（缺文件、缺 pymupdf 等）。

典型用法
--------
  # E3.5 汉字序列 diff（--src 是 read_docx_text.py 的题区输出）
  python3 verify_diff.py han --src /tmp/t卷.txt --tex "卷.tex" --drop 大瓜物理 答案

  # E2.1 丢字复核（与日志无关的第二条路径）
  python3 verify_diff.py missing --tex "卷.tex" --pdf "卷.pdf"

  # Step 7.5 改后回读（新串应 1、旧串应 0；含单位/希腊字母也安全，脚本自己归一化）
  python3 verify_diff.py edits --pdf "卷.pdf" \
      --new "器材有：小车" --new "八个小孩用斜向下的拉力" --old "撒去"

  # Step 7.5 第 2 条：核验串行 Edit 是否真的都落盘（旧串应全 0、新串应全 >= 1）
  python3 verify_diff.py count --tex "卷.tex" \
      --new "器材有：小车" --old "测量小车质量M。小车，"

  # 转录高危字符普查（段13：比号/全角等号/上标²/圈码/罗马数字…）
  python3 verify_diff.py census --text /tmp/t卷.txt
  # 顺带统计标点宽度（段8bis / Step 6 第 5 条）
  python3 verify_diff.py census --text /tmp/t卷.txt --punct
"""
import argparse
import difflib
import re
import sys
import unicodedata

__all__ = ["main", "han_skeleton", "strip_tex", "norm_ws", "han_diff", "SAFE_CJK",
           "char_census", "punct_tally"]

# 保留的字符类：CJK 汉字、扩展 A、CJK 标点、全角标点
SAFE_CJK = ((0x4E00, 0x9FFF), (0x3400, 0x4DBF),
            (0x3000, 0x303F), (0xFF00, 0xFFEF))

HAN_RE = re.compile(r"[^\u4e00-\u9fff]")

# `missing` 的两条已知假阳性：报了也不是真丢字，默认跳过（--strict 才纳入）
KNOWN_FP = {
    "\u2026": "… （U+2026）：xeCJK 排成居中三点，文本层提取为 · · ·（U+00B7×3）",
    "\u3000": "　（全角空格）：非字符内容，不必比对",
}


def is_cjk(o):
    return any(a <= o <= b for a, b in SAFE_CJK)


def norm_ws(s):
    """去掉所有空白 —— xeCJK 自插空格、数学符两侧空隙一并消失，可整串搜。"""
    return re.sub(r"\s+", "", s)


def han_skeleton(s):
    """只留汉字（U+4E00–9FFF），去掉公式/命令/标点/拉丁字母。"""
    return HAN_RE.sub("", s)


def strip_tex(tex):
    """把 .tex 剥成「纯内容骨架」：去注释、去命令名、去花括号/方括号/$。"""
    s = re.sub(r"%.*", "", tex)                 # 行注释
    s = re.sub(r"\\[a-zA-Z]+\*?", "", s)        # 命令名（保留其参数里的汉字）
    s = re.sub(r"[{}\[\]$]", "", s)             # 结构符号
    return s


def read_pdf_text(pdf):
    try:
        import pymupdf
    except ImportError:
        sys.stderr.write("[!] 缺 pymupdf。装一次即可：\n"
                         "    python3 -m pip install pymupdf\n")
        sys.exit(2)
    with pymupdf.open(pdf) as doc:
        return "\n".join(p.get_text() for p in doc)


def read_file(path):
    try:
        return open(path, encoding="utf-8", errors="replace").read()
    except OSError as e:
        sys.stderr.write(f"[!] 读不到文件：{path}\n    {e}\n")
        sys.exit(2)


def han_diff(src_han, tex_han):
    """返回 (相似度, [(op, 源块, tex块, 源块长) ...])。

    调用方应**先把噪声白名单从两侧骨架里剔除**再算（见 cmd_han），
    否则「tex 多出」的噪声块会把相似度压低到阈值以下。

    op: 'delete' = 源有 tex 无（**漏字**）；'insert' = tex 多出（多为噪声）；
        'replace' = 两侧都变。
    漏字判定看**块内容**而非 op —— 白名单剔除后，'replace' 的 tex 侧也可能被清空。
    """
    sm = difflib.SequenceMatcher(None, src_han, tex_han, autojunk=False)
    blocks = []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            continue
        a, b = src_han[i1:i2], tex_han[j1:j2]
        if not a and not b:
            continue
        blocks.append((op, a, b, len(a)))
    return sm.ratio(), blocks


# --------------------------------------------------------------------------
# han —— 汉字序列 diff
# --------------------------------------------------------------------------
def cmd_han(args):
    src_raw = read_file(args.src)
    src_raw = src_raw.split("参考答案：")[0]      # 源文只取题区
    src_raw = src_raw.replace("⟦图⟧", "")
    tex_raw = read_file(args.tex)
    src_han = han_skeleton(src_raw)
    tex_han = han_skeleton(strip_tex(tex_raw))

    # 白名单噪声（卷名残留 / 板块名规范化 / `\djykh{答案}` 的"答案"）先从两侧剔除，
    # 再算相似度 —— 否则噪声块会把相似度压低、误报未通过。
    drops = tuple(args.drop or ())
    for d in drops:
        src_han = src_han.replace(d, "")
        tex_han = tex_han.replace(d, "")

    ratio, blocks = han_diff(src_han, tex_han)

    print("== 汉字序列 diff")
    print(f"#   源题区汉字 {len(src_han)} 字 / 成品 tex 骨架 {len(tex_han)} 字")
    print(f"相似度 {ratio:.4f}   （阈值 {args.min_ratio}）")
    if not blocks:
        print("差异块：0 个（无差异）")
    else:
        print(f"差异块：{len(blocks)} 个")
        for op, a, b, n in blocks:
            tag = {"delete": "源有tex无(漏字?)", "insert": "tex多出",
                   "replace": "两侧都变"}[op]
            print(f"   [{tag}] 源:{a[:30]!r}  tex:{b[:30]!r}")

    # 漏字判定：白名单剔除后，仍出现「源有 tex 无」且该块汉字数 >= --min-block。
    # 不按 op 判（'replace' 的 tex 侧也可能被白名单清空），按**块内容**判。
    leaks = [a for op, a, b, n in blocks if not b and n >= args.min_block]
    ok = (ratio >= args.min_ratio) and not leaks
    print()
    if ok:
        print(f"[ok] 通过：相似度 {ratio:.4f} >= {args.min_ratio}，"
              f"且无长度 >= {args.min_block} 的漏字块")
        return 0
    if leaks:
        print(f"[X] 未通过：发现 {len(leaks)} 个漏字块（源有 tex 无）——")
        for b in leaks:
            print(f"     {b[:40]!r}")
        print("    处理：回 tex 补齐（只补该补的字，不要顺手规范全句）。")
    else:
        print(f"[X] 未通过：相似度 {ratio:.4f} < {args.min_ratio}")
        print("    处理：先看差异块是不是噪声（卷名残留 / 板块名规范化 / "
              "`\\djykh{答案}` 的答案）；真噪声用 --drop 加进白名单再跑。")
    return 1


# --------------------------------------------------------------------------
# missing —— 丢字复核（与日志无关的字符级比对）
# --------------------------------------------------------------------------
def cmd_missing(args):
    tex_raw = read_file(args.tex)
    body = strip_tex(tex_raw)
    pdf = read_pdf_text(args.pdf)

    skip_punct = set(" \n\t{}[]$,.-~")
    rows = []
    for ch in sorted(set(body), key=ord):
        o = ord(ch)
        if o < 128 or is_cjk(o) or ch in skip_punct:
            continue
        n = body.count(ch)
        m = pdf.count(ch)
        if m >= n:
            continue
        fp = KNOWN_FP.get(ch)
        rows.append((o, ch, n, m, fp))

    print("== 丢字复核（tex 字符 vs 成品 PDF 文本层）")
    print("#   与编译日志无关的独立口径：换字体/换引擎时日志会变，这条永远有效。")
    real = [r for r in rows if r[4] is None]
    fps = [r for r in rows if r[4] is not None]
    if not rows:
        print("[ok] 无丢字：tex 里每个非 ASCII 字符在 PDF 文本层都出现 >= 次数")
        return 0
    for o, ch, n, m, fp in rows:
        tag = "[假阳性]" if fp else "[丢字]"
        print(f"   {tag} {hex(o)}  tex {n} / pdf {m}   {ch!r}")
        if fp:
            print(f"         已知假阳性：{fp}")
    print()
    if real:
        print(f"[X] 未通过：{len(real)} 处真实丢字。")
        print("    处理：改 `\\djyRoman{n}` / `\\circled{n}` / `$\\times$` 等；"
              "`\\circled{n}` 的圆圈是绘制图元、文本层只剩裸数字，"
              "不能用文本计数判断（改用 rawdict 确认与相邻汉字同行）。")
        return 1
    print(f"[ok] 通过：只有 {len(fps)} 处已知假阳性（不算丢字）。")
    return 0


# --------------------------------------------------------------------------
# edits —— 改后回读（去空白归一化 + 正反串配对）
# --------------------------------------------------------------------------
def cmd_edits(args):
    pdf = read_pdf_text(args.pdf)
    flat = norm_ws(pdf)
    if not args.new and not args.old:
        sys.stderr.write("[!] 至少给一个 --new 或 --old。\n"
                         "    --new 串：应存在（1）；--old 串：应不存在（0）。\n")
        return 2

    print("== 改后回读（去空白归一化）")
    print("#   正串（应 1）与反串（应 0）配对同查 —— 比只查新串更能发现「改漏/改错」。")
    print("#   ⚠️ 去不掉「码位不同」陷阱（Ω: U+2126 vs U+03A9）；"
          "含单位/希腊字母的若 FAIL，改用字符级复核。")
    print("#   ⚠️ 拍平后跨段落可能偶然连读；新串请写足 >= 6 字。")
    bad = 0
    for s in args.new:
        ok = norm_ws(s) in flat
        bad += 0 if ok else 1
        print(f"   [{'OK' if ok else 'FAIL'}]  应存在    {s!r}")
    for s in args.old:
        ok = norm_ws(s) not in flat
        bad += 0 if ok else 1
        print(f"   [{'OK' if ok else 'FAIL'}]  应不存在  {s!r}")
    print()
    if bad:
        print(f"[X] 未通过：{bad} 条不符。若「新串应为 1」却 FAIL，先确认 Edit 真落盘"
              "（不要只信 Edit 的返回值），再查码位/断行。")
        return 1
    print("[ok] 通过：所有正串存在、所有反串不存在。")
    return 0


# --------------------------------------------------------------------------
# count —— tex 文件的正反串计数（核验串行 Edit 是否落盘）
# --------------------------------------------------------------------------
def cmd_count(args):
    """在 `.tex` 文本里数「应存在 / 应不存在」的串。

    为什么单独有它：`Edit` 在同一文件上**并行发多条**是 read-modify-write 竞态，
    会「全部返回 success、只有一条落盘」（本 skill 家族已复发两次）。
    唯一可靠的核验是**改完立刻数磁盘上的文件**，且不要只信工具返回值。
    """
    raw = read_file(args.tex)
    text = norm_ws(raw) if args.flat else raw
    if not args.new and not args.old:
        sys.stderr.write("[!] 至少给一个 --new 或 --old。\n"
                         "    --new 串：应 >= 1；--old 串：应 == 0。\n")
        return 2

    print("== tex 正反串计数  %s" % args.tex)
    print("#   口径：%s" % ("去空白归一化后" if args.flat else "按原文（含空白）"))
    bad = 0
    for s in args.new:
        n = (norm_ws(s) if args.flat else s)
        c = text.count(n)
        ok = c >= 1
        bad += 0 if ok else 1
        print("   [%s]  应 >=1   x%-3d %r" % ("OK  " if ok else "FAIL", c, s))
    for s in args.old:
        n = (norm_ws(s) if args.flat else s)
        c = text.count(n)
        ok = c == 0
        bad += 0 if ok else 1
        print("   [%s]  应 ==0   x%-3d %r" % ("OK  " if ok else "FAIL", c, s))
    print()
    if bad:
        print("[X] 未通过：%d 条不符 —— 旧串非 0 = 那条 Edit 根本没落盘；"
              "新串为 0 = 改串写错或又被后一条覆盖。" % bad)
        print("    处理：同一文件的多处改动**串行逐条**重发，改完再跑一次本命令。")
        return 1
    print("[ok] 通过：所有正串 >= 1、所有反串 == 0（改动确实落盘）。")
    return 0


# --------------------------------------------------------------------------
# census —— 文本字符普查（非 CJK 非 ASCII 全表 / 标点宽度统计）
# --------------------------------------------------------------------------
# `--punct` 的四格口径见 template_conventions §8bis 与 step6-typeset 第 5 条
PUNCT_KEYS = (("半角逗号", ","), ("全角逗号", "，"),
              ("半角句点", "."), ("全角句点", "．"))


def char_census(text):
    """返回 [(码位, 字符, 次数, unicode 名)]，按次数降序。

    只列**非 ASCII 且非 CJK** 的字符 —— 转录高危字符（比号 U+2236、全角等号 U+FF1D、
    上标² U+00B2、≤/≥、箭头 U+2192、不换行空格 U+00A0、圈码 U+2460+、
    罗马数字 U+2160+）全在这一集合里。
    """
    seen = {}
    for ch in text:
        o = ord(ch)
        if o < 0x80 or is_cjk(o):
            continue
        seen[ch] = seen.get(ch, 0) + 1
    return [(ord(ch), ch, c, unicodedata.name(ch, "?"))
            for ch, c in sorted(seen.items(), key=lambda kv: (-kv[1], ord(kv[0])))]


def punct_tally(text):
    """返回 [(名, 字符, 次数)] —— 半角/全角逗号与句点的四格统计。

    ⚠️ 判读时**必须排除小数点**：半角句点大多是 `1.5m`、`0.20` 这类，
    不是标点，不能一律改成全角。
    """
    return [(name, ch, text.count(ch)) for name, ch in PUNCT_KEYS]


def cmd_census(args):
    text = read_file(args.text)
    note = ""
    if not args.all:
        head = text.split("参考答案：")[0]
        if head != text:
            note = "（已切掉「参考答案：」之后的答案区）"
        text = head

    if args.punct:
        print("== 标点宽度统计  %s %s" % (args.text, note))
        print("#   判据：全篇以全角为主时，半角逗号是笔误、直接统一；"
              "但半角句点大多是小数点，别动。")
        rows = punct_tally(text)
        for name, ch, c in rows:
            print("   %-8s %r  x%d" % (name, ch, c))
        half_c, full_c = rows[0][2], rows[1][2]
        if half_c and full_c:
            if full_c > half_c:
                print("   → 全角 %d > 半角 %d：以全角为准，半角逗号判为笔误。" % (full_c, half_c))
            else:
                print("   → 半角 %d >= 全角 %d：**先别动**，回源确认风格。" % (half_c, full_c))
        print()
        print("[ok] 统计完成（本子命令只报数，不判定通过/失败）。")
        return 0

    rows = char_census(text)
    print("== 字符普查（非 ASCII 且非 CJK）  %s %s" % (args.text, note))
    print("#   逐条对照 template_conventions 的转录表改写；"
          "圈码/罗马数字最高危（缺字形，静默丢字）。")
    if not rows:
        print("   无 —— 全是 ASCII 与汉字。")
        return 0
    for o, ch, c, name in rows:
        print("   U+%04X %r x%-4d %s" % (o, ch, c, name))
    print()
    print("# SUMMARY distinct=%d total=%d" % (len(rows), sum(r[2] for r in rows)))
    return 0


# --------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="verify_diff.py",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description="落版自检五连：汉字序列 diff / 丢字复核 / 改后回读 / 正反串计数 / 字符普查",
        epilog="各子命令都有独立说明，例如：  python3 verify_diff.py han -h")
    sub = ap.add_subparsers(dest="cmd", metavar="{han,missing,edits,count,census}")

    p = sub.add_parser("han", help="汉字序列 diff（源文题区 vs 成品 tex）")
    p.add_argument("--src", required=True,
                   help="源文题区文本（read_docx_text.py 的输出，可含 ⟦图⟧）")
    p.add_argument("--tex", required=True, help="成品 .tex")
    p.add_argument("--min-ratio", type=float, default=0.97,
                   help="相似度阈值，默认 0.97")
    p.add_argument("--min-block", type=int, default=2,
                   help="「源有 tex 无」块达到此汉字数即判漏字，默认 2")
    p.add_argument("--drop", nargs="*", default=None,
                   help="噪声白名单词（如 大瓜物理 答案 卷名残留），可多个")
    p.set_defaults(func=cmd_han)

    p = sub.add_parser("missing", help="丢字复核（非日志口径的字符级比对）")
    p.add_argument("--tex", required=True, help="成品 .tex")
    p.add_argument("--pdf", required=True, help="成品 .pdf")
    p.set_defaults(func=cmd_missing)

    p = sub.add_parser("edits", help="改后回读（去空白归一化 + 正反串配对）")
    p.add_argument("--pdf", required=True, help="成品 .pdf（重编译后的）")
    p.add_argument("--new", action="append", default=[],
                   help="应存在的串（可重复）；建议 >= 6 字")
    p.add_argument("--old", action="append", default=[],
                   help="应不存在的串（可重复）")
    p.set_defaults(func=cmd_edits)

    p = sub.add_parser("count", help="tex 正反串计数（核验串行 Edit 是否真的都落盘）")
    p.add_argument("--tex", required=True, help="被改过的 .tex")
    p.add_argument("--new", action="append", default=[],
                   help="应存在的串（期望 >= 1），可重复")
    p.add_argument("--old", action="append", default=[],
                   help="应不存在的串（期望 0），可重复")
    p.add_argument("--flat", action="store_true",
                   help="先去空白归一化再数（改串里含换行/缩进时用）")
    p.set_defaults(func=cmd_count)

    p = sub.add_parser("census", help="文本字符普查（--punct 换成标点宽度统计）")
    p.add_argument("--text", required=True, help="源文题区文本（read_docx_text.py 的输出）")
    p.add_argument("--punct", action="store_true",
                   help="改统计半角/全角逗号与句点（默认列非 CJK 非 ASCII 字符全表）")
    p.add_argument("--all", action="store_true",
                   help="连「参考答案：」之后的答案区一起普查（默认只查题区）")
    p.set_defaults(func=cmd_census)

    args = ap.parse_args(argv)
    if not getattr(args, "func", None):
        ap.print_help()
        return 2
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
