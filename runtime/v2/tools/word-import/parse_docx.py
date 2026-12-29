#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Word → 题库草稿：第一阶段解析器（只做确定性解析，不调用模型）。
用法: python3 parse_docx.py <docx> <outdir> [--name 原文件名]
输出 outdir/analyze.json；同时把普通图片提取到 outdir/assets。
"""
import json, os, re, sys, zipfile
from copy import deepcopy
from pathlib import Path

try:
    from lxml import etree
except Exception as exc:
    print(json.dumps({"ok": False, "error": "需要 lxml：" + str(exc)}, ensure_ascii=False))
    sys.exit(2)

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
V = 'urn:schemas-microsoft-com:vml'
O = 'urn:schemas-microsoft-com:office:office'
M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
NS = {'w': W, 'wp': WP, 'a': A, 'r': R, 'v': V, 'o': O, 'm': M}
EMU_CM = 360000
VECTOR_IMAGE_EXTS = ('.emf', '.wmf', '.svg', '.gif', '.bmp', '.tif', '.tiff')

def qn(ns, tag): return '{%s}%s' % (ns, tag)

def text_of(el):
    return ''.join(t.text or '' for t in el.iter(qn(W, 't')))

def text_with_formulas(block, formula_ids_by_block, block_index):
    """按文档顺序把公式替换成 [[EQ:xxx]]；只使用该 block 的公式 id 列表。"""
    parts = []
    ids = formula_ids_by_block.get(block_index, [])
    seq = [0]
    def walk(node):
        tag = node.tag
        if tag in (qn(W, 'object'), qn(M, 'oMath')):
            at = seq[0]; seq[0] += 1
            fid = ids[at] if at < len(ids) else 'EQ'
            parts.append('[[%s]]' % fid)
            return
        if tag == qn(W, 't'):
            parts.append(node.text or '')
            return
        for child in node:
            walk(child)
    walk(block)
    return ''.join(parts)


def has_formula(block):
    return any(True for _ in block.iter(qn(W, 'object'))) or any(True for _ in block.iter(qn(W, 'oMath')))

def block_kind(block):
    tag = block.tag.split('}')[-1]
    return 'table' if tag == 'tbl' else 'paragraph'

Q_RE = re.compile(r'^\s*(\d{1,3})\s*(?:[．、]\s*|\.(?!\d)\s*)(.*)$', re.S)
OPT_RE = re.compile(r'^\s*([A-D])\s*[．、.]\s*(.*)$', re.S)
# 答案标题只认“参考答案/答案”，不要把“解析/详解”标题误当答案区入口
ANSWER_HEAD = re.compile(r'^\s*[【\[]?\s*(?:参考答案|答案)\s*[】\]]?\s*[：:]?\s*$')
ANSWER_HEAD_LOOSE = re.compile(r'^\s*(?:参考答案|答案)\s*[：:]')
ANSWER_INLINE = re.compile(r'[【\[]\s*(答案|解析|详解|分析)\s*[】\]]')
SOL_HEAD = re.compile(r'^\s*[【\[]\s*(?:详解|解析|分析|解答)\s*[】\]]')
SECTION_RE = re.compile(r'^\s*[一二三四五六七八九十]+\s*[、.．]\s*')

def split_run_answers(text):
    """拆 `1．C2．D3．C` 这种连排答案。"""
    out = []
    pat = re.compile(r'(\d{1,3})\s*[．、]\s*(.*?)(?=(?:\d{1,3}\s*[．、])|$)')
    for m in pat.finditer(text):
        no = int(m.group(1))
        val = m.group(2).strip()
        if val:
            out.append((no, val))
    return out


def split_questions(blocks):
    """按“题目区 / 答案区”切块。

    规则来自 gua-docx-reorg 的 qcore：
    - 题号只认 1． 1、 1.（半角点后不能紧跟数字）
    - 答案行允许没有文字（答案可能是 OLE 公式）
    - 解析正文里的数字编号不能覆盖已有答案
    - 答案连排、答案区缺少题号时保留合理兜底
    """
    texts = [text_of(b).strip() for b in blocks]
    qstarts = []
    seen_q = set()
    section = ''
    for i, t in enumerate(texts):
        if re.match(r'^\s*[一二三四五六七八九十]+\s*[、.．]\s*', t) and len(t) < 50:
            section = t
        # 3.1 / 3.2 标题不是题号
        if re.match(r'^\s*\d{1,3}\.\d', t):
            continue
        m = Q_RE.match(t)
        if m and not OPT_RE.match(t):
            n = int(m.group(1))
            if 1 <= n <= 300 and n not in seen_q:
                seen_q.add(n)
                qstarts.append((i, n, section))

    heading = None
    for i, t in enumerate(texts):
        if ANSWER_HEAD.match(t) or ANSWER_HEAD_LOOSE.match(t):
            heading = i
            break

    answer_mode = 'inline'
    if heading is not None:
        head_text = texts[heading]
        before = [i for i, n, _ in qstarts if i < heading]
        after = [i for i, n, _ in qstarts if i > heading]
        # “参考答案/答案与解析”或答案标题位于绝大多数题目之后，按全局答案区
        if '参考' in head_text or '与解析' in head_text or (before and len(before) >= max(1, len(qstarts) - 2) and len(after) <= 1):
            answer_mode = 'global'

    questions = []
    answer_ranges = {}
    answer_values = {}
    if answer_mode == 'global':
        qstarts_before = [(i, n, sec) for i, n, sec in qstarts if i < heading]
        for idx, (start, no, sec) in enumerate(qstarts_before):
            end = qstarts_before[idx + 1][0] if idx + 1 < len(qstarts_before) else heading
            questions.append({'start': start, 'end': end, 'number': no, 'section': sec})

        valid_numbers = {n for _, n, _ in qstarts_before}
        starts = []
        last_no = None
        seen_ans = set()
        for j in range(heading + 1, len(blocks)):
            t = texts[j]
            if not t or SOL_HEAD.match(t):
                continue
            m = Q_RE.match(t)
            if not m or OPT_RE.match(t):
                continue
            no = int(m.group(1))
            # 解析正文里的编号：题号不属于题干、重复、倒退，都不作为新答案
            if no not in valid_numbers or no in seen_ans or (last_no is not None and no < last_no):
                continue
            # 一段连排答案：1．C2．D3．C...
            subs = split_run_answers(t) if len(t) < 200 else []
            nums = [n for n, _ in subs]
            if len(subs) > 1 and nums == sorted(nums) and len(set(nums)) == len(nums) and all(n in valid_numbers for n in nums):
                for sub_no, sub_val in subs:
                    if sub_no in seen_ans: continue
                    starts.append((j, sub_no))
                    seen_ans.add(sub_no)
                    last_no = sub_no
                    answer_values[sub_no] = sub_val
                continue
            starts.append((j, no))
            seen_ans.add(no)
            last_no = no
            value = m.group(2).strip()
            if value:
                answer_values[no] = value
        for idx, (start, no) in enumerate(starts):
            end = starts[idx + 1][0] if idx + 1 < len(starts) else len(blocks)
            answer_ranges[no] = {'start': start, 'end': end}
    else:
        for idx, (start, no, sec) in enumerate(qstarts):
            end = qstarts[idx + 1][0] if idx + 1 < len(qstarts) else len(blocks)
            questions.append({'start': start, 'end': end, 'number': no, 'section': sec})
        # inline 题的答案值直接从题块内的【答案】后取
        for q in questions:
            for i in range(q['start'], q['end']):
                t = texts[i]
                m = ANSWER_INLINE.search(t)
                if m:
                    value = t[m.end():].strip()
                    if value:
                        answer_values[q['number']] = value
                        break
    return {'questions': questions, 'answers': answer_ranges, 'answerValues': answer_values,
            'answerMode': answer_mode, 'heading': heading}

def answer_text_of_range(blocks, start, end, inline=False, formula_ids_by_block=None):
    """提取答案/解析。inline=True 时只有遇到【答案】/【解析】才收集。"""
    answer, analysis = [], []
    mode = None
    started = not inline
    marker_re = re.compile(r'【\s*(答案|解析|详解|分析)\s*】')
    for i in range(start, end):
        t = (text_with_formulas(blocks[i], formula_ids_by_block, i) if formula_ids_by_block else text_of(blocks[i])).strip()
        if not t:
            continue
        # 答案区的行首题号（如 `1．B`）不属于答案正文
        t = re.sub(r'^\s*\d{1,3}\s*[．.、]\s*', '', t)
        if re.match(r'^【[^】]+】$', t):
            continue
        # 同一段可能同时有 【答案】 和 【详解】
        pos = 0
        while pos < len(t):
            m = marker_re.search(t, pos)
            if not m:
                if started:
                    (analysis if mode == 'analysis' else answer).append(t[pos:].strip())
                break
            if started and t[pos:m.start()].strip():
                (analysis if mode == 'analysis' else answer).append(t[pos:m.start()].strip())
            mode = 'analysis' if m.group(1) in ('解析', '详解', '分析') else 'answer'
            started = True
            pos = m.end()
    return '\n'.join(x for x in answer if x).strip(), '\n'.join(x for x in analysis if x).strip()


def answer_marker_map(blocks, questions, answers):
    """返回 {'q': {no: {'answer':i,'analysis':i}}, 'a': {no:...}}。"""
    answer_re = re.compile(r'【\s*答案\s*】')
    analysis_re = re.compile(r'【\s*(解析|详解|分析)\s*】')
    result = {'q': {}, 'a': {}}
    for q in questions:
        rec = {'answer': None, 'analysis': None}
        for i in range(q['start'], q['end']):
            t = text_of(blocks[i])
            if rec['answer'] is None and answer_re.search(t): rec['answer'] = i
            if rec['analysis'] is None and analysis_re.search(t): rec['analysis'] = i
        result['q'][q['number']] = rec
    for no, a in answers.items():
        rec = {'answer': a['start'], 'analysis': None}
        for i in range(a['start'], a['end']):
            if analysis_re.search(text_of(blocks[i])):
                rec['analysis'] = i
                break
        result['a'][no] = rec
    return result


def image_records(z, doc_root, document_part, blocks, questions, answers):
    rels = {}
    rel_root = etree.fromstring(z.read('word/_rels/document.xml.rels'))
    for rel in rel_root:
        rels[rel.get('Id')] = rel.get('Target')
    # 每个 block -> question/answer context
    def context_at(i):
        for qi, q in enumerate(questions):
            if q['start'] <= i < q['end']:
                return ('question', q)
        for no, a in answers.items():
            if a['start'] <= i < a['end']:
                return ('answer', no)
        return (None, None)
    markers = answer_marker_map(blocks, questions, answers)
    out = []
    for bi, block in enumerate(blocks):
        ctx, info = context_at(bi)
        if ctx is None: continue
        btext = text_of(block).strip()
        opt_m = OPT_RE.match(btext)
        opt_labels = re.findall(r'([A-D])\s*[．.、]', btext)
        inline_images = [x for x in block.iter()
                         if x.tag == qn(WP, 'inline') and x.find('.//' + qn(A, 'blip')) is not None]
        strict_options = len(opt_labels) >= 4 and len(inline_images) >= 4
        for el in block.iter():
            if el.tag not in (qn(WP, 'inline'), qn(WP, 'anchor')):
                continue
            kind = 'inline' if el.tag.endswith('inline') else 'anchor'
            blip = el.find('.//' + qn(A, 'blip'))
            if blip is None: continue
            rid = blip.get(qn(R, 'embed'))
            target = rels.get(rid, '')
            if not target: continue
            if not target.startswith('word/'): target = 'word/' + target.lstrip('/')
            media_ext = Path(target).suffix.lower()
            # 继承 dagua docx-image-extractor 的约定：公式常是 WMF/EMF 预览，
            # 默认不作为题图；否则会和 OCR 出来的公式重复。
            if media_ext in VECTOR_IMAGE_EXTS:
                continue
            ext = el.find(qn(WP, 'extent'))
            cx = int(ext.get('cx')) if ext is not None and ext.get('cx') else 0
            cy = int(ext.get('cy')) if ext is not None and ext.get('cy') else 0
            # 排除公式预览：祖先 object/pict
            ancestor = el.getparent()
            formula = False
            while ancestor is not None:
                if ancestor.tag in (qn(W, 'object'), qn(W, 'pict')):
                    formula = True; break
                ancestor = ancestor.getparent()
            if formula: continue
            # 角色
            if strict_options and el in inline_images and inline_images.index(el) < 4:
                role = 'option'
                opt = opt_labels[inline_images.index(el)]
            elif strict_options:
                # 一题四张选项图之外，额外图片归题干配图
                role, opt = 'stem', None
            elif ctx == 'answer':
                rec = markers['a'].get(info, {})
                role = 'analysis' if rec.get('analysis') is not None and bi >= rec['analysis'] else 'answer'
                opt = None
            else:
                rec = markers['q'].get(info['number'] if isinstance(info, dict) else info, {})
                qno = info['number'] if isinstance(info, dict) else info
                if rec.get('analysis') is not None and bi >= rec['analysis']:
                    role, opt = 'analysis', None
                elif rec.get('answer') is not None and bi >= rec['answer']:
                    role, opt = 'answer', None
                else:
                    block_images = [x for x in block.iter() if x.tag in (qn(WP, 'inline'), qn(WP, 'anchor')) and x.find('.//' + qn(A, 'blip')) is not None]
                    if opt_m is not None or len(opt_labels) >= 2:
                        role = 'option'
                        index = len([y for y in out if y.get('block') == bi])
                        if index < len(opt_labels):
                            opt = opt_labels[index]
                        elif opt_m is not None and len(block_images) == 1:
                            opt = opt_m.group(1).upper()
                        else:
                            role, opt = 'unknown', None
                    else:
                        role, opt = 'stem', None
            width_cm = round(cx / EMU_CM, 2) if cx else None
            if width_cm is not None and width_cm < 0.2:
                continue
            out.append({
                'block': bi, 'kind': kind, 'rid': rid, 'target': target,
                'cx': cx, 'cy': cy, 'widthCm': width_cm,
                'role': role, 'option': opt, 'text': btext[:160],
                'question': info['number'] if ctx == 'question' else None,
                'answerNumber': info if ctx == 'answer' else None
            })
    # 选项图判据：同一题里找齐 A/B/C/D 四张**嵌入式**图片；
    # 题目本身还可以有额外配图（stem），不能要求总图片数恰好为 4。
    for q in questions:
        qno = q['number']
        candidates = [r for r in out if r.get('question') == qno and r.get('role') == 'option']
        by_label = {}
        for r in candidates:
            label = r.get('option')
            if r.get('kind') == 'inline' and label in ('A', 'B', 'C', 'D') and label not in by_label:
                by_label[label] = r
        if set(by_label) == {'A', 'B', 'C', 'D'}:
            chosen_ids = {id(r) for r in by_label.values()}
            for r in candidates:
                if id(r) not in chosen_ids:
                    r['role'] = 'stem'
                    r['option'] = None
        else:
            for r in candidates:
                r['role'] = 'stem'
                r['option'] = None
    return out

def extract_image(z, target, out_path):
    data = z.read(target)
    out_path.write_bytes(data)
    return out_path

def page_metrics(root):
    sect = root.find('.//' + qn(W, 'sectPr'))
    out = {'widthCm': 21.0, 'heightCm': 29.7, 'marginTopCm': 2.0, 'marginBottomCm': 2.0,
           'marginLeftCm': 2.0, 'marginRightCm': 2.0}
    if sect is not None:
        pg = sect.find(qn(W, 'pgSz'))
        if pg is not None:
            if pg.get(qn(W, 'w')): out['widthCm'] = round(int(pg.get(qn(W, 'w'))) / 567.0, 2)
            if pg.get(qn(W, 'h')): out['heightCm'] = round(int(pg.get(qn(W, 'h'))) / 567.0, 2)
        mar = sect.find(qn(W, 'pgMar'))
        if mar is not None:
            for key, attr in [('marginTopCm','top'),('marginBottomCm','bottom'),('marginLeftCm','left'),('marginRightCm','right')]:
                v = mar.get(qn(W, attr))
                if v: out[key] = round(int(v) / 567.0, 2)
    out['textWidthCm'] = round(out['widthCm'] - out['marginLeftCm'] - out['marginRightCm'], 2)
    return out


def clone_block(block):
    return deepcopy(block)


def strip_media(block):
    """去掉普通图片；保留 MathType/OMML 公式对象。"""
    for parent in list(block.iter()):
        for child in list(parent):
            tag = child.tag
            if tag in (qn(W, 'drawing'), qn(W, 'pict')):
                # 公式 object 内部可能有 pict 预览，不删
                anc = parent
                in_obj = False
                while anc is not None:
                    if anc.tag == qn(W, 'object'):
                        in_obj = True; break
                    anc = anc.getparent()
                if not in_obj:
                    parent.remove(child)


def strip_header_footer(sect):
    if sect is None: return
    for tag in ('headerReference', 'footerReference'):
        for el in list(sect.findall(qn(W, tag))):
            sect.remove(el)


def write_package(src, out, body_children, keep_images=True, clean=False):
    """复制 docx 包，只替换 document.xml；关系/媒体/embeddings 全部保留。"""
    with zipfile.ZipFile(src) as zin:
        root = etree.fromstring(zin.read('word/document.xml'))
        body = root.find(qn(W, 'body'))
        sect = body.find(qn(W, 'sectPr'))
        new_body = etree.Element(qn(W, 'body'))
        for block in body_children:
            clone = deepcopy(block)
            if clean: strip_media(clone)
            new_body.append(clone)
        # 保留原 sectPr（页大小 / 页边距），但清掉页眉页脚引用
        if sect is not None:
            sc = deepcopy(sect)
            strip_header_footer(sc)
            new_body.append(sc)
        root.replace(body, new_body)
        data = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
        out.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                if item.filename == 'word/document.xml':
                    zout.writestr('word/document.xml', data)
                else:
                    zout.writestr(item, zin.read(item.filename))

def formula_sheet_body(root, nodes):
    """只保留给定公式对象的 docx body；每个公式前加 [Fn] 标签。"""
    new_body = etree.Element(qn(W, 'body'))
    for idx, node in enumerate(nodes, 1):
        p = etree.Element(qn(W, 'p'))
        r = etree.SubElement(p, qn(W, 'r'))
        t = etree.SubElement(r, qn(W, 't'))
        t.text = '[F%d] ' % idx
        parent = node.getparent()
        holder = parent if parent is not None and parent.tag == qn(W, 'r') else node
        r.append(deepcopy(holder))
        etree.SubElement(r, qn(W, 'br'))
        new_body.append(p)
        new_body.append(etree.Element(qn(W, 'p')))
    sect = root.find('.//' + qn(W, 'sectPr'))
    if sect is not None:
        sc = deepcopy(sect); strip_header_footer(sc); new_body.append(sc)
    return new_body


def write_formula_chunk(src, out, nodes):
    with zipfile.ZipFile(src) as zin:
        root = etree.fromstring(zin.read('word/document.xml'))
        body = root.find(qn(W, 'body'))
        root.replace(body, formula_sheet_body(root, nodes))
        data = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
        out.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                zout.writestr('word/document.xml', data) if item.filename == 'word/document.xml' else zout.writestr(item, zin.read(item.filename))



def main():
    if len(sys.argv) < 3:
        print(json.dumps({'ok': False, 'error': '用法: parse_docx.py <docx> <outdir>'})); return 2
    src = Path(sys.argv[1]).expanduser().resolve()
    outdir = Path(sys.argv[2]).expanduser().resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    if not src.exists(): print(json.dumps({'ok': False, 'error': '文件不存在'})); return 2
    with zipfile.ZipFile(src) as z:
        root = etree.fromstring(z.read('word/document.xml'))
        body = root.find(qn(W, 'body'))
        blocks = [b for b in body if b.tag in (qn(W, 'p'), qn(W, 'tbl'))]
        split = split_questions(blocks)
        # 公式先编号，文本里按对象位置写占位符
        formulas = []
        formula_ids_by_block = {}
        formula_nodes_by_id = {}
        seq = 0
        for bi, block in enumerate(blocks):
            ids = []
            for obj in block.iter(qn(W, 'object')):
                seq += 1
                fid = 'EQ:%03d' % seq
                ids.append(fid)
                formulas.append({'id': fid, 'block': bi, 'kind': 'mathtype'})
                formula_nodes_by_id[fid] = obj
            for om in block.iter(qn(M, 'oMath')):
                seq += 1
                fid = 'EQ:%03d' % seq
                ids.append(fid)
                formulas.append({'id': fid, 'block': bi, 'kind': 'omml'})
                formula_nodes_by_id[fid] = om
            if ids: formula_ids_by_block[bi] = ids
        questions = []
        for q in split['questions']:
            full = text_of(blocks[q['start']] if q['start'] < len(blocks) else blocks[-1]).strip()
            body_text = '\n'.join(text_with_formulas(blocks[i], formula_ids_by_block, i).strip() for i in range(q['start'], q['end']) if text_of(blocks[i]).strip())
            # 答案解析：全局答案区，或题内内联
            ans_rng = split['answers'].get(q['number'])
            if ans_rng:
                ans, ana = answer_text_of_range(blocks, ans_rng['start'], ans_rng['end'], formula_ids_by_block=formula_ids_by_block)
                ans_source = 'global'
            else:
                ans, ana = answer_text_of_range(blocks, q['start'], q['end'], inline=True, formula_ids_by_block=formula_ids_by_block)
                ans_source = 'inline'
            if split.get('answerValues', {}).get(q['number']):
                ans = split['answerValues'][q['number']] or ans
            # 选项：A-D 开头的段落
            options = {}
            opt_label_re = re.compile(r'([A-D])\s*[．.、]')
            for i in range(q['start'], q['end']):
                t = text_with_formulas(blocks[i], formula_ids_by_block, i).strip()
                found = list(opt_label_re.finditer(t))
                if not found:
                    continue
                # 允许 A．...B．... 同段；只接受落在题内、且第一个标签在段首附近
                if found[0].start() > 4:
                    continue
                for k, m in enumerate(found):
                    end = found[k + 1].start() if k + 1 < len(found) else len(t)
                    label = m.group(1).upper()
                    value = t[m.end():end].strip()
                    if value:
                        options[label] = (options.get(label, '') + ' ' + value).strip()
                    else:
                        options.setdefault(label, '')
            questions.append({**q, 'title': full[:200], 'text': body_text, 'options': options,
                              'answer': ans, 'analysis': ana, 'answerSource': ans_source})
        images = image_records(z, root, 'word/document.xml', blocks, questions, split['answers'])
        for im in images:
            if im.get('answerNumber') is not None:
                # 答案区图片按答案题号映射回题目
                im['question'] = im['answerNumber']
        # 提取普通图片（按关系去重）
        assets = outdir / 'assets'; assets.mkdir(exist_ok=True)
        seen = {}
        for im in images:
            target = im['target']
            if target not in seen:
                ext = os.path.splitext(target)[1].lower() or '.bin'
                path = assets / ('img%03d%s' % (len(seen) + 1, ext))
                try:
                    extract_image(z, target, path)
                    if ext not in ('.png',):
                        try:
                            from PIL import Image
                            pil = Image.open(path)
                            out = path.with_suffix('.png')
                            if pil.mode not in ('RGB', 'RGBA'):
                                pil = pil.convert('RGBA' if 'transparency' in pil.info else 'RGB')
                            pil.save(out, 'PNG')
                            path.unlink(missing_ok=True)
                            path = out
                        except Exception:
                            pass
                except KeyError: continue
                seen[target] = path.name
            im['asset'] = seen[target]

        result = {'ok': True, 'source': str(src), 'blocks': len(blocks), 'split': split,
                  'questions': questions, 'images': images, 'formulas': formulas,
                  'media': seen}
    # 页面/正文宽度
    with zipfile.ZipFile(src) as zz0:
        metrics = page_metrics(etree.fromstring(zz0.read('word/document.xml')))
    result['page'] = metrics
    # 公式归属
    for f in formulas:
        for q in questions:
            if q['start'] <= f['block'] < q['end']:
                f['question'] = q['number']
                f['inside'] = 'answer' if '【答案】' in text_of(blocks[f['block']]) else ('analysis' if '【详解】' in text_of(blocks[f['block']]) or '【解析】' in text_of(blocks[f['block']]) else 'stem')
                break
    for q in questions:
        q['formulas'] = [f for f in formulas if f.get('question') == q['number']]
        q['page'] = metrics
        q['images'] = [i for i in images if i.get('question') == q['number']]
        # 生成 sub.docx / clean.docx / formula.docx
        qdir = outdir / 'questions' / ('%03d' % q['number'])
        qdir.mkdir(parents=True, exist_ok=True)
        # sub.docx / clean.docx 必须在确定 answer_blocks / analysis_blocks 之后写，
        # 否则“题目在前、答案在后”的全局答案结构会丢失答案与解析。
        # 题目/答案/解析三个 OCR 子文档：保留图片（公式图片也要 OCR）
        answer_start = None
        analysis_start = None
        for i in range(q['start'], q['end']):
            t = text_of(blocks[i])
            if answer_start is None and '【答案】' in t: answer_start = i
            if analysis_start is None and ('【解析】' in t or '【详解】' in t or '【分析】' in t): analysis_start = i
        arng = split['answers'].get(q['number'])
        if arng:
            qblocks = blocks[q['start']:q['end']]
            ab = blocks[arng['start']:arng['end']]
            # 全局答案区再按解析标记切
            a_start = 0; s_start = None
            for j, b in enumerate(ab):
                t = text_of(b)
                if s_start is None and ('【解析】' in t or '【详解】' in t or '【分析】' in t): s_start = j
            answer_blocks = ab[:s_start] if s_start is not None else ab
            analysis_blocks = ab[s_start:] if s_start is not None else []
        else:
            qend = answer_start if answer_start is not None else q['end']
            qblocks = blocks[q['start']:qend]
            answer_blocks = blocks[answer_start:analysis_start] if answer_start is not None and analysis_start is not None else (blocks[answer_start:q['end']] if answer_start is not None else [])
            analysis_blocks = blocks[analysis_start:q['end']] if analysis_start is not None else []
        # 只生成一份完整 sub.docx：题干 + 答案 + 解析。
        # 不再生成 clean.docx / question.docx / answer.docx / analysis.docx / formula-*.docx。
        sub_blocks = list(qblocks) + list(answer_blocks) + list(analysis_blocks)
        write_package(Path(result['source']), qdir / 'sub.docx', sub_blocks, clean=False)
    (outdir / 'analyze.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'ok': True, 'questions': len(questions), 'images': len(images), 'formulas': len(formulas), 'outdir': str(outdir)}))
    return 0

if __name__ == '__main__': sys.exit(main())
