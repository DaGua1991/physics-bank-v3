#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一步拿到 docx 内「图 → 题」的权威映射（Step 5a′）。

按段落顺序数文档里所有 drawing（inline + anchor 都收），用 r:embed 经
word/_rels/document.xml.rels 解回 media 文件名，打印：

    #<文档序> para<段号> <media文件名> <宽>x<高>cm | <所属段落前40字>

既是归属真值，也不依赖提图脚本的序号约定；拿 media 名去对照 fig/ 里的
`<源名>_NN.png`（提图脚本按 media 名字典序重命名）即可完成换算。

用法：
    python3 map_figures.py "<源.docx>"
"""
import argparse
import zipfile
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
WP = '{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'


def map_figures(docx_path):
    with zipfile.ZipFile(docx_path) as z:
        root = ET.fromstring(z.read('word/document.xml').decode('utf-8'))
        rels = ET.fromstring(z.read('word/_rels/document.xml.rels').decode('utf-8'))
    rmap = {r.get('Id'): r.get('Target') for r in rels.iter(PR + 'Relationship')}
    n = 0
    for pi, p in enumerate(root.iter(W + 'p')):
        for d in p.iter():
            if d.tag not in (WP + 'inline', WP + 'anchor'):
                continue
            n += 1
            ext = d.find(WP + 'extent')
            cx = int(ext.get('cx')) / 360000 if ext is not None else 0
            cy = int(ext.get('cy')) / 360000 if ext is not None else 0
            blip = d.find('.//' + A + 'blip')
            media = rmap[blip.get(R + 'embed')].split('/')[-1]
            txt = ''.join(t.text or '' for t in p.iter(W + 't')).strip()[:40]
            print(f'#{n:2d} para{pi:3d} {media:14s} {cx:5.2f}x{cy:5.2f}cm | {txt}')


def main():
    ap = argparse.ArgumentParser(description="docx 图→题权威映射（Step 5a′）")
    ap.add_argument('docx', help='docx 路径')
    args = ap.parse_args()
    map_figures(args.docx)


if __name__ == '__main__':
    main()
