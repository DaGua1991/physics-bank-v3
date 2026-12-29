/**
 * 考试阅卷 · 路由壳（/physics-bank-v2/exams）。
 *
 * 依据 docs/EXAM-GRADING-DEV-SPEC-20261225.md（v1.0 定稿）：
 *   - 单条 prefix 路由注册，内部按 method + 路径模板分派；
 *   - 只接受回环来源（LAN/公网由 server.cjs 与入口双拦截）；
 *   - 写请求统一要求 by（1–30 字）并带审计；按考试互斥串行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJsonBody, pipeStream, errorStatus } from './http-body.mjs';
import { activeBankRoot, isLoopbackRequest } from './bank-root.mjs';
import {
    loadExam, saveExam, withExamMutex, isValidExamId, isValidBankId, isValidScanId,
    examSubdir, audit, trashExam, listExamIds, readJobs, writeJob, nowIso,
    stateDir, examsRoot, UPLOAD_LIMIT
} from './exam-store.mjs';
import {
    fail, requireBy, createExamRecord, bindPaper, applyConfig, updateBasicInfo, applyRoster,
    configIssues, refreshExam, readBankIndex, questionMeta, scoreHintOf, validatePerQuestion,
    isConfigComplete
} from './exam-config.mjs';
import { computeDerived, questionRows, renderHashOf, readQtex, readKeyState } from './exam-view.mjs';
import { splitScore, isObjectiveType } from './exam-score.mjs';
import { hasModelKey } from './exam-model.mjs';
import { createExamJob, runExamJob, runningJobsOf, persistJob } from './exam-jobs.mjs';
import { runPaperExport, runCardsExport, artifactItems, ARTIFACT_KINDS } from './exam-export.mjs';
import { routeExamKeys } from './exam-keys.mjs';
import { routeExamScan } from './exam-scan.mjs';
import { routeExamGrade } from './exam-grade.mjs';
import { routeExamResults } from './exam-results.mjs';
import platform from '../../platform.cjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const PREFIX = '/physics-bank-v2/exams';
const SCAN_MODULES = ['numpy', 'scipy', 'PIL', 'pymupdf', 'zxingcpp'];

export function sendJson(res, status, value, extraHeaders = {}) {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders });
    res.end(JSON.stringify(value));
}

function sendError(res, error) {
    const status = errorStatus(error, 500);
    const body = { ok: false, code: typeof error?.code === 'string' ? error.code : 'internal', message: String(error?.message ?? error) };
    if (error?.details !== undefined) body.details = error.details;
    sendJson(res, status, body);
}

function bankRootMismatch(exam) {
    const current = activeBankRoot();
    if (exam.bankRoot && path.resolve(exam.bankRoot) !== path.resolve(current)) {
        throw fail(409, 'bank-root-mismatch', '题库根已切换，本场考试绑定的题库与当前题库不一致', { examBankRoot: exam.bankRoot, currentBankRoot: current });
    }
}

function guideDerived(derived) {
    return {
        status: derived.status,
        artifactsFresh: derived.artifactsFresh,
        counts: derived.counts,
        gates: derived.gates
    };
}

function warningsOf(exam, derived) {
    const warnings = [];
    if (exam.bankRoot && path.resolve(exam.bankRoot) !== path.resolve(activeBankRoot())) warnings.push('bank-root-changed');
    if (exam.artifacts?.paper && !derived.artifactsFresh.paper) warnings.push('artifacts-stale');
    if (exam.artifacts?.cards && !derived.artifactsFresh.cards) warnings.push('artifacts-stale');
    if ((exam.roster || []).length === 0) warnings.push('roster-empty');
    return [...new Set(warnings)];
}

function examSummary(exam) {
    const derived = refreshExam(exam);
    const res = derived.sheetResolution;
    const questions = derived.questions || [];
    return {
        id: exam.id,
        title: exam.title,
        status: derived.status,
        paperName: exam.paper?.paperName ?? null,
        examAt: exam.config?.examAt ?? null,
        durationMin: exam.config?.durationMin ?? null,
        totalScore: exam.config?.totalScore ?? 0,
        questionCount: questions.length,
        studentCount: res.rosterStats.present,
        progress: {
            frozen: derived.counts.keysFrozen,
            judged: derived.counts.judged,
            manualPending: derived.counts.manualPending,
            scanned: derived.counts.sheets
        },
        updatedAt: exam.updatedAt,
        publishedAt: exam.publish?.publishedAt ?? null
    };
}

/** 启动恢复：把无活跃子进程的 running 任务/扫描标记 failed（不出现永久 running）。 */
export function recoverExams(log = () => {}) {
    let touched = 0;
    for (const examId of listExamIds()) {
        try {
            let exam;
            try { exam = loadExam(examId); } catch { continue; }
            if (!exam) continue;
            let changed = false;
            for (const job of readJobs(examId)) {
                if (job.status === 'running' || job.status === 'queued') {
                    job.status = 'failed';
                    job.stage = '应用重启中断';
                    job.error = '应用重启中断，请重试';
                    job.finishedAt = nowIso();
                    job.updatedAt = nowIso();
                    writeJob(examId, job);
                    changed = true;
                }
            }
            for (const scan of Array.isArray(exam.scans) ? exam.scans : []) {
                if (!scan || !isValidScanId(scan.scanId)) continue;
                const metaFile = examSubdir(examId, 'scans', scan.scanId, 'meta.json');
                let meta = null;
                try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { meta = null; }
                if (meta && meta.status === 'running') {
                    meta.status = 'failed';
                    meta.stage = '应用重启中断';
                    meta.error = '应用重启中断，请重试';
                    meta.finishedAt = nowIso();
                    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
                    scan.status = 'failed';
                    scan.stage = '应用重启中断';
                    scan.error = '应用重启中断，请重试';
                    changed = true;
                }
            }
            for (const key of ['objective', 'ai']) {
                const g = exam.grading?.[key];
                if (g && (g.status === 'running' || g.status === 'queued')) {
                    g.status = 'failed';
                    g.updatedAt = nowIso();
                    changed = true;
                }
            }
            if (changed) {
                const derived = refreshExam(exam);
                exam.status = derived.status;
                saveExam(exam);
                touched += 1;
            }
        } catch (error) {
            log(`exam recover ${examId} failed: ${error?.message ?? error}`);
        }
    }
    return touched;
}

/* --------------------------------- 路由 --------------------------------- */

async function handleHealth(req, res) {
    const py = (() => {
        try { return platform.pythonBinWith(SCAN_MODULES); } catch { return null; }
    })();
    const tools = (() => {
        try {
            const proc = require('../../v1/lib/host/proc.cjs');
            const tc = proc.toolchain();
            return { xelatex: Boolean(tc.xelatex), gs: Boolean(tc.gs), zip: true };
        } catch { return { xelatex: false, gs: false, zip: true }; }
    })();
    let writable = true;
    try {
        fs.mkdirSync(examsRoot(), { recursive: true });
        fs.accessSync(examsRoot(), fs.constants.W_OK);
    } catch { writable = false; }
    sendJson(res, 200, {
        ok: true,
        stateRoot: stateDir(),
        examsDir: examsRoot(),
        writable,
        python: { ok: Boolean(py), bin: py || platform.pythonBin(), missingModules: py ? [] : [...SCAN_MODULES] },
        tools,
        modelKey: hasModelKey(),
        uploadLimit: UPLOAD_LIMIT
    });
}

async function handleList(req, res, url) {
    const statusFilter = String(url.searchParams.get('status') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const q = String(url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 40);
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
    const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0));
    const all = [];
    for (const examId of listExamIds()) {
        let exam;
        try { exam = loadExam(examId); } catch { continue; }
        if (!exam) continue;
        if (q && !String(exam.title).toLowerCase().includes(q)) continue;
        if (statusFilter.length > 0 && !statusFilter.includes(exam.status)) {
            // 允许用派生状态筛选（落盘状态可能滞后）
            const derived = refreshExam(exam);
            if (!statusFilter.includes(derived.status)) continue;
        }
        all.push(examSummary(exam));
    }
    all.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    sendJson(res, 200, { ok: true, total: all.length, exams: all.slice(offset, offset + limit), limit, offset });
}

async function handleCreate(req, res) {
    const body = await readJsonBody(req, { limit: 64 * 1024 });
    const exam = createExamRecord(body || {}, activeBankRoot());
    const derived = refreshExam(exam);
    saveExam(exam);
    sendJson(res, 201, { ok: true, exam, derived: guideDerived(derived) });
}

async function handleDetail(req, res, exam) {
    const derived = refreshExam(exam);
    sendJson(res, 200, {
        ok: true,
        exam,
        renderHash: derived.renderHash,
        derived: guideDerived(derived),
        warnings: warningsOf(exam, derived)
    });
}

async function handlePatch(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const derivedBefore = refreshExam(exam);
        const status = derivedBefore.status;
        const nonNote = ['title', 'examAt', 'durationMin', 'classId'].some((key) => body?.[key] !== undefined);
        if (status === 'published') throw fail(409, 'state-conflict', '已发布的考试不可修改基本信息（请先重开）', { status });
        if (status === 'grading' || status === 'graded') throw fail(409, 'state-conflict', '当前状态不可修改基本信息', { status });
        if (['keysLocked', 'scanReady'].includes(status) && nonNote) {
            throw fail(409, 'locked-readonly', '答案锁定后仅可修改备注 note（如需改标题请先解锁/删除扫描）', { status });
        }
        const { exam: updated } = updateBasicInfo(exam, body || {});
        const derived = refreshExam(updated);
        saveExam(updated);
        sendJson(res, 200, { ok: true, exam: updated, derived: guideDerived(derived) });
    }).catch((error) => sendError(res, error));
}

async function handleDelete(req, res, examId, url) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const by = requireBy({ by: url.searchParams.get('by') });
        const derived = refreshExam(exam);
        const status = derived.status;
        if (status === 'grading') throw fail(409, 'job-active', '判分任务运行中，不能删除考试', { status });
        if (derived.runningJobs.length > 0) throw fail(409, 'job-active', '有任务运行中，不能删除考试', { jobId: derived.runningJobs[0].id, type: derived.runningJobs[0].type });
        const confirm = url.searchParams.get('confirm');
        const force = url.searchParams.get('force') === '1';
        if (['paperReady', 'keysLocked', 'scanReady', 'graded', 'published', 'archived'].includes(status)) {
            if (confirm !== exam.title) throw fail(400, 'confirm-mismatch', '确认文本必须等于考试标题');
        }
        if (['published', 'archived'].includes(status) && !force) throw fail(409, 'state-conflict', '已发布/已归档的考试删除需同时传 force=1');
        audit(exam, by, 'exam.delete', `${exam.title}（${status}）`);
        saveExam(exam);
        const backup = trashExam(examId);
        sendJson(res, 200, { ok: true, removedId: examId, backup });
    }).catch((error) => sendError(res, error));
}

async function handleAudit(req, res, exam, url) {
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
    const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0));
    const entries = Array.isArray(exam.audit) ? [...exam.audit].reverse() : [];
    sendJson(res, 200, { ok: true, total: entries.length, entries: entries.slice(offset, offset + limit) });
}

async function handleBindPaper(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derivedBefore = refreshExam(exam);
        if (!['draft', 'configured', 'paperReady'].includes(derivedBefore.status)) {
            throw fail(409, 'state-conflict', '当前状态不可更换试卷', { status: derivedBefore.status });
        }
        const body = await readJsonBody(req, { limit: 256 * 1024 });
        const { exam: updated, paperNode } = bindPaper(exam, body || {}, activeBankRoot());
        const derived = refreshExam(updated);
        saveExam(updated);
        sendJson(res, 200, { ok: true, exam: updated, derived: guideDerived(derived), paperNode: paperNode ? { id: paperNode.id, name: paperNode.name } : null });
    }).catch((error) => sendError(res, error));
}

async function handleGetPaper(req, res, exam) {
    if (!exam.paper || !Array.isArray(exam.paper.ids)) throw fail(404, 'paper-not-found', '尚未绑定试卷');
    const bankRoot = activeBankRoot();
    const indexMap = readBankIndex(bankRoot);
    const per = new Map((exam.config?.perQuestion ?? []).map((item) => [item.bankId, item]));
    const questions = exam.paper.ids.map((bankId, i) => {
        const meta = questionMeta(bankRoot, bankId, indexMap);
        const p = per.get(bankId);
        const row = {
            bankId, no: p ? p.no : i + 1, type: p?.type || meta.type || '', track: meta.track || '',
            title: meta.title || '', source: meta.source || '',
            scoreHint: scoreHintOf(bankRoot, bankId),
            score: p && Number.isFinite(Number(p.score)) ? Number(p.score) : null
        };
        if (!meta.exists) row.missing = true;
        return row;
    });
    sendJson(res, 200, {
        ok: true,
        paper: {
            paperId: exam.paper.paperId, paperName: exam.paper.paperName, origin: exam.paper.origin,
            ids: exam.paper.ids, snapshotAt: exam.paper.snapshotAt
        },
        questions
    });
}

async function handlePutConfig(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derivedBefore = refreshExam(exam);
        if (!['draft', 'configured', 'paperReady'].includes(derivedBefore.status)) {
            throw fail(409, 'state-conflict', '当前状态不可修改试卷配置', { status: derivedBefore.status });
        }
        const body = await readJsonBody(req, { limit: 512 * 1024 });
        const { exam: updated, configVersion, renderHash, invalidated } = applyConfig(exam, body || {}, activeBankRoot());
        const derived = refreshExam(updated);
        saveExam(updated);
        sendJson(res, 200, { ok: true, exam: updated, derived: guideDerived(derived), configVersion, renderHash, invalidated });
    }).catch((error) => sendError(res, error));
}

async function handleConfigCheck(req, res, exam) {
    const derived = refreshExam(exam);
    const issues = configIssues(exam, derived, { bankRoot: activeBankRoot(), modelKey: hasModelKey() });
    sendJson(res, 200, {
        ok: true, totalScore: exam.config?.totalScore ?? 0, issues,
        derived: guideDerived(derived)
    });
}

async function handlePutRoster(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derivedBefore = refreshExam(exam);
        if (!['draft', 'configured', 'paperReady', 'keysLocked', 'scanReady'].includes(derivedBefore.status)) {
            throw fail(409, 'state-conflict', '当前状态不可修改名单', { status: derivedBefore.status });
        }
        const body = await readJsonBody(req, { limit: 256 * 1024 });
        const { roster, counts } = applyRoster(exam, body || {});
        const derived = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, roster, counts, derived: guideDerived(derived) });
    }).catch((error) => sendError(res, error));
}

/* ------------------------------ C 组：卷/卡产物 ------------------------------ */

function productJobActive(examId) {
    const jobs = runningJobsOf(examId).filter((job) => job.type === 'exam-export' || job.type === 'exam-cards');
    return jobs[0] || null;
}

async function handlePaperExport(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derived = refreshExam(exam);
        if (!['configured', 'paperReady'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '当前状态不可生成考试卷', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body);
        const activeJob = productJobActive(examId);
        if (activeJob) throw fail(409, 'job-active', '已有产物生成任务在运行', { jobId: activeJob.id, type: activeJob.type });
        if (!isConfigComplete(exam)) {
            const issues = configIssues(exam, derived, { bankRoot: activeBankRoot() }).filter((item) => item.level === 'error');
            throw fail(400, 'bad-config', '配置不完整，不能生成考试卷', { issues });
        }
        const rh = renderHashOf(exam);
        const existing = exam.artifacts?.paper;
        const fresh = existing && existing.renderHash === rh && existing.configVersion === exam.config.configVersion;
        if (fresh && body.regenerate !== true) {
            sendJson(res, 200, { ok: true, reused: true, artifact: existing });
            return;
        }
        const job = createExamJob(examId, { type: 'exam-export', title: `生成考试卷 · ${exam.title}`, payload: { by, printAnswer: body.printAnswer === true, regenerate: body.regenerate === true } });
        job.title = `生成考试卷 · ${exam.title}`;
        persistJob(job);
        runExamJob(job, runPaperExport);
        sendJson(res, 202, { ok: true, jobId: job.id });
    }).catch((error) => sendError(res, error));
}

async function handleCards(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derived = refreshExam(exam);
        if (!['configured', 'paperReady'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '当前状态不可生成答题卡', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body);
        const layout = body.layout === undefined ? 'per-question' : String(body.layout);
        if (layout !== 'per-question') throw fail(400, 'layout-unsupported', '一期仅支持 per-question（一题一卡）');
        const activeJob = productJobActive(examId);
        if (activeJob) throw fail(409, 'job-active', '已有产物生成任务在运行', { jobId: activeJob.id, type: activeJob.type });
        if (!isConfigComplete(exam)) {
            const issues = configIssues(exam, derived, { bankRoot: activeBankRoot() }).filter((item) => item.level === 'error');
            throw fail(400, 'bad-config', '配置不完整，不能生成答题卡', { issues });
        }
        const rh = renderHashOf(exam);
        const existing = exam.artifacts?.cards;
        const fresh = existing && existing.renderHash === rh && existing.configVersion === exam.config.configVersion;
        if (fresh && body.regenerate !== true) {
            sendJson(res, 200, { ok: true, reused: true, artifact: existing });
            return;
        }
        const payload = {
            by, layout,
            answer: body.answer === true,
            idGrid: body.idGrid, answerPages: body.answerPages, minAnswer: body.minAnswer, forceNext: body.forceNext === true,
            regenerate: body.regenerate === true
        };
        const job = createExamJob(examId, { type: 'exam-cards', title: `生成答题卡 · ${exam.title}`, payload });
        persistJob(job);
        runExamJob(job, runCardsExport);
        sendJson(res, 202, { ok: true, jobId: job.id });
    }).catch((error) => sendError(res, error));
}

async function handleArtifacts(req, res, exam) {
    sendJson(res, 200, { ok: true, items: artifactItems(exam) });
}

async function handleArtifactDownload(req, res, exam, artifactId) {
    if (!ARTIFACT_KINDS.has(artifactId)) throw fail(404, 'artifact-not-found', '产物不存在');
    const send = (file, name, mime) => {
        if (!file || !fs.existsSync(file)) throw fail(404, 'artifact-not-found', '产物不存在');
        const stat = fs.statSync(file);
        res.writeHead(200, {
            'content-type': mime, 'content-length': stat.size,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            'x-content-type-options': 'nosniff', 'cache-control': 'no-store'
        });
        pipeStream(res, fs.createReadStream(file));
    };
    if (artifactId === 'paper-pdf' || artifactId === 'paper-tex') {
        const paper = exam.artifacts?.paper;
        if (!paper) throw fail(404, 'artifact-not-found', '尚未生成考试卷');
        const dir = examSubdir(exam.id, 'exports', 'paper');
        if (artifactId === 'paper-pdf') return send(path.join(dir, paper.pdfName || ''), `${paper.name || exam.title}.pdf`, 'application/pdf');
        return send(path.join(dir, paper.zipName || 'project.zip'), `${exam.title}-tex.zip`, 'application/zip');
    }
    const cards = exam.artifacts?.cards;
    if (!cards || !cards.pdfName) throw fail(404, 'artifact-not-found', '尚未生成答题卡合集');
    const dir = examSubdir(exam.id, cards.cardsDir || '');
    return send(path.join(dir, cards.pdfName), '答题卡-合集.pdf', 'application/pdf');
}

/* ------------------------------- 进阶模块（延迟加载） ------------------------------- */

const lazy = {};
async function moduleOf(name) {
    if (!lazy[name]) lazy[name] = await import(`./${name}.mjs`);
    return lazy[name];
}

/** 主分派。 */
async function dispatch(req, res, url) {
    const method = String(req.method || 'GET').toUpperCase();
    const rest = url.pathname.slice(PREFIX.length).replace(/^\/+|\/+$/g, '');
    const parts = rest === '' ? [] : rest.split('/').map((part) => { try { return decodeURIComponent(part); } catch { return part; } });

    if (!isLoopbackRequest(req)) throw fail(403, 'local-only', '考试阅卷仅限本机 127.0.0.1 访问');
    if ((req.headers['content-type'] || '').includes('text/html')) throw fail(400, 'bad-request', '不支持的 content-type');

    if (parts.length === 0) {
        if (method === 'GET') return handleList(req, res, url);
        if (method === 'POST') return handleCreate(req, res);
        throw fail(405, 'method-not-allowed', '只支持 GET/POST');
    }
    if (parts.length === 1 && parts[0] === 'health') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        return handleHealth(req, res);
    }
    if (parts.length === 1 && parts[0] === 'runtime') {
        return handleHealth(req, res);
    }

    const examId = parts[0];
    if (!isValidExamId(examId)) throw fail(400, 'bad-id', '考试 ID 不合法');
    const tail = parts.slice(1);

    // 路由表（方法 + 剩余路径）
    const routeKey = `${method} ${tail.join('/')}`;

    // ---- A 组：详情 / 修改 / 删除 / 审计 ----
    if (tail.length === 0) {
        if (method === 'GET') {
            const exam = loadExam(examId);
            if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
            return handleDetail(req, res, exam);
        }
        if (method === 'PATCH') return handlePatch(req, res, examId);
        if (method === 'DELETE') return handleDelete(req, res, examId, url);
        throw fail(405, 'method-not-allowed', '方法不支持');
    }
    if (tail.length === 1 && tail[0] === 'audit') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '方法不支持');
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        return handleAudit(req, res, exam, url);
    }

    // ---- B 组：试卷 / 配置 / 名单 ----
    if (tail.length === 1 && tail[0] === 'paper') {
        if (method === 'GET') {
            const exam = loadExam(examId);
            if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
            return handleGetPaper(req, res, exam);
        }
        if (method === 'POST') return handleBindPaper(req, res, examId);
        throw fail(405, 'method-not-allowed', '方法不支持');
    }
    if (tail.length === 1 && tail[0] === 'config') {
        if (method !== 'PUT') throw fail(405, 'method-not-allowed', '方法不支持');
        return handlePutConfig(req, res, examId);
    }
    if (tail.length === 2 && tail[0] === 'config' && tail[1] === 'check') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '方法不支持');
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        return handleConfigCheck(req, res, exam);
    }
    if (tail.length === 1 && tail[0] === 'roster') {
        if (method !== 'PUT') throw fail(405, 'method-not-allowed', '方法不支持');
        return handlePutRoster(req, res, examId, req);
    }

    // ---- C 组：卷/卡产物 ----
    if (tail.length === 2 && tail[0] === 'paper' && tail[1] === 'export') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '方法不支持');
        return handlePaperExport(req, res, examId);
    }
    if (tail.length === 1 && tail[0] === 'cards') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '方法不支持');
        return handleCards(req, res, examId);
    }
    if (tail.length === 1 && tail[0] === 'artifacts') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '方法不支持');
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        return handleArtifacts(req, res, exam);
    }
    if (tail.length === 3 && tail[0] === 'artifacts' && tail[2] === 'download') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '方法不支持');
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        return handleArtifactDownload(req, res, exam, tail[1]);
    }

    // ---- D 组：答案解析 / 冻结 / 锁定 / 解锁 / 回填 / 复核编辑器 ----
    if (await routeExamKeys(req, res, url, method, examId, tail)) return undefined;

    // ---- E 组：答题卡扫描 / 学生核对 ----
    if (await routeExamScan(req, res, url, method, examId, tail)) return undefined;

    // ---- F 组：判分 / 人工阅卷 / 结果 ----
    if (await routeExamGrade(req, res, url, method, examId, tail)) return undefined;

    // ---- F 组续：结果聚合 / 人工阅卷队列 / 批量确认 ----
    if (await routeExamResults(req, res, url, method, examId, tail)) return undefined;

    // ---- 后续里程碑模块统一分派 ----
    for (const [name, fn] of Object.entries(EXTRA_HANDLERS)) {
        const handled = await fn({ req, res, url, method, examId, tail, routeKey });
        if (handled !== false) return undefined;
    }

    throw fail(404, 'not-found', `没有这个接口：${method} ${url.pathname}`);
}

/** 后续里程碑向此表登记 handler（按顺序尝试，返回 false 表示未命中）。 */
export const EXTRA_HANDLERS = [];

export function registerExams(ctx, options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => { if (typeof ctx.logger?.info === 'function') ctx.logger.info(message); };
    try { recoverExams(log); } catch (error) { log(`exams recover failed: ${error?.message ?? error}`); }
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix', path: PREFIX,
        handler: async (req, res) => {
            try {
                const url = new URL(req.url ?? '/', 'http://127.0.0.1');
                await dispatch(req, res, url);
            } catch (error) {
                if (!res.headersSent) {
                    sendError(res, error);
                } else {
                    try { res.end(); } catch { /* ignore */ }
                }
                if (!error?.status || error.status >= 500) log(`exams error: ${error?.stack ?? error}`);
            }
        }
    }), 'physics-bank-v2: exams');
    return { PREFIX };
}
