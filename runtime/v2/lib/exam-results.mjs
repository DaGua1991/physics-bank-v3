/**
 * 考试阅卷 · 结果聚合、人工阅卷与发布（F5–F8、G1–G4）。
 *
 * 依据 docs/EXAM-GRADING-DEV-SPEC-20261225.md：
 *   - F5 GET  /:id/results?view=full|student|question  结果唯一数据源（同一聚合器三视图）；
 *   - F6 GET  /:id/manual/queue?reason=&scanId=&bankId=&limit=&offset=  人工复核队列；
 *   - F7 POST /:id/manual          保存/撤销一条人工判定（题级最终分）；
 *   - F8 POST /:id/manual/batch    批量确认（逐条独立，非法进 skipped）；
 *   - G1 GET  /:id/score-sheet/export?format=csv|xlsx&layout=score|question|raw  成绩表导出；
 *   - G2 POST /:id/publish         发布成绩 + 写题库统计 + 可选回填答案（幂等）；
 *   - G3 POST /:id/reopen          重开已发布考试；
 *   - G4 POST /:id/archive         归档（只读留存）。
 *
 * 所有分数由 exam-view.resolveSheet（→ exam-score.resolveItem）现算，不另存汇总；
 * 人工文件落 manual/<scanId>/<groupId>/<bankId>.json，覆盖/撤销前先备份到 backups/<ts>-manual-xxx/。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonBody } from './http-body.mjs';
import { writeJsonAtomic } from './job-protocol.mjs';
import {
    loadExam, saveExam, withExamMutex, examSubdir, audit, nowIso,
    isValidScanId, isValidBankId, activeJobs
} from './exam-store.mjs';
import { fail, requireBy, refreshExam } from './exam-config.mjs';
import {
    readSheets, readKeyState, doneScans, computeDerived, resolveSheet, judgmentAiSummary,
    sha256Hex, readQtex, qtexAnswerApplied
} from './exam-view.mjs';
import {
    isObjectiveType, splitScore, resolveItem, manualReasons, assignRanks,
    aggregateQuestionStats, aggregateOverview, PASS_LINE, EXCELLENT_LINE
} from './exam-score.mjs';
import { backfillAnswers } from './exam-keys.mjs';
import { buildScoreCsv, buildXlsx, exportFileName } from './exam-sheets.mjs';

const sendJson = (res, status, value) => {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};

const stamp = () => new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);

function bankRootMismatch(exam) {
    const current = activeBankRoot();
    if (exam.bankRoot && path.resolve(exam.bankRoot) !== path.resolve(current)) {
        throw fail(409, 'bank-root-mismatch', '题库根已切换，本场考试绑定的题库与当前题库不一致', { examBankRoot: exam.bankRoot, currentBankRoot: current });
    }
}

/** 由派生记录构建 resolveSheet 所需上下文（与 computeDerived 内一致）。 */
function buildContext(exam, derived) {
    const keyStates = new Map();
    for (const row of derived.keys || []) keyStates.set(row.bankId, readKeyState(exam.id, row.bankId));
    return {
        questions: derived.questions,
        judgments: derived.records.judgments,
        objectiveScores: derived.records.objectiveScores,
        manuals: derived.records.manuals,
        keyStates
    };
}

function questionOutList(exam, derived, ctx) {
    return (derived.questions || []).map((q) => {
        const max = q.score !== null && q.score !== undefined ? Number(q.score) : 0;
        const snap = (exam.keys?.snapshot ?? []).find((item) => item && item.bankId === q.bankId);
        let subs = [];
        if (snap && Array.isArray(snap.subs) && snap.subs.length > 0) {
            subs = snap.subs.map((item) => ({ sub: String(item.sub), max: Number(item.max) || 0 }));
        } else {
            const ks = ctx.keyStates.get(q.bankId);
            const keySubs = Array.isArray(ks?.key?.subs) ? ks.key.subs : [];
            if (keySubs.length > 0 && max > 0) {
                const parts = splitScore(max, keySubs.length);
                subs = keySubs.map((item, i) => ({ sub: String(item?.sub ?? i + 1), max: parts[i] }));
            }
        }
        return { bankId: q.bankId, no: q.no, type: q.type, max, subs };
    });
}

function normalizeSubs(subs) {
    return (Array.isArray(subs) ? subs : []).map((sub) => ({
        sub: String(sub?.sub ?? ''),
        verdict: sub?.verdict ?? null,
        score: Number(sub?.score) || 0,
        max: Number(sub?.max) || 0,
        studentAnswer: sub?.studentAnswer === undefined || sub?.studentAnswer === null ? '' : String(sub.studentAnswer),
        matchedRefs: Array.isArray(sub?.matchedRefs) ? sub.matchedRefs.map((ref) => String(ref)) : [],
        breakAt: sub?.breakAt ?? null,
        errorTag: sub?.errorTag ?? null
    }));
}

function itemOf(q, resolved, sheet) {
    const item = {
        bankId: q.bankId,
        no: q.no,
        score: Number(resolved.score) || 0,
        max: Number(resolved.max) || 0,
        source: resolved.source,
        verdict: resolved.verdict,
        needsHuman: resolved.needsHuman === true,
        flags: Array.isArray(resolved.flags) ? [...resolved.flags] : [],
        manual: resolved.manual ?? null,
        subs: normalizeSubs(resolved.subs),
        errorTag: resolved.errorTag ?? null,
        confidence: resolved.confidence ?? null,
        legibility: resolved.legibility ?? null,
        breakAt: resolved.breakAt ?? null,
        scanId: sheet ? sheet.scanId : null,
        groupId: sheet ? sheet.groupId : null
    };
    if (resolved.abnormal === true) {
        item.abnormal = true;
        item.abnormalReason = resolved.abnormalReason ?? null;
    }
    return item;
}

function missingItem(q) {
    return {
        bankId: q.bankId,
        no: q.no,
        score: 0,
        max: Number(q.max) || 0,
        source: 'none',
        verdict: 'missing',
        needsHuman: false,
        flags: ['no-sheet'],
        manual: null,
        subs: [],
        errorTag: null,
        confidence: null,
        legibility: null,
        breakAt: null,
        scanId: null,
        groupId: null
    };
}

function buildStudents(exam, derived, ctx, questionsOut) {
    const roster = Array.isArray(exam.roster) ? exam.roster : [];
    const rosterMap = new Map(roster.map((row) => [String(row.studentNo), row]));
    const res = derived.sheetResolution;
    const dupStudents = new Set(res.duplicates.map((row) => String(row.studentNo)));
    const byStudent = new Map();
    for (const sheet of res.sheets) {
        if (sheet.status === 'unresolved' || !sheet.studentNo) continue;
        const sid = String(sheet.studentNo);
        if (dupStudents.has(sid)) continue;
        if (!byStudent.has(sid)) byStudent.set(sid, new Map());
        const map = byStudent.get(sid);
        if (!map.has(sheet.bankId)) map.set(sheet.bankId, sheet);
    }
    const rows = [];
    const seen = new Set();
    for (const [sid, map] of byStudent) {
        seen.add(sid);
        rows.push({ sid, map, rosterRow: rosterMap.get(sid) || {}, status: 'present' });
    }
    for (const row of roster) {
        const sid = String(row.studentNo);
        if (seen.has(sid) || dupStudents.has(sid)) continue;
        seen.add(sid);
        rows.push({
            sid, map: new Map(), rosterRow: row,
            status: row.absent === true ? 'absent' : 'present'
        });
    }
    rows.sort((a, b) => a.sid.localeCompare(b.sid));

    const present = [];
    for (const row of rows) {
        const info = row.rosterRow || {};
        const student = {
            studentKey: `no:${row.sid}`,
            studentNo: row.sid,
            name: info.name ?? '',
            seatNo: info.seatNo ?? '',
            scanId: null,
            groupId: null,
            status: row.status,
            total: null,
            rank: null,
            answeredCount: 0,
            items: []
        };
        if (row.status === 'absent') {
            row.out = student;
            continue;
        }
        let total = 0;
        let answered = 0;
        let firstScan = null;
        let firstGroup = null;
        const items = [];
        for (const q of questionsOut) {
            const sheet = row.map.get(q.bankId) || null;
            if (!sheet) {
                items.push(missingItem(q));
                continue;
            }
            const resolved = resolveSheet(exam, sheet, ctx);
            items.push(itemOf(q, resolved, sheet));
            if (sheet.allBlank !== true) answered += 1;
            total += Number(resolved.score) || 0;
            if (!firstScan) { firstScan = sheet.scanId; firstGroup = sheet.groupId; }
        }
        student.items = items;
        student.total = Math.round(total * 2) / 2;
        student.answeredCount = answered;
        student.scanId = firstScan;
        student.groupId = firstGroup;
        present.push(student);
        row.out = student;
    }
    const ranks = assignRanks(present.map((student) => student.total));
    present.forEach((student, index) => { student.rank = ranks[index]; });
    return rows.map((row) => row.out);
}

/** 结果聚合器：F5 唯一数据源（导出/发布在 M6 复用同一对象）。 */
export function buildResults(exam, derived) {
    const ctx = buildContext(exam, derived);
    const questionsOut = questionOutList(exam, derived, ctx);
    const students = buildStudents(exam, derived, ctx, questionsOut);
    const presentStudents = students.filter((student) => student.status === 'present');
    const totalScore = Number(exam?.config?.totalScore) || questionsOut.reduce((sum, q) => sum + q.max, 0);
    const agg = aggregateOverview(presentStudents.map((student) => student.total), totalScore);
    const overview = {
        totalScore,
        studentCount: students.length,
        present: presentStudents.length,
        absent: students.length - presentStudents.length,
        avg: agg.avg,
        max: agg.max,
        min: agg.min,
        passRate: agg.passRate,
        excellentRate: agg.excellentRate,
        paperRate: agg.paperRate,
        passLine: Math.round(totalScore * PASS_LINE * 100) / 100,
        excellentLine: Math.round(totalScore * EXCELLENT_LINE * 100) / 100
    };
    const questionsStats = aggregateQuestionStats(questionsOut, presentStudents);
    const res = derived.sheetResolution;
    const issues = [];
    for (const dup of res.duplicates) {
        issues.push({
            code: 'duplicate-sheet', scanId: dup.scanId, groupId: dup.groupId, bankId: dup.bankId,
            studentNo: dup.studentNo, firstScanId: dup.firstScanId, firstGroupId: dup.firstGroupId,
            message: '同一学生同一题出现多张卡'
        });
    }
    for (const row of res.unresolved) {
        issues.push({
            code: 'unresolved-student', scanId: row.scanId, groupId: row.groupId, bankId: row.bankId,
            studentNo: null, message: '答题卡无法识别学号'
        });
    }
    const roster = {
        matched: res.rosterStats.matchedStudents + res.rosterStats.assignedStudents,
        unresolved: res.rosterStats.unresolved,
        absent: res.rosterStats.absent
    };
    const gates = {
        results: derived.gates.results,
        publish: derived.gates.publish,
        export: derived.gates.export
    };
    return {
        ok: true,
        examId: exam.id,
        status: derived.status,
        configVersion: exam?.config?.configVersion ?? null,
        generatedAt: nowIso(),
        overview,
        questions: questionsOut,
        students,
        questionsStats,
        issues,
        gates,
        roster
    };
}

/* ---------------------------------- F5 ---------------------------------- */

const VIEWS = ['full', 'student', 'question'];

async function handleResults(req, res, examId, url) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const viewRaw = url.searchParams.get('view');
    const view = viewRaw === null || viewRaw === '' ? 'full' : String(viewRaw);
    if (!VIEWS.includes(view)) throw fail(400, 'bad-request', 'view 只能是 full、student 或 question', { view });
    bankRootMismatch(exam);
    const derived = computeDerived(exam);
    const full = buildResults(exam, derived);
    const base = {
        ok: true, examId: full.examId, status: full.status,
        configVersion: full.configVersion, generatedAt: full.generatedAt
    };
    let payload;
    if (view === 'student') {
        payload = { ...base, overview: full.overview, questions: full.questions, students: full.students, gates: full.gates, roster: full.roster };
    } else if (view === 'question') {
        payload = { ...base, overview: full.overview, questions: full.questions, questionsStats: full.questionsStats, gates: full.gates, roster: full.roster };
    } else {
        payload = full;
    }
    sendJson(res, 200, payload);
}

/* ---------------------------------- F6 ---------------------------------- */

const QUEUE_REASONS = ['all', 'needs-human', 'low-confidence', 'flag', 'objective-abnormal', 'resolved'];

function intParam(raw, fallback, min, max, field) {
    if (raw === null || raw === '') return fallback;
    if (!/^-?\d+$/.test(String(raw))) throw fail(400, 'bad-request', `${field} 必须是整数`, { [field]: raw });
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
        throw fail(400, 'bad-request', `${field} 超出范围（${min}–${max}）`, { [field]: raw, min, max });
    }
    return value;
}

async function handleQueue(req, res, examId, url) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    const reasonRaw = url.searchParams.get('reason');
    const reason = reasonRaw === null || reasonRaw === '' ? 'all' : String(reasonRaw);
    if (!QUEUE_REASONS.includes(reason)) throw fail(400, 'bad-request', 'reason 不合法', { reason, allowed: QUEUE_REASONS });
    const scanIdRaw = url.searchParams.get('scanId');
    const scanId = scanIdRaw === null || scanIdRaw === '' ? null : String(scanIdRaw);
    if (scanId) {
        if (!isValidScanId(scanId)) throw fail(400, 'bad-id', '扫描 ID 不合法');
        const entry = (Array.isArray(exam.scans) ? exam.scans : []).find((scan) => scan && scan.scanId === scanId);
        if (!entry) throw fail(404, 'scan-not-found', '扫描不存在');
        if (entry.status !== 'done') throw fail(409, 'state-conflict', '该扫描尚未检测完成', { scanId, status: entry.status });
    }
    const bankIdRaw = url.searchParams.get('bankId');
    const bankId = bankIdRaw === null || bankIdRaw === '' ? null : String(bankIdRaw);
    if (bankId && !isValidBankId(bankId)) throw fail(400, 'bad-id', '题号不合法');
    const limit = intParam(url.searchParams.get('limit'), 100, 1, 500, 'limit');
    const offset = intParam(url.searchParams.get('offset'), 0, 0, 100000, 'offset');

    const derived = computeDerived(exam);
    const ctx = buildContext(exam, derived);
    const rosterMap = new Map((Array.isArray(exam.roster) ? exam.roster : []).map((row) => [String(row.studentNo), row]));
    const scansMap = new Map(doneScans(exam).map((scan) => [scan.scanId, scan]));
    const qMap = new Map((derived.questions || []).map((q) => [q.bankId, q]));
    const out = [];
    for (const sheet of derived.sheetResolution.sheets) {
        if (sheet.status === 'unresolved' || !sheet.studentNo) continue;
        if (scanId && sheet.scanId !== scanId) continue;
        if (bankId && sheet.bankId !== bankId) continue;
        const q = qMap.get(sheet.bankId);
        if (!q) continue;
        const key = `${sheet.scanId}:${sheet.groupId}`;
        const judgment = derived.records.judgments.get(key)?.judgment ?? null;
        const objective = derived.records.objectiveScores.get(key) ?? null;
        const manual = derived.records.manuals.get(key) ?? null;
        const objectiveQ = isObjectiveType(q.type);
        const autoObjective = objectiveQ ? objective : null;
        if (reason === 'resolved') {
            if (!manual) continue;
        } else {
            if (!judgment && !(objectiveQ && objective)) continue;
            if (manual) continue;
            const reasons = manualReasons({ judgment, objective: autoObjective });
            if (reasons.length === 0) continue;
            if (reason !== 'all' && !reasons.includes(reason)) continue;
        }
        const max = q.score !== null && q.score !== undefined ? Number(q.score) : 0;
        const aiSummary = judgment ? judgmentAiSummary(exam, sheet, judgment, ctx) : null;
        const auto = resolveItem({
            manual: null,
            objective: autoObjective,
            ai: objectiveQ ? null : aiSummary,
            max
        });
        const resolved = resolveSheet(exam, sheet, ctx);
        const info = rosterMap.get(String(sheet.studentNo)) || {};
        const scan = scansMap.get(sheet.scanId);
        out.push({
            scanId: sheet.scanId,
            groupId: sheet.groupId,
            bankId: sheet.bankId,
            no: q.no,
            studentKey: `no:${sheet.studentNo}`,
            studentNo: String(sheet.studentNo),
            name: info.name ?? '',
            seatNo: info.seatNo ?? '',
            reasons: manualReasons({ judgment, objective: autoObjective }),
            confidence: judgment?.confidence ?? null,
            verdict: resolved.verdict,
            aiScore: auto.score,
            max,
            answeredAt: judgment?.meta?.created_at ?? scan?.finishedAt ?? scan?.uploadedAt ?? null,
            manual: manual ? { score: manual.score, comment: manual.comment ?? '', by: manual.by ?? '', at: manual.at ?? null } : null
        });
    }
    out.sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0)
        || String(a.studentNo).localeCompare(String(b.studentNo))
        || a.scanId.localeCompare(b.scanId)
        || a.groupId.localeCompare(b.groupId));
    const total = out.length;
    const items = out.slice(offset, offset + limit);
    sendJson(res, 200, { ok: true, total, items });
}

/* ------------------------------ F7 / F8 人工 ------------------------------ */

function requireManualState(exam) {
    if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
    if (exam.publish) throw fail(409, 'published-readonly', '已发布的考试只读，请先重开（reopen）');
    const derived = computeDerived(exam);
    if (derived.status === 'grading') throw fail(409, 'state-conflict', '判分任务运行中，暂不能人工改判', { status: 'grading' });
    if (!['scanReady', 'graded'].includes(derived.status)) {
        throw fail(409, 'state-conflict', '仅 scanReady 或 graded 状态可人工改判', { status: derived.status });
    }
    return derived;
}

function normalizeManualInput(exam, raw, derived) {
    const scanId = String(raw?.scanId ?? '');
    if (!isValidScanId(scanId)) throw fail(400, 'bad-id', '扫描 ID 不合法');
    const scan = (Array.isArray(exam.scans) ? exam.scans : []).find((entry) => entry && entry.scanId === scanId);
    if (!scan) throw fail(404, 'scan-not-found', '扫描不存在');
    if (scan.status !== 'done') throw fail(409, 'state-conflict', '该扫描尚未检测完成', { scanId, status: scan.status });
    const groupId = String(raw?.groupId ?? '');
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(groupId)) throw fail(400, 'bad-id', 'groupId 不合法');
    const sheet = readSheets(exam.id, scanId).find((row) => row.groupId === groupId);
    if (!sheet) throw fail(404, 'scan-not-found', '该扫描中没有这张答题卡', { scanId, groupId });
    const bankId = String(raw?.bankId ?? '');
    const paperIds = Array.isArray(exam?.paper?.ids) ? exam.paper.ids : [];
    if (!paperIds.includes(bankId)) throw fail(400, 'unknown-ids', '题号不在本场试卷中', { bankId });
    if (sheet.bankId !== bankId) throw fail(400, 'bad-id', '题号与该答题卡不一致', { bankId, sheetBankId: sheet.bankId });
    const q = (derived.questions || []).find((item) => item.bankId === bankId);
    const max = q && q.score !== null && q.score !== undefined ? Number(q.score) : 0;
    const scoreRaw = raw?.score;
    let score = null;
    if (scoreRaw === null) {
        score = null;
    } else if (typeof scoreRaw === 'number' && Number.isFinite(scoreRaw)
        && Math.round(scoreRaw * 2) === scoreRaw * 2 && scoreRaw >= 0 && scoreRaw <= max) {
        score = scoreRaw;
    } else {
        throw fail(400, 'bad-manual-score', `分数须为 0–${max} 之间、0.5 的倍数，或 null 撤销人工判定`, { min: 0, max, step: 0.5 });
    }
    let comment = '';
    if (raw?.comment !== undefined && raw?.comment !== null) {
        if (typeof raw.comment !== 'string') throw fail(400, 'bad-request', '评语必须是字符串', { field: 'comment' });
        comment = raw.comment.trim();
        if (comment.length > 200) throw fail(400, 'bad-request', '评语不能超过 200 字', { field: 'comment', max: 200 });
    }
    return { scanId, groupId, bankId, score, comment, max };
}

function manualFilePath(examId, scanId, groupId, bankId) {
    return examSubdir(examId, 'manual', scanId, groupId, `${bankId}.json`);
}

function backupManualFile(examId, scanId, groupId, bankId, file) {
    const rel = path.join('backups', `${stamp()}-manual-${randomUUID().replace(/-/g, '').slice(0, 6)}`, scanId, groupId, `${bankId}.json`);
    const dest = examSubdir(examId, rel);
    try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(file, dest);
    } catch (error) {
        throw fail(500, 'backup-failed', `备份原人工判定失败：${error?.message ?? error}`);
    }
    return rel;
}

/** 写入/撤销一条人工判定（调用方负责互斥、状态门禁与最终 saveExam）。 */
function applyManual(exam, ctx, sheet, input, by) {
    const { scanId, groupId, bankId, score, comment } = input;
    const key = `${scanId}:${groupId}`;
    const resolved = resolveSheet(exam, sheet, ctx);
    const before = resolved.source === 'none' ? null : { source: resolved.source, verdict: resolved.verdict, score: resolved.score };
    const file = manualFilePath(exam.id, scanId, groupId, bankId);
    const existing = fs.existsSync(file);
    if (score === null) {
        if (!existing) return { entry: null };
        backupManualFile(exam.id, scanId, groupId, bankId, file);
        fs.rmSync(file, { force: true });
        ctx.manuals.delete(key);
        return { entry: null };
    }
    if (existing) backupManualFile(exam.id, scanId, groupId, bankId, file);
    const at = nowIso();
    const record = {
        schema: 'pb.exam.manual/1',
        scanId, groupId, bankId, score, comment, by, at, before
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, record);
    ctx.manuals.set(key, record);
    const entry = { scanId, groupId, bankId, score, comment, by, at, before };
    return { entry };
}

function derivedBrief(derived) {
    return {
        status: derived.status,
        manual: { pending: derived.counts.manualPending, resolved: derived.counts.manualResolved }
    };
}

async function handleManual(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        const derived = requireManualState(exam);
        const input = normalizeManualInput(exam, body || {}, derived);
        const ctx = buildContext(exam, derived);
        const sheet = derived.sheetResolution.sheets.find((row) => row.scanId === input.scanId && row.groupId === input.groupId);
        if (!sheet) throw fail(404, 'scan-not-found', '该扫描中没有这张答题卡', { scanId: input.scanId, groupId: input.groupId });
        const { entry } = applyManual(exam, ctx, sheet, input, by);
        const detail = input.score === null
            ? `撤销人工判定 ${input.bankId} @ ${input.scanId}/${input.groupId}`
            : `人工改判 ${input.bankId} @ ${input.scanId}/${input.groupId} → ${input.score} 分`;
        audit(exam, by, 'manual.save', detail);
        const after = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, entry, derived: derivedBrief(after) });
    });
}

async function handleManualBatch(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 512 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        const derived = requireManualState(exam);
        const items = body?.items;
        if (!Array.isArray(items) || items.length < 1 || items.length > 200) {
            throw fail(400, 'bad-request', 'items 必须是 1–200 条的数组', { count: Array.isArray(items) ? items.length : null });
        }
        const ctx = buildContext(exam, derived);
        const sheetIndex = new Map(derived.sheetResolution.sheets.map((row) => [`${row.scanId}:${row.groupId}`, row]));
        const updated = [];
        const skipped = [];
        for (const raw of items) {
            const ref = {
                scanId: raw?.scanId ?? null, groupId: raw?.groupId ?? null, bankId: raw?.bankId ?? null
            };
            try {
                const input = normalizeManualInput(exam, raw, derived);
                const sheet = sheetIndex.get(`${input.scanId}:${input.groupId}`);
                if (!sheet) throw fail(404, 'scan-not-found', '该扫描中没有这张答题卡', { scanId: input.scanId, groupId: input.groupId });
                applyManual(exam, ctx, sheet, input, by);
                updated.push({ scanId: input.scanId, groupId: input.groupId, bankId: input.bankId, score: input.score });
            } catch (error) {
                if (!error?.status) throw error;
                skipped.push({ ...ref, code: error.code || 'bad-request', message: error.message });
            }
        }
        audit(exam, by, 'manual.save', `批量人工确认 ${updated.length} 条，跳过 ${skipped.length} 条`);
        const after = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, updated, skipped, derived: derivedBrief(after) });
    });
}

/* ------------------------- G1–G4：导出 / 发布 / 重开 / 归档 ------------------------- */

/** 稳定序列化（键排序），用于 resultsHash。 */
function stableStringify(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function resultsHashOf(results) {
    const copy = { ...results };
    delete copy.generatedAt;
    return sha256Hex(stableStringify(copy));
}

function guideDerived(derived) {
    return {
        status: derived.status,
        artifactsFresh: derived.artifactsFresh,
        counts: derived.counts,
        gates: derived.gates,
        blockers: derived.blockers
    };
}

const EXPORT_LAYOUTS = ['score', 'question', 'raw'];

async function handleScoreSheetExport(req, res, examId, url) {
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    bankRootMismatch(exam);
    const format = String(url.searchParams.get('format') ?? '');
    if (!['csv', 'xlsx'].includes(format)) {
        throw fail(400, 'bad-request', 'format 必填且只能是 csv 或 xlsx', { format });
    }
    const layoutRaw = url.searchParams.get('layout');
    const layout = layoutRaw === null || layoutRaw === '' ? 'score' : String(layoutRaw);
    if (!EXPORT_LAYOUTS.includes(layout)) {
        throw fail(400, 'bad-request', 'layout 只能是 score、question 或 raw', { layout, allowed: EXPORT_LAYOUTS });
    }
    const derived = computeDerived(exam);
    if (!['graded', 'published', 'archived'].includes(derived.status)) {
        throw fail(409, 'state-conflict', '仅 graded / published / archived 状态可导出成绩表', { status: derived.status });
    }
    // 导出与发布共用同一就绪门禁：graded 时发布阻塞项非空不允许导出半成品
    if (derived.status === 'graded' && derived.blockers.length > 0) {
        throw fail(409, 'not-ready', derived.blockers[0].message, { blockers: derived.blockers });
    }
    const results = buildResults(exam, derived);
    let body;
    let contentType;
    try {
        if (format === 'csv') {
            body = Buffer.from(buildScoreCsv(exam, results, layout), 'utf8');
            contentType = 'text/csv; charset=utf-8';
        } else {
            body = await buildXlsx(exam, results);
            contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        }
    } catch (error) {
        throw fail(500, 'export-failed', `成绩表导出失败：${error?.message ?? error}`);
    }
    const name = exportFileName(exam, format);
    res.writeHead(200, {
        'content-type': contentType,
        'content-length': body.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
    });
    res.end(body);
}

function statsOf(exam, results, publishedAt, by) {
    return {
        schema: 'pb.exam.stats/1',
        examId: exam.id,
        title: exam.title,
        publishedAt,
        publishedBy: by,
        bankRoot: path.resolve(activeBankRoot()),
        configVersion: exam?.config?.configVersion ?? null,
        totalScore: results.overview.totalScore,
        studentCount: results.overview.present,
        absentCount: results.overview.absent,
        rosterCount: results.overview.studentCount,
        overview: {
            avg: results.overview.avg,
            max: results.overview.max,
            min: results.overview.min,
            passRate: results.overview.passRate,
            excellentRate: results.overview.excellentRate
        },
        questions: (results.questionsStats || []).map((q) => ({
            bankId: q.bankId, no: q.no, type: q.type, max: q.max,
            avg: q.avg, rate: q.rate, difficulty: q.difficulty, discrimination: q.discrimination
        }))
    };
}

async function handlePublish(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        if (exam.publish) {
            const derived = computeDerived(exam);
            sendJson(res, 200, { ok: true, alreadyPublished: true, publish: exam.publish, derived: guideDerived(derived) });
            return;
        }
        const running = activeJobs(examId);
        if (running.length > 0) throw fail(409, 'job-active', '有任务运行中，暂不能发布', { jobId: running[0].id, type: running[0].type });
        const derived = refreshExam(exam);
        if (derived.status !== 'graded') {
            if (derived.blockers.length > 0) throw fail(409, 'not-ready', derived.blockers[0].message, { blockers: derived.blockers });
            throw fail(409, 'state-conflict', '仅 graded 状态可发布成绩', { status: derived.status });
        }
        if (derived.blockers.length > 0) {
            throw fail(409, 'not-ready', derived.blockers[0].message, { blockers: derived.blockers });
        }
        const results = buildResults(exam, derived);
        const resultsHash = resultsHashOf(results);
        const publishedAt = nowIso();
        const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 200) : '';
        const snapshotRel = path.join('publish', `${publishedAt.replace(/[:.]/g, '-')}.json`);
        const snapshot = {
            schema: 'pb.exam.publish/1',
            meta: { examId: exam.id, title: exam.title, publishedAt, publishedBy: by, resultsHash, note },
            results
        };
        try {
            writeJsonAtomic(examSubdir(exam.id, snapshotRel), snapshot);
        } catch (error) {
            throw fail(500, 'backup-failed', `写发布快照失败：${error?.message ?? error}`);
        }
        const bankRoot = activeBankRoot();
        const backupRel = path.join('backups', `${stamp()}-publish-stats`);
        const warnings = [];
        const statsFiles = [];
        for (const q of results.questions) {
            const bankId = q.bankId;
            const qDir = path.join(bankRoot, 'bank', bankId);
            if (!fs.existsSync(qDir)) {
                warnings.push({ code: 'question-missing', bankId, message: `题库中缺少题目 ${bankId}，已跳过统计写入` });
                statsFiles.push({ bankId, ok: false, reason: 'question-missing' });
                continue;
            }
            const target = path.join(qDir, '_stats', 'exams', `${exam.id}.json`);
            try {
                if (fs.existsSync(target)) {
                    const dest = examSubdir(exam.id, backupRel, bankId, `${exam.id}.json`);
                    fs.mkdirSync(path.dirname(dest), { recursive: true });
                    fs.copyFileSync(target, dest);
                }
                fs.mkdirSync(path.dirname(target), { recursive: true });
                writeJsonAtomic(target, statsOf(exam, results, publishedAt, by));
                statsFiles.push({ bankId, ok: true, path: path.join('bank', bankId, '_stats', 'exams', `${exam.id}.json`) });
            } catch (error) {
                throw fail(500, 'backup-failed', `写题库统计失败（${bankId}）：${error?.message ?? error}`);
            }
        }
        let answers = null;
        if (body?.backfillAnswers === true) {
            const includeHuman = body.includeHuman === true;
            const ids = results.questions.map((q) => q.bankId).filter((bankId) => {
                const tex = readQtex(bankRoot, bankId);
                return tex !== null && !qtexAnswerApplied(tex);
            });
            const { rows, summary } = await backfillAnswers(exam, { ids, includeHuman, dryRun: false, req });
            answers = { rows, summary };
            exam.backfill = { at: nowIso(), by, rows };
        }
        const publish = {
            publishedAt,
            publishedBy: by,
            resultsHash,
            snapshotFile: snapshotRel.split(path.sep).join('/'),
            statsFiles,
            warnings,
            summary: {
                students: results.overview.studentCount,
                present: results.overview.present,
                absent: results.overview.absent,
                totalScore: results.overview.totalScore,
                avg: results.overview.avg,
                max: results.overview.max,
                min: results.overview.min,
                passRate: results.overview.passRate,
                excellentRate: results.overview.excellentRate,
                questions: results.questions.length,
                statsWritten: statsFiles.filter((item) => item.ok).length,
                statsSkipped: statsFiles.filter((item) => !item.ok).length
            },
            answers,
            note
        };
        exam.publish = publish;
        const ansText = answers ? ` · 回填 更新${answers.summary.update}/跳过${answers.summary.skip}/错误${answers.summary.error}` : '';
        audit(exam, by, 'publish', `发布成绩 ${resultsHash.slice(0, 8)} · 学生 ${results.overview.present} 人${ansText}`);
        const after = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, publish, derived: guideDerived(after), ...(answers ? { answers } : {}) });
    });
}

async function handleReopen(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        bankRootMismatch(exam);
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '已归档的考试只读');
        const derived = refreshExam(exam);
        if (derived.status !== 'published' || !exam.publish) {
            throw fail(409, 'state-conflict', '仅 published 状态可重开成绩', { status: derived.status });
        }
        const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
        if (reason.length < 1 || reason.length > 200) {
            throw fail(400, 'bad-request', '重开原因必填，1–200 字', { field: 'reason', min: 1, max: 200 });
        }
        if (!Array.isArray(exam.publishHistory)) exam.publishHistory = [];
        exam.publishHistory.push(exam.publish);
        exam.publish = null;
        audit(exam, by, 'reopen', `重开成绩：${reason}`);
        const after = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, exam, derived: guideDerived(after) });
    });
}

async function handleArchive(req, res, examId) {
    await withExamMutex(examId, async () => {
        const exam = loadExam(examId);
        if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
        const body = await readJsonBody(req, { limit: 64 * 1024 });
        const by = requireBy(body || {});
        if (exam.archivedAt) throw fail(409, 'archived-readonly', '考试已归档');
        const derived = refreshExam(exam);
        if (!['graded', 'published'].includes(derived.status)) {
            throw fail(409, 'state-conflict', '仅 graded 或 published 状态可归档', { status: derived.status });
        }
        exam.archivedAt = nowIso();
        exam.archivedBy = by;
        audit(exam, by, 'archive', `归档考试（原状态 ${derived.status}）`);
        const after = refreshExam(exam);
        saveExam(exam);
        sendJson(res, 200, { ok: true, exam, derived: guideDerived(after) });
    });
}

/* --------------------------------- 分派 --------------------------------- */

export async function routeExamResults(req, res, url, method, examId, tail) {
    if (!tail || tail.length === 0) return false;
    if (tail.length === 1 && tail[0] === 'results') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleResults(req, res, examId, url);
        return true;
    }
    if (tail.length === 2 && tail[0] === 'score-sheet' && tail[1] === 'export') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleScoreSheetExport(req, res, examId, url);
        return true;
    }
    if (tail.length === 1 && tail[0] === 'publish') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handlePublish(req, res, examId);
        return true;
    }
    if (tail.length === 1 && tail[0] === 'reopen') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleReopen(req, res, examId);
        return true;
    }
    if (tail.length === 1 && tail[0] === 'archive') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleArchive(req, res, examId);
        return true;
    }
    if (tail[0] !== 'manual') return false;
    if (tail.length === 1) {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleManual(req, res, examId);
        return true;
    }
    if (tail.length === 2 && tail[1] === 'queue') {
        if (method !== 'GET') throw fail(405, 'method-not-allowed', '只支持 GET');
        await handleQueue(req, res, examId, url);
        return true;
    }
    if (tail.length === 2 && tail[1] === 'batch') {
        if (method !== 'POST') throw fail(405, 'method-not-allowed', '只支持 POST');
        await handleManualBatch(req, res, examId);
        return true;
    }
    return false;
}
