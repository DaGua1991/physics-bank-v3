#!/usr/bin/env python3
"""提取 docx 里 MathType 公式的 Equation Native 流（MTEF 数据），dump 其字符内容。

用途：当 PDF 文本层对某个公式细节存疑时（如"度数符号 ° 到底在不在"、
"某个希腊字母是 α 还是 a"、分式分子分母归属），直接解析 docx 的 MathType OLE
拿到公式的**字符级真值**，别再猜。

原理（三层）：
  1. document.xml 里 w:object/o:OLEObject/@r:id → word/_rels 解到 word/embeddings/oleObjectN.bin
  2. oleObjectN.bin 是 OLE 复合文档（CFB），解出其中的 "Equation Native" 流
  3. Equation Native 流 = OLE 头 + MTEF 数据；dump 其字节（ASCII 可见字符直接显示，
     其余显示 \\xNN），肉眼即可判断公式字符序列。

用法:
  python mtef_extract.py <docx> [--keyword 关键词] [--all]

  --keyword 关键词   只输出正文含该关键词的段落里的公式（如 --keyword 倾角为）
  --all              输出全部公式（默认）

依赖：仅标准库（zipfile + struct），无第三方依赖。

实测（03周 牛顿运动定律2，2026-09-11）：用本脚本 dump Q4「倾角为」段落的
oleObject28.bin，字符序列为 "3" "0"（后接 TMPL 模板），确认源公式就是「30」、
没有度数符号 °——与 PDF 文本层一致，排除了"文本层漏提取 °"的可能。
"""
import sys
import zipfile
import struct
import argparse


def read_cfb_stream(ole_bytes, stream_name):
    """从 OLE 复合文档（CFB）字节里读出指定 stream 的内容。"""
    if ole_bytes[:8] != b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1':
        raise ValueError('不是 OLE 复合文档（CFB magic 不符）')
    sector_shift = struct.unpack('<H', ole_bytes[30:32])[0]
    sector_size = 1 << sector_shift
    mini_shift = struct.unpack('<H', ole_bytes[32:34])[0]
    mini_size = 1 << mini_shift
    num_fat = struct.unpack('<I', ole_bytes[44:48])[0]
    first_dir = struct.unpack('<I', ole_bytes[48:52])[0]
    mini_cutoff = struct.unpack('<I', ole_bytes[56:60])[0]
    first_minifat = struct.unpack('<I', ole_bytes[60:64])[0]
    num_minifat = struct.unpack('<I', ole_bytes[64:68])[0]
    first_difat = struct.unpack('<I', ole_bytes[68:72])[0]
    num_difat = struct.unpack('<I', ole_bytes[72:76])[0]

    # DIFAT（含链式扩展扇区）
    difat = list(struct.unpack('<109I', ole_bytes[76:512]))
    cur = first_difat
    for _ in range(num_difat):
        sec = ole_bytes[(cur + 1) * sector_size:(cur + 2) * sector_size]
        difat += list(struct.unpack('<128I', sec[:508]))
        cur = struct.unpack('<I', sec[508:512])[0]
    fat_secs = [s for s in difat if s != 0xFFFFFFFF][:num_fat]

    # FAT
    fat = []
    for s in fat_secs:
        sec = ole_bytes[(s + 1) * sector_size:(s + 2) * sector_size]
        fat += list(struct.unpack('<%dI' % (sector_size // 4), sec))

    def sector_chain(start):
        chain, s = [], start
        while s != 0xFFFFFFFE and s != 0xFFFFFFFF and s < len(fat):
            chain.append(s)
            s = fat[s]
        return chain

    # 目录
    dir_data = b''.join(
        ole_bytes[(s + 1) * sector_size:(s + 2) * sector_size]
        for s in sector_chain(first_dir))
    entries = []
    for i in range(0, len(dir_data), 128):
        e = dir_data[i:i + 128]
        name_len = struct.unpack('<H', e[64:66])[0]
        if name_len == 0:
            continue
        name = e[:name_len - 2].decode('utf-16-le', 'ignore')
        objtype = e[66]
        start = struct.unpack('<I', e[116:120])[0]
        size = struct.unpack('<Q', e[120:128])[0]
        entries.append((name, objtype, start, size))

    target = None
    for name, objtype, start, size in entries:
        if objtype == 2 and name.lower() == stream_name.lower():
            target = (start, size)
            break
    if target is None:
        return None
    start, size = target

    if size < mini_cutoff:
        # mini stream
        root = next(e for e in entries if e[1] == 5)
        minifat = []
        for s in sector_chain(first_minifat)[:num_minifat]:
            sec = ole_bytes[(s + 1) * sector_size:(s + 2) * sector_size]
            minifat += list(struct.unpack('<%dI' % (sector_size // 4), sec))

        def mini_chain(s):
            chain = []
            while s != 0xFFFFFFFE and s != 0xFFFFFFFF:
                chain.append(s)
                s = minifat[s]
            return chain

        mini_data = b''.join(
            ole_bytes[(s + 1) * sector_size:(s + 2) * sector_size]
            for s in sector_chain(root[2]))
        return mini_data[start * mini_size:start * mini_size + size]
    data = b''.join(
        ole_bytes[(s + 1) * sector_size:(s + 2) * sector_size]
        for s in sector_chain(start))
    return data[:size]


def dump_bytes(data):
    """ASCII 可见字符直接显示，其余显示 \\xNN，便于肉眼读公式字符。"""
    out = []
    for b in data:
        if 0x20 <= b < 0x7f:
            out.append(chr(b))
        else:
            out.append('\\x%02x' % b)
    return ''.join(out)


def iter_equation_natives(docx_path, keyword=None):
    """打开 zip 一次，遍历含 MathType OLE 的段落，yield (段落序号, 段落文本, rid, target, ole_bytes)。

    只 yield 含 MathType OLE（ProgID 以 Equation 开头）的段落。zip 仅打开一次，
    避免原实现在每段公式处重复打开 docx。
    """
    W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    O = '{urn:schemas-microsoft-com:office:office}'
    PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'
    RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
    from xml.etree import ElementTree as ET

    with zipfile.ZipFile(docx_path) as z:
        root = ET.fromstring(z.read('word/document.xml').decode('utf-8'))
        rels = ET.fromstring(z.read('word/_rels/document.xml.rels').decode('utf-8'))
        rmap = {r.get('Id'): r.get('Target') for r in rels.iter(PR + 'Relationship')}
        for pi, p in enumerate(root.iter(W + 'p')):
            txt = ''.join(t.text or '' for t in p.iter(W + 't')).strip()
            if keyword and keyword not in txt:
                continue
            for obj in p.iter(W + 'object'):
                ole = obj.find(O + 'OLEObject')
                if ole is None:
                    continue
                if not ole.get('ProgID', '').startswith('Equation'):
                    continue
                rid = ole.get(RID)
                target = rmap.get(rid)
                if not target:
                    continue
                path = 'word/' + target if not target.startswith('/') else target[1:]
                ole_bytes = z.read(path)
                yield pi, txt, rid, target, ole_bytes


def main():
    ap = argparse.ArgumentParser(
        description="提取 docx 里 MathType 公式的 Equation Native 流（MTEF 数据），dump 字符级真值")
    ap.add_argument('docx', help='docx 路径')
    ap.add_argument('--keyword', default=None,
                    help='只输出正文含该关键词的段落里的公式（如 --keyword 倾角为）')
    ap.add_argument('--all', action='store_true',
                    help='输出全部公式（默认即全部，保留作兼容开关）')
    args = ap.parse_args()

    n_formula = 0
    for pi, txt, rid, target, ole_bytes in iter_equation_natives(args.docx, args.keyword):
        media = target.split('/')[-1]
        print('===== 段落 %d | %s' % (pi, txt[:40]))
        native = read_cfb_stream(ole_bytes, 'Equation Native')
        n_formula += 1
        if native is None:
            print('  [%s] %s: 无 Equation Native 流' % (rid, media))
            continue
        # 跳过 OLE 头（前 28 字节）后即 MTEF 数据，dump 全部
        body = native[28:]
        print('  [%s] %s (%d B):' % (rid, media, len(body)))
        print('    ' + dump_bytes(body))
        print()
    print('共 %d 个公式' % n_formula)


if __name__ == '__main__':
    main()
