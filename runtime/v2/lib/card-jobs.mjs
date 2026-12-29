import fs from 'node:fs';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { readJsonBody, pipeStream } from './http-body.mjs';
import { isUnfinishedJob, normalizeJobStatus, normalizeCapabilities } from './job-protocol.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, '..', 'vendor', 'gua-card-maker');
const PREFIX = '/physics-bank-v2/judge/cards';
const pythonBin = () => platform.pythonBin();
const root = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const dirRoot = () => path.join(root(), '工具箱', 'judge', 'cards');
function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); }
function readBody(req) { return readJsonBody(req, { limit: 4 * 1024 * 1024 }); }
/**
 * 多张题卡要合并成一个 PDF 才能整批打印。
 *
 * vendor 的 make_cards.mjs 用 pymupdf 合并，本机没装就静默跳过，结果「下载合并 PDF」
 * 只拿到第一张卡。这里用 App 本来就依赖的 Ghostscript 补这一步，并且明确报告失败。
 */
function ghostscript() {
    for (const file of [process.env.GS, process.env.GS_BIN, '/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/usr/bin/gs', 'gswin64c.exe', 'gswin32c.exe']) {
        if (!file) continue;
        if (file.includes(path.sep) || file.includes('/')) { if (fs.existsSync(file)) return file; continue; }
        try { if (spawnSync(file, ['--version'], { stdio: 'ignore' }).status === 0) return file; } catch { /* 没装 */ }
    }
    return null;
}

function cardFiles(dir) {
    try {
        const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
        return (report.results || [])
            .map((item) => String(item.pdf || ''))
            .filter(Boolean)
            .map((relative) => path.join(dir, relative))
            .filter((file) => fs.existsSync(file));
    } catch {
        const cardsDir = path.join(dir, 'cards');
        if (!fs.existsSync(cardsDir)) return [];
        return fs.readdirSync(cardsDir).filter((name) => /\.pdf$/i.test(name)).sort().map((name) => path.join(cardsDir, name));
    }
}

/** 返回要下载的那份 PDF；多张时必须是真正的合集，绝不退回「第一张」。 */
function mergedPdf(dir, id) {
    const files = cardFiles(dir);
    if (files.length === 0) return { file: null, files: 0, error: '没有找到 PDF 题卡' };
    if (files.length === 1) return { file: files[0], files: 1, error: null };
    const merged = path.join(dir, `${id}.pdf`);
    if (fs.existsSync(merged) && fs.statSync(merged).size > 0) return { file: merged, files: files.length, error: null };
    const gs = ghostscript();
    if (!gs) return { file: null, files: files.length, error: `合并 ${files.length} 张题卡需要 Ghostscript，本机没有找到 gs` };
    const result = spawnSync(gs, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite', `-sOutputFile=${merged}`, ...files], { timeout: 180000 });
    if (result.status !== 0 || !fs.existsSync(merged) || fs.statSync(merged).size === 0) {
        try { fs.rmSync(merged, { force: true }); } catch { /* ignore */ }
        return { file: null, files: files.length, error: `Ghostscript 合并失败：${String(result.stderr || '').slice(-400) || `退出 ${result.status}`}` };
    }
    return { file: merged, files: files.length, error: null };
}

/** 出卡列表要能直接看出「这批题里几道已经有冻结基准」。 */
const keysDirs = () => [path.join(root(), '工具箱', 'judge', 'keys'), path.resolve(HERE, '..', 'vendor', 'gua-judge', 'data', 'keys')];
export function frozenKeysOf(ids) {
    return ids.filter((id) => keysDirs().some((dir) => ['answer_key.v1.json', 'answer_key.v2.json', 'answer_key.v3.json'].some((name) => fs.existsSync(path.join(dir, id, name)))));
}

export function registerCardJobs(ctx) {
    /** 活跃出卡子进程：支持取消/删除运行中任务（评审 P1-05）。 */
    const activeChildren = new Map();
    const discardedIds = new Set();
    const cancelledIds = new Set();
    /** 单批答题卡上限（决策 2，2026-12-23）：超限显式拦截，不自动分批。 */
    const CARD_BATCH_LIMIT = 100;
    /** 去重保序（决策 2/3）：重复 id 不计入张数，保留首次出现顺序。 */
    const uniqueIds = (list) => {
        const out = [];
        const seen = new Set();
        for (const raw of Array.isArray(list) ? list : []) {
            const id = String(raw ?? '').trim();
            if (id === '' || seen.has(id)) continue;
            seen.add(id);
            out.push(id);
        }
        return out;
    };
    const cardJobPath = (id) => path.join(dirRoot(), id, 'job.json');
    function readCardJobRaw(id) {
        if (!/^card-[a-z0-9]+$/i.test(String(id ?? ''))) return null;
        try { const job = JSON.parse(fs.readFileSync(cardJobPath(id), 'utf8')); return job && typeof job === 'object' ? job : null; } catch { return null; }
    }
    function writeCardJob(job) {
        try { fs.mkdirSync(path.dirname(cardJobPath(job.id)), { recursive: true }); fs.writeFileSync(cardJobPath(job.id), JSON.stringify(job, null, 2)); } catch { /* 目录可能已删除 */ }
    }
    function enrichCardJob(raw) {
        const job = { ...raw };
        const dir = job.out || path.join(dirRoot(), job.id);
        try {
            const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
            const results = Array.isArray(report.results) ? report.results : [];
            const okResults = results.filter((item) => Number(item.pages) > 0 && !item.error);
            job.pages = okResults.reduce((sum, item) => sum + (Number(item.pages) || 0), 0);
            job.count = okResults.length;
            if (job.requested === undefined) job.requested = results.length;
            job.title = report.title || job.title || '';
        } catch { /* 还没产出 report */ }
        const ids = Array.isArray(job.ids) ? job.ids : [];
        const frozen = frozenKeysOf(ids);
        job.keys = { total: ids.length, frozenCount: frozen.length, frozen };
        job.scanKey = createHash('sha1').update([...ids].sort().join(',')).digest('hex').slice(0, 12);
        job.dir = dir;
        job.title = job.title || job.name || `答题卡 ${job.id}`;
        if (job.pdf) job.output = { ...(job.output ?? {}), pdf: job.pdf };
        return job;
    }
    function recoverStaleCards() {
        let names = [];
        try { names = fs.readdirSync(dirRoot()); } catch { return; }
        for (const name of names) {
            if (!/^card-[a-z0-9]+$/i.test(name)) continue;
            const job = readCardJobRaw(name);
            if (!job) continue;
            if ((job.status === 'running' || job.status === 'queued') && !activeChildren.has(job.id)) {
                job.status = 'failed'; job.stage = '应用重启中断'; job.error = '应用重启中断，请重试';
                writeCardJob(job);
            }
        }
    }
    function listCardJobs() {
        for (const name of (() => { try { return fs.readdirSync(dirRoot()); } catch { return []; } })()) {
            const job = readCardJobRaw(name);
            if (job && (job.status === 'running' || job.status === 'queued') && !activeChildren.has(job.id)) {
                job.status = 'failed'; job.stage = '应用重启中断'; job.error = '应用重启中断，请重试';
                writeCardJob(job);
            }
        }
        let list = [];
        try {
            list = fs.readdirSync(dirRoot()).map((name) => readCardJobRaw(name)).filter(Boolean).map(enrichCardJob).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        } catch { /* 没有目录 */ }
        return list;
    }
    async function cancelCardJob(id) {
        const existing = readCardJobRaw(id);
        if (!existing) return null;
        if (!['running', 'queued'].includes(existing.status)) throw Object.assign(new Error('任务不在运行中'), { code: 'job-not-cancelable' });
        const dir = existing.out || path.join(dirRoot(), existing.id);
        const child = activeChildren.get(id);
        if (!child) {
            existing.status = 'cancelled'; existing.stage = '已取消';
            existing.error = existing.error || '任务已取消（原进程已不存在）';
            try { fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(existing, null, 2)); } catch { /* ignore */ }
            return existing;
        }
        cancelledIds.add(id);
        try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
        await new Promise((resolve) => {
            let done = false; const finish = () => { if (!done) { done = true; resolve(); } };
            child.once('close', finish);
            setTimeout(() => { if (done) return; try { child.kill('SIGKILL'); } catch { /* ignore */ } setTimeout(finish, 400); }, 2500);
        });
        const updated = readCardJobRaw(id) || existing;
        if (['running', 'queued'].includes(updated.status)) {
            updated.status = 'cancelled'; updated.stage = '已取消';
            updated.error = updated.error || '任务已取消';
            try { fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(updated, null, 2)); } catch { /* ignore */ }
        }
        return updated;
    }
    async function removeCardJob(id) {
        const existing = readCardJobRaw(id);
        if (!existing) return null;
        const dir = existing.out || path.join(dirRoot(), existing.id);
        const running = ['running', 'queued'].includes(existing.status);
        const child = activeChildren.get(id);
        if (running) {
            discardedIds.add(id);
            if (child) {
                try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
                await new Promise((resolve) => {
                    if (child.exitCode !== null) { resolve(); return; }
                    let done = false; const finish = () => { if (!done) { done = true; resolve(); } };
                    child.once('close', finish);
                    setTimeout(finish, 3000);
                });
                activeChildren.delete(id);
            }
        }
        fs.rmSync(dir, { recursive: true, force: true });
        return existing;
    }
    recoverStaleCards();
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: PREFIX, method: 'POST',
        handler: async (req, res) => {
            try {
                const data = await readBody(req);
                const requested = uniqueIds(data.ids);
                const byFilter = requested.length === 0;
                const cleanArg = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
                const source = cleanArg(data.source, 120);
                const track = cleanArg(data.track, 20);
                const type = cleanArg(data.type, 40);
                const answer = data.answer === true;
                const forceNext = data.forceNext === true;
                let filterMeta = { candidates: 0, limit: 0 };

                // —— 硬门（全部在建目录 / 写 job.json / spawn 之前；顺序：数量/limit → 互斥）——
                if (!byFilter) {
                    if (requested.length > CARD_BATCH_LIMIT) {
                        json(res, 400, {
                            ok: false, code: 'too-many-ids', limit: CARD_BATCH_LIMIT,
                            given: requested.length, overflow: requested.length - CARD_BATCH_LIMIT,
                            message: `单批答题卡最多 ${CARD_BATCH_LIMIT} 题，当前 ${requested.length} 题（超出 ${requested.length - CARD_BATCH_LIMIT} 题），请减少题目后重试；工程导出不受此限制。`
                        });
                        return;
                    }
                } else {
                    if (!source && !track && !type) { json(res, 400, { ok: false, error: '缺少题目，也没有筛选条件' }); return; }
                    let limit = 0;
                    if (data.limit !== undefined && data.limit !== null && data.limit !== '') {
                        const value = Number(data.limit);
                        if (!Number.isInteger(value) || value < 1 || value > CARD_BATCH_LIMIT) {
                            json(res, 400, {
                                ok: false, code: 'bad-limit', limit: CARD_BATCH_LIMIT, given: data.limit,
                                message: `条件出卡的 limit 必须是 1–${CARD_BATCH_LIMIT} 的整数（不再支持 0=不限量）`
                            });
                            return;
                        }
                        limit = value;
                    }
                    // 先解析候选数 M（与 make_cards.mjs 同一筛选口径：track/type 缺省取脚本默认值）
                    const indexFile = path.join(root(), 'index.json');
                    let candidates = null;
                    try {
                        const all = JSON.parse(fs.readFileSync(indexFile, 'utf8')).items;
                        const effTrack = track || '竞赛';
                        const effType = type || '计算题';
                        candidates = (Array.isArray(all) ? all : [])
                            .filter((r) => r.track === effTrack && (!effType || r.type === effType) && (!source || String(r.source || '').includes(source)))
                            .length;
                    } catch { /* 索引缺失由脚本报错，这里按未知处理 */ }
                    if (candidates === null) {
                        json(res, 400, { ok: false, error: `找不到题库索引：${indexFile}` });
                        return;
                    }
                    if (candidates > CARD_BATCH_LIMIT && limit === 0) {
                        json(res, 400, {
                            ok: false, code: 'too-many-candidates', limit: CARD_BATCH_LIMIT,
                            given: candidates, overflow: candidates - CARD_BATCH_LIMIT,
                            message: `条件出卡匹配 ${candidates} 题，超过单批上限 ${CARD_BATCH_LIMIT} 题（超出 ${candidates - CARD_BATCH_LIMIT} 题），请填写本批题数（1–${CARD_BATCH_LIMIT}）后重试。`
                        });
                        return;
                    }
                    filterMeta = { candidates, limit };
                }
                if (answer && forceNext) {
                    json(res, 400, { ok: false, code: 'conflict-answer-area', message: '答案版与「强制另起整页答题区」互斥，不能同时启用' });
                    return;
                }

                // 最终生效参数（答案版下规范化丢弃答区参数；兼容旧客户端默认值，不报错）
                const clampInt = (value, min, max, fallback) => {
                    const n = Number(value);
                    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
                };
                const clampNumber = (value, min, max, fallback) => {
                    if (value === undefined || value === null || value === '') return fallback;
                    const n = Number(value);
                    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
                };
                const cleanNumberList = (value) => (Array.isArray(value) ? value : [])
                    .map((entry) => Number(entry))
                    .filter((n) => Number.isFinite(n) && n >= 0)
                    .slice(0, 500);
                const rawPages = String(data.answerPages ?? '0').trim();
                const pagesOk = /^\d+(,\d+)*$/.test(rawPages) && rawPages.length <= 200;
                const options = {
                    answer,
                    forceNext: answer ? false : forceNext,
                    minAnswer: answer ? null : clampNumber(data.minAnswer, 15, 120, 30),
                    answerPages: answer ? null : (pagesOk ? rawPages : '0'),
                    idGrid: answer ? 'none' : (['first', 'all', 'none'].includes(String(data.idGrid ?? '')) ? String(data.idGrid) : 'first'),
                    start: clampInt(data.start, 1, 999, 1),
                    title: data.title ? String(data.title).slice(0, 120) : '',
                    points: cleanNumberList(data.points),
                    minutes: cleanNumberList(data.minutes)
                };

                const id = `card-${randomUUID().slice(0, 8)}`;
                const out = path.join(dirRoot(), id); fs.mkdirSync(out, { recursive: true });
                const args = [path.join(SKILL, 'scripts', 'make_cards.mjs'), '--out', out];
                if (byFilter) {
                    if (source) args.push('--source', source);
                    if (track) args.push('--track', track);
                    if (type) args.push('--type', type);
                    if (filterMeta.limit) args.push('--limit', String(filterMeta.limit));
                } else {
                    args.push('--ids', requested.join(','));
                }
                if (answer) args.push('--answer');
                else {
                    if (options.forceNext) args.push('--force-next');
                    args.push('--min-answer', String(options.minAnswer));
                    args.push('--answer-pages', options.answerPages);
                    args.push('--id-grid', options.idGrid);
                }
                if (options.title) args.push('--title', options.title);
                args.push('--start', String(options.start));
                if (options.points.length) args.push('--points', options.points.join(','));
                if (options.minutes.length) args.push('--minutes', options.minutes.join(','));
                const job = {
                    id, status: 'running', stage: '生成答题卡', ids: requested,
                    requested: requested.length, out, createdAt: new Date().toISOString(), error: null, options
                };
                if (byFilter) {
                    job.candidates = filterMeta.candidates;
                    if (filterMeta.limit) job.limit = filterMeta.limit;
                }
                fs.writeFileSync(path.join(out, 'job.json'), JSON.stringify(job, null, 2));
                const child = spawn(process.execPath, args, { cwd: SKILL, env: { ...process.env, BANK_ROOT: root(), PHYSICS_BANK_ROOT: root(), GUA_TEMPLATE: path.join(SKILL, 'template'), PYTHON: pythonBin(), ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
                activeChildren.set(id, child);
                let log = ''; child.stdout.on('data', (c) => { log += c; }); child.stderr.on('data', (c) => { log += c; });
                child.on('error', (error) => { activeChildren.delete(id); if (discardedIds.has(id)) return; job.status = 'failed'; job.error = `启动题卡脚本失败：${error?.message ?? error}`; job.log = String(error?.stack ?? ''); try { fs.writeFileSync(path.join(out, 'job.json'), JSON.stringify(job, null, 2)); } catch { /* 目录已删除 */ } });
                child.on('close', (code) => {
                    activeChildren.delete(id);
                    if (discardedIds.has(id)) return;
                    if (cancelledIds.has(id)) {
                        cancelledIds.delete(id);
                        job.status = 'cancelled'; job.stage = '已取消'; job.error = job.error || '任务已取消';
                        try { fs.writeFileSync(path.join(out, 'job.json'), JSON.stringify(job, null, 2)); } catch { /* 目录已删除 */ }
                        return;
                    }
                    if (code === 0) {
                        try {
                            const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
                            const results = Array.isArray(report.results) ? report.results : [];
                            const got = results.map((x) => String(x.id));
                            job.ids = got;
                            if (!byFilter && (got.length !== requested.length || got.some((id) => !requested.includes(id)))) {
                                code = 1; job.error = `题号不一致：请求 ${requested.join(',')}，实际 ${got.join(',')}`;
                            } else if (got.length === 0) {
                                code = 1; job.error = '题卡脚本没有产出任何题目';
                            } else {
                                // P1-01：逐题判定（有页数且无 error 才算成功），部分失败不再报「全部成功」
                                const okResults = results.filter((item) => Number(item.pages) > 0 && !item.error);
                                const failed = results
                                    .filter((item) => !(Number(item.pages) > 0 && !item.error))
                                    .map((item) => ({ id: String(item.id), no: item.no ?? null, error: String(item.error || '未生成 PDF') }));
                                job.count = okResults.length;
                                job.okIds = okResults.map((item) => String(item.id));
                                job.failed = failed;
                                job.requested = requested.length;
                                job.pages = okResults.reduce((sum, item) => sum + (Number(item.pages) || 0), 0);
                                if (okResults.length === 0) {
                                    code = 1;
                                    job.error = `全部 ${failed.length} 题出卡失败：${failed.slice(0, 5).map((item) => `${item.id}${item.error ? `（${item.error}）` : ''}`).join('；')}`;
                                } else if (failed.length > 0) {
                                    job.warning = `部分题卡失败：成功 ${okResults.length}/${results.length} 题，失败 ${failed.length} 题（${failed.slice(0, 5).map((item) => item.id).join('、')}${failed.length > 5 ? ' 等' : ''}）`;
                                }
                            }
                        } catch { code = 1; job.error = '缺少 report.json，无法确认生成题号'; }
                        if (code === 0) {
                            const merged = mergedPdf(out, id);
                            if (merged.error) { job.error = merged.error; job.status = 'failed'; job.stage = '失败（合并 PDF 失败）'; }
                            else { job.pdf = path.basename(merged.file); job.merged = merged.files > 1; }
                        }
                    }
                    if (job.status !== 'failed') {
                        if (code === 0) {
                            const partial = Array.isArray(job.failed) && job.failed.length > 0;
                            job.status = partial ? 'partial' : 'done';
                            job.stage = partial ? `部分完成（${job.count}/${job.requested}）` : '完成';
                        } else { job.status = 'failed'; job.stage = '失败'; }
                    }
                    if (code !== 0 && !job.error) job.error = (log || `退出 ${code}`).slice(-2000); job.log = log.slice(-5000); fs.writeFileSync(path.join(out, 'job.json'), JSON.stringify(job, null, 2)); });
                json(res, 202, { ok: true, job });
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
        }
    }), 'judge: cards create');
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix', path: PREFIX,
        handler: async (req, res) => {
            const rest = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(PREFIX.length + 1).split('/');
            const id = decodeURIComponent(rest[0] || ''); const action = rest[1] || '';
            if (!/^card-[a-z0-9]+$/i.test(id)) { json(res, 400, { ok: false, error: '任务 id 不合法' }); return; }
            const dir = path.join(dirRoot(), id);
            if (!id) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            const readJob = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8')); } catch { return null; } };
            if (!action && req.method === 'GET') { const job = readJob(); if (!job) json(res, 404, { ok: false, error: '任务不存在' }); else json(res, 200, { ok: true, job }); return; }
            if (!action && req.method === 'DELETE') {
                const existing = readJob();
                if (!existing) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
                const running = ['running', 'queued'].includes(existing.status);
                const child = activeChildren.get(id);
                if (running) {
                    discardedIds.add(id);
                    if (child) {
                        try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
                        await new Promise((resolve) => {
                            if (child.exitCode !== null) { resolve(); return; }
                            let done = false; const finish = () => { if (!done) { done = true; resolve(); } };
                            child.once('close', finish);
                            setTimeout(finish, 3000);
                        });
                        activeChildren.delete(id);
                    }
                }
                fs.rmSync(dir, { recursive: true, force: true });
                json(res, 200, { ok: true, stopped: running });
                return;
            }
            if (action === 'cancel' && req.method === 'POST') {
                const existing = readJob();
                if (!existing) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
                if (!['running', 'queued'].includes(existing.status)) { json(res, 400, { ok: false, error: '任务不在运行中' }); return; }
                const child = activeChildren.get(id);
                if (!child) {
                    // 服务重启遗留的 running：没有可终止的进程，直接标为已取消
                    existing.status = 'cancelled'; existing.stage = '已取消'; existing.error = existing.error || '任务已取消（原进程已不存在）';
                    try { fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(existing, null, 2)); } catch { /* ignore */ }
                    json(res, 200, { ok: true, job: existing });
                    return;
                }
                cancelledIds.add(id);
                try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
                await new Promise((resolve) => {
                    let done = false; const finish = () => { if (!done) { done = true; resolve(); } };
                    child.once('close', finish);
                    setTimeout(() => { if (done) return; try { child.kill('SIGKILL'); } catch { /* ignore */ } setTimeout(finish, 400); }, 2500);
                });
                const updated = readJob() || existing;
                if (['running', 'queued'].includes(updated.status)) {
                    updated.status = 'cancelled'; updated.stage = '已取消'; updated.error = updated.error || '任务已取消';
                    try { fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(updated, null, 2)); } catch { /* ignore */ }
                }
                json(res, 200, { ok: true, job: updated });
                return;
            }
            if (action === 'download' && req.method === 'GET') {
                const job = readJob(); if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
                if (!['done', 'partial'].includes(job.status)) { json(res, 409, { ok: false, error: '答题卡尚未生成完成' }); return; }
                const resolved = mergedPdf(dir, id);
                if (resolved.error) { json(res, 500, { ok: false, error: resolved.error }); return; }
                const file = resolved.file; const stat = fs.statSync(file);
                res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${path.basename(file)}"`, 'content-length': stat.size, 'cache-control': 'no-store' });
                pipeStream(res, fs.createReadStream(file)); return;
            }
            json(res, 404, { ok: false, error: '未知操作' });
        }
    }), 'judge: cards get/download/delete');
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: PREFIX, method: 'GET', handler: async (req, res) => {
        json(res, 200, { ok: true, jobs: listCardJobs() });
    } }), 'judge: cards list');

    const adapter = {
        type: 'cards',
        dirOf: (job) => job?.dir || job?.out || path.join(dirRoot(), String(job?.id ?? '')),
        list: () => listCardJobs(),
        get: (id) => { const raw = readCardJobRaw(id); return raw ? enrichCardJob(raw) : null; },
        cancel: (id) => cancelCardJob(id),
        remove: (id) => removeCardJob(id),
        capabilities(job) {
            const status = normalizeJobStatus(job?.status);
            const done = status === 'done' || status === 'partial';
            return normalizeCapabilities({
                cancel: isUnfinishedJob(status),
                delete: true,
                artifacts: done,
                archive: done
            });
        }
    };
    return { PREFIX, adapter };
}
