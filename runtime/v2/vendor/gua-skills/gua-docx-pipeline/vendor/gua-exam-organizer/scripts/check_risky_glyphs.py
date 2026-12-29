#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""扫描 gua 学案 .tex 里的「缺字形高危字符」。

思源宋体 SC 没有下列区段的字形，xeCJK 会**静默吞掉**——编译 0 error，
`grep -c '^!'` 也是 0，但渲染出来是一片空白。必须落笔前/交付前扫一遍。

  U+2460–U+24FF  带圈字母数字   ① ② ③ ④ ⑴ ⒈
  U+2776–U+2793  负圈码         ❶ ❷ ❸ ❹（Dingbat 黑底圈码，同样缺字形）
  U+2160–U+217F  罗马数字       Ⅰ Ⅱ Ⅲ ⅰ ⅱ ⅲ
  U+2070–U+209F  上标 / 下标    ⁰ ¹ ² ₀ ₁ ₂
  U+2100–U+214F  字母式符号     ℓ № ℉ ℃（部分字体缺）
  U+00D7, U+00F7 乘号 × / 除号 ÷（Latin-1 区，**实测渲染成 €**，见下）
  U+0400–U+04FF  西里尔字母     Р О А В С Е М Т（**同形异码**，看得见但≠拉丁字母）

改法（都是 guaStyles.sty 自带命令 / 数学模式）：
  ①②③④  →  \\circled{1}\\circled{2}\\circled{3}\\circled{4}
  ❶❷❸❹  →  同上（负圈码同属缺字形区；与①②同层出现时层级差别会消失，交付时要点明）
  Ⅰ Ⅱ    →  \\djyRoman{1}\\djyRoman{2}   （小写 \\djyroman{1} → i）
  × ÷    →  $\\times$ / $\\div$   （**必须**进数学模式；文本模式 × 会印成 €）
  西里尔  →  换成拉丁同形字母   （Р→P、О→O、А→A、В→B、С→C、Е→E、М→M、Т→T）

⚠️ **西里尔同形字与上面几类不同**：思源宋体 SC **有**这些字形，渲染出来肉眼几乎看不出，
   `grep '^!'` 与 `Missing character` 全 0 ——**只有字符级比对才会暴露**。典型来源是
   从网页/PDF 复制题目时混入（`30周 能量 动量2` Q8 实测：`从Р点运动到Q点` 的西里尔 Р、
   `圆心О等高` 的西里尔 О）。危害：题号/字母检索失败、后续 diff 复核误报。发现即换。

用法：
  python3 check_risky_glyphs.py 学案.tex [更多.tex ...]
  python3 check_risky_glyphs.py --dir <工作区目录>     # 扫目录下全部 *.tex

退出码：0 = 干净；1 = 发现高危字符（可直接进 CI / skill 流程）。

注：本脚本在 `gua-learningplan-organizer/scripts/`（canonical 权威源）与
   `gua-exam-organizer/scripts/`（consumer 副本）下各有一份等价副本，两份都由
   `gua-docx-pipeline/scripts/sync_vendor.py` 保持一致——**只改 canonical 那份，
   再跑一次 `sync_vendor.py`**，它就把新内容复制到 exam 并镜像进 vendor，杜绝
   手工两份拷贝漂移。
"""

import argparse
import glob
import os
import sys
import unicodedata

RANGES = [
    (0x2460, 0x24FF, "带圈字母数字"),
    (0x2776, 0x2793, "负圈码（Dingbat 黑底圈码）"),
    (0x2160, 0x217F, "罗马数字"),
    (0x2070, 0x209F, "上标/下标"),
    (0x2100, 0x214F, "字母式符号"),
    (0x0400, 0x04FF, "西里尔字母（同形异码）"),
]

# 单字符精确命中（不能整段加范围，否则会把周边正常 ASCII 也扫进来）。
# × ÷ 属 Latin-1，缺的**不是字形**而是字体映射：思源宋体 SC 把它们导向了
# 错误的符号位，渲染成「€」这类别的字符——比"空白"更隐蔽，必须一并拦下。
EXACT = {
    0x00D7: "乘号 ×",
    0x00F7: "除号 ÷",
}

SUGGEST = {
    (0x2460, 0x24FF): "改用 \\circled{N}（N = 圈内数字）",
    (0x2776, 0x2793): "改用 \\circled{N}（N = 圈内数字）——黑底圈码同属缺字形区，"
                      "但注意：源文用❶做一级、①做二级时，转成同一个 \\circled 会丢掉层级差别，"
                      "需在交付清单里点明（或问用户是否把二级改（1）（2））",
    (0x2160, 0x217F): "改用 \\djyRoman{N}（大写）/ \\djyroman{N}（小写）",
    (0x2070, 0x209F): "改用 LaTeX 数学上/下标 $x^{2}$ / $x_{2}$",
    (0x2100, 0x214F): "改用数学符号（如 \\ell、\\mathrm{...}）",
    (0x0400, 0x04FF): "换成拉丁同形字母（Р→P、О→O、А→A、В→B、С→C、Е→E、М→M、Т→T）"
                      "——同形异码，渲染看不出但检索/比对会失败",
    (0x00D7, 0x00D7): "改用 $\\times$ —— 文本模式的 × 会渲染成「€」，务必进数学模式",
    (0x00F7, 0x00F7): "改用 $\\div$ —— 与 × 同源，同属高危",
}


def which_range(cp):
    if cp in EXACT:
        return cp, cp, EXACT[cp]
    for lo, hi, name in RANGES:
        if lo <= cp <= hi:
            return lo, hi, name
    return None


def scan(path):
    hits = []
    with open(path, encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, 1):
            for col, ch in enumerate(line, 1):
                r = which_range(ord(ch))
                if r:
                    hits.append((lineno, col, ch, r, line.rstrip()))
    return hits


def main():
    ap = argparse.ArgumentParser(description="扫描 .tex 中的缺字形高危字符")
    ap.add_argument("files", nargs="*", help="要检查的 .tex 文件")
    ap.add_argument("--dir", help="扫描该目录下全部 *.tex")
    ap.add_argument("-q", "--quiet", action="store_true", help="只报汇总")
    args = ap.parse_args()

    targets = list(args.files)
    if args.dir:
        targets += sorted(glob.glob(os.path.join(args.dir, "*.tex")))
    targets = [t for t in targets if t.endswith(".tex") and os.path.isfile(t)]
    if not targets:
        print("没有找到 .tex 文件（用法见 --help）", file=sys.stderr)
        return 2

    total = 0
    for path in targets:
        hits = scan(path)
        if not hits:
            continue
        total += len(hits)
        print(f"\n[X] {os.path.basename(path)}  —— {len(hits)} 处高危字符")
        for lineno, col, ch, r, line in hits:
            lo, hi, name = r
            print(f"    L{lineno}:{col}  {ch!r}  U+{ord(ch):04X}  {name}"
                  f"  （{unicodedata.name(ch, '?')}）")
            if not args.quiet:
                print(f"        {line.strip()[:90]}")
                print(f"        → {SUGGEST[(lo, hi)]}")

    print()
    if total:
        print(f"[!] 共 {total} 处高危字符：编译与 `Missing character` 都不会报错，"
              f"但会渲染为空白/错误字符（如 × → €），或肉眼无异的同形异码（西里尔字母）。"
              f"务必改写后再交付。")
        return 1
    print(f"[OK] {len(targets)} 个 .tex 文件均无缺字形高危字符。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
