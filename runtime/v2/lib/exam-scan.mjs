/**
 * 考试阅卷 · 答题卡扫描（E1–E9）。
 *
 * 作用域：<exam>/scans/<scanId>/{source.pdf, meta.json, out/{manifest.json,scan.log,pages,cells}, sheets.json}
 * 检测复用 vendor/gua-card-scan/preprocess.py（确定性几何检测）+ vendor/gua-judge/lib/sheets.py（切卷）。
 * 不写题库根。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import platform from '../../platform.cjs';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonBody } from './http-body.mjs';
import { readJsonFile } from './job-protocol.mjs';
import { writeJsonAtomic } from './job-protocol.mjs';
import {
    loadExam, saveExam, withExamMutex, examSubdir, audit, nowIso, isValidScanId, MAX_SCANS, UPLOAD_LIMIT
} from './exam-store.mjs';
import { fail, requireBy, refreshExam } from './exam-config.mjs';
import { readSheets } from './exam-view.mjs';
import { runningJobsOf } from './exam-jobs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCAN_VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-card-scan');
const JUDGE_VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-judge');
const SCAN_MODULES = ['numpy', 'scipy', 'PIL', 'pymupdf', 'zxingcpp'];

const sendJson = (res, status, value) => {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};

const activeScans = new Map(); // scanId → { child, timer }

function bankRootMismatch(exam) {
    const current = activeBankRoot();
    if (exam.bankRoot && path.resolve(exam.bankRoot) !== path.resolve(current)) {
        throw fail(409, 'bank-root-mismatch', '题库根已切换，本场考试绑定的题库与当前题库不一致', { examBankRoot: exam.bankRoot, currentBankRoot: current });
    }
}

function scanPython() {
    try { return platform.pythonBinWith(SCAN_MODULES); } catch { return null; }
}

function runtimeView() {
    const bin = scanPython();
    return { ok: Boolean(bin), ready: Boolean(bin), bin: bin || platform.pythonBin(), missingModules: bin ? [] : [...SCAN_MODULES] };
}

function scanDir(examId, scanId) { return examSubdir(examId, 'scans', scanId); }
function metaFile(examId, scanId) { return path.join(scanDir(examId, scanId), 'meta.json'); }

function readMeta(examId, scanId) {
    try { return JSON.parse(fs.readFileSync(metaFile(examId, scanId), 'utf8')); } catch { return null; }
}

function saveMeta(examId, scanId, meta) {
    writeJsonAtomic(metaFile(examId, scanId), meta);
}

function logTailOf(examId, scanId, lines = 30) {
    try {
        const raw = fs.readFileSync(path.join(scanDir(examId, scanId), 'out', 'scan.log'), 'utf8');
        return raw.split('\n').filter((line) => line.trim() !== '').slice(-lines).join('\n');
    } catch {
        const meta = readMeta(examId, scanId);
        return String(meta?.error ?? '');
    }
}

/** 单份扫描的实时派生：学生映射统计 + 判定计数。 */
function scanLiveView(exam, scan) {
    const scanId = scan.scanId;
    const sheets = readSheets(exam.id, scanId);
    const assignments = scan.assignments && typeof scan.assignments === 'object' ? scan.assignments : {};
    const roster = Array.isArray(exam.roster) ? exam.roster : [];
    const rosterMap = new Map(roster.map((row) => [String(row.studentNo), row]));
    let matched = 0;
    let assigned = 0;
    let unresolved = 0;
    for (const sheet of sheets) {
        const assignedRow = assignments[sheet.groupId];
        if (assignedRow && assignedRow.studentNo && (rosterMap.size === 0 || rosterMap.has(String(assignedRow.studentNo)))) {
            assigned += 1;
        } else if (sheet.studentRaw !== '' && (rosterMap.size === 0 || rosterMap.has(sheet.studentRaw))) {
            matched += 1;
        } else {
            unresolved += 1;
        }
    }
    const absent = roster.filter((row) => row.absent === true).length;
    let judged = 0;
    try {
        const judgmentsDir = examSubdir(exam.id, 'judging', 'judgments', scanId);
        const objectiveDir = examSubdir(exam.id, 'scores', 'objective', scanId);
        const manualDir = examSubdir(exam.id, 'manual', scanId);
        const judgedGroups = new Set();
        for (const name of (fs.existsSync(judgmentsDir) ? fs.readdirSync(judgmentsDir) : [])) {
            if (!name.endsWith('.json') || name.startsWith('_')) continue;
            const data = readJsonFile(path.join(judgmentsDir, name), null);
            const groupId = String(data?.meta?.group_id ?? name.replace(/\.json$/, ''));
            if (groupId) judgedGroups.add(groupId);
        }
        for (const name of (fs.existsSync(objectiveDir) ? fs.readdirSync(objectiveDir) : [])) {
            if (name.endsWith('.json')) judgedGroups.add(name.replace(/\.json$/, ''));
        }
        if (fs.existsSync(manualDir)) {
            for (const groupId of fs.readdirSync(manualDir)) {
                const groupDir = path.join(manualDir, groupId);
                try {
                    if (fs.statSync(groupDir).isDirectory() && fs.readdirSync(groupDir).some((name) => name.endsWith('.json'))) judgedGroups.add(groupId);
                } catch { /* ignore */ }
            }
        }
        judged = judgedGroups.size;
    } catch { judged = 0; }
    const meta = readMeta(exam.id, scanId) || {};
    const base = {
        scanId,
        filename: scan.filename ?? meta.filename ?? '',
        status: scan.status ?? meta.status ?? 'running',
        stage: scan.stage ?? meta.stage ?? '',
        pages: scan.pages ?? meta.pages ?? 0,
        cards: scan.cards ?? meta.cards ?? 0,
        students: scan.students ?? meta.students ?? 0,
        warnings: scan.warnings ?? meta.warnings ?? 0,
        sheetsCount: scan.sheetsCount ?? meta.sheetsCount ?? sheets.length,
        uploadedAt: scan.uploadedAt ?? meta.startedAt ?? null,
        finishedAt: scan.finishedAt ?? meta.finishedAt ?? null,
        error: scan.error ?? meta.error ?? null,
        by: scan.by ?? meta.by ?? '',
        roster: { matched, assigned, unresolved, absent },
        graded: { judged, total: scan.sheetsCount ?? meta.sheetsCount ?? sheets.length }
    };
    return { base, sheets };
}

function fillScanEntry(meta) {
    return {
        scanId: meta.scanId,
        filename: meta.filename,
        status: meta.status,
        stage: meta.stage,
        uploadedAt: meta.startedAt,
        finishedAt: meta.finishedAt ?? null,
        error: meta.error ?? null,
        by: meta.by ?? '',
        pages: meta.pages ?? 0,
        cards: meta.cards ?? 0,
        students: meta.students ?? 0,
        warnings: meta.warnings ?? 0,
        sheetsCount: meta.sheetsCount ?? 0
    };
}

async function updateScanInExam(examId, scanId, metaPatch) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) return;
        const meta = readMeta(examId, scanId);
        if (!meta) return;
        if (meta.status === 'cancelled' && metaPatch.status && metaPatch.status !== 'cancelled') return;
        Object.assign(meta, metaPatch);
        saveMeta(examId, scanId, meta);
        const list = Array.isArray(exam.scans) ? exam.scans : (exam.scans = []);
        const idx = list.findIndex((entry) => entry.scanId === scanId);
        const entry = { ...(list[idx] || { scanId }), ...fillScanEntry(meta), assignments: list[idx]?.assignments };
        if (idx >= 0) list[idx] = entry; else list.push(entry);
        refreshExam(exam);
        saveExam(exam);
    });
}

/* ------------------------------ 检测（后台） ------------------------------ */

function runSheets(manifestFile, sheetsFile) {
    return new Promise((resolve) => {
        const python = scanPython() || platform.pythonBin();
        let out = '';
        let child;
        try {
            child = spawn(python, [path.join(JUDGE_VENDOR, 'lib', 'sheets.py'), manifestFile, '-o', sheetsFile], { cwd: JUDGE_VENDOR, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            resolve({ code: -1, output: `启动 sheets.py 失败：${error?.message ?? error}` });
            return;
        }
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { out += chunk; });
        child.on('error', (error) => resolve({ code: -1, output: `${out}\n${error?.message ?? error}` }));
        child.on('close', (code) => resolve({ code, output: out }));
    });
}

function startExamScan(examId, scanId) {
    const dir = scanDir(examId, scanId);
    const source = path.join(dir, 'source.pdf');
    const outDir = path.join(dir, 'out');
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    const logFile = path.join(outDir, 'scan.log');
    let logBytes = 0;
    const appendLog = (text) => {
        try {
            if (logBytes > 128 * 1024) return;
            fs.appendFileSync(logFile, text);
            logBytes += text.length;
        } catch { /* ignore */ }
    };
    const python = scanPython();
    if (!python) {
        updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: '扫描运行环境未就绪', finishedAt: nowIso() });
        return;
    }
    const child = spawn(python, [path.join(SCAN_VENDOR, 'preprocess.py'), '--in', source, '--out', outDir, '--keep-pages'], { cwd: SCAN_VENDOR, stdio: ['ignore', 'pipe', 'pipe'] });
    const record = { child, timer: null };
    activeScans.set(scanId, record);
    child.stdout.on('data', (chunk) => { appendLog(chunk.toString()); });
    child.stderr.on('data', (chunk) => { appendLog(chunk.toString()); });
    record.timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, 600000);
    const finish = async (code, spawnError = null) => {
        if (record.timer) clearTimeout(record.timer);
        if (activeScans.get(scanId) === record) activeScans.delete(scanId);
        const metaNow = readMeta(examId, scanId);
        if (!metaNow || metaNow.status === 'cancelled') return;
        if (spawnError) {
            await updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: `启动检测失败：${String(spawnError?.message ?? spawnError).slice(0, 600)}`, finishedAt: nowIso() });
            return;
        }
        const manifestFile = path.join(outDir, 'manifest.json');
        if (code !== 0 || !fs.existsSync(manifestFile)) {
            const tail = (() => { try { return fs.readFileSync(logFile, 'utf8').slice(-1200); } catch { return ''; } })();
            await updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: tail || `检测脚本退出 ${code}`, finishedAt: nowIso() });
            return;
        }
        let manifest;
        try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (error) {
            await updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: `manifest.json 解析失败：${error?.message ?? error}`, finishedAt: nowIso() });
            return;
        }
        const sheetsFile = path.join(dir, 'sheets.json');
        const sheetRun = await runSheets(manifestFile, sheetsFile);
        if (sheetRun.code !== 0 || !fs.existsSync(sheetsFile)) {
            await updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: `切卷失败：${String(sheetRun.output || '').slice(-1000)}`, finishedAt: nowIso() });
            return;
        }
        let sheetsCount = 0;
        let students = 0;
        try {
            const sheets = JSON.parse(fs.readFileSync(sheetsFile, 'utf8'));
            sheetsCount = Array.isArray(sheets.sheets) ? sheets.sheets.length : 0;
            students = new Set((sheets.sheets || []).map((sheet) => sheet.student).filter((value) => value !== null && value !== undefined && String(value) !== '')).size;
        } catch { /* 计数失败不影响完成态 */ }
        const pages = Number.isFinite(Number(manifest.total)) ? Number(manifest.total) : (Array.isArray(manifest.pages) ? manifest.pages.length : 0);
        const cards = Array.isArray(manifest.cards) ? manifest.cards.length : 0;
        const warnings = (Array.isArray(manifest.pages) ? manifest.pages : []).filter((page) => page.ok !== true || (Array.isArray(page.reasons) && page.reasons.length > 0)).length;
        await updateScanInExam(examId, scanId, {
            status: 'done', stage: '完成', finishedAt: nowIso(), error: null,
            pages, cards, students: students || (Array.isArray(manifest.students) ? manifest.students.length : 0), warnings, sheetsCount
        });
    };
    child.on('error', (error) => { finish(-1, error); });
    child.on('close', (code) => { finish(code); });
}

/* ---------------------------------- E1 ---------------------------------- */

function receivePdf(req, target, limit) {
    return new Promise((resolve, reject) => {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const stream = fs.createWriteStream(target);
        const hash = crypto.createHash('sha256');
        let size = 0;
        let done = false;
        const abort = (error) => {
            if (done) return;
            done = true;
            try { stream.destroy(); } catch { /* ignore */ }
            try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
            reject(error);
        };
        stream.on('error', (error) => abort(error));
        req.on('error', (error) => abort(error));
        req.on('aborted', () => abort(fail(400, 'bad-body', '上传被中断')));
        req.on('data', (chunk) => {
            if (done) return;
            size += chunk.length;
            if (size > limit) {
                abort(fail(413, 'payload-too-large', '答题卡文件超过 100MB 上限'));
                try { req.destroy(); } catch { /* ignore */ }
                return;
            }
            hash.update(chunk);
            if (!stream.write(chunk)) {
                req.pause();
                stream.once('drain', () => req.resume());
            }
        });
        req.on('end', () => {
            if (done) return;
            stream.end();
        });
        stream.on('finish', () => {
            if (done) return;
            done = true;
            resolve({ size, sha256: hash.digest('hex') });
        });
    });
}

function sanitizeFilename(raw) {
    let name = String(raw ?? '').trim();
    try { name = decodeURIComponent(name); } catch { /* 保留原样 */ }
    name = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (name === '' || name.length > 120) return '';
    return name;
}

async function handleUpload(req, res, examId, url) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const by = String(url.searchParams.get('by') ?? '').trim();
        if (by === '' || by.length > 30) throw fail(400, 'missing-by', '缺少署名 by（1–30 字）');
        bankRootMismatch(exam);
        const layout = url.searchParams.get('layout') === null ? 'per-question' : String(url.searchParams.get('layout'));
        if (layout !== 'per-question') throw fail(400, 'layout-unsupported', '一期仅支持 layout=per-question');
        const filename = sanitizeFilename(url.searchParams.get('filename'));
        if (filename === '') throw fail(400, 'bad-filename', '缺少或非法文件名 filename');
        const rawType = String(req.headers['content-type'] || '').toLowerCase();
        if (!rawType.startsWith('application/pdf')) throw fail(400, 'bad-body', 'Content-Type 必须为 application/pdf');

        const derived = refreshExam(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        if (derived.status === 'grading') throw fail(409, 'job-active', '判分任务运行中，不能追加扫描', { status: derived.status });
        if (derived.status === 'graded') throw fail(409, 'graded-exists', '已完成判分；如需重新上传请先清除判分结果', { status: derived.status });
        if (derived.status === 'published') throw fail(409, 'state-conflict', '已发布的考试只读', { status: derived.status });
        if (!['keysLocked', 'scanReady'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '仅答案锁定后可上传答题卡', { status: derived.status });
        }
        if (derived.status === 'scanReady') {
            const hasRecords = derived.counts.judged > 0 || derived.counts.objectiveDone > 0 || derived.counts.manualResolved > 0
                || (derived.records?.judgments?.map?.size ?? 0) > 0 || (derived.records?.manuals?.size ?? 0) > 0;
            if (hasRecords) throw fail(409, 'graded-exists', '已存在判分/人工记录；如需追加扫描请先清除判分结果', { status: derived.status });
        }
        const scans = Array.isArray(exam.scans) ? exam.scans : (exam.scans = []);
        if (scans.length >= MAX_SCANS) throw fail(400, 'scan-limit', `每场考试最多 ${MAX_SCANS} 份扫描`);
        const runtime = runtimeView();
        if (!runtime.ok) throw fail(409, 'scan-runtime-missing', '扫描运行环境未就绪，请先在环境页安装依赖', { runtime });

        const scanId = `s-${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
        const dir = scanDir(examId, scanId);
        fs.mkdirSync(dir, { recursive: true });
        const part = path.join(dir, 'source.pdf.part');
        let uploaded;
        try {
            uploaded = await receivePdf(req, part, UPLOAD_LIMIT);
        } catch (error) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
            throw error;
        }
        if (uploaded.size === 0) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
            throw fail(400, 'bad-body', '上传文件为空');
        }
        const head = Buffer.alloc(8);
        const fd = fs.openSync(part, 'r');
        try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
        if (head.subarray(0, 5).toString('latin1') !== '%PDF-') {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
            throw fail(400, 'bad-body', '文件不是合法 PDF（缺少 %PDF- 头）');
        }
        fs.renameSync(part, path.join(dir, 'source.pdf'));
        const startedAt = nowIso();
        const meta = {
            scanId, filename, size: uploaded.size, sha256: uploaded.sha256, layout,
            status: 'running', stage: '检测版面', startedAt, finishedAt: null, error: null, by,
            pages: 0, cards: 0, students: 0, warnings: 0, sheetsCount: 0
        };
        saveMeta(examId, scanId, meta);
        scans.push({ ...fillScanEntry(meta), assignments: {} });
        audit(exam, by, 'scan.upload', `${filename}（${(uploaded.size / 1024).toFixed(0)} KB）`);
        refreshExam(exam);
        saveExam(exam);
        sendJson(res, 202, { ok: true, scan: { scanId, status: 'running', filename } });
        setImmediate(() => { try { startExamScan(examId, scanId); } catch (error) { updateScanInExam(examId, scanId, { status: 'failed', stage: '失败', error: String(error?.message ?? error), finishedAt: nowIso() }); } });
    });
}

/* ---------------------------------- E2 ---------------------------------- */

async function handleList(req, res, examId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const scans = (Array.isArray(exam.scans) ? exam.scans : []).map((scan) => scanLiveView(exam, scan).base);
    sendJson(res, 200, { ok: true, scans });
}

function findScan(exam, scanId) {
    return (Array.isArray(exam.scans) ? exam.scans : []).find((scan) => scan.scanId === scanId) || null;
}

/* ---------------------------------- E3 ---------------------------------- */

async function handleDetail(req, res, examId, scanId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const scan = findScan(exam, scanId);
    if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
    const { base } = scanLiveView(exam, scan);
    const meta = readMeta(examId, scanId) || {};
    const manifestStat = (() => {
        const file = path.join(scanDir(examId, scanId), 'out', 'manifest.json');
        try { return fs.statSync(file); } catch { return null; }
    })();
    sendJson(res, 200, {
        ok: true,
        scan: {
            ...base,
            layout: meta.layout || 'per-question',
            size: Number(meta.size) || (() => { try { return fs.statSync(path.join(scanDir(examId, scanId), 'source.pdf')).size; } catch { return 0; } })(),
            sha256: meta.sha256 ?? null,
            logTail: logTailOf(examId, scanId, 30),
            manifestReady: Boolean(manifestStat)
        }
    });
}

/* ---------------------------------- E4 ---------------------------------- */

async function handleManifest(req, res, examId, scanId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    if (!findScan(exam, scanId)) throw fail(404, 'scan-not-found', '扫描不存在');
    const file = path.join(scanDir(examId, scanId), 'out', 'manifest.json');
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw fail(404, 'manifest-not-found', '尚未生成 manifest'); }
    const rawPages = Array.isArray(manifest.pages) ? manifest.pages : [];
    const rawCards = Array.isArray(manifest.cards) ? manifest.cards : [];
    const pages = rawPages.map((page) => {
        const answer = page.answer && typeof page.answer === 'object' ? page.answer : {};
        return {
            page: String(page.page ?? ''),
            ok: page.ok === true,
            reasons: Array.isArray(page.reasons) ? page.reasons.map(String) : [],
            kind: String(page.kind ?? ''),
            no: page.no ?? null,
            cardIdx: page.card_idx ?? page.cardIdx ?? null,
            bankId: String(page.bank_id ?? page.bankId ?? ''),
            cellImg: String(answer.cell_img ?? page.cell_img ?? ''),
            studentId: page.student_id ?? page.studentId ?? null
        };
    });
    const cards = rawCards.map((card) => ({
        idx: card.idx ?? null,
        no: card.no ?? null,
        bankId: String(card.bank_id ?? card.bankId ?? ''),
        studentId: card.student_id ?? card.studentId ?? null,
        studentSource: String(card.student_source ?? card.studentSource ?? '')
    }));
    const students = Array.isArray(manifest.students)
        ? manifest.students.map(String)
        : [...new Set(cards.map((card) => card.studentId).filter((value) => value !== null && value !== undefined && String(value) !== '').map(String))];
    sendJson(res, 200, {
        ok: true,
        total: Number.isFinite(Number(manifest.total)) ? Number(manifest.total) : pages.length,
        okCount: Number.isFinite(Number(manifest.ok)) ? Number(manifest.ok) : pages.filter((page) => page.ok).length,
        students,
        pages,
        cards
    });
}

/* ---------------------------------- E5 ---------------------------------- */

const FILE_NAME_RE = /^[A-Za-z0-9._-]+\.(jpg|jpeg|png)$/;

async function handleFile(req, res, examId, scanId, kind, name) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    if (!findScan(exam, scanId)) throw fail(404, 'not-found', '扫描不存在');
    if (!['pages', 'cells'].includes(kind)) throw fail(404, 'not-found', '文件类型不支持');
    if (!FILE_NAME_RE.test(String(name ?? '')) || name.includes('..')) throw fail(404, 'not-found', '文件名不合法');
    const base = path.resolve(scanDir(examId, scanId), 'out', kind);
    const target = path.resolve(base, name);
    if (!target.startsWith(base + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        throw fail(404, 'not-found', '图片不存在');
    }
    const ext = path.extname(target).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
    const stat = fs.statSync(target);
    res.writeHead(200, { 'content-type': mime, 'content-length': stat.size, 'cache-control': 'private, max-age=60', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(target).pipe(res);
}

/* ---------------------------------- E6 ---------------------------------- */

async function handleSource(req, res, examId, scanId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const scan = findScan(exam, scanId);
    if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
    const file = path.join(scanDir(examId, scanId), 'source.pdf');
    if (!fs.existsSync(file)) throw fail(404, 'scan-not-found', '原始 PDF 不存在');
    const stat = fs.statSync(file);
    res.writeHead(200, {
        'content-type': 'application/pdf', 'content-length': stat.size,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(scan.filename || 'answer.pdf')}`,
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff'
    });
    fs.createReadStream(file).pipe(res);
}

/* ---------------------------------- E7 ---------------------------------- */

async function handleCancel(req, res, examId, scanId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const scan = findScan(exam, scanId);
        if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
        const body = await readJsonBody(req, { limit: 32 * 1024 });
        const by = requireBy(body || {});
        const meta = readMeta(examId, scanId);
        const status = scan.status ?? meta?.status;
        if (status !== 'running') throw fail(409, 'state-conflict', '只有检测中的扫描可以取消', { status });
        const active = activeScans.get(scanId);
        if (active?.child) {
            try { active.child.kill('SIGTERM'); } catch { /* ignore */ }
            setTimeout(() => { try { active.child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000).unref();
        }
        try { fs.rmSync(path.join(scanDir(examId, scanId), 'source.pdf.part'), { force: true }); } catch { /* ignore */ }
        const finishedAt = nowIso();
        if (meta) saveMeta(examId, scanId, { ...meta, status: 'cancelled', stage: '已取消', finishedAt, error: '已取消' });
        scan.status = 'cancelled'; scan.stage = '已取消'; scan.finishedAt = finishedAt; scan.error = '已取消';
        audit(exam, by, 'scan.cancel', scan.filename || scanId);
        refreshExam(exam);
        saveExam(exam);
        const view = meta ? { ...meta, status: 'cancelled' } : scan;
        sendJson(res, 200, { ok: true, scan: { ...scanLiveView(exam, scan).base, layout: view.layout || 'per-question' } });
    });
}

/* ---------------------------------- E8 ---------------------------------- */

async function handleStudents(req, res, examId, scanId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        bankRootMismatch(exam);
        const scan = findScan(exam, scanId);
        if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
        const derived = refreshExam(exam);
        if (derived.status !== 'scanReady') {
            throw fail(409, 'state-conflict', '仅扫描完成且未判分（scanReady）时可修改学生映射', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 128 * 1024 });
        const by = requireBy(body || {});
        const roster = Array.isArray(exam.roster) ? exam.roster : [];
        const rosterMap = new Map(roster.map((row) => [String(row.studentNo), row]));
        const sheets = readSheets(examId, scanId);
        const groupIds = new Set(sheets.map((sheet) => sheet.groupId));
        const mapping = body.mapping;
        const nextAssignments = { ...(scan.assignments && typeof scan.assignments === 'object' ? scan.assignments : {}) };
        const bad = [];
        if (mapping !== undefined) {
            if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw fail(400, 'bad-roster', 'mapping 必须是 { groupId: studentNo|null } 对象');
            const unknownGroups = Object.keys(mapping).filter((groupId) => !groupIds.has(groupId));
            if (unknownGroups.length > 0) throw fail(400, 'bad-roster', 'mapping 含不存在的 groupId', { unknownGroups });
            for (const [groupId, value] of Object.entries(mapping)) {
                if (value === null) {
                    delete nextAssignments[groupId];
                    continue;
                }
                const studentNo = typeof value === 'string' ? value.trim() : '';
                if (studentNo === '' || studentNo.length > 30 || !/^[A-Za-z0-9._-]+$/.test(studentNo)) {
                    bad.push({ groupId, studentNo: String(value ?? '') });
                    continue;
                }
                if (rosterMap.size > 0 && !rosterMap.has(studentNo)) {
                    bad.push({ groupId, studentNo });
                    continue;
                }
                nextAssignments[groupId] = { studentNo, by, at: nowIso() };
            }
        }
        let absentList = null;
        if (body.absent !== undefined) {
            if (!Array.isArray(body.absent)) throw fail(400, 'bad-roster', 'absent 必须是学号数组');
            absentList = new Set();
            for (const value of body.absent) {
                const studentNo = typeof value === 'string' ? value.trim() : '';
                if (studentNo === '' || studentNo.length > 30) throw fail(400, 'bad-roster', 'absent 含非法学号');
                if (rosterMap.size > 0 && !rosterMap.has(studentNo)) { bad.push({ studentNo }); continue; }
                absentList.add(studentNo);
            }
        }
        if (bad.length > 0) {
            throw fail(400, 'roster-unmatched', '存在不在名单内或非法的学号', { bad });
        }
        scan.assignments = nextAssignments;
        if (absentList !== null) {
            for (const row of roster) row.absent = absentList.has(String(row.studentNo));
        }
        audit(exam, by, 'scan.students', `${scanId} 映射 ${Object.keys(nextAssignments).length} 条${absentList !== null ? ` / 缺考 ${absentList.size}` : ''}`);
        const derivedAfter = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, {
            ok: true,
            roster: {
                matched: derivedAfter.sheetResolution.rosterStats.matchedStudents,
                assigned: derivedAfter.sheetResolution.rosterStats.assignedStudents,
                unresolved: derivedAfter.sheetResolution.rosterStats.unresolved,
                absent: derivedAfter.sheetResolution.rosterStats.absent
            },
            mapping: scan.assignments
        });
    });
}

/* ---------------------------------- E9 ---------------------------------- */

function hasGradingRecordsForScan(examId, scanId) {
    const hasFiles = (dir, filter = () => true) => {
        try { return fs.readdirSync(dir).some((name) => filter(name)); } catch { return false; }
    };
    if (hasFiles(examSubdir(examId, 'judging', 'judgments', scanId), (name) => name.endsWith('.json') && !name.startsWith('_'))) return true;
    if (hasFiles(examSubdir(examId, 'scores', 'objective', scanId), (name) => name.endsWith('.json'))) return true;
    try {
        const manualScan = examSubdir(examId, 'manual', scanId);
        for (const groupId of fs.readdirSync(manualScan)) {
            if (hasFiles(path.join(manualScan, groupId), (name) => name.endsWith('.json'))) return true;
        }
    } catch { /* 无人工目录 */ }
    return false;
}

async function handleDelete(req, res, examId, scanId, url) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        bankRootMismatch(exam);
        const scan = findScan(exam, scanId);
        if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
        const by = String(url.searchParams.get('by') ?? '').trim();
        if (by === '' || by.length > 30) throw fail(400, 'missing-by', '缺少署名 by（1–30 字）');
        const confirm = String(url.searchParams.get('confirm') ?? '');
        if (confirm !== scan.filename) throw fail(400, 'confirm-mismatch', '确认文本必须等于扫描文件名', { expected: scan.filename });
        const derived = refreshExam(exam);
        if (derived.status === 'grading') throw fail(409, 'job-active', '判分任务运行中，不能删除扫描', { status: derived.status });
        if (derived.status === 'graded') throw fail(409, 'graded-exists', '已判分的扫描不可删除，请先清除判分结果', { status: derived.status });
        if (derived.status === 'published') throw fail(409, 'state-conflict', '已发布的考试只读', { status: derived.status });
        if (!['keysLocked', 'scanReady'].includes(derived.status)) throw fail(409, 'state-conflict', '当前状态不可删除扫描', { status: derived.status });
        if (scan.status === 'running' || activeScans.has(scanId)) throw fail(409, 'job-active', '扫描检测运行中，请先取消', { status: scan.status });
        if (hasGradingRecordsForScan(examId, scanId)) throw fail(409, 'graded-exists', '该扫描已存在判分/人工记录，请先清除判分结果');
        const stamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
        const backupRel = path.join('backups', `${stamp}-scan-delete`, scanId);
        try {
            const dest = examSubdir(examId, backupRel);
            fs.mkdirSync(dest, { recursive: true });
            for (const name of ['meta.json', 'sheets.json']) {
                const src = path.join(scanDir(examId, scanId), name);
                if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dest, name));
            }
        } catch (error) {
            throw fail(500, 'backup-failed', `删除前备份失败：${error?.message ?? error}`);
        }
        try { fs.rmSync(scanDir(examId, scanId), { recursive: true, force: true }); } catch { /* ignore */ }
        exam.scans = (exam.scans || []).filter((entry) => entry.scanId !== scanId);
        audit(exam, by, 'scan.delete', `${scan.filename || scanId}`);
        const derivedAfter = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, removedScanId: scanId, backup: backupRel, exam, derived: { status: derivedAfter.status, counts: derivedAfter.counts, gates: derivedAfter.gates } });
    });
}

/* --------------------------------- 分派 --------------------------------- */

export async function routeExamScan(req, res, url, method, examId, tail) {
    if (!tail || tail[0] !== 'scans') return false;
    const rest = tail.slice(1);
    if (rest.length === 0) {
        if (method === 'GET') { await handleList(req, res, examId); return true; }
        if (method === 'POST') { await handleUpload(req, res, examId, url); return true; }
        throw fail(405, 'method-not-allowed', '只支持 GET/POST');
    }
    const scanId = rest[0];
    if (!isValidScanId(scanId)) throw fail(400, 'bad-id', '扫描 ID 不合法');
    if (rest.length === 1) {
        if (method === 'GET') { await handleDetail(req, res, examId, scanId); return true; }
        if (method === 'DELETE') { await handleDelete(req, res, examId, scanId, url); return true; }
        throw fail(405, 'method-not-allowed', '方法不支持');
    }
    const action = rest[1];
    if (rest.length === 2 && action === 'manifest') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleManifest(req, res, examId, scanId);
        return true;
    }
    if (rest.length === 2 && action === 'source.pdf') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleSource(req, res, examId, scanId);
        return true;
    }
    if (rest.length === 2 && action === 'cancel') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleCancel(req, res, examId, scanId);
        return true;
    }
    if (rest.length === 2 && action === 'students') {
        if (method !== 'PUT') throw fail(405, 'method-not-allowed', '只支持 PUT');
        await handleStudents(req, res, examId, scanId);
        return true;
    }
    if (rest.length === 4 && action === 'files') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleFile(req, res, examId, scanId, rest[2], rest[3]);
        return true;
    }
    throw fail(404, 'not-found', `没有这个扫描接口：${method} ${url.pathname}`);
}

export { scanPython, SCAN_MODULES, runtimeView as scanRuntimeView, sendJson as sendScanJson };
