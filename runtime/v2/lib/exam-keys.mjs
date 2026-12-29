/**
 * 考试阅卷 · 答案基准（D1–D7）：批量 AI 解析 → 复核编辑器 → 冻结 → 考试级锁定 → 解锁 → 回填题库。
 *
 * 作用域：全部读写落在 <exam>/keys/<bankId>/（draft.json / solution.json / answer_key.vN.json），
 * 回填（D6）是唯一写题库的入口，且默认 dryRun、显式 false 才落盘并先备份。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import platform from '../../platform.cjs';
import { activeBankRoot, localOrigin, internalHeaders } from './bank-root.mjs';
import { readJsonBody } from './http-body.mjs';
import { writeJsonAtomic } from './job-protocol.mjs';
import {
    loadExam, saveExam, withExamMutex, examSubdir, audit, nowIso, isValidBankId, isValidExamId
} from './exam-store.mjs';
import {
    fail, requireBy, refreshExam, keyRows
} from './exam-config.mjs';
import {
    renderHashOf, answerSourceOf, answerTextOf, analysisOf, readQtex,
    qtexAnswerApplied, qtexAnswerPresent, qtexAnalysisApplied
} from './exam-view.mjs';
import { isObjectiveType } from './exam-score.mjs';
import { solve as modelSolve } from './solve-draft.mjs';
import { readExternalStore } from './model-gateway.mjs';
import { createExamJob, runExamJob, runningJobsOf, persistJob } from './exam-jobs.mjs';
import { hasModelKey } from './exam-model.mjs';
import { repairQtexText } from '../../v1/lib/host/qtex-spec.cjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEY_VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-scoring-key');
const SOLVE_VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');
const PREFIX = '/physics-bank-v2/exams';

const py = () => platform.pythonBin();
const sendJson = (res, status, value) => {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};
const stamp = () => new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
const keysDir = (examId) => examSubdir(examId, 'keys');
const keyDir = (examId, bankId) => examSubdir(examId, 'keys', bankId);

function bankRootMismatch(exam) {
    const current = activeBankRoot();
    if (exam.bankRoot && path.resolve(exam.bankRoot) !== path.resolve(current)) {
        throw fail(409, 'bank-root-mismatch', '题库根已切换，本场考试绑定的题库与当前题库不一致', { examBankRoot: exam.bankRoot, currentBankRoot: current });
    }
}

function statusOf(exam) {
    return refreshExam(exam);
}

function requirePaper(exam) {
    if (!exam?.paper || !Array.isArray(exam.paper.ids) || exam.paper.ids.length === 0) {
        throw fail(409, 'state-conflict', '尚未绑定试卷', { status: statusOf(exam).status });
    }
    return exam.paper.ids;
}

function guideDerived(derived) {
    return {
        status: derived.status,
        artifactsFresh: derived.artifactsFresh,
        counts: derived.counts,
        gates: derived.gates
    };
}

function assertNotArchived(exam) {
    if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
}

function pickProvider() {
    const store = readExternalStore();
    const providers = Array.isArray(store?.providers) ? store.providers : [];
    return providers.find((entry) => entry && entry.enabled !== false && entry.apiKey) || providers.find((entry) => entry && entry.enabled !== false) || null;
}

/* --------------------------------- 子进程 --------------------------------- */

function runPy(args, { timeoutMs = 180000, cwd } = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(py(), args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            reject(fail(500, 'python-failed', `无法启动 Python：${error?.message ?? error}`));
            return;
        }
        let out = '';
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            reject(fail(500, 'python-failed', 'Python 脚本执行超时'));
        }, timeoutMs);
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { out += chunk; });
        child.on('error', (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(fail(500, 'python-failed', `无法启动 Python：${error?.message ?? error}`));
        });
        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) resolve(out);
            else reject(fail(500, 'python-failed', `Python 脚本失败（退出 ${code}）：${out.trim().slice(-800)}`));
        });
    });
}

/* ------------------------------ 解析草稿与 key ------------------------------ */

function readFigures(bankRoot, bankId) {
    const figDir = path.join(bankRoot, 'bank', bankId, 'fig');
    if (!fs.existsSync(figDir)) return [];
    return fs.readdirSync(figDir)
        .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
        .slice(0, 12)
        .map((name) => ({ data: fs.readFileSync(path.join(figDir, name)).toString('base64') }));
}

function metaType(bankRoot, bankId) {
    try {
        const meta = fs.readFileSync(path.join(bankRoot, 'bank', bankId, 'meta.yml'), 'utf8');
        const match = /^\s*type\s*:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(meta);
        return match ? match[1].trim() : '计算题';
    } catch { return '计算题'; }
}

function fixDraftId(examId, bankId) {
    const file = path.join(keyDir(examId, bankId), 'draft.json');
    if (!fs.existsSync(file)) return null;
    let draft;
    try { draft = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw fail(500, 'python-failed', 'draft.json 不是合法 JSON'); }
    if (draft.bank_id !== bankId) {
        draft.bank_id = bankId;
        writeJsonAtomic(file, draft);
    }
    return draft;
}

function draftPath(examId, bankId) { return path.join(keyDir(examId, bankId), 'draft.json'); }

/** 与 freeze.py structural_errors 同口径：结构性错误（小问数不符/没有小问）不可被 force 绕过。 */
function draftStructuralErrors(draft) {
    const subs = Array.isArray(draft?.subs) ? draft.subs : [];
    if (subs.length === 0) return ['没有小问'];
    const errs = [];
    const exp = Number(draft?.expected_subs) || 0;
    if (exp > 0 && subs.length !== exp) {
        if (subs.length < exp) errs.push(`小问数不符：题干有 ${exp} 问，基准只做了 ${subs.length} 问（缺的第几问见 warn）`);
        else errs.push(`小问数不符：题干有 ${exp} 问，基准拆出了 ${subs.length} 问（多出的多半是把一问拆成了几段）`);
    }
    if (errs.length === 0 && Number.isInteger(draft?.solution_subs) && draft.solution_subs > 1 && subs.length !== draft.solution_subs) {
        errs.push(`小问数不符：已有求解含 ${draft.solution_subs} 问，基准拆出 ${subs.length} 问`);
    }
    return errs;
}

function parseFreezeErrors(error) {
    const out = [];
    for (const raw of String(error?.message ?? error ?? '').split(/\r?\n/)) {
        const m = raw.match(/^\s*-\s+(.+)$/);
        if (m && m[1].trim()) out.push(m[1].trim());
    }
    return out;
}

function readDraftFile(file) {
    if (!fs.existsSync(file)) return null;
    try {
        const draft = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!draft || typeof draft !== 'object' || !Array.isArray(draft.subs)) throw new Error('缺少 subs');
        return draft;
    } catch (error) {
        throw fail(500, 'python-failed', `draft.json 不是合法草稿：${error?.message ?? error}`);
    }
}
function solutionPath(examId, bankId) { return path.join(keyDir(examId, bankId), 'solution.json'); }

function draftStatsOf(draft) {
    return {
        subs: Array.isArray(draft?.subs) ? draft.subs.length : 0,
        lines: (draft?.subs ?? []).reduce((sum, sub) => sum + (Array.isArray(sub.lines) ? sub.lines.length : 0), 0),
        points: (draft?.subs ?? []).reduce((sum, sub) => sum + (sub.lines ?? []).filter((line) => line && line.is_point).length, 0),
        warn: String(draft?.warn ?? '')
    };
}

function readFrozenMeta(examId, bankId) {
    const dir = keyDir(examId, bankId);
    let version = 0;
    try {
        const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
        if (Number.isInteger(Number(idx?.current)) && Number(idx.current) > 0) version = Number(idx.current);
    } catch { /* 无 index */ }
    let file = version > 0 ? path.join(dir, `answer_key.v${version}.json`) : null;
    if (!file || !fs.existsSync(file)) {
        const files = fs.existsSync(dir)
            ? fs.readdirSync(dir).filter((name) => /^answer_key\.v\d+\.json$/.test(name)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))
            : [];
        if (files.length === 0) return null;
        file = path.join(dir, files[0]);
    }
    try {
        const key = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { key, version: Number(key.version) || version, sha256: key.sha256 || null, keyFile: path.basename(file) };
    } catch {
        return null;
    }
}

async function solveOne(examId, bankId, { providerId, signal, noCache, onProgress }) {
    const bankRoot = activeBankRoot();
    const qtex = path.join(bankRoot, 'bank', bankId, 'q.tex');
    let tex;
    try { tex = fs.readFileSync(qtex, 'utf8'); } catch { throw new Error('题目源文件 q.tex 不存在'); }
    const figures = readFigures(bankRoot, bankId);
    const type = metaType(bankRoot, bankId);
    const solved = await modelSolve({ tex, type, providerId, figures, noCache: noCache === true }, { signal, onProgress });
    if (!solved?.result || typeof solved.result !== 'object') throw new Error('模型没有返回有效解析结果');
    solved.result.id = bankId;
    const dir = keyDir(examId, bankId);
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, 'solution.json'), solved.result);
    await runPy([path.join(KEY_VENDOR, 'scripts', 'split.py'), path.join(dir, 'solution.json'), '--qtex', qtex, '-o', draftPath(examId, bankId)], { timeoutMs: 120000 });
    const draft = fixDraftId(examId, bankId);
    if (!draft) throw new Error('split.py 没有产出 draft.json');
    return draftStatsOf(draft);
}

function writeTaskSnapshot(examId, job, extra = {}) {
    try {
        const dir = examSubdir(examId, 'keys', 'tasks');
        fs.mkdirSync(dir, { recursive: true });
        const task = {
            id: job.id,
            examId,
            bankId: Array.isArray(job.payload?.ids) && job.payload.ids.length === 0 ? '' : (Array.isArray(job.payload?.ids) && job.payload.ids.length === 1 ? job.payload.ids[0] : ''),
            bankIds: Array.isArray(job.payload?.ids) ? job.payload.ids : [],
            status: job.status,
            stage: job.stage,
            progress: Number(job.progress?.percent) || 0,
            stats: job.result ?? null,
            error: job.error ?? null,
            startedAt: job.createdAt ?? nowIso(),
            finishedAt: job.finishedAt ?? null,
            updatedAt: nowIso(),
            ...extra
        };
        writeJsonAtomic(path.join(dir, `${job.id}.json`), task);
    } catch { /* 快照失败不阻断任务 */ }
}

async function runKeysSolve(job, ctl, { examId, providerId, queued }) {
    const total = queued.length;
    const items = [];
    const itemPct = new Map();
    let done = 0;
    let failed = 0;
    let lastPersist = 0;
    const controller = new AbortController();
    ctl.onAbort(() => { try { controller.abort(); } catch { /* ignore */ } });

    const percentOf = () => Math.max(0, Math.min(99, Math.round(((done + [...itemPct.values()].reduce((a, b) => a + b, 0) / 100) / total) * 100)));
    const refresh = (stage, force = false) => {
        const now = Date.now();
        const percent = percentOf();
        if (!force && now - lastPersist < 700) return;
        lastPersist = now;
        const payload = { done, total, failed, items: [...items] };
        job.stage = stage;
        ctl.update({ percent, stage, result: payload });
        writeTaskSnapshot(examId, job, { stats: payload });
    };

    let cursor = 0;
    const worker = async () => {
        while (true) {
            if (ctl.isCancelled()) return;
            const index = cursor;
            cursor += 1;
            if (index >= queued.length) return;
            const bankId = queued[index];
            try {
                const stats = await solveOne(examId, bankId, {
                    providerId,
                    signal: controller.signal,
                    noCache: job.payload?.noCache === true,
                    onProgress: (next) => {
                        if (ctl.isCancelled()) return;
                        itemPct.set(bankId, Math.max(0, Math.min(100, Number(next?.percent) || 0)));
                        refresh(`解析 ${bankId}：${next?.stage ?? ''}`);
                    }
                });
                if (ctl.isCancelled()) return;
                itemPct.set(bankId, 100);
                done += 1;
                items.push({ bankId, status: 'done', stats });
                refresh(`已解析 ${done}/${total}`);
            } catch (error) {
                if (ctl.isCancelled()) return;
                itemPct.set(bankId, 100);
                done += 1;
                failed += 1;
                items.push({ bankId, status: 'failed', error: String(error?.message ?? error).slice(0, 400) });
                refresh(`解析失败 ${bankId}`);
            }
            refresh(`已处理 ${done}/${total}`, true);
        }
    };
    await Promise.all([worker(), worker()]);
    const result = { done, total, failed, items };
    if (ctl.isCancelled()) return { status: 'cancelled', stage: '已取消', error: '任务已取消', result };
    return { status: 'done', stage: '完成', result };
}

/* ---------------------------------- D1 ---------------------------------- */

async function handleSolve(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        const derived = statusOf(exam);
        if (derived.status !== 'paperReady') {
            throw fail(409, 'state-conflict', '只有卷、卡产物就绪（paperReady）后可批量解析答案', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const paperIds = requirePaper(exam);

        let requested = paperIds;
        if (body.ids !== undefined) {
            if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string' || !isValidBankId(id))) {
                throw fail(400, 'bad-ids', 'ids 必须是题号字符串数组');
            }
            const unknown = body.ids.filter((id) => !paperIds.includes(id));
            if (unknown.length > 0) throw fail(400, 'unknown-ids', '存在不属于本场试卷的题号', { unknown });
            requested = paperIds.filter((id) => body.ids.includes(id));
        }
        const active = runningJobsOf(examId, 'exam-keys');
        if (active.length > 0) throw fail(409, 'job-active', '已有批量解析任务在运行', { jobId: active[0].id, type: active[0].type });

        const queued = [];
        const skipped = [];
        for (const bankId of requested) {
            const dir = keyDir(examId, bankId);
            const hasKey = readFrozenMeta(examId, bankId) !== null;
            if (hasKey) { skipped.push({ bankId, reason: 'frozen' }); continue; }
            const hasSolution = fs.existsSync(path.join(dir, 'solution.json'));
            const hasDraft = fs.existsSync(path.join(dir, 'draft.json'));
            if (!body.force && hasSolution && hasDraft) { skipped.push({ bankId, reason: 'has-draft' }); continue; }
            queued.push(bankId);
        }
        if (queued.length === 0) throw fail(409, 'nothing-to-do', '没有需要解析的题目', { skipped });
        if (!hasModelKey() || !pickProvider()) throw fail(400, 'no-model-key', '尚未配置可用的外部模型 Key，无法解析答案');

        const provider = pickProvider();
        const job = createExamJob(examId, {
            type: 'exam-keys',
            title: `批量解析答案 · ${exam.title}`,
            payload: { by, ids: queued, force: body.force === true, noCache: body.noCache === true }
        });
        persistJob(job);
        writeTaskSnapshot(examId, job);
        runExamJob(job, (task, ctl) => runKeysSolve(task, ctl, { examId, providerId: provider.id, queued }));
        sendJson(res, 202, { ok: true, jobId: job.id, queued, skipped });
    });
}

/* ---------------------------------- D2 ---------------------------------- */

async function handleList(req, res, examId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const rows = keyRows(exam);
    const counts = {
        total: rows.length,
        unparsed: rows.filter((row) => row.state === 'unparsed').length,
        draft: rows.filter((row) => row.state === 'draft').length,
        frozen: rows.filter((row) => row.state === 'frozen').length
    };
    const jobs = readAllExamKeyJobs(examId);
    const live = runningJobsOf(examId, 'exam-keys')[0] || null;
    const latest = live || jobs[0] || null;
    const task = latest ? {
        jobId: latest.id,
        status: latest.status,
        done: Number(latest.result?.done) || 0,
        total: Number(latest.result?.total) || (Array.isArray(latest.payload?.ids) ? latest.payload.ids.length : 0),
        failed: Number(latest.result?.failed) || 0
    } : null;
    sendJson(res, 200, {
        ok: true,
        locked: exam.keys?.locked === true,
        lockedAt: exam.keys?.lockedAt ?? null,
        lockedBy: exam.keys?.lockedBy ?? null,
        lockVersion: Number(exam.keys?.lockVersion) || 0,
        counts,
        rows,
        task
    });
}

function readAllExamKeyJobs(examId) {
    return readJobsSorted(examId).filter((job) => job.type === 'exam-keys');
}

function readJobsSorted(examId) {
    try {
        const dir = examSubdir(examId, 'jobs');
        if (!fs.existsSync(dir)) return [];
        const out = [];
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.json')) continue;
            try { out.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); } catch { /* ignore */ }
        }
        return out.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    } catch { return []; }
}

/* ---------------------------------- D3 ---------------------------------- */

async function handleFreeze(req, res, examId, bankId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        if (!isValidBankId(bankId)) throw fail(400, 'bad-id', '题号不合法');
        const paperIds = requirePaper(exam);
        if (!paperIds.includes(bankId)) throw fail(404, 'key-not-found', '该题不属于本场试卷');
        const derived = statusOf(exam);
        if (derived.status !== 'paperReady') throw fail(409, 'state-conflict', '只有 paperReady 状态可冻结答案', { status: derived.status });
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const force = body.force === true;
        const activeJobs = runningJobsOf(examId, 'exam-keys');
        if (activeJobs.length > 0) throw fail(409, 'job-active', '批量解析任务运行中，请稍后再冻结', { jobId: activeJobs[0].id });

        const draftFile = draftPath(examId, bankId);
        if (!fs.existsSync(draftFile)) throw fail(409, 'no-draft', '该题尚无解析草稿（draft.json），请先 AI 解析');
        const existing = readFrozenMeta(examId, bankId);
        if (existing && !force) throw fail(409, 'key-frozen', '答案基准已冻结，如需重冻请传 force:true', { version: existing.version });
        const draft = readDraftFile(draftFile);
        const structural = draftStructuralErrors(draft);
        if (structural.length > 0) {
            throw fail(409, 'key-structural', `小问拆分异常，不能冻结：${structural[0]}`, { errors: structural, structural: true });
        }

        try {
            await runPy([path.join(KEY_VENDOR, 'scripts', 'freeze.py'), draftFile, '--by', by, ...(force ? ['--force'] : [])]);
        } catch (error) {
            const errors = parseFreezeErrors(error);
            throw fail(409, 'key-not-ready', errors.length ? `答案基准校验未通过（${errors.length} 处）：${errors[0]}` : `冻结失败：${error?.message ?? error}`, errors.length ? { errors } : undefined);
        }
        const after = readFrozenMeta(examId, bankId);
        if (!after) throw fail(500, 'python-failed', '冻结脚本未产出 answer_key.vN.json');
        const derivedAfter = refreshExam(exam);
        audit(exam, by, 'key.freeze', `${bankId} v${after.version}${force ? '（force）' : ''}`);
        saveExam(exam);
        sendJson(res, 200, {
            ok: true, bankId, frozen: true,
            version: after.version, sha256: after.sha256, keyFile: after.keyFile,
            derived: guideDerived(derivedAfter)
        });
    });
}

/* ---------------------------------- D8 ---------------------------------- */

async function handleResplit(req, res, examId, bankId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        if (!isValidBankId(bankId)) throw fail(400, 'bad-id', '题号不合法');
        const paperIds = requirePaper(exam);
        if (!paperIds.includes(bankId)) throw fail(404, 'key-not-found', '该题不属于本场试卷');
        const derived = statusOf(exam);
        if (derived.status !== 'paperReady') throw fail(409, 'state-conflict', '只有 paperReady 状态可按已有求解重拆', { status: derived.status });
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const activeJobs = runningJobsOf(examId, 'exam-keys');
        if (activeJobs.length > 0) throw fail(409, 'job-active', '批量解析任务运行中，请稍后再重拆', { jobId: activeJobs[0].id });

        const dir = keyDir(examId, bankId);
        const solFile = solutionPath(examId, bankId);
        if (!fs.existsSync(solFile)) throw fail(409, 'no-solution', '该题尚无 AI 求解结果（solution.json），请先解析');
        const frozen = readFrozenMeta(examId, bankId);
        if (frozen) throw fail(409, 'key-frozen', '答案基准已冻结，不能重拆草稿（需保持冻结版本不动）', { version: frozen.version });

        const draftFile = draftPath(examId, bankId);
        const oldDraft = readDraftFile(draftFile);
        if (oldDraft && oldDraft.state?.edited === true) {
            throw fail(409, 'draft-edited', '当前草稿有未冻结的人工编辑，重拆会覆盖这些改动；请先在复核器中确认/清空编辑状态');
        }
        let backupRel = null;
        if (draftFile && fs.existsSync(draftFile)) {
            backupRel = path.join('backups', `${stamp()}-resplit`, bankId);
            try {
                const dest = examSubdir(examId, backupRel);
                fs.mkdirSync(dest, { recursive: true });
                fs.copyFileSync(draftFile, path.join(dest, 'draft.json'));
            } catch (error) {
                throw fail(500, 'backup-failed', `重拆前备份草稿失败：${error?.message ?? error}`);
            }
        }
        const bankRoot = activeBankRoot();
        const qtex = path.join(bankRoot, 'bank', bankId, 'q.tex');
        if (!fs.existsSync(qtex)) throw fail(409, 'question-missing', '题目源文件 q.tex 不存在');
        const tmpFile = path.join(dir, `draft.resplit-${process.pid}-${Date.now()}.json`);
        let next = null;
        try {
            await runPy([path.join(KEY_VENDOR, 'scripts', 'split.py'), solFile, '--qtex', qtex, '-o', tmpFile], { timeoutMs: 120000 });
            if (!fs.existsSync(tmpFile)) throw fail(500, 'python-failed', '重拆没有产出 draft.json');
            try { next = JSON.parse(fs.readFileSync(tmpFile, 'utf8')); } catch { throw fail(500, 'python-failed', '重拆产出的 draft.json 不是合法 JSON'); }
            if (!next || !Array.isArray(next.subs) || next.subs.length === 0) throw fail(500, 'python-failed', '重拆结果没有小问');
            next.bank_id = bankId;
            writeJsonAtomic(draftFile, next);
        } finally {
            try { fs.rmSync(tmpFile, { force: true }); } catch { /* ignore */ }
        }
        const stats = draftStatsOf(next);
        const structural = draftStructuralErrors(next);
        const derivedAfter = refreshExam(exam);
        audit(exam, by, 'key.resplit', `${bankId} ${stats.subs} 问 / ${stats.lines} 行 / ${stats.points} 点${structural.length ? '（结构待修）' : ''}`);
        saveExam(exam);
        sendJson(res, 200, {
            ok: true, bankId, resplit: true,
            subs: stats.subs, lines: stats.lines, points: stats.points, warn: stats.warn,
            expectedSubs: next.expected_subs ?? null, solutionSubs: next.solution_subs ?? null,
            structural, backup: backupRel ? path.posix.join(backupRel, 'draft.json') : null,
            derived: guideDerived(derivedAfter)
        });
    });
}

/* ---------------------------------- D4 ---------------------------------- */

async function handleLock(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        const derived = statusOf(exam);
        if (derived.status !== 'paperReady') throw fail(409, 'state-conflict', '只有 paperReady 状态可锁定答案', { status: derived.status });
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const activeJobs = runningJobsOf(examId);
        if (activeJobs.length > 0) throw fail(409, 'job-active', '有任务运行中，暂不能锁定', { jobId: activeJobs[0].id, type: activeJobs[0].type });

        const paperIds = requirePaper(exam);
        const rows = keyRows(exam);
        const rowMap = new Map(rows.map((row) => [row.bankId, row]));
        const unfrozen = paperIds.filter((bankId) => !rowMap.get(bankId)?.frozen);
        if (unfrozen.length > 0) throw fail(409, 'keys-unfrozen', '尚有题目未冻结答案基准', { unfrozen });
        const missingAnswer = paperIds.filter((bankId) => {
            const row = rowMap.get(bankId);
            return row && isObjectiveType(row.type) && row.answerMissing;
        });
        if (missingAnswer.length > 0) throw fail(409, 'key-answer-missing', '客观题冻结基准缺少答案行', { bankIds: missingAnswer });

        const snapshot = paperIds.map((bankId) => {
            const row = rowMap.get(bankId);
            return {
                bankId,
                no: row.no,
                type: row.type,
                score: row.score,
                keyVersion: row.version,
                sha256: row.sha256,
                subs: Array.isArray(row.subsMax) ? row.subsMax.map((item) => ({ sub: String(item.sub), max: item.max })) : []
            };
        });
        const lockedAt = nowIso();
        exam.keys = exam.keys || { locked: false, lockedAt: null, lockedBy: null, lockVersion: 0, snapshot: [], history: [] };
        exam.keys.locked = true;
        exam.keys.lockedAt = lockedAt;
        exam.keys.lockedBy = by;
        exam.keys.lockVersion = (Number(exam.keys.lockVersion) || 0) + 1;
        exam.keys.snapshot = snapshot;
        if (!Array.isArray(exam.keys.history)) exam.keys.history = [];
        audit(exam, by, 'key.lock', `锁定 v${exam.keys.lockVersion} · ${snapshot.length} 题`);
        const derivedAfter = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, {
            ok: true, exam, derived: guideDerived(derivedAfter),
            locked: { lockedAt, lockedBy: by, lockVersion: exam.keys.lockVersion, snapshot }
        });
    });
}

/* ---------------------------------- D5 ---------------------------------- */

async function handleUnlock(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        const derived = statusOf(exam);
        if (derived.status !== 'keysLocked') {
            throw fail(409, 'state-conflict', '只有答案已锁定且尚未上传答题卡（keysLocked）时可解锁；已上传扫描请先删除扫描', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const reason = String(body.reason ?? '').trim();
        if (reason.length < 1 || reason.length > 200) throw fail(400, 'bad-request', '解锁原因必填（1–200 字）');
        const activeJobs = runningJobsOf(examId);
        if (activeJobs.length > 0) throw fail(409, 'job-active', '有任务运行中，暂不能解锁', { jobId: activeJobs[0].id, type: activeJobs[0].type });

        const oldSnapshot = Array.isArray(exam.keys?.snapshot) ? exam.keys.snapshot : [];
        const backupRel = path.join('backups', `${stamp()}-unlock`);
        try {
            fs.mkdirSync(examSubdir(examId, backupRel), { recursive: true });
            writeJsonAtomic(examSubdir(examId, backupRel, 'keys-snapshot.json'), {
                examId, lockedAt: exam.keys?.lockedAt ?? null, lockedBy: exam.keys?.lockedBy ?? null,
                lockVersion: Number(exam.keys?.lockVersion) || 0, snapshot: oldSnapshot
            });
        } catch (error) {
            throw fail(500, 'backup-failed', `解锁前备份快照失败：${error?.message ?? error}`);
        }
        const unlockedAt = nowIso();
        const prevLockedAt = exam.keys?.lockedAt ?? null;
        const prevLockedBy = exam.keys?.lockedBy ?? null;
        exam.keys.locked = false;
        exam.keys.lockedAt = null;
        exam.keys.lockedBy = null;
        exam.keys.snapshot = [];
        if (!Array.isArray(exam.keys.history)) exam.keys.history = [];
        exam.keys.history.push({
            snapshot: oldSnapshot,
            lockVersion: Number(exam.keys.lockVersion) || 0,
            lockedAt: prevLockedAt,
            lockedBy: prevLockedBy,
            unlockedAt, unlockedBy: by, reason
        });
        while (exam.keys.history.length > 5) exam.keys.history.shift();
        audit(exam, by, 'key.unlock', reason.slice(0, 200));
        const derivedAfter = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, exam, derived: guideDerived(derivedAfter), backup: backupRel });
    });
}

/* ---------------------------------- D6 ---------------------------------- */

async function markAiAnswerSource(req, bankId) {
    try {
        const response = await fetch(`${localOrigin(req)}/physics-bank/items/update`, {
            method: 'POST',
            headers: internalHeaders(req, { 'content-type': 'application/json' }),
            body: JSON.stringify({ ids: [bankId], patch: { answerSource: 'ai' } }),
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) return false;
        const data = await response.json().catch(() => null);
        return data?.ok === true;
    } catch { return false; }
}

/**
 * 回填核心（D6 与 G2 发布共用）：不做互斥/门禁/审计/落盘，调用方负责。
 * 返回 { rows, summary }；dryRun 默认 true。
 */
export async function backfillAnswers(exam, { ids, includeHuman = false, dryRun = true, req } = {}) {
    const examId = exam.id;
    const bankRoot = activeBankRoot();
    const plan = [];
    const rows = [];
    for (const bankId of ids) {
        const solution = solutionPath(examId, bankId);
        if (!fs.existsSync(solution)) {
            rows.push({ bankId, action: 'error', ok: false, reason: 'no-solution', files: [], backup: null });
            continue;
        }
        const answerSource = answerSourceOf(bankRoot, bankId);
        const tex = readQtex(bankRoot, bankId);
        if (answerSource === 'human' && tex !== null) {
            const hasAnswer = Boolean(answerTextOf(bankRoot, bankId)) || qtexAnswerPresent(tex);
            let solJiexi = '';
            let solAnalysis = '';
            try {
                const sol = JSON.parse(fs.readFileSync(solution, 'utf8'));
                solJiexi = String(sol?.tex_jiexi ?? '').trim();
                solAnalysis = String(sol?.analysis ?? '').trim();
            } catch { /* solution 读取失败时按缺解析兜底 */ }
            const metaAnalysis = analysisOf(bankRoot, bankId);
            const analysisComplete = Boolean(metaAnalysis) && (qtexAnalysisApplied(tex) || !solJiexi);
            const canFillAnalysis = Boolean(solJiexi || solAnalysis);
            if (hasAnswer && !analysisComplete && canFillAnalysis) {
                // 人工只填了答案、缺解析：只补解析（保留人工答案），回填后来源改标 AI。
                plan.push({ bankId, solution, answerSource, analysisOnly: true });
                rows.push({ bankId, action: 'update', ok: true, mode: 'analysis-only', reason: 'analysis-missing', files: ['q.tex', 'meta.yml'], backup: null, answerSource: answerSource || null, answerSourceTarget: 'ai' });
                continue;
            }
            if (!includeHuman) {
                rows.push({ bankId, action: 'skip', ok: true, reason: 'human-source', files: [], backup: null });
                continue;
            }
        }
        if (tex === null) {
            rows.push({ bankId, action: 'error', ok: false, reason: 'question-missing', files: [], backup: null });
            continue;
        }
        if (qtexAnswerApplied(tex)) {
            rows.push({ bankId, action: 'skip', ok: true, reason: 'already-applied', files: [], backup: null });
            continue;
        }
        plan.push({ bankId, solution, answerSource, analysisOnly: false });
        rows.push({ bankId, action: 'update', ok: true, files: ['q.tex', 'meta.yml'], backup: null, answerSource: answerSource || null });
    }

    let backupRel = null;
    if (!dryRun && plan.length > 0) {
        backupRel = path.join('backups', `${stamp()}-backfill`);
        try {
            for (const item of plan) {
                const dest = examSubdir(examId, backupRel, item.bankId);
                fs.mkdirSync(dest, { recursive: true });
                const srcDir = path.join(bankRoot, 'bank', item.bankId);
                for (const name of ['q.tex', 'meta.yml']) {
                    if (fs.existsSync(path.join(srcDir, name))) fs.copyFileSync(path.join(srcDir, name), path.join(dest, name));
                }
            }
        } catch (error) {
            throw fail(500, 'backup-failed', `回填前备份失败，已中止（未写题库）：${error?.message ?? error}`);
        }
        for (const item of plan) {
            const row = rows.find((entry) => entry.bankId === item.bankId && entry.action === 'update');
            const targetDir = path.join(bankRoot, 'bank', item.bankId);
            try {
                const applyArgs = [path.join(SOLVE_VENDOR, 'scripts', 'apply.py'), targetDir, item.solution];
                if (item.analysisOnly) applyArgs.push('--analysis-only');
                await runPy(applyArgs, { timeoutMs: 180000 });
                // 回填写回后规范自检 + 无损自动修复（在重算指纹前执行；异常静默降级，不阻断回填）
                try {
                    const qfile = path.join(targetDir, 'q.tex');
                    if (fs.existsSync(qfile)) {
                        const repaired = repairQtexText(fs.readFileSync(qfile));
                        if (repaired.changed) fs.writeFileSync(qfile, repaired.tex, 'utf8');
                        if (row) {
                            row.specFixed = repaired.specFixed;
                            row.specWarnings = repaired.specWarnings;
                        }
                    }
                } catch { /* 规范检查异常不影响回填 */ }
                // 仅补解析的行：人工答案保留，但来源按要求改标 AI；普通 includeHuman 覆盖仍保留 human 标记。
                const shouldMarkAi = item.analysisOnly || item.answerSource !== 'human';
                const marked = shouldMarkAi ? await markAiAnswerSource(req, item.bankId) : false;
                if (row) {
                    row.backup = path.join(backupRel, item.bankId);
                    row.answerSourceUpdated = marked;
                    if (item.analysisOnly && marked) row.answerSource = 'ai';
                }
            } catch (error) {
                if (row) {
                    row.ok = false;
                    row.action = 'error';
                    row.reason = String(error?.message ?? error).slice(0, 400);
                    row.backup = path.join(backupRel, item.bankId);
                }
            }
        }
    }

    const summary = {
        update: rows.filter((row) => row.action === 'update' && row.ok).length,
        skip: rows.filter((row) => row.action === 'skip').length,
        error: rows.filter((row) => row.action === 'error' || row.ok === false).length,
        backup: backupRel
    };
    return { rows, summary };
}

async function handleBackfill(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derived = statusOf(exam);
        if (derived.status === 'published') throw fail(409, 'published-readonly', '已发布的考试只读');
        if (!['keysLocked', 'scanReady', 'graded'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '仅答案锁定后（keysLocked/scanReady/graded）可回填题库', { status: derived.status });
        }
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const dryRun = body.dryRun !== false;
        const includeHuman = body.includeHuman === true;
        const paperIds = requirePaper(exam);
        let ids = paperIds;
        if (body.ids !== undefined) {
            if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string' || !isValidBankId(id))) {
                throw fail(400, 'bad-ids', 'ids 必须是题号字符串数组');
            }
            const unknown = body.ids.filter((id) => !paperIds.includes(id));
            if (unknown.length > 0) throw fail(400, 'unknown-ids', '存在不属于本场试卷的题号', { unknown });
            ids = paperIds.filter((id) => body.ids.includes(id));
        }
        const activeJobs = runningJobsOf(examId);
        if (activeJobs.length > 0) throw fail(409, 'job-active', '有任务运行中，暂不能回填', { jobId: activeJobs[0].id, type: activeJobs[0].type });

        const { rows, summary } = await backfillAnswers(exam, { ids, includeHuman, dryRun, req });
        if (!dryRun) {
            exam.backfill = { at: nowIso(), by, rows };
            audit(exam, by, 'key.backfill', `回填 ${summary.update} 题 / 跳过 ${summary.skip} / 错误 ${summary.error}`);
            refreshExam(exam);
            saveExam(exam);
        }
        sendJson(res, 200, { ok: true, dryRun, rows, summary });
    });
}

/* ---------------------------------- D7 ---------------------------------- */

const editor = { child: null, examId: null, base: '', port: 0, url: '' };
let editorExitHook = false;

function stopEditor() {
    if (editor.child) {
        try { editor.child.kill('SIGTERM'); } catch { /* 已退出 */ }
    }
    editor.child = null;
    editor.examId = null;
    editor.base = '';
    editor.port = 0;
    editor.url = '';
}

function editorAlive() {
    return Boolean(editor.child && editor.examId && editor.base && editor.child.exitCode === null && !editor.child.killed);
}

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

async function waitReady(base, timeoutMs = 5000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        try {
            const response = await fetch(`${base}/api/items`, { signal: AbortSignal.timeout(800) });
            if (response.ok) return true;
        } catch { /* 尚未就绪 */ }
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return false;
}

function editorUrlOf(examId) {
    return `${PREFIX}/${examId}/keys/editor/`;
}

async function handleEditorOpen(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        bankRootMismatch(exam);
        assertNotArchived(exam);
        const derived = statusOf(exam);
        if (['keysLocked', 'scanReady', 'grading', 'graded', 'published'].includes(derived.status)) {
            throw fail(409, 'keys-locked', '答案已锁定，请先解锁再复核', { status: derived.status });
        }
        if (derived.status !== 'paperReady') throw fail(409, 'state-conflict', '只有 paperReady 状态可打开复核编辑器', { status: derived.status });
        const body = await readJsonBody(req, { limit: 32 * 1024 });
        const by = requireBy(body || {});
        stopEditor();
        const keys = keysDir(examId);
        fs.mkdirSync(keys, { recursive: true });
        const port = await freePort();
        const base = `http://127.0.0.1:${port}`;
        let log = '';
        const child = spawn(py(), [path.join(KEY_VENDOR, 'scripts', 'keyserver.py'), '--keys', keys, '--port', String(port), '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', (chunk) => { log += chunk; });
        child.stderr.on('data', (chunk) => { log += chunk; });
        child.on('exit', () => {
            if (editor.child === child) {
                editor.child = null; editor.examId = null; editor.base = ''; editor.port = 0; editor.url = '';
            }
        });
        editor.child = child;
        editor.examId = examId;
        editor.base = base;
        editor.port = port;
        editor.url = editorUrlOf(examId);
        if (!editorExitHook) {
            editorExitHook = true;
            process.once('exit', () => { if (editor.child) { try { editor.child.kill(); } catch { /* ignore */ } } });
        }
        const ready = await waitReady(base, 5000);
        if (!ready) {
            const tail = log.slice(-500);
            stopEditor();
            throw fail(500, 'python-failed', `复核编辑器未在 5 秒内就绪：${tail || '无输出'}`);
        }
        audit(exam, by, 'key.editor.open', `${by}`);
        saveExam(exam);
        sendJson(res, 200, { ok: true, running: true, url: editorUrlOf(examId), port, examId });
    });
}

async function handleEditorStatus(req, res, examId) {
    const own = editorAlive() && editor.examId === examId;
    sendJson(res, 200, {
        ok: true,
        running: own,
        url: own ? editor.url : '',
        port: own ? editor.port : 0,
        examId: editorAlive() ? editor.examId : null
    });
}

async function handleEditorClose(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 32 * 1024 });
        const by = requireBy(body || {});
        const owned = editor.examId === examId;
        stopEditor();
        if (owned) {
            audit(exam, by, 'key.editor.close', by);
            saveExam(exam);
        }
        sendJson(res, 200, { ok: true, running: false });
    });
}

async function handleEditorProxy(req, res, examId, rest, url) {
    if (!editorAlive() || editor.examId !== examId) {
        throw fail(409, 'editor-not-open', '本场考试的复核编辑器尚未打开');
    }
    const basePath = `${PREFIX}/${examId}/keys/editor/`;
    const target = `${editor.base}/${rest}${url.search}`;
    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        body = Buffer.concat(chunks);
    }
    const headers = { accept: req.headers.accept || 'application/json' };
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    let upstream;
    try {
        upstream = await fetch(target, { method: req.method, headers, body });
    } catch (error) {
        throw fail(502, 'editor-proxy-failed', `复核编辑器代理失败：${error?.message ?? error}`);
    }
    let buffer = Buffer.from(await upstream.arrayBuffer());
    const type = upstream.headers.get('content-type') || 'application/octet-stream';
    if (rest === '' && type.includes('text/html')) {
        buffer = Buffer.from(buffer.toString('utf8').replace(/(["'])\/api\//g, `$1${basePath}api/`), 'utf8');
    }
    res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(buffer);
}

/* --------------------------------- 分派 --------------------------------- */

/**
 * D 组路由（tail 从 examId 之后开始）。命中返回 true，未命中返回 false。
 */
export async function routeExamKeys(req, res, url, method, examId, tail) {
    if (!tail || tail[0] !== 'keys') return false;
    const rest = tail.slice(1);
    if (rest.length === 0) {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleList(req, res, examId);
        return true;
    }
    if (rest[0] === 'solve') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleSolve(req, res, examId);
        return true;
    }
    if (rest[0] === 'lock') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleLock(req, res, examId);
        return true;
    }
    if (rest[0] === 'unlock') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleUnlock(req, res, examId);
        return true;
    }
    if (rest[0] === 'backfill') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleBackfill(req, res, examId);
        return true;
    }
    if (rest[0] === 'editor') {
        const sub = rest.slice(1);
        if (sub.length === 0 || (sub.length === 1 && sub[0] === '')) {
            await handleEditorProxy(req, res, examId, '', url);
            return true;
        }
        if (sub.length === 1 && sub[0] === 'open') {
            if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
            await handleEditorOpen(req, res, examId);
            return true;
        }
        if (sub.length === 1 && sub[0] === 'status') {
            if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
            await handleEditorStatus(req, res, examId);
            return true;
        }
        if (sub.length === 1 && sub[0] === 'close') {
            if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
            await handleEditorClose(req, res, examId);
            return true;
        }
        await handleEditorProxy(req, res, examId, sub.join('/'), url);
        return true;
    }
    if (rest.length === 2 && rest[0] !== undefined && rest[1] === 'resplit') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleResplit(req, res, examId, rest[0]);
        return true;
    }
    if (rest.length === 2 && rest[0] !== undefined && rest[1] === 'freeze') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleFreeze(req, res, examId, rest[0]);
        return true;
    }
    return false;
}

export function shutdownExamKeyEditor() {
    stopEditor();
}

export { PREFIX };
