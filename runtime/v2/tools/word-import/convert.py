#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 analyze.json + 子文档变成题库草稿 payload。
先对全部题目做 OCR，再统一走 v1 提示词做单位/公式规范化。
"""
import argparse, base64, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error
from pathlib import Path

try:
    from PIL import Image
except Exception:
    Image = None

def emit(kind, **data):
    print(json.dumps({'kind': kind, **data}, ensure_ascii=False), flush=True)

def run(cmd, timeout=300, cwd=None):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, errors='replace')
    return p.returncode, p.stdout, p.stderr

def find_pdf(dirpath):
    return next((p for p in Path(dirpath).glob('*.pdf')), None)

def docx_to_pdf(docx, outdir, python=None):
    outdir.mkdir(parents=True, exist_ok=True)
    script = Path(__file__).with_name('docx2pdf.py')
    code, out, err = run([python or sys.executable, str(script), str(docx), '-o', str(outdir), '--force', '--json', '--quit', 'auto'], timeout=300)
    if code != 0:
        raise RuntimeError('Word 转 PDF 失败：' + (err or out or '')[-1200:])
    pdf = find_pdf(outdir)
    if pdf is None:
        raise RuntimeError('Word 没有生成 PDF')
    return pdf

def word_sandbox(job_id):
    root = Path.home() / 'Library' / 'Containers' / 'com.microsoft.Word' / 'Data' / 'Documents' / 'PhysicsBank' / (job_id or 'adhoc')
    try:
        root.mkdir(parents=True, exist_ok=True)
        return root
    except Exception:
        return None


def word_pdf(docx, job_id, tag='formula'):
    """把 docx 复制进 Word 自己的容器，导出 PDF 后再搬回 job。"""
    sandbox = word_sandbox(job_id)
    if sandbox is None:
        return docx_to_pdf(docx, docx.parent, None)
    work = sandbox / tag
    work.mkdir(parents=True, exist_ok=True)
    staged = work / docx.name
    shutil.copyfile(docx, staged)
    pdf = docx_to_pdf(staged, work, None)
    expected = staged.with_suffix('.pdf')
    if expected.exists(): pdf = expected
    # 搬回 job 同目录，供 ghostscript 渲染
    target = docx.with_suffix('.pdf')
    shutil.copyfile(pdf, target)
    shutil.rmtree(work, ignore_errors=True)
    return target

def batch_subdocs(qroot, qs, job_id, python):
    """一次 Word 会话转换所有 sub.docx，避免每题启动 Word。"""
    sandbox = word_sandbox(job_id)
    if sandbox is None:
        return {}
    batch = sandbox / 'batch'
    batch.mkdir(parents=True, exist_ok=True)
    mapping = {}
    for q in qs:
        src = qroot / ('%03d' % q['number']) / 'sub.docx'
        if not src.exists(): continue
        dst = batch / ('q%03d.docx' % q['number'])
        shutil.copyfile(src, dst)
        mapping[q['number']] = (dst, qroot / ('%03d' % q['number']) / 'sub.pdf')
    if not mapping: return {}
    script = Path(__file__).with_name('docx2pdf.py')
    run([python or sys.executable, str(script), *[str(v[0]) for v in mapping.values()],
         '-o', str(batch), '--force', '--json', '--quit', 'auto'], timeout=900)
    for number, (docx, target) in mapping.items():
        pdf = docx.with_suffix('.pdf')
        if pdf.exists():
            shutil.copyfile(pdf, target)
    shutil.rmtree(batch, ignore_errors=True)
    return {number: target for number, (_docx, target) in mapping.items() if target.exists()}

def pdf_to_pngs(pdf, outdir):
    outdir.mkdir(parents=True, exist_ok=True)
    gs = os.environ.get('GS_BIN') or shutil.which('gs') or '/usr/local/bin/gs' or '/opt/homebrew/bin/gs'
    code, out, err = run([gs, '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r200', '-sOutputFile=' + str(outdir / 'page-%03d.png'), str(pdf)], timeout=120)
    if code != 0:
        raise RuntimeError('Ghostscript 渲染失败：' + (err or out)[-800:])
    return sorted(outdir.glob('page-*.png'))

def crop(path):
    if Image is None:
        return path
    im = Image.open(path).convert('RGB')
    w, h = im.size
    pix = im.load()
    minx, miny, maxx, maxy = w, h, 0, 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = pix[x, y]
            if r < 245 or g < 245 or b < 245:
                minx = min(minx, x); miny = min(miny, y); maxx = max(maxx, x); maxy = max(maxy, y)
    if maxx <= minx or maxy <= miny:
        return path
    pad = 12
    im = im.crop((max(0, minx - pad), max(0, miny - pad), min(w, maxx + pad), min(h, maxy + pad)))
    im.save(path, 'PNG')
    return path

def shrink_for_ocr(paths, outdir, max_side=1600):
    """OCR 500 时把页面长边缩到 1600px 再试一次。"""
    if Image is None:
        return paths
    outdir.mkdir(parents=True, exist_ok=True)
    shrunk = []
    for index, path in enumerate(paths, 1):
        try:
            im = Image.open(path)
            w, h = im.size
            scale = min(1.0, max_side / max(w, h))
            if scale >= 0.99:
                shrunk.append(path)
                continue
            im = im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
            target = outdir / ('ocr-%02d.png' % index)
            im.convert('RGB').save(target, 'PNG')
            shrunk.append(target)
        except Exception:
            shrunk.append(path)
    return shrunk


def ensure_solution(text, q):
    """OCR 只认出题干时，用解析器已经提取的答案/解析补齐。"""
    raw = str(text or '').strip()
    answer = str(q.get('answer') or '').strip()
    analysis = str(q.get('analysis') or '').strip()
    if answer and '【答案】' not in raw:
        if answer in raw:
            raw = raw.replace(answer, '【答案】' + answer, 1)
        else:
            raw += '\n【答案】' + answer
    if analysis and not re.search(r'【(?:详解|解析|分析)】', raw):
        if analysis in raw:
            raw = raw.replace(analysis, '【详解】' + analysis, 1)
        else:
            raw += '\n【详解】' + analysis
    return raw



def api_json(api_base, pathname, payload, timeout=300):
    body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(api_base.rstrip('/') + pathname, data=body,
                                 headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode('utf-8', errors='replace')[-600:]
        raise RuntimeError('模型接口 HTTP %s：%s' % (exc.code, detail))
    if data.get('ok') is False:
        raise RuntimeError(data.get('message') or data.get('error') or '模型接口失败')
    return data


def ocr_via_api(api_base, model, paths):
    images = [base64.b64encode(Path(path).read_bytes()).decode() for path in paths]
    if not images:
        raise RuntimeError('没有可 OCR 的页面')
    data = api_json(api_base, '/physics-bank-v2/ollama/ocr', {'model': model, 'images': images}, timeout=300)
    return str(data.get('text') or data.get('response') or '').strip()


def format_via_api(api_base, text):
    data = api_json(api_base, '/physics-bank-v2/ollama/format', {'text': text}, timeout=300)
    return str(data.get('text') or '').strip(), data


def replace_formulas(text, mapping):
    """把 [[EQ:001]] 占位符替换成 OCR 的公式；没有映射时移除占位符。"""
    def repl(match):
        value = mapping.get(match.group(1)) if mapping else ''
        return str(value or '').strip()
    return re.sub(r'\[\[(EQ:\d+)\]\]', repl, str(text or ''))


def build_tex(q, mapping, images, fallback_text=None):
    if fallback_text:
        raw = fallback_text.strip()
        body = raw
        # 从 OCR 全文里拆出答案/解析，尽量保留 gua 结构
        am = re.search(r'【答案】\s*([\s\S]*?)(?=【(?:详解|解析|分析)】|$)', raw)
        sm = re.search(r'【(?:详解|解析|分析)】\s*([\s\S]*)', raw)
        question = re.split(r'【答案】|【详解】|【解析】|【分析】', raw)[0].strip()
        if question: body = question
        if am and am.group(1).strip(): body += '\n\\djyda{%s}' % am.group(1).strip()
        if sm and sm.group(1).strip(): body += '\n\\begin{djyjiexi}\n%s\n\\end{djyjiexi}' % sm.group(1).strip()
        for idx, im in enumerate(images, 1):
            body += '\n\\begin{center}\\includegraphics[width=%scm]{fig/q%d.png}\\end{center}' % (im.get('widthCm') or 8, idx)
        return '\\begin{djyproblem}\n' + body + '\n\\end{djyproblem}'
    stem = q.get('text') or ''
    stem = re.sub(r'^\s*\d{1,3}\s*[．.、]\s*', '', stem)
    cut = re.search(r'\n\s*A\s*[．.、]', stem)
    if cut: stem = stem[:cut.start()]
    stem = re.split(r'【答案】|【详解】|【解析】', stem)[0].strip()
    options = q.get('options') or {}
    labels = [k for k in ('A','B','C','D') if k in options]
    images_by_role = {}
    for idx, im in enumerate(images, 1):
        role = im.get('role') or 'stem'
        if role == 'option' and im.get('option'):
            role = 'option:' + str(im.get('option')).upper()
        images_by_role.setdefault(role, []).append((idx, im))
    def fig(idx, im):
        return '\\begin{center}\\includegraphics[width=%scm]{fig/q%d.png}\\end{center}' % (im.get('widthCm') or 8, idx)
    body = replace_formulas(stem, mapping)
    for idx, im in images_by_role.get('stem', []):
        body += '\n' + fig(idx, im)
    for k in labels:
        value = replace_formulas(options[k], mapping)
        body += '\n%s．%s' % (k, value)
        for idx, im in images_by_role.get('option:' + k, []):
            body += '\n' + fig(idx, im)
    for role in ('answer', 'analysis'):
        for idx, im in images_by_role.get(role, []):
            if role == 'answer':
                body += '\n' + fig(idx, im)
    answer = replace_formulas(q.get('answer') or '', mapping)
    analysis = replace_formulas(q.get('analysis') or '', mapping)
    if answer: body += '\n\\djyda{%s}' % answer
    if analysis:
        body += '\n\\begin{djyjiexi}\n%s' % analysis
        for idx, im in images_by_role.get('analysis', []):
            body += '\n' + fig(idx, im)
        body += '\n\\end{djyjiexi}'
    # 答案解析区未知角色的图片也附在解析后，避免丢图
    for idx, im in images_by_role.get('unknown', []):
        body += '\n' + fig(idx, im)
    return '\\begin{djyproblem}\n' + body + '\n\\end{djyproblem}'


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def read_json(path, fallback):
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8'))
        return value if isinstance(value, dict) else fallback
    except Exception:
        return fallback


def images_for(q, analysis_root):
    images = []
    for idx, im in enumerate(q.get('images') or [], 1):
        src = Path(analysis_root) / 'assets' / im.get('asset', '')
        if src.exists():
            images.append({'path': str(src), 'role': im.get('role'), 'option': im.get('option'),
                           'widthCm': im.get('widthCm')})
    return images


def meta_for(q, analyze, job):
    return {'board': '高中物理',
            'type': ('选择题' if q.get('options') else '计算题'),
            'source': 'wordjobs/%s/%s' % (job, Path(analyze['source']).name),
            'answer': q.get('answer') or '', 'analysis': q.get('analysis') or '',
            'tags': [], 'track': '', 'stage': '', 'difficulty': None, 'kind': '',
            'review': '', 'note': ''}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--analyze', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--python', default=sys.executable)
    ap.add_argument('--api-base', required=True)
    ap.add_argument('--model', default='glm-ocr:latest')
    ap.add_argument('--job', default='')
    args = ap.parse_args()
    analyze = json.loads(Path(args.analyze).read_text(encoding='utf-8'))
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    qroot = Path(args.analyze).parent / 'questions'
    questions = {q['number']: q for q in analyze['questions']}
    total = max(1, len(analyze['questions']))
    errors = []

    ocr_file = out / 'ocr.json'
    ocr_doc = read_json(ocr_file, {'ok': True, 'items': [], 'errors': []})
    ocr_items = {int(item['number']): item for item in ocr_doc.get('items', []) if item.get('number')}

    # ---------- 阶段 A：所有题目先 OCR，不调用规范化模型 ----------
    emit('progress', stage='批量 Word 转 PDF', index=0, total=total, progress=25)
    batch_pdfs = batch_subdocs(qroot, analyze['questions'], args.job, args.python)
    for n, q in enumerate(analyze['questions']):
        number = q['number']
        if number in ocr_items and ocr_items[number].get('ocrText'):
            emit('progress', stage='OCRed，跳过', index=n + 1, total=total, number=number, progress=25 + int(40 * (n + 1) / total))
            continue
        qdir = qroot / ('%03d' % number)
        work = out / ('q%03d' % number); work.mkdir(parents=True, exist_ok=True)
        emit('progress', stage='OCR 识别题目', index=n + 1, total=total, number=number, progress=25 + int(40 * n / total))
        try:
            sub = qdir / 'sub.docx'
            if not sub.exists():
                raise RuntimeError('缺少 sub.docx')
            pdf = batch_pdfs.get(number)
            if not pdf or not Path(pdf).exists():
                pdf = word_pdf(sub, args.job, tag='sub-%03d' % number)
            pngs = [crop(p) for p in pdf_to_pngs(pdf, work / 'sub-png')]
            if pngs:
                preview = Path(args.out).parent / 'preview.png'
                shutil.copyfile(pngs[0], preview)
                emit('ocr-image', path=str(preview), number=number, total=total)
            try:
                raw = ocr_via_api(args.api_base, args.model, pngs)
            except Exception as first_error:
                emit('progress', stage='OCR 缩图重试', index=n + 1, total=total, number=number, progress=25 + int(40 * n / total))
                small = shrink_for_ocr(pngs, work / 'ocr-small')
                if small == pngs:
                    raise
                raw = ocr_via_api(args.api_base, args.model, small)
                if not raw:
                    raise first_error
            if not raw:
                raise RuntimeError('OCR 返回空结果')
            item = {'number': number, 'title': q.get('title') or '第 %d 题' % number,
                    'ocrText': ensure_solution(raw, q), 'images': images_for(q, Path(args.analyze).parent),
                    'meta': meta_for(q, analyze, args.job), 'answer': q.get('answer') or '',
                    'analysis': q.get('analysis') or '', 'ocrFallback': False}
            try: pdf.unlink(missing_ok=True)
            except Exception: pass
            shutil.rmtree(work / 'sub-png', ignore_errors=True)
        except Exception as exc:
            item = {'number': number, 'title': q.get('title') or '第 %d 题' % number,
                    'ocrText': '', 'images': images_for(q, Path(args.analyze).parent), 'meta': meta_for(q, analyze, args.job),
                    'answer': q.get('answer') or '', 'analysis': q.get('analysis') or '',
                    'ocrFallback': True, 'ocrError': str(exc)}
            errors.append({'number': number, 'error': str(exc)})
            emit('question-error', number=number, error=str(exc))
        ocr_items[number] = item
        write_json(ocr_file, {'ok': True, 'items': list(ocr_items.values()), 'errors': errors})
        emit('progress', stage='OCR 完成', index=n + 1, total=total, number=number, progress=25 + int(40 * (n + 1) / total))

    # ---------- 阶段 B：统一用 v1 提示词做公式/单位/格式规范化 ----------
    polished_file = out / 'polished.json'
    polished_doc = read_json(polished_file, {'ok': True, 'items': [], 'warnings': []})
    polished_items = {int(item['number']): item for item in polished_doc.get('items', []) if item.get('number')}
    warnings = list(polished_doc.get('warnings', []))
    for n, q in enumerate(analyze['questions']):
        number = q['number']
        if number in polished_items and polished_items[number].get('draft'):
            emit('progress', stage='已规范化，跳过', index=n + 1, total=total, number=number, progress=65 + int(25 * (n + 1) / total))
            continue
        item = ocr_items.get(number, {})
        emit('progress', stage='统一单位与格式', index=n + 1, total=total, number=number, progress=65 + int(25 * n / total))
        try:
            if item.get('ocrFallback') or not item.get('ocrText'):
                tex = build_tex(q, {}, item.get('images') or [])
                draft = {'number': number, 'title': item.get('title') or q.get('title'),
                         'tex': tex, 'images': item.get('images') or [], 'ocrFallback': True,
                         'meta': item.get('meta') or meta_for(q, analyze, args.job)}
            else:
                raw = item.get('ocrText') or ''
                try:
                    text, verdict = format_via_api(args.api_base, raw)
                except Exception as exc:
                    warnings.append({'number': number, 'error': '规范化失败，保留 OCR 原文：' + str(exc)})
                    text = raw
                text = ensure_solution(text or raw, q)
                draft = {'number': number, 'title': item.get('title') or q.get('title'),
                         'ocrText': text, 'polished': True, 'images': item.get('images') or [],
                         'meta': item.get('meta') or meta_for(q, analyze, args.job)}
        except Exception as exc:
            warnings.append({'number': number, 'error': '规范化异常：' + str(exc)})
            draft = None
        if draft:
            polished_items[number] = {'number': number, 'draft': draft}
        write_json(polished_file, {'ok': True, 'items': list(polished_items.values()), 'warnings': warnings})
        emit('progress', stage='规范化完成', index=n + 1, total=total, number=number, progress=65 + int(25 * (n + 1) / total))

    drafts = [polished_items[number]['draft'] for number in sorted(polished_items) if polished_items[number].get('draft')]
    result = {'ok': len(drafts) > 0, 'drafts': drafts, 'errors': errors, 'warnings': warnings,
              'count': len(drafts), 'total': total}
    write_json(out / 'drafts.json', result)
    emit('done', count=len(drafts), errors=len(errors), warnings=len(warnings))
    try:
        shutil.rmtree(word_sandbox(args.job) or Path('/nonexistent'), ignore_errors=True)
    except Exception:
        pass
    return 0 if drafts else 1


if __name__ == '__main__':
    sys.exit(main())
