/**
 * 考试阅卷 · 判分（F1–F4、F9）。
 *
 * 依据 docs/EXAM-GRADING-DEV-SPEC-20261225.md：
 *   - F1 POST /:id/grade/objective 客观题转写 + 本地比对写 scores/objective/；
 *   - F2 POST /:id/grade/ai        主观题 AI 判分任务；
 *   - F3 GET  /:id/grade           判分进度/缺失/失败汇总；
 *   - F4 GET  /:id/grade/estimate  成本估算（仅参考）；
 *   - F9 DELETE /:id/grading       清除全部判分结果（先备份）。
 *
 * 复用 vendor/gua-judge/run.py all（prep→grade→verify），不修改 vendor 代码；
 * 客观题绝不采信模型 verdict，只取转写的 student_answer 走 exam-score.judgeObjective。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import platform from '../../platform.cjs';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonBody } from './http-body.mjs';
import { writeJsonAtomic, readJsonFile } from './job-protocol.mjs';
import {
    loadExam, saveExam, withExamMutex, examSubdir, audit, nowIso, isValidScanId, backupExamParts
} from './exam-store.mjs';
import { fail, requireBy, refreshExam } from './exam-config.mjs';
import {
    questionRows, readSheets, readKeyState, loadJudgments, doneScans, computeDerived
} from './exam-view.mjs';
import { judgeObjective, isObjectiveType, splitScore } from './exam-score.mjs';
import { modelKeyValue, hasModelKey } from './exam-model.mjs';
import { createExamJob, runExamJob, runningJobsOf, persistJob } from './exam-jobs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JUDGE_VENDOR = path.resolve(HERE, '..', 'vendor', 'gua-judge');

/** 仅作参考估算：单份缺失判定的默认 token 与 DeepSeek 官方人民币单价（元 / 百万 tokens）。 */
export const ESTIMATE = {
    promptTokens: 6000,
    completionTokens: 400,
    inputCnyPerM: 2,
    outputCnyPerM: 8
};

const sendJson = (res, status, value) => {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};

const stamp = () => new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
const py = () => platform.pythonBin();
const judgingDir = (examId) => examSubdir(examId, 'judging');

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

function redact(text, key) {
    let out = String(text ?? '');
    if (key) out = out.split(key).join('***');
    return out;
}

/** 选取目标扫描：done 扫描；给定 scanId 时校验存在且已完成。 */
function targetScans(exam, scanId) {
    const scans = doneScans(exam);
    if (scanId === undefined || scanId === null || scanId === '') return scans;
    if (!isValidScanId(String(scanId))) throw fail(400, 'bad-id', '扫描 ID 不合法');
    const entry = (Array.isArray(exam.scans) ? exam.scans : []).find((scan) => scan && scan.scanId === scanId);
    if (!entry) throw fail(404, 'scan-not-found', '扫描不存在');
    if (entry.status !== 'done') throw fail(409, 'state-conflict', '该扫描尚未检测完成', { scanId, status: entry.status });
    return scans.filter((scan) => scan.scanId === scanId);
}

function questionMapOf(exam) {
    return new Map(questionRows(exam).map((q) => [q.bankId, q]));
}

function requireGradingState(exam) {
    const derived = refreshExam(exam);
    if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
    if (derived.status === 'grading') {
        const running = runningJobsOf(exam.id);
        throw fail(409, 'job-active', '已有判分任务在运行', { jobId: running[0]?.id ?? null });
    }
    if (derived.status === 'published') throw fail(409, 'state-conflict', '已发布的考试只读', { status: derived.status });
    if (derived.status !== 'scanReady') {
        throw fail(409, 'state-conflict', '仅答题卡扫描完成且未判分（scanReady）时可发起判分', { status: derived.status });
    }
    return derived;
}

/* ------------------------------ 子进程执行 ------------------------------ */

function spawnRun(argv, { cwd, env, ctl, timeoutMs = 30 * 60 * 1000, onLine } = {}) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error), cancelled: false });
            return;
        }
        let cancelled = false;
        let settled = false;
        const finish = (value) => { if (settled) return; settled = true; resolve(value); };
        const kill = () => {
            cancelled = true;
            try { child.kill('SIGTERM'); } catch { /* ignore */ }
            const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000);
            if (typeof t.unref === 'function') t.unref();
        };
        if (ctl && typeof ctl.onAbort === 'function') ctl.onAbort(kill);
        const timer = setTimeout(kill, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
            const text = chunk.toString();
            stdout = (stdout + text).slice(-120000);
            if (onLine) onLine(text);
        });
        child.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            stderr = (stderr + text).slice(-120000);
            if (onLine) onLine(text);
        });
        child.on('error', (error) => { clearTimeout(timer); finish({ code: -1, stdout, stderr: `${stderr}\n${error?.message ?? error}`, cancelled }); });
        child.on('close', (code) => { clearTimeout(timer); finish({ code, stdout, stderr, cancelled }); });
    });
}

function judgeEnv(examId, key) {
    const env = { ...process.env, KC_JUDGE_DATA: judgingDir(examId) };
    if (key) env.DEEPSEEK_API_KEY = key;
    else delete env.DEEPSEEK_API_KEY;
    return env;
}

/**
 * vendor/gua-judge/lib/assemble.py 固定读取 answer_key.v1.json；
 * 若某题当前冻结版本 > 1，则在 judging/keydir-* 建只读视图，把当前版本按 v1 文件名提供，
 * 避免用到过期基准。全为 v1 时直接使用 <exam>/keys。
 */
function prepareKeyDir(exam, bankIds) {
    const base = examSubdir(exam.id, 'keys');
    const list = [];
    let needStage = false;
    for (const bankId of [...new Set(bankIds)]) {
        const ks = readKeyState(exam.id, bankId);
        if (!ks.keyFile || !fs.existsSync(ks.keyFile)) continue;
        list.push({ bankId, file: ks.keyFile });
        if (path.basename(ks.keyFile) !== 'answer_key.v1.json') needStage = true;
    }
    if (!needStage) return { dir: base, cleanup: () => {} };
    const dir = examSubdir(exam.id, 'judging', `keydir-${stamp()}-${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const item of list) {
        const targetDir = path.join(dir, item.bankId);
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(item.file, path.join(targetDir, 'answer_key.v1.json'));
    }
    return { dir, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } };
}

async function runJudgeAll(exam, scanId, { keyDir, only, workers, thinking, force, ctl, key, onLine }) {
    const sheetsFile = examSubdir(exam.id, 'scans', scanId, 'sheets.json');
    const args = [
        path.join(JUDGE_VENDOR, 'run.py'), 'all',
        '--tag', scanId,
        '--sheets', sheetsFile,
        '--key-dir', keyDir,
        '--bank', path.join(activeBankRoot(), 'bank'),
        '--workers', String(workers),
        '--thinking', thinking
    ];
    if (Array.isArray(only) && only.length > 0) args.push('--only', only.join(','));
    if (force) args.push('--force');
    return spawnRun([py(), ...args], {
        cwd: JUDGE_VENDOR,
        env: judgeEnv(exam.id, key),
        ctl,
        onLine
    });
}

/** 收集目标扫描 _failed.json 中「尚无判定」的失败条目。 */
function collectFailures(exam, targets, judgmentsMap) {
    const out = [];
    for (const target of targets) {
        const sheetBank = new Map((target.sheets || []).map((sheet) => [sheet.groupId, sheet.bankId]));
        const file = examSubdir(exam.id, 'judging', 'judgments', target.scanId, '_failed.json');
        const rows = readJsonFile(file, []);
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
            const groupId = String(row?.group_id ?? row?.groupId ?? '');
            const key = `${target.scanId}:${groupId}`;
            if (judgmentsMap && judgmentsMap.has(key)) continue;
            out.push({
                scanId: target.scanId,
                groupId,
                bankId: String(row?.bank_id ?? sheetBank.get(groupId) ?? ''),
                error: String(row?.error ?? row?.message ?? '模型调用失败').slice(0, 300)
            });
        }
    }
    return out;
}

function objectiveConfigOf(exam, bankId) {
    const q = questionRows(exam).find((item) => item.bankId === bankId);
    const ks = readKeyState(exam.id, bankId);
    const key = ks.key && ks.key.status === 'frozen' ? ks.key : null;
    const snapshot = (exam.keys?.snapshot ?? []).find((item) => item.bankId === bankId);
    let subsMax = null;
    if (snapshot && Array.isArray(snapshot.subs) && snapshot.subs.length > 0) {
        subsMax = snapshot.subs.map((item) => ({ sub: String(item.sub), max: Number(item.max) || 0 }));
    } else if (key && Array.isArray(key.subs) && key.subs.length > 0) {
        const max = Number(q?.score) || 0;
        subsMax = splitScore(max, key.subs.length).map((value, i) => ({ sub: String(key.subs[i]?.sub ?? i + 1), max: value }));
    }
    return { key, type: q?.type || key?.bank_type || '', max: Number(q?.score) || 0, subsMax };
}

function writeObjectiveScore(exam, scanId, groupId, bankId, scored, sourceJudgment) {
    const file = examSubdir(exam.id, 'scores', 'objective', scanId, `${groupId}.json`);
    const data = {
        schema: 'pb.exam.objective-score/1',
        scanId, groupId, bankId,
        subs: (scored.subs || []).map((sub) => {
            const row = { sub: String(sub.sub), studentAnswer: sub.studentAnswer ?? '', verdict: sub.verdict, score: sub.score, max: sub.max };
            if (sub.abnormal) row.abnormal = true;
            return row;
        }),
        verdict: scored.verdict,
        score: scored.score,
        max: scored.max,
        abnormal: scored.abnormal === true,
        abnormalReason: scored.abnormalReason ?? null,
        sourceJudgment: String(sourceJudgment ?? '').split(path.sep).join('/'),
        computedAt: nowIso()
    };
    writeJsonAtomic(file, data);
    return data;
}

/** 对目标扫描的每张客观题 sheet 计算并落盘本地比对结果；返回统计。 */
function computeObjectiveScores(exam, targets) {
    const judgments = loadJudgments(exam).map;
    const failures = collectFailures(exam, targets, judgments);
    const failureMap = new Map(failures.map((item) => [`${item.scanId}:${item.groupId}`, item.error]));
    let done = 0;
    let failed = 0;
    for (const target of targets) {
        for (const sheet of target.sheets) {
            const key = `${target.scanId}:${sheet.groupId}`;
            const judged = judgments.get(key);
            if (!judged) {
                failed += 1;
                continue;
            }
            const config = objectiveConfigOf(exam, sheet.bankId);
            if (!config.key) {
                failed += 1;
                failureMap.set(key, '缺少冻结答案基准');
                continue;
            }
            const scored = judgeObjective(judged.judgment, config.key, { max: config.max, type: config.type, subsMax: config.subsMax });
            writeObjectiveScore(exam, target.scanId, sheet.groupId, sheet.bankId, scored, judged.file);
            done += 1;
        }
    }
    const missingFailures = [];
    for (const target of targets) {
        for (const sheet of target.sheets) {
            const key = `${target.scanId}:${sheet.groupId}`;
            if (judgments.has(key)) continue;
            missingFailures.push({
                scanId: target.scanId, groupId: sheet.groupId, bankId: sheet.bankId,
                error: failureMap.get(key) || '未取得判定'
            });
        }
    }
    return { done, failed, failures: missingFailures };
}

/* ---------------------------------- F1 ---------------------------------- */

async function handleObjective(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        requireGradingState(exam);
        const scanId = body?.scanId === undefined || body?.scanId === null || body?.scanId === '' ? null : String(body.scanId);
        const scans = targetScans(exam, scanId);
        const qMap = questionMapOf(exam);
        const objectiveIds = new Set([...qMap.values()].filter((q) => isObjectiveType(q.type)).map((q) => q.bankId));
        if (objectiveIds.size === 0) throw fail(400, 'no-objective', '本场试卷没有客观题（选择题/填空题）');
        const targets = scans.map((scan) => ({
            scanId: scan.scanId,
            sheets: readSheets(exam.id, scan.scanId)
                .filter((sheet) => objectiveIds.has(sheet.bankId))
                .map((sheet) => ({ scanId: scan.scanId, groupId: sheet.groupId, bankId: sheet.bankId }))
        })).filter((target) => target.sheets.length > 0);
        const total = targets.reduce((sum, target) => sum + target.sheets.length, 0);
        if (total === 0) throw fail(409, 'nothing-to-grade', '目标扫描中没有客观题答题卡', { scanId });
        const judgments = loadJudgments(exam).map;
        const missing = [];
        for (const target of targets) {
            for (const sheet of target.sheets) {
                if (!judgments.has(`${target.scanId}:${sheet.groupId}`)) missing.push({ scanId: target.scanId, groupId: sheet.groupId, bankId: sheet.bankId });
            }
        }
        if (missing.length === 0) {
            // 幂等：所有客观题已有转写判定 → 直接本地复算并落盘，不调模型
            const summary = computeObjectiveScores(exam, targets);
            exam.grading = exam.grading || {};
            const prev = exam.grading.objective || {};
            exam.grading.objective = {
                jobId: prev.jobId ?? null,
                status: summary.failed === 0 ? 'done' : (summary.done > 0 ? 'partial' : 'failed'),
                done: summary.done, total, failed: summary.failed, updatedAt: nowIso()
            };
            audit(exam, by, 'grading.objective', `复用已有判定：${summary.done}/${total} 张客观题完成本地比对`);
            refreshExam(exam);
            saveExam(exam);
            sendJson(res, 200, { ok: true, reused: true, summary: { done: summary.done, total, failed: summary.failed, scans: targets.map((target) => target.scanId) } });
            return;
        }
        if (runningJobsOf(examId).length > 0) {
            const running = runningJobsOf(examId)[0];
            throw fail(409, 'job-active', '已有任务在运行', { jobId: running?.id ?? null });
        }
        if (!hasModelKey()) throw fail(400, 'no-model-key', '未配置外部模型 Key，无法转写客观题作答');
        const job = createExamJob(examId, {
            type: 'exam-grade',
            title: `客观题自动判分 · ${exam.title}`,
            payload: { mode: 'objective', by, scanId, missingCount: missing.length }
        });
        persistJob(job);
        exam.grading = exam.grading || {};
        exam.grading.objective = { jobId: job.id, status: 'running', done: 0, total, failed: 0, updatedAt: nowIso() };
        refreshExam(exam);
        saveExam(exam);
        runExamJob(job, runObjectiveJob);
        sendJson(res, 202, { ok: true, jobId: job.id });
    });
}

async function runObjectiveJob(job, ctl) {
    const examId = job.examId;
    const payload = job.payload || {};
    const by = String(payload.by ?? 'DaGua');
    let staging = { cleanup: () => {} };
    try {
        let exam = loadExam(examId);
        if (!exam) throw new Error('考试不存在');
        const qMap = questionMapOf(exam);
        const objectiveIds = new Set([...qMap.values()].filter((q) => isObjectiveType(q.type)).map((q) => q.bankId));
        const scans = targetScans(exam, payload.scanId ?? null);
        const targets = scans.map((scan) => ({
            scanId: scan.scanId,
            sheets: readSheets(examId, scan.scanId)
                .filter((sheet) => objectiveIds.has(sheet.bankId))
                .map((sheet) => ({ scanId: scan.scanId, groupId: sheet.groupId, bankId: sheet.bankId }))
        })).filter((target) => target.sheets.length > 0);
        const total = targets.reduce((sum, target) => sum + target.sheets.length, 0);
        const key = modelKeyValue();
        if (!key) throw new Error('未配置外部模型 Key，无法转写客观题作答');
        ctl.update({ stage: '准备转写客观题', percent: 5, result: { done: 0, total, failed: 0 } });
        const judgmentsBefore = loadJudgments(exam).map;
        const plan = targets.map((target) => ({
            scanId: target.scanId,
            groupIds: target.sheets.filter((sheet) => !judgmentsBefore.has(`${target.scanId}:${sheet.groupId}`)).map((sheet) => sheet.groupId)
        })).filter((item) => item.groupIds.length > 0);
        if (plan.length > 0) {
            staging = prepareKeyDir(exam, [...qMap.keys()]);
            let processed = 0;
            for (const item of plan) {
                if (ctl.isCancelled()) break;
                ctl.update({ stage: `转写客观题 ${item.scanId}`, percent: Math.min(85, 5 + Math.round(80 * processed / plan.length)), result: { done: 0, total, failed: 0 } });
                await runJudgeAll(exam, item.scanId, {
                    keyDir: staging.dir,
                    only: item.groupIds,
                    workers: 3,
                    thinking: 'disabled',
                    force: false,
                    ctl,
                    key,
                    onLine: (text) => {
                        if (/校验|check/.test(text)) ctl.update({ stage: `校验 ${item.scanId}` });
                    }
                });
                processed += 1;
            }
        }
        exam = loadExam(examId) || exam;
        const summary = computeObjectiveScores(exam, targets);
        const status = ctl.isCancelled() ? 'cancelled' : (summary.failed === 0 ? 'done' : (summary.done > 0 ? 'partial' : 'failed'));
        const error = status === 'done' || status === 'cancelled' ? null : `有 ${summary.failed} 张客观题未取得判定`;
        ctl.update({
            stage: status === 'done' ? '完成' : (status === 'partial' ? '部分完成' : (status === 'cancelled' ? '已取消' : '失败')),
            percent: status === 'done' ? 100 : 90,
            error,
            result: { done: summary.done, total, failed: summary.failed, failures: summary.failures.slice(0, 50) }
        });
        await withExamMutex(examId, async () => {
            const fresh = loadExam(examId);
            if (!fresh) return;
            audit(fresh, by, 'grading.objective', `完成 ${summary.done}/${total}，失败 ${summary.failed}`);
            saveExam(fresh);
        });
        return { status, stage: status === 'done' ? '完成' : (status === 'partial' ? '部分完成' : (status === 'cancelled' ? '已取消' : '失败')), error };
    } catch (error) {
        const message = String(error?.message ?? error).slice(0, 1200);
        return { status: 'failed', stage: '失败', error: message };
    } finally {
        staging.cleanup();
    }
}

/* ---------------------------------- F2 ---------------------------------- */

async function handleAi(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        const workers = body?.workers === undefined || body?.workers === null ? 3 : Number(body.workers);
        if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw fail(400, 'bad-request', 'workers 必须是 1–8 的整数', { workers: body?.workers });
        const thinking = body?.thinking === undefined || body?.thinking === null ? 'enabled' : String(body.thinking);
        if (!['enabled', 'disabled'].includes(thinking)) throw fail(400, 'bad-request', 'thinking 只能是 enabled 或 disabled', { thinking: body?.thinking });
        if (body?.force !== undefined && typeof body.force !== 'boolean') throw fail(400, 'bad-request', 'force 必须是布尔值');
        const force = body?.force === true;
        const scanId = body?.scanId === undefined || body?.scanId === null || body?.scanId === '' ? null : String(body.scanId);
        const qMap = questionMapOf(exam);
        const subjectiveIds = new Set([...qMap.values()].filter((q) => !isObjectiveType(q.type)).map((q) => q.bankId));
        if (subjectiveIds.size === 0) throw fail(400, 'no-subjective', '本场试卷没有主观题');
        let targetIds = [...subjectiveIds];
        if (body?.ids !== undefined && body?.ids !== null) {
            if (!Array.isArray(body.ids)) throw fail(400, 'bad-request', 'ids 必须是题号数组');
            const wanted = new Set(body.ids.map((id) => String(id)));
            targetIds = targetIds.filter((id) => wanted.has(id));
            if (targetIds.length === 0) throw fail(400, 'no-subjective', 'ids 中没有本场主观题');
        }
        requireGradingState(exam);
        const scans = targetScans(exam, scanId);
        const targetSet = new Set(targetIds);
        const targets = scans.map((scan) => ({
            scanId: scan.scanId,
            sheets: readSheets(exam.id, scan.scanId)
                .filter((sheet) => targetSet.has(sheet.bankId))
                .map((sheet) => ({ scanId: scan.scanId, groupId: sheet.groupId, bankId: sheet.bankId }))
        })).filter((target) => target.sheets.length > 0);
        const judgments = loadJudgments(exam).map;
        const candidates = [];
        for (const target of targets) {
            for (const sheet of target.sheets) {
                if (force || !judgments.has(`${target.scanId}:${sheet.groupId}`)) candidates.push({ scanId: target.scanId, groupId: sheet.groupId, bankId: sheet.bankId });
            }
        }
        if (candidates.length === 0) throw fail(409, 'nothing-to-grade', '目标主观题均已有判定（如需重判请传 force:true）', { scanId });
        if (runningJobsOf(examId).length > 0) {
            const running = runningJobsOf(examId)[0];
            throw fail(409, 'job-active', '已有任务在运行', { jobId: running?.id ?? null });
        }
        if (!hasModelKey()) throw fail(400, 'no-model-key', '未配置外部模型 Key，无法进行主观题 AI 判分');
        if (force) {
            // 重跑前备份该扫描旧 judgments
            const stampDir = `${stamp()}-regrade-ai`;
            try {
                for (const target of targets) {
                    const src = examSubdir(exam.id, 'judging', 'judgments', target.scanId);
                    if (!fs.existsSync(src)) continue;
                    const dest = examSubdir(exam.id, 'backups', stampDir, target.scanId);
                    fs.mkdirSync(dest, { recursive: true });
                    fs.cpSync(src, dest, { recursive: true });
                }
            } catch (error) {
                throw fail(500, 'backup-failed', `重判前备份旧判定失败：${error?.message ?? error}`);
            }
        }
        const job = createExamJob(examId, {
            type: 'exam-grade',
            title: `主观题 AI 判分 · ${exam.title}`,
            payload: { mode: 'ai', by, scanId, ids: targetIds, workers, thinking, force }
        });
        persistJob(job);
        exam.grading = exam.grading || {};
        exam.grading.ai = { jobId: job.id, status: 'running', done: 0, total: candidates.length, failed: 0, updatedAt: nowIso() };
        refreshExam(exam);
        saveExam(exam);
        runExamJob(job, runAiJob);
        sendJson(res, 202, { ok: true, jobId: job.id });
    });
}

async function runAiJob(job, ctl) {
    const examId = job.examId;
    const payload = job.payload || {};
    const by = String(payload.by ?? 'DaGua');
    const workers = Number.isInteger(Number(payload.workers)) ? Number(payload.workers) : 3;
    const thinking = payload.thinking === 'disabled' ? 'disabled' : 'enabled';
    const force = payload.force === true;
    let staging = { cleanup: () => {} };
    try {
        let exam = loadExam(examId);
        if (!exam) throw new Error('考试不存在');
        const qMap = questionMapOf(exam);
        const wanted = Array.isArray(payload.ids) && payload.ids.length > 0 ? new Set(payload.ids.map((id) => String(id))) : null;
        const subjectiveIds = new Set([...qMap.values()]
            .filter((q) => !isObjectiveType(q.type) && (!wanted || wanted.has(q.bankId)))
            .map((q) => q.bankId));
        const scans = targetScans(exam, payload.scanId ?? null);
        const targets = scans.map((scan) => ({
            scanId: scan.scanId,
            sheets: readSheets(examId, scan.scanId)
                .filter((sheet) => subjectiveIds.has(sheet.bankId))
                .map((sheet) => ({ scanId: scan.scanId, groupId: sheet.groupId, bankId: sheet.bankId }))
        })).filter((target) => target.sheets.length > 0);
        const total = targets.reduce((sum, target) => sum + target.sheets.length, 0);
        const key = modelKeyValue();
        if (!key) throw new Error('未配置外部模型 Key，无法进行主观题 AI 判分');
        ctl.update({ stage: '准备判分请求', percent: 5, result: { done: 0, total, failed: 0 } });
        const judgmentsBefore = loadJudgments(exam).map;
        const plan = targets.map((target) => ({
            scanId: target.scanId,
            groupIds: target.sheets.filter((sheet) => force || !judgmentsBefore.has(`${target.scanId}:${sheet.groupId}`)).map((sheet) => sheet.groupId)
        })).filter((item) => item.groupIds.length > 0);
        if (plan.length > 0) {
            staging = prepareKeyDir(exam, [...qMap.keys()]);
            let processed = 0;
            for (const item of plan) {
                if (ctl.isCancelled()) break;
                ctl.update({ stage: `AI 判分 ${item.scanId}`, percent: Math.min(90, 5 + Math.round(85 * processed / plan.length)), result: { done: 0, total, failed: 0 } });
                await runJudgeAll(exam, item.scanId, {
                    keyDir: staging.dir,
                    only: item.groupIds,
                    workers,
                    thinking,
                    force,
                    ctl,
                    key,
                    onLine: (text) => {
                        if (/校验|check/.test(text)) ctl.update({ stage: `校验 ${item.scanId}` });
                    }
                });
                processed += 1;
            }
        }
        exam = loadExam(examId) || exam;
        const judgmentsAfter = loadJudgments(exam).map;
        let done = 0;
        for (const target of targets) {
            for (const sheet of target.sheets) {
                if (judgmentsAfter.has(`${target.scanId}:${sheet.groupId}`)) done += 1;
            }
        }
        const failed = total - done;
        const failures = collectFailures(exam, targets, judgmentsAfter);
        const status = ctl.isCancelled() ? 'cancelled' : (failed === 0 ? 'done' : (done > 0 ? 'partial' : 'failed'));
        const error = status === 'done' || status === 'cancelled' ? null : `有 ${failed} 张主观题未取得判定`;
        ctl.update({
            stage: status === 'done' ? '完成' : (status === 'partial' ? '部分完成' : (status === 'cancelled' ? '已取消' : '失败')),
            percent: status === 'done' ? 100 : 90,
            error,
            result: { done, total, failed, failures: failures.slice(0, 50) }
        });
        await withExamMutex(examId, async () => {
            const fresh = loadExam(examId);
            if (!fresh) return;
            audit(fresh, by, 'grading.ai', `完成 ${done}/${total}，失败 ${failed}`);
            saveExam(fresh);
        });
        return { status, stage: status === 'done' ? '完成' : (status === 'partial' ? '部分完成' : (status === 'cancelled' ? '已取消' : '失败')), error };
    } catch (error) {
        const message = String(error?.message ?? error).slice(0, 1200);
        return { status: 'failed', stage: '失败', error: message };
    } finally {
        staging.cleanup();
    }
}

/* ---------------------------------- F3 ---------------------------------- */

async function handleGrade(req, res, examId) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const derived = computeDerived(exam);
    const qMap = questionMapOf(exam);
    const records = derived.records;
    let missingObjective = 0;
    let missingSubjective = 0;
    for (const sheet of derived.sheetResolution.sheets) {
        const key = `${sheet.scanId}:${sheet.groupId}`;
        const q = qMap.get(sheet.bankId);
        const objective = isObjectiveType(q?.type ?? '');
        const hasJudgment = records.judgments.has(key);
        const hasManual = records.manuals.has(key);
        const hasScore = records.objectiveScores.has(key);
        if (objective) {
            if (!hasJudgment && !hasManual && !hasScore) missingObjective += 1;
        } else if (!hasJudgment && !hasManual) missingSubjective += 1;
    }
    const gradeBlock = (raw) => ({
        jobId: raw?.jobId ?? null,
        status: raw?.status ?? 'idle',
        done: Number(raw?.done) || 0,
        total: Number(raw?.total) || 0,
        failed: Number(raw?.failed) || 0
    });
    const failures = derived.records.failed.filter((item) => !records.judgments.has(`${item.scanId}:${item.groupId}`))
        .map((item) => {
            const sheet = derived.sheetResolution.sheets.find((row) => row.scanId === item.scanId && row.groupId === item.groupId);
            return { scanId: item.scanId, groupId: item.groupId, bankId: item.bankId || sheet?.bankId || '', error: item.error };
        });
    const objective = gradeBlock(exam.grading?.objective);
    const ai = gradeBlock(exam.grading?.ai);
    const updatedAt = [objective.updatedAt, ai.updatedAt].filter(Boolean).sort().pop() ?? exam.updatedAt ?? null;
    sendJson(res, 200, {
        ok: true,
        examId,
        status: derived.status,
        objective: { jobId: objective.jobId, status: objective.status, done: objective.done, total: objective.total, failed: objective.failed },
        ai: { jobId: ai.jobId, status: ai.status, done: ai.done, total: ai.total, failed: ai.failed },
        manual: { pending: derived.counts.manualPending, resolved: derived.counts.manualResolved },
        missing: { objective: missingObjective, subjective: missingSubjective },
        failures,
        updatedAt
    });
}

/* ---------------------------------- F4 ---------------------------------- */

function averageUsage(exam, mode) {
    const qMap = questionMapOf(exam);
    const prompts = [];
    const completions = [];
    for (const scan of doneScans(exam)) {
        const dir = examSubdir(exam.id, 'judging', 'judgments', scan.scanId);
        let names = [];
        try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.startsWith('_')); } catch { names = []; }
        for (const name of names) {
            const judgment = readJsonFile(path.join(dir, name), null);
            if (!judgment) continue;
            const bankId = String(judgment.bank_id ?? judgment?.meta?.bank_id ?? '');
            const q = qMap.get(bankId);
            const objective = isObjectiveType(q?.type ?? '');
            if ((mode === 'objective') !== objective) continue;
            const usage = judgment?.meta?.usage || {};
            const p = Number(usage.prompt_tokens);
            const c = Number(usage.completion_tokens);
            if (Number.isFinite(p) && p > 0) prompts.push(p);
            if (Number.isFinite(c) && c >= 0) completions.push(c);
        }
    }
    if (prompts.length === 0) return null;
    const avg = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
    return { prompt: avg(prompts), completion: completions.length > 0 ? avg(completions) : ESTIMATE.completionTokens };
}

async function handleEstimate(req, res, examId, url) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const mode = url.searchParams.get('mode') === null ? 'ai' : String(url.searchParams.get('mode'));
    if (!['ai', 'objective'].includes(mode)) throw fail(400, 'bad-request', 'mode 只能是 ai 或 objective', { mode });
    const scanId = url.searchParams.get('scanId');
    const scans = scanId ? targetScans(exam, scanId) : doneScans(exam);
    const qMap = questionMapOf(exam);
    const idsParam = url.searchParams.get('ids');
    const idFilter = idsParam ? new Set(idsParam.split(',').map((item) => item.trim()).filter(Boolean)) : null;
    const wantObjective = mode === 'objective';
    const bankIds = new Set([...qMap.values()]
        .filter((q) => isObjectiveType(q.type) === wantObjective && (!idFilter || idFilter.has(q.bankId)))
        .map((q) => q.bankId));
    const judgments = loadJudgments(exam).map;
    let sheets = 0;
    let requests = 0;
    for (const scan of scans) {
        for (const sheet of readSheets(exam.id, scan.scanId)) {
            if (!bankIds.has(sheet.bankId)) continue;
            sheets += 1;
            if (!judgments.has(`${scan.scanId}:${sheet.groupId}`)) requests += 1;
        }
    }
    const history = averageUsage(exam, mode);
    const promptEach = history ? history.prompt : ESTIMATE.promptTokens;
    const completionEach = history ? history.completion : ESTIMATE.completionTokens;
    const estPromptTokens = Math.round(requests * promptEach);
    const estCompletionTokens = Math.round(requests * completionEach);
    const rawCost = (estPromptTokens * ESTIMATE.inputCnyPerM + estCompletionTokens * ESTIMATE.outputCnyPerM) / 1e6;
    const estCostCny = Math.round(rawCost * 100) / 100;
    sendJson(res, 200, {
        ok: true,
        mode,
        requests,
        sheets,
        estPromptTokens,
        estCompletionTokens,
        estCostCny,
        basis: history ? 'history' : 'default'
    });
}

/* ---------------------------------- F9 ---------------------------------- */

function countJsonFiles(dir, { skipUnderscore = false } = {}) {
    let count = 0;
    const walk = (current) => {
        let entries;
        try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && entry.name.endsWith('.json') && (!skipUnderscore || !entry.name.startsWith('_'))) count += 1;
        }
    };
    walk(dir);
    return count;
}

function countManualFiles(examId) {
    let count = 0;
    const dir = examSubdir(examId, 'manual');
    try {
        for (const scanId of fs.readdirSync(dir)) {
            const scanDir = path.join(dir, scanId);
            if (!fs.statSync(scanDir).isDirectory()) continue;
            for (const groupId of fs.readdirSync(scanDir)) {
                const groupDir = path.join(scanDir, groupId);
                if (!fs.statSync(groupDir).isDirectory()) continue;
                count += countJsonFiles(groupDir);
            }
        }
    } catch { count = 0; }
    return count;
}

async function handleReset(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        const confirm = body?.confirm === undefined || body?.confirm === null ? '' : String(body.confirm);
        if (confirm !== exam.title) throw fail(400, 'confirm-mismatch', '确认文本必须严格等于考试标题', { expected: exam.title });
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        if (exam.publish) throw fail(409, 'published-readonly', '已发布的考试只读，请先重开（reopen）');
        const running = runningJobsOf(examId);
        if (running.length > 0) throw fail(409, 'job-active', '存在运行中的任务，不能清除判分结果', { jobId: running[0].id });
        const derived = refreshExam(exam);
        if (!['scanReady', 'graded'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '仅 scanReady 或 graded 状态可清除判分结果', { status: derived.status });
        }
        const judgmentsDir = examSubdir(examId, 'judging', 'judgments');
        const scoresDir = examSubdir(examId, 'scores', 'objective');
        const manualDir = examSubdir(examId, 'manual');
        let removed;
        try {
            const backup = backupExamParts(examId, ['judging/judgments', 'scores/objective', 'manual', 'exam.json'], 'reset-grading');
            removed = {
                judgments: countJsonFiles(judgmentsDir, { skipUnderscore: true }),
                objectiveScores: countJsonFiles(scoresDir),
                manual: countManualFiles(examId)
            };
            // 备份成功后再清空三处数据（保留目录）
            fs.rmSync(judgmentsDir, { recursive: true, force: true });
            fs.mkdirSync(judgmentsDir, { recursive: true });
            fs.rmSync(scoresDir, { recursive: true, force: true });
            fs.mkdirSync(scoresDir, { recursive: true });
            fs.rmSync(manualDir, { recursive: true, force: true });
            fs.mkdirSync(manualDir, { recursive: true });
            exam.grading = exam.grading || {};
            const resetAt = nowIso();
            exam.grading.objective = { jobId: null, status: 'idle', done: 0, total: 0, failed: 0, updatedAt: resetAt };
            exam.grading.ai = { jobId: null, status: 'idle', done: 0, total: 0, failed: 0, updatedAt: resetAt };
            exam.grading.manual = { resolved: 0, pending: 0 };
            audit(exam, by, 'grading.reset', `清除判定 ${removed.judgments} / 客观得分 ${removed.objectiveScores} / 人工 ${removed.manual}`);
            const after = refreshExam(exam);
            saveExam(exam);
            sendJson(res, 200, { ok: true, removed, backup, exam, derived: guideDerived(after) });
        } catch (error) {
            if (error?.code === 'backup-failed') throw error;
            throw fail(500, 'backup-failed', `清除判分结果失败：${error?.message ?? error}`);
        }
    });
}

/* --------------------------------- 分派 --------------------------------- */

export async function routeExamGrade(req, res, url, method, examId, tail) {
    if (!tail || tail.length === 0) return false;
    if (tail[0] === 'grading') {
        if (tail.length !== 1) return false;
        if (method !== 'DELETE') throw fail(405, 'method-not-allowed', '只支持 DELETE');
        await handleReset(req, res, examId);
        return true;
    }
    if (tail[0] !== 'grade') return false;
    if (tail.length === 1) {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleGrade(req, res, examId);
        return true;
    }
    if (tail.length === 2 && tail[1] === 'objective') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleObjective(req, res, examId);
        return true;
    }
    if (tail.length === 2 && tail[1] === 'ai') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleAi(req, res, examId);
        return true;
    }
    if (tail.length === 2 && tail[1] === 'estimate') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleEstimate(req, res, examId, url);
        return true;
    }
    return false;
}

export { redact as redactGradeText };
