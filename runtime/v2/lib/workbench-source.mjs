/**
 * 题目精修：已入库 q.tex 的读取、保存与 XeLaTeX 预览。
 *
 * 只动 bank/<id>/q.tex；元数据仍走 v1 的 /physics-bank/items/update。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import { createHash, randomUUID } from 'node:crypto';
import { extractQtexAnswers } from './qtex-answers.mjs';
import { formatGuatex } from '../../v1/lib/host/tex-format.cjs';
import { repairQtexText } from '../../v1/lib/host/qtex-spec.cjs';

const PREFIX = '/physics-bank-v2/workbench/items';
const MAX_BODY = 4 * 1024 * 1024;

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function bankRoot() {
    return path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
}
function safeId(id) {
    const value = String(id ?? '');
    return value !== '' && value === path.basename(value) && value !== '.' && value !== '..' ? value : null;
}
function body(req) {
    return new Promise((resolve, reject) => {
        const chunks = []; let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) { reject(new Error('请求体过大')); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => { try { const text = Buffer.concat(chunks).toString('utf8'); resolve(text.trim() === '' ? {} : JSON.parse(text)); } catch (error) { reject(error); } });
        req.on('error', reject);
    });
}
function sha(text) { return createHash('sha256').update(String(text)).digest('hex'); }
function checkFragment(tex) {
    const text = String(tex ?? '').replace(/^[ \t]*%.*$/gm, '');
    const ranges = [];
    const pattern = /\\begin\{djyproblem\}(?:\[[^\]]*\])?[\s\S]*?\\end\{djyproblem\}/g;
    let match;
    while ((match = pattern.exec(text)) !== null) ranges.push([match.index, match.index + match[0].length]);
    const outside = [];
    let cursor = 0;
    for (const line of text.split('\n')) {
        const start = cursor; const end = cursor + line.length; cursor = end + 1;
        if (line.trim() === '') continue;
        if (!ranges.some(([from, to]) => start >= from && end <= to)) outside.push(line.trim());
    }
    return { ok: ranges.length > 0 && outside.length === 0, hasEnvironment: ranges.length > 0, outside };
}
/** 把行注释替换成等长空白：定位下标与原文一致，又不会把注释里的 includegraphics 当真。 */
function blankComments(text) {
    return String(text ?? '').replace(/^[ \t]*%.*$/gm, (line) => ' '.repeat(line.length));
}
/** `\djyxx{…}{…}` 的选项参数范围（选项图只进 assets，不算题图 figs）。 */
function optionRanges(text) {
    const ranges = [];
    const re = /\\djyxx\b/g;
    let match;
    while ((match = re.exec(text)) !== null) {
        let cursor = re.lastIndex;
        while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
        let found = false;
        while (cursor < text.length && text[cursor] === '{') {
            const start = cursor;
            let depth = 0;
            for (; cursor < text.length; cursor += 1) {
                const ch = text[cursor];
                if (ch === '\\') { cursor += 1; continue; }
                if (ch === '{') depth += 1;
                else if (ch === '}') { depth -= 1; if (depth === 0) { cursor += 1; break; } }
            }
            ranges.push([start, cursor]);
            found = true;
            while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
        }
        if (!found) ranges.push([match.index, re.lastIndex]);
    }
    return ranges;
}
/** q.tex 里的题图区块（`% >>> physics-bank figs:end` … `% <<< physics-bank figs:end`）范围。 */
function figureRanges(source) {
    const ranges = [];
    const re = /^[ \t]*% >>> physics-bank figs:end[^\n]*\n([\s\S]*?)^[ \t]*% <<< physics-bank figs:end[^\n]*/gm;
    let match;
    while ((match = re.exec(source)) !== null) {
        const start = match.index + match[0].indexOf('\n') + 1;
        ranges.push([start, start + match[1].length]);
    }
    return ranges;
}
/**
 * 从 q.tex 提取题图与全部引用。
 * - `figs`：只认题图（题图区块内的图；没有区块标记时取 djyxx 之外的图）；
 * - `assets`：全部 `\includegraphics`（按出现顺序，含选项图），带宽度与对齐。
 */
function extractFigures(tex, existing = []) {
    const old = new Map((Array.isArray(existing) ? existing : []).map((entry) => [String(entry?.file ?? ''), entry]));
    const source = String(tex ?? '');
    const clean = blankComments(source);
    const markers = figureRanges(source);
    const options = optionRanges(clean);
    const refs = [];
    const figs = [];
    const re = /\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(clean)) !== null) {
        const file = m[2].trim().replace(/^["']|["']$/g, '');
        if (file === '') continue;
        const optionsText = m[1] ?? '';
        const width = /width\s*=\s*([\d.]+)\s*cm/.exec(optionsText);
        const oldEntry = old.get(file);
        const oldWidth = Number.parseFloat(oldEntry?.widthCm);
        const widthCm = width ? Number(width[1]) : (Number.isFinite(oldWidth) ? oldWidth : null);
        const before = clean.slice(0, m.index);
        let align = 'center'; let last = -1;
        for (const env of ['center', 'flushright', 'flushleft']) {
            const begin = before.lastIndexOf(`\\begin{${env}}`);
            const end = before.lastIndexOf(`\\end{${env}}`);
            if (begin > end && begin > last) { last = begin; align = env; }
        }
        refs.push({ file, widthCm, align });
        const isOption = options.some(([from, to]) => m.index >= from && m.index < to);
        const isFig = markers.length > 0
            ? markers.some(([from, to]) => m.index >= from && m.index < to)
            : !isOption;
        if (isFig) figs.push(file);
    }
    return { figs, assets: refs };
}

function checkFigurePaths(tex, itemId, bank) {
    const text = String(tex ?? '').replace(/^[ \t]*%.*$/gm, '');
    const base = path.join(bank, 'bank', itemId);
    const refs = [];
    const re = /\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(text)) !== null) refs.push(m[1].trim().replace(/^["']|["']$/g, ''));
    for (const ref of refs) {
        if (ref === '' || path.isAbsolute(ref)) return { ok: false, error: `图片路径不合法：${ref}` };
        const target = path.resolve(base, ref);
        if (target !== base && !target.startsWith(base + path.sep)) return { ok: false, error: `图片路径越界：${ref}` };
    }
    return { ok: true };
}

export function registerWorkbenchSource(ctx, options = {}) {
    const bank = options.bankRoot || bankRoot();
    const log = options.log || (() => {});
    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        const id = safeId(parts[0]);
        if (id === null) { json(res, 400, { ok: false, error: '题目编号不合法' }); return; }
        const qfile = path.join(bank, 'bank', id, 'q.tex');
        if (!fs.existsSync(qfile)) { json(res, 404, { ok: false, error: '题目不存在' }); return; }
        const action = parts[1] ?? '';
        try {
            if (req.method === 'GET' && action === 'source') {
                const tex = fs.readFileSync(qfile, 'utf8');
                const parsed = extractQtexAnswers(tex);
                json(res, 200, { ok: true, id, tex, hash: sha(tex), answer: parsed.answer, analysis: parsed.analysis });
                return;
            }
            if (req.method === 'POST' && action === 'tex') {
                const payload = await body(req);
                const raw = String(payload.tex ?? '');
                const check = checkFragment(raw);
                if (!check.ok) {
                    json(res, 400, { ok: false, code: check.hasEnvironment ? 'fragment-has-outside-text' : 'fragment-missing-environment', message: check.hasEnvironment ? `djyproblem 环境外还有内容：${check.outside.slice(0, 3).join(' / ')}` : '必须包含 djyproblem 环境' });
                    return;
                }
                const figures = checkFigurePaths(raw, id, bank);
                if (!figures.ok) { json(res, 400, { ok: false, code: 'bad-figure-path', message: figures.error }); return; }
                /**
                 * 精修保存与入库同一口径：先做源码格式整理（只动行首缩进与连续空行）。
                 * 这样保存后的 q.tex 与 formatGuatex 输出、入库指纹口径一致；
                 * 配平异常时 formatGuatex 返回 ok:false，按原文保存，不阻断。
                 */
                const formatted = formatGuatex(raw);
                let nextTex = formatted.ok
                    ? (formatted.tex.endsWith('\n') ? formatted.tex : `${formatted.tex}\n`)
                    : (raw.endsWith('\n') ? raw : `${raw}\n`);
                // 保存前规范自检 + 无损自动修复（异常静默降级，不阻断保存；写盘与指纹重建均基于修复后的文本）
                let spec = { specFixed: 0, specWarnings: [], specNotice: '' };
                try {
                    const repaired = repairQtexText(nextTex);
                    if (repaired.changed) nextTex = repaired.tex;
                    spec = { specFixed: repaired.specFixed, specWarnings: repaired.specWarnings, specNotice: repaired.specNotice };
                } catch { /* 规范检查异常不影响保存 */ }
                const derived = extractFigures(nextTex);
                // 若规范修复迁移了答案（如 \djytk → \djyda），从修复后的文本抽取；否则沿用原文避免缩进进 meta
                const qtexAnswers = extractQtexAnswers(spec.specFixed > 0 ? nextTex : raw);
                const current = fs.readFileSync(qfile, 'utf8');
                const currentHash = sha(current);
                if (typeof payload.baseHash === 'string' && payload.baseHash !== '' && payload.baseHash !== currentHash) {
                    json(res, 409, { ok: false, code: 'stale-source', message: '题目已被其他人修改，请重新打开后再编辑', hash: currentHash });
                    return;
                }
                const backupRoot = path.join(bank, 'backups', `qtex-${new Date().toISOString().replace(/[:.]/g, '-')}`);
                const backup = path.join(backupRoot, id);
                fs.mkdirSync(backup, { recursive: true });
                fs.copyFileSync(qfile, path.join(backup, 'q.tex'));
                const temp = `${qfile}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`;
                fs.writeFileSync(temp, nextTex, 'utf8');
                fs.renameSync(temp, qfile);
                // 让 v1 重新计算 fingerprint、重建索引；patch 为空，不改人工元数据。
                const origin = `http://${req.headers.host || '127.0.0.1'}`;
                const update = await fetch(`${origin}/physics-bank/items/derived`, {
                    method: 'POST', headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        ids: [id], figs: derived.figs, assets: derived.assets,
                        answer: qtexAnswers.answer, analysis: qtexAnswers.analysis,
                        ...(typeof payload.sessionId === 'string' && payload.sessionId !== '' ? { sessionId: payload.sessionId } : {})
                    })
                });
                const updated = await update.json().catch(() => ({}));
                if (!update.ok || updated.ok !== true) {
                    log(`q.tex saved but derived metadata refresh failed: ${id}`);
                    // 带上已落盘的 tex/hash：前端据此同步本地基准，重试不会因旧 baseHash 触发 409
                    json(res, 500, { ok: false, code: 'derived-refresh-failed', message: updated.message || 'q.tex 已保存，但题图派生元数据同步失败', backup, hash: sha(nextTex), tex: nextTex });
                    return;
                }
                json(res, 200, { ok: true, id, tex: nextTex, hash: sha(nextTex), backup, formatted: formatted.changed === true, warnings: formatted.warnings ?? [], ...spec, figs: derived.figs, assets: derived.assets, answer: qtexAnswers.answer, analysis: qtexAnswers.analysis });
                return;
            }
            if (req.method === 'POST' && action === 'preview') {
                const payload = await body(req);
                const tex = String(payload.tex ?? '');
                const origin = `http://${req.headers.host || '127.0.0.1'}`;
                const response = await fetch(`${origin}/physics-bank/preview`, {
                    method: 'POST', headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ tex, title: payload.title || id, figsRelative: `bank/${id}/fig`, force: payload.force === true })
                });
                const data = await response.json().catch(() => ({}));
                json(res, response.status || 502, data);
                return;
            }
            json(res, 404, { ok: false, error: '路由不存在' });
        } catch (error) {
            json(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
    }
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'physics-bank-v2: workbench source');
    return { PREFIX };
}
