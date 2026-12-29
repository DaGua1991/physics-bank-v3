#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""OOXML 直读 docx 正文（Step 3 权威文本源）。

读 word/document.xml，按段落顺序输出纯文本；图片节点（wp:inline / wp:anchor）
标成 ⟦图⟧，用来确认「这张图紧跟在第几题之后」。

用法：
    python3 read_docx_text.py "<源.docx>"
    python3 read_docx_text.py "<源.docx>" --mark-runs      # 叠加 run 级格式标记

`--mark-runs`（固化 SKILL.md Step 3a / step1-3-input.md 的内联判定代码）
-------------------------------------------------------------------------
只读 `w:t` 会**丢掉 run 级格式** —— 斜体与上标是 `w:rPr` 属性、不在字符里。
不查就会把 `从C到D` / `位移为x1` / `1m/s2` 整份排成正体。加 `--mark-runs` 后，
每个 run 按属性加标记（标记约定，与 3a 一致）：

    斜体   w:rPr/w:i                  →  ~文字~
    上标   w:rPr/w:vertAlign=super    →  ^文字^
    下标   w:rPr/w:vertAlign=sub      →  _文字_

**默认不加标记**（输出与旧版逐字节相同）—— 因为纯文本输出要拿去跑汉字序列 diff
（`verify_diff.py han`），混进 `~ ^ _` 会污染骨架。两个用途各用各的开关。

判据（3a）：单独一个拉丁字母的物理量名 → 斜体 `$...$`；带单位的量 →
`$3\\,\\mathrm{s}$`；仪器 / 开关符号（V/A/G/S，run **不带** `w:i`）→ 正体
`$\\mathrm{V}_2$`；中文下标走 `\\text{}`。

注：本脚本只报**格式属性**，不替你决定「用 `~…~` 还是 `$…$`」——那是待裁决的写法。
"""
import argparse
import zipfile
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
WP = '{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}'

FALSEY = ('0', 'false', 'off')


def _truthy(el):
    """w:i / w:vertAlign 这类开关元素：缺 val 视为真，val 为 0/false/off 视为假。"""
    if el is None:
        return False
    v = el.get(W + 'val')
    return v is None or v.lower() not in FALSEY


def _run_flags(para):
    """返回 {id(w:t 元素): (斜体, 上标, 下标)} —— 预扫每个 run 的 rPr。"""
    flags = {}
    for r in para.iter(W + 'r'):
        rpr = r.find(W + 'rPr')
        ital = sup = sub = False
        if rpr is not None:
            ital = _truthy(rpr.find(W + 'i'))
            va = rpr.find(W + 'vertAlign')
            if va is not None:
                val = (va.get(W + 'val') or '').lower()
                sup = (val == 'superscript')
                sub = (val == 'subscript')
        for t in r.iter(W + 't'):
            flags[id(t)] = (ital, sup, sub)
    return flags


def extract_lines(docx_path, mark_runs=False):
    """按段落顺序返回正文行（图片标 ⟦图⟧）。"""
    with zipfile.ZipFile(docx_path) as z:
        root = ET.fromstring(z.read('word/document.xml').decode('utf-8'))
    lines = []
    for p in root.iter(W + 'p'):
        flags = _run_flags(p) if mark_runs else {}
        parts = []
        for ch in p.iter():
            if ch.tag == W + 't':
                txt = ch.text or ''
                ital, sup, sub = flags.get(id(ch), (False, False, False))
                if mark_runs and txt:
                    if sup:
                        txt = '^' + txt + '^'
                    elif sub:
                        txt = '_' + txt + '_'
                    elif ital:
                        txt = '~' + txt + '~'
                parts.append(txt)
            elif ch.tag in (WP + 'inline', WP + 'anchor'):
                parts.append('⟦图⟧')
        line = ''.join(parts)
        if line.strip():
            lines.append(line)
    return lines


def read_text(docx_path, mark_runs=False):
    for line in extract_lines(docx_path, mark_runs=mark_runs):
        print(line)


def main():
    ap = argparse.ArgumentParser(
        description="OOXML 直读 docx 正文（图片标 ⟦图⟧）")
    ap.add_argument('docx', help='docx 路径')
    ap.add_argument('--mark-runs', action='store_true',
                    help='叠加 run 级格式标记：斜体 ~x~ / 上标 ^x^ / 下标 _x_（3a）')
    args = ap.parse_args()
    read_text(args.docx, mark_runs=args.mark_runs)


if __name__ == '__main__':
    main()
