/**
 * 统一识别任务接口（入库页唯一识别入口：整份 PDF / 整张图片 / 框选区域图片）。
 *
 * 设计口径：
 *   - 沿用 intake-recognize.mjs 的既有识别逻辑（预处理 → 统一提示词 → 外部视觉模型
 *     → 校验 → 本地切图/装配 q.tex），本模块只负责任务编排、持久化与路由；
 *   - 三种模式：pdf_full（整份 PDF）、image_full（整张图片）、selection（框选区域图片）；
 *     不再接收 Word/docx 等其它类型；
 *   - 识别通过校验并装配完成后，服务端直接把题目写入会话暂存（STG/TMP），
 *     任务结果携带 batchId / itemIds，前端无需再逐题提交草稿或暂存；
 *   - 任务落盘：<题库根>/工具箱/intake-jobs/<jobId>/job.json + work/（独立任务目录）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJsonBody, errorStatus, httpError } from './http-body.mjs';
import { activeBankRoot, localOrigin } from './bank-root.mjs';
import { writeJsonAtomic, normalizeJobStatus, isUnfinishedJob, normalizeCapabilities } from './job-protocol.mjs';
import { runPdfCoreRecognition, runImageCoreRecognition } from './intake-recognize.mjs';

const PREFIX = '/physics-bank-v2/intake';
const STORE_DIR = path.join('工具箱', 'intake-jobs');
const MAX_BYTES = 120 * 1024 * 1024;
const MODES = ['pdf_full', 'image_full', 'selection'];
const LOCAL_ROLES = ['stem', 'option', 'experiment', 'data'];

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
const nowIso = () => new Date().toISOString();
const jobIdOk = (id) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(id ?? '')) && !String(id).includes('..');

function safeName(name, fallback = 'source') {
    const value = path.basename(String(name || fallback)).replace(/[^\w.\-\u4e00-\u9fff]/g, '_');
    return (value || fallback).slice(0, 160);
}

function decodePayload(value, label) {
    if (typeof value !== 'string' || value.trim() === '') throw httpError(400, 'missing-file', `${label}：缺少文件数据`);
    const base64 = value.replace(/^data:[^,]+,/, '');
    if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) throw httpError(400, 'bad-file', `${label}：不是合法的 base64`);
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) throw httpError(400, 'empty-file', `${label}：数据为空`);
    return buffer;
}

function extOf(data, name = '', fallback = '.png') {
    const mime = /^data:image\/(png|jpeg|jpg|webp)/i.exec(String(data ?? ''));
    if (mime) return mime[1].toLowerCase() === 'jpeg' ? '.jpg' : `.${mime[1].toLowerCase()}`;
    if (/^data:application\/pdf/i.test(String(data ?? ''))) return '.pdf';
    const ext = path.extname(String(name ?? '')).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.webp', '.pdf'].includes(ext)) return ext;
    return fallback;
}

function writeInputFile(dir, base, ext, buffer) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${base}${ext}`);
    fs.writeFileSync(file, buffer);
    return file;
}

export function registerIntakeJobs(ctx) {
    const rootDir = () => path.join(activeBankRoot(), STORE_DIR);
    const dirOf = (job) => path.join(path.resolve(job?.bankRoot || activeBankRoot()), STORE_DIR, String(job?.id ?? ''));
    const jobs = new Map();
    const aborts = new Map();
    const authByJob = new Map(); // 仅内存保存创建请求的 Cookie，不落盘

    const normalizeJob = (raw, id) => {
        if (!raw || typeof raw !== 'object') return null;
        const jobId = String(raw.id || id || '');
        if (!jobIdOk(jobId)) return null;
        const progress = Number(raw.progress);
        return {
            ...raw,
            id: jobId,
            type: 'intake',
            mode: String(raw.mode ?? ''),
            bankRoot: path.resolve(raw.bankRoot || activeBankRoot()),
            status: normalizeJobStatus(raw.status),
            stage: String(raw.stage ?? ''),
            progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0,
            solveMissingAnswer: raw.solveMissingAnswer === true,
            problems: Array.isArray(raw.problems) ? raw.problems : [],
            validationIssues: Array.isArray(raw.validationIssues) ? raw.validationIssues : [],
            itemIds: Array.isArray(raw.itemIds) ? raw.itemIds : [],
            error: raw.error ?? null,
            createdAt: raw.createdAt ?? null,
            updatedAt: raw.updatedAt ?? raw.finishedAt ?? raw.createdAt ?? null,
            finishedAt: raw.finishedAt ?? null
        };
    };

    const save = (job) => {
        const plain = { ...job, type: 'intake', progress: Number(job.progress) || 0 };
        delete plain.abort;
        plain.bankRoot = path.resolve(job.bankRoot || activeBankRoot());
        plain.updatedAt = nowIso();
        if (['done', 'failed', 'cancelled'].includes(job.status) && !plain.finishedAt) plain.finishedAt = plain.updatedAt;
        try { writeJsonAtomic(path.join(dirOf(job), 'job.json'), plain); } catch { /* ignore */ }
        return job;
    };

    const setStage = (job, stage, progress) => { job.stage = stage; job.progress = progress; save(job); };

    const readStored = (id, root = rootDir()) => {
        if (!jobIdOk(id)) return null;
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(root, id, 'job.json'), 'utf8'));
            return normalizeJob(raw, id);
        } catch { return null; }
    };

    const recoverStaleJobs = () => {
        const root = rootDir();
        let names = [];
        try { names = fs.readdirSync(root); } catch { return; }
        for (const name of names) {
            if (!jobIdOk(name)) continue;
            const live = jobs.get(name);
            if (live && (live.status === 'queued' || live.status === 'running')) continue;
            const stored = readStored(name, root);
            if (!stored || stored.bankRoot !== path.resolve(activeBankRoot())) continue;
            if (stored.status !== 'queued' && stored.status !== 'running') continue;
            stored.status = 'failed';
            stored.stage = '应用重启中断';
            stored.error = stored.error || '应用重启中断，请重试';
            stored.finishedAt = nowIso();
            save(stored);
        }
    };

    const listStored = () => {
        recoverStaleJobs();
        const root = rootDir();
        const liveRoot = path.resolve(activeBankRoot());
        const merged = new Map();
        let names = [];
        try { names = fs.readdirSync(root); } catch { /* 尚无目录 */ }
        for (const name of names) {
            const stored = readStored(name, root);
            if (!stored || stored.bankRoot !== liveRoot) continue;
            const live = jobs.get(name);
            merged.set(name, live ? normalizeJob(live, name) : stored);
        }
        return [...merged.values()].sort((a, b) => String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
    };

    const getJob = (id) => {
        if (!jobIdOk(id)) return null;
        const live = jobs.get(id);
        if (live) return live;
        return readStored(id);
    };

    const removeJob = (id) => {
        const job = getJob(id);
        if (!job) return null;
        if (isUnfinishedJob(job.status)) throw Object.assign(new Error('任务进行中，无法删除'), { code: 'job-active', status: 409 });
        fs.rmSync(path.join(path.resolve(job.bankRoot || activeBankRoot()), STORE_DIR, job.id), { recursive: true, force: true });
        jobs.delete(id);
        authByJob.delete(id);
        return job;
    };

    const cancelJob = (id) => {
        const job = getJob(id);
        if (!job) return null;
        if (!isUnfinishedJob(job.status)) throw Object.assign(new Error('任务已结束，无法取消'), { code: 'job-not-cancelable', status: 409 });
        job.status = 'cancelled';
        job.stage = '已取消';
        job.error = job.error || '任务已取消';
        job.finishedAt = nowIso();
        aborts.get(id)?.abort();
        aborts.delete(id);
        save(job);
        jobs.delete(id);
        return job;
    };

    const retryJob = (id) => {
        const job = getJob(id);
        if (!job) return null;
        if (isUnfinishedJob(job.status)) throw Object.assign(new Error('任务进行中，无法重试'), { code: 'job-active', status: 409 });
        Object.assign(job, {
            status: 'queued', stage: '排队中', progress: 0, error: null,
            problems: [], validationIssues: [], itemIds: [], batchId: '', batchSource: null,
            candidateSheet: null, preprocess: null, candidateCount: 0,
            finishedAt: null, bankRoot: job.bankRoot || path.resolve(activeBankRoot())
        });
        jobs.set(id, job);
        save(job);
        setTimeout(() => void run(job), 0);
        return job;
    };

    const serializeProblem = (p) => ({
        id: p.id,
        title: p.title || '',
        type: p.type ?? null,
        typeFromModel: p.typeFromModel ?? null,
        answer: p.answer ?? null,
        analysis: p.analysis ?? null,
        solvedByAI: p.solvedByAI === true,
        confidence: p.confidence ?? null,
        warnings: Array.isArray(p.warnings) ? p.warnings : [],
        issues: Array.isArray(p.issues) ? p.issues : [],
        figures: (Array.isArray(p.figures) ? p.figures : []).map((f) => ({
            id: f.id, ref: f.ref ?? null, role: f.role ?? null, slot: f.slot ?? null,
            widthCm: f.widthCm ?? null, file: f.file ?? null, error: f.error ?? null
        })),
        qtex: p.qtex || ''
    });

    async function createStaging(job, items) {
        const origin = job.origin || '';
        if (origin === '') throw new Error('任务缺少本机服务地址');
        const headers = { 'content-type': 'application/json', accept: 'application/json' };
        const cookie = authByJob.get(job.id);
        if (cookie) headers.cookie = cookie;
        let response;
        try {
            response = await fetch(`${origin}/physics-bank/staging/batches`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    sessionId: job.sessionId || undefined,
                    source: { kind: job.mode, name: job.sourceName || job.name || '' },
                    items
                })
            });
        } catch (error) {
            throw new Error(`写入暂存失败：${String(error?.message ?? error)}`);
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) {
            throw new Error(`写入暂存失败：${data.message || data.error || `HTTP ${response.status}`}`);
        }
        return data;
    }

    async function executeJob(job, controller) {
        const dir = dirOf(job);
        const workDir = path.join(dir, 'work');
        fs.mkdirSync(workDir, { recursive: true });
        const solveMissingAnswer = job.solveMissingAnswer === true;
        const signal = controller.signal;
        const files = job.files || {};
        let core;
        if (job.mode === 'pdf_full') {
            if (!files.pdf || !fs.existsSync(files.pdf)) throw new Error('源 PDF 文件不存在');
            setStage(job, '渲染 PDF 并提取候选图', 12);
            core = await runPdfCoreRecognition({ pdfPath: files.pdf, providerId: job.providerId, workDir, solveMissingAnswer, signal });
        } else if (job.mode === 'image_full') {
            if (!files.image || !fs.existsSync(files.image)) throw new Error('源图片不存在');
            setStage(job, '版面分析与候选图裁切', 12);
            core = await runImageCoreRecognition({
                mode: 'image_full', workDir, providerId: job.providerId, imagePath: files.image,
                solveMissingAnswer, signal, sourceName: job.sourceName || job.name
            });
        } else if (job.mode === 'selection') {
            if (!Array.isArray(files.selection) || files.selection.length === 0) throw new Error('缺少框选区域图片');
            setStage(job, '整理框选输入并调用模型', 12);
            core = await runImageCoreRecognition({
                mode: 'selection', workDir, providerId: job.providerId,
                selectionImages: files.selection,
                localFigures: Array.isArray(files.localFigures) ? files.localFigures : [],
                solveMissingAnswer, signal, sourceName: job.sourceName || job.name
            });
        } else {
            throw new Error(`不支持的识别模式：${job.mode}`);
        }
        if (job.status === 'cancelled') return;
        setStage(job, '校验并装配 q.tex', 82);
        const { summary, problems } = core;
        const list = Array.isArray(problems) ? problems : [];
        job.promptVersion = summary?.promptVersion || job.promptVersion || '';
        job.preprocess = summary?.preprocess ?? null;
        job.candidateSheet = summary?.candidateSheet ?? null;
        job.candidateCount = summary?.candidateCount ?? 0;
        job.validationIssues = Array.isArray(summary?.validationIssues) ? summary.validationIssues : [];
        job.problems = list.map(serializeProblem);
        save(job);

        const errorIssues = job.validationIssues.filter((item) => item.level === 'error');
        const problemIssues = list.flatMap((p) => (Array.isArray(p.issues) ? p.issues : []).map((message) => ({ problemId: p.id, message })));
        if (errorIssues.length > 0 || problemIssues.length > 0) {
            const detail = [
                ...errorIssues.map((item) => `${item.code}: ${item.message}`),
                ...problemIssues.map((item) => `${item.problemId}: ${item.message}`)
            ].slice(0, 4).join('；');
            throw new Error(`识别结果校验未通过（${errorIssues.length + problemIssues.length} 项）：${detail}`);
        }
        if (list.length === 0) throw new Error('模型未识别出任何题目，未写入暂存');

        setStage(job, '写入暂存待确认', 90);
        const sourceName = job.sourceName || job.name || '';
        const items = [];
        for (const p of list) {
            const figures = [];
            for (const fig of p.figures || []) {
                if (!fig || !fig.file) continue;
                const abs = path.join(p.dir, fig.file);
                if (!fs.existsSync(abs)) continue;
                figures.push({ data: `data:image/png;base64,${fs.readFileSync(abs).toString('base64')}` });
            }
            const meta = {
                source: sourceName,
                answer: p.answer ?? '',
                analysis: p.analysis ?? ''
            };
            if (p.type) meta.type = p.type;
            if (p.solvedByAI === true) meta.answerSource = 'ai';
            items.push({
                tex: p.qtex,
                title: p.title || `${sourceName || '识别'} · ${p.id}`,
                meta,
                figures
            });
        }
        const created = await createStaging(job, items);
        if (job.status === 'cancelled') return;
        job.batchId = created.batch?.id || '';
        job.batchSource = created.batch?.source || { kind: job.mode, name: sourceName };
        job.itemIds = Array.isArray(created.items) ? created.items.map((item) => item.id).filter(Boolean) : [];
        if (!job.batchId) throw new Error('写入暂存成功但未返回批次编号');
        job.status = 'done';
        job.stage = '完成';
        job.progress = 100;
        job.finishedAt = nowIso();
        save(job);
    }

    async function run(job) {
        if (job.status === 'cancelled') return;
        const controller = new AbortController();
        aborts.set(job.id, controller);
        job.status = 'running';
        job.stage = job.stage && job.stage !== '排队中' ? job.stage : '准备输入';
        job.progress = Math.max(Number(job.progress) || 0, 3);
        save(job);
        try {
            await executeJob(job, controller);
            if (job.status !== 'cancelled' && job.status !== 'done') {
                job.status = 'done'; job.stage = '完成'; job.progress = 100; job.finishedAt = nowIso(); save(job);
            }
        } catch (error) {
            if (job.status !== 'cancelled') {
                job.status = 'failed';
                job.stage = '失败';
                job.error = String(error?.message ?? error).slice(0, 2000);
                job.finishedAt = nowIso();
                save(job);
            }
        } finally {
            aborts.delete(job.id);
            if (job.status !== 'queued' && job.status !== 'running') jobs.delete(job.id);
        }
    }

    function createJob(req, body) {
        const mode = String(body?.mode ?? '');
        if (!MODES.includes(mode)) throw httpError(400, 'bad-mode', `mode 必须是 ${MODES.join(' / ')}`);
        const providerId = String(body?.providerId ?? '').trim();
        if (!providerId) throw httpError(400, 'missing-provider', '请选择外部视觉模型');
        const id = `in-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
        const bankRoot = path.resolve(activeBankRoot());
        const dir = path.join(bankRoot, STORE_DIR, id);
        const sourceDir = path.join(dir, 'source');
        fs.mkdirSync(sourceDir, { recursive: true });

        const files = {};
        let name = safeName(body?.name || '', mode === 'pdf_full' ? 'document.pdf' : mode === 'image_full' ? 'image.png' : '框选区域');
        let sourceName = typeof body?.sourceName === 'string' && body.sourceName.trim() !== '' ? body.sourceName.trim() : name;

        if (mode === 'pdf_full') {
            const data = body?.data;
            const buffer = decodePayload(data, 'PDF 文件');
            if (!/\.pdf$/i.test(name)) name = `${name}.pdf`;
            files.pdf = writeInputFile(sourceDir, 'source', '.pdf', buffer);
        } else if (mode === 'image_full') {
            const data = body?.data;
            const buffer = decodePayload(data, '图片文件');
            const ext = extOf(data, name, '.png');
            if (!/\.(png|jpe?g|webp)$/i.test(name)) name = `${name}${ext === '.jpg' ? '.jpg' : '.png'}`;
            const realExt = extOf(data, name, '.png');
            files.image = writeInputFile(sourceDir, 'source', realExt, buffer);
        } else {
            const rawSel = Array.isArray(body?.selectionImages) ? body.selectionImages : [];
            if (rawSel.length === 0) throw httpError(400, 'missing-selection', '框选区域图片识别至少需要一张选区图');
            files.selection = rawSel.map((entry, index) => {
                const data = typeof entry === 'string' ? entry : entry?.data;
                const label = `选区图 ${index + 1}`;
                const buffer = decodePayload(data, label);
                const ext = extOf(data, typeof entry === 'object' ? entry?.name : '', '.png');
                return writeInputFile(sourceDir, `selection-${String(index + 1).padStart(2, '0')}`, ext, buffer);
            });
            const rawLocal = Array.isArray(body?.localFigures) ? body.localFigures : [];
            const used = new Set();
            files.localFigures = [];
            rawLocal.forEach((entry, index) => {
                if (!entry || typeof entry !== 'object') return;
                let figId = String(entry.id ?? `lf-${index + 1}`).trim();
                if (!/^[A-Za-z0-9_-]{1,40}$/.test(figId) || used.has(figId)) figId = `lf-${index + 1}`;
                while (used.has(figId)) figId = `lf-${index + 1}-${used.size + 1}`;
                used.add(figId);
                const role = LOCAL_ROLES.includes(entry.role) ? entry.role : 'stem';
                const slot = role === 'option' && /^[A-D]$/i.test(String(entry.slot ?? '')) ? String(entry.slot).toUpperCase() : null;
                const buffer = decodePayload(entry.data, `本地框选图 ${figId}`);
                const ext = extOf(entry.data, entry.name, '.png');
                const file = writeInputFile(sourceDir, `local-${String(index + 1).padStart(2, '0')}-${safeName(figId, 'fig')}`, ext, buffer);
                files.localFigures.push({ id: figId, role, slot, file });
            });
        }

        const now = nowIso();
        const job = {
            id, type: 'intake', mode, name, sourceName,
            providerId, solveMissingAnswer: body?.solveMissingAnswer === true,
            status: 'queued', stage: '排队中', progress: 0,
            origin: localOrigin(req), sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
            bankRoot, files, batchId: '', batchSource: null, itemIds: [],
            problems: [], validationIssues: [], error: null,
            createdAt: now, updatedAt: now, finishedAt: null
        };
        const cookie = req.headers?.cookie;
        if (cookie) authByJob.set(id, String(cookie));
        save(job);
        jobs.set(id, job);
        setTimeout(() => void run(job), 0);
        return job;
    }

    const view = (job) => ({
        id: job.id,
        type: 'intake',
        mode: job.mode,
        name: job.name,
        sourceName: job.sourceName,
        providerId: job.providerId || '',
        solveMissingAnswer: job.solveMissingAnswer === true,
        status: normalizeJobStatus(job.status),
        stage: job.stage,
        progress: job.progress,
        promptVersion: job.promptVersion || '',
        candidateSheet: job.candidateSheet ?? null,
        candidateCount: Number(job.candidateCount) || 0,
        preprocess: job.preprocess ?? null,
        validationIssues: job.validationIssues ?? [],
        problems: job.problems ?? [],
        batchId: job.batchId || '',
        batchSource: job.batchSource ?? null,
        itemIds: job.itemIds ?? [],
        error: job.error ?? null,
        createdAt: job.createdAt ?? null,
        updatedAt: job.updatedAt ?? null,
        finishedAt: job.finishedAt ?? null
    });

    const record = (job) => ({
        id: job.id,
        type: 'intake',
        toolId: 'intake',
        mode: job.mode,
        name: job.name,
        title: job.name || `统一识别 ${job.id}`,
        status: normalizeJobStatus(job.status),
        stage: job.stage,
        progress: job.progress,
        error: job.error ?? null,
        batchId: job.batchId || '',
        problemCount: Array.isArray(job.problems) ? job.problems.length : 0,
        createdAt: job.createdAt ?? null,
        updatedAt: job.updatedAt ?? job.finishedAt ?? job.createdAt ?? null,
        finishedAt: job.finishedAt ?? null
    });

    recoverStaleJobs();

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: `${PREFIX}/jobs`, method: 'POST',
        handler: async (req, res) => {
            try {
                const body = await readJsonBody(req, { limit: MAX_BYTES });
                const job = createJob(req, body);
                json(res, 202, { ok: true, job: view(job) });
            } catch (error) {
                const status = errorStatus(error, 400);
                json(res, status, { ok: false, code: error?.code ?? 'intake-job-failed', error: String(error?.message ?? error), message: String(error?.message ?? error) });
            }
        }
    }), 'intake-jobs: create');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: `${PREFIX}/jobs`, method: 'GET',
        handler: async (req, res) => {
            try {
                const jobsList = listStored().map(record);
                json(res, 200, { ok: true, jobs: jobsList, total: jobsList.length });
            } catch (error) {
                json(res, 500, { ok: false, code: 'intake-jobs-list-failed', error: String(error?.message ?? error) });
            }
        }
    }), 'intake-jobs: list');

    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix', path: `${PREFIX}/jobs`,
        handler: async (req, res) => {
            const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
            const rest = pathname.slice(`${PREFIX}/jobs/`.length).split('/').filter((part) => part !== '').map((part) => {
                try { return decodeURIComponent(part); } catch { return part; }
            });
            const id = rest[0] || '';
            const action = rest[1] || '';
            if (!jobIdOk(id)) { json(res, 404, { ok: false, code: 'job-not-found', error: '任务不存在' }); return; }
            try {
                if (req.method === 'POST' && action === 'retry') {
                    const job = retryJob(id);
                    if (!job) { json(res, 404, { ok: false, code: 'job-not-found', error: '任务不存在' }); return; }
                    json(res, 202, { ok: true, job: view(job) });
                    return;
                }
                if (req.method === 'POST' && action === 'cancel') {
                    const job = cancelJob(id);
                    if (!job) { json(res, 404, { ok: false, code: 'job-not-found', error: '任务不存在' }); return; }
                    json(res, 200, { ok: true, job: view(job) });
                    return;
                }
                if (req.method === 'DELETE' && action === '') {
                    const job = removeJob(id);
                    if (!job) { json(res, 404, { ok: false, code: 'job-not-found', error: '任务不存在' }); return; }
                    json(res, 200, { ok: true, removed: id });
                    return;
                }
                if (req.method !== 'GET' || action !== '') {
                    json(res, 405, { ok: false, code: 'method-not-allowed', error: '只支持 GET / DELETE，或 POST .../retry | .../cancel' });
                    return;
                }
                const job = getJob(id);
                if (!job) { json(res, 404, { ok: false, code: 'job-not-found', error: '任务不存在' }); return; }
                json(res, 200, { ok: true, job: view(job) });
            } catch (error) {
                json(res, errorStatus(error, 409), { ok: false, code: error?.code ?? 'intake-job-action-failed', error: String(error?.message ?? error), message: String(error?.message ?? error) });
            }
        }
    }), 'intake-jobs: get/retry/cancel/delete');

    const adapter = {
        type: 'intake',
        dirOf: (job) => dirOf(job),
        list: () => listStored().map(record),
        get: (id) => { const job = getJob(id); return job ? record(job) : null; },
        retry: (id) => { const job = retryJob(id); return job ? record(job) : null; },
        cancel: (id) => { const job = cancelJob(id); return job ? record(job) : null; },
        remove: (id) => removeJob(id),
        capabilities(job) {
            const status = normalizeJobStatus(job?.status);
            return normalizeCapabilities({
                cancel: isUnfinishedJob(status),
                retry: !isUnfinishedJob(status),
                delete: !isUnfinishedJob(status),
                reveal: true
            });
        }
    };
    return { PREFIX, adapter };
}
