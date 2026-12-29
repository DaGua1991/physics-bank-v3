/**
 * 考试阅卷 · 状态派生视图（只读磁盘 → 派生数据）。
 *
 * 供 exam-config（gates/counts）、exam-results（成绩表）、exams.mjs（列表/详情）共用；
 * 不写任何文件（除 status 由 exam-config 回写 exam.json）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeBankRoot } from './bank-root.mjs';
import { readJsonFile } from './job-protocol.mjs';
import {
    examSubdir, readJobs, isValidBankId
} from './exam-store.mjs';
import {
    splitScore, isObjectiveType, resolveItem, manualReasons, LOW_CONFIDENCE
} from './exam-score.mjs';

/** 当前生效题库根（热切换后即时生效）。 */
export function currentBankRoot() {
    return activeBankRoot();
}

export function questionRows(exam) {
    const ids = Array.isArray(exam?.paper?.ids) ? exam.paper.ids : [];
    const per = Array.isArray(exam?.config?.perQuestion) ? exam.config.perQuestion : [];
    const byId = new Map(per.map((item) => [String(item.bankId), item]));
    return ids.map((bankId, index) => {
        const p = byId.get(bankId) || {};
        return {
            bankId,
            no: Number.isFinite(Number(p.no)) ? Number(p.no) : index + 1,
            type: String(p.type ?? ''),
            score: Number.isFinite(Number(p.score)) ? Number(p.score) : null
        };
    });
}

export function isConfigComplete(exam) {
    const ids = Array.isArray(exam?.paper?.ids) ? exam.paper.ids : [];
    const per = Array.isArray(exam?.config?.perQuestion) ? exam.config.perQuestion : [];
    if (ids.length === 0 || per.length !== ids.length) return false;
    const seen = new Set();
    for (let i = 0; i < ids.length; i += 1) {
        const item = per[i];
        if (!item || String(item.bankId) !== ids[i]) return false;
        const score = Number(item.score);
        if (!Number.isFinite(score) || score < 0.5 || score > 100 || Math.round(score * 2) !== score * 2) return false;
        if (seen.has(item.bankId)) return false;
        seen.add(item.bankId);
        if (!String(item.type ?? '').trim()) return false;
    }
    return true;
}

/** 读 meta.yml 的某个标量字段（支持单/双引号与 `|` / `>` 块标量）；缺失返回 ''。 */
function metaScalar(yml, key) {
    const match = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(yml);
    if (!match) return '';
    let value = match[1].trim();
    if (value === '|' || value === '>' || value === '|-' || value === '>-' || value === '|+' || value === '>+') {
        const lines = yml.slice(match.index + match[0].length).split('\n');
        const body = [];
        for (const line of lines) {
            if (/^[A-Za-z_][\w-]*:/.test(line)) break;
            body.push(line.replace(/^\s{2}/, ''));
        }
        value = body.join('\n');
    } else if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1);
    }
    return value.trim();
}

export function answerSourceOf(bankRoot, bankId) {
    try {
        const yml = fs.readFileSync(path.join(bankRoot, 'bank', bankId, 'meta.yml'), 'utf8');
        const match = /^answerSource:\s*['"]?([^'"\s#]*)/m.exec(yml);
        return match ? match[1].trim() : '';
    } catch { return ''; }
}

export function answerTextOf(bankRoot, bankId) {
    try {
        const yml = fs.readFileSync(path.join(bankRoot, 'bank', bankId, 'meta.yml'), 'utf8');
        return metaScalar(yml, 'answer');
    } catch { return ''; }
}

export function analysisOf(bankRoot, bankId) {
    try {
        const yml = fs.readFileSync(path.join(bankRoot, 'bank', bankId, 'meta.yml'), 'utf8');
        return metaScalar(yml, 'analysis');
    } catch { return ''; }
}

/** q.tex 里是否已写入非空答案（不含解析环境）。 */
export function qtexAnswerPresent(tex) {
    if (!tex) return false;
    if (/\\djykh\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    if (/\\djytk\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    if (/\\djyda\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    return false;
}

/** q.tex 里是否已有非空 djyjiexi 解析环境。 */
export function qtexAnalysisApplied(tex) {
    if (!tex) return false;
    const match = /\\begin\{djyjiexi\}([\s\S]*?)\\end\{djyjiexi\}/.exec(tex);
    return Boolean(match && match[1].trim());
}

export function qtexAnswerApplied(tex) {
    if (!tex) return false;
    if (/\\djykh\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    if (/\\djytk\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    if (/\\djyda\{[^{}]*\S[^{}]*\}/.test(tex)) return true;
    if (/\\begin\{djyjiex\}/.test(tex)) return true;
    return false;
}

export function readQtex(bankRoot, bankId) {
    try { return fs.readFileSync(path.join(bankRoot, 'bank', bankId, 'q.tex'), 'utf8'); } catch { return null; }
}

/** 读 keys/<bankId>/ 当前冻结 key 与草稿状态。 */
export function readKeyState(examId, bankId) {
    const dir = examSubdir(examId, 'keys', bankId);
    const result = { bankId, hasSolution: false, hasDraft: false, draft: null, key: null, keyFile: null, index: null };
    try {
        result.hasSolution = fs.existsSync(path.join(dir, 'solution.json'));
        const draftFile = path.join(dir, 'draft.json');
        if (fs.existsSync(draftFile)) {
            result.draft = readJsonFile(draftFile, null);
            result.hasDraft = Boolean(result.draft);
        }
        const idx = readJsonFile(path.join(dir, 'index.json'), null);
        result.index = idx;
        let file = null;
        if (idx && Number.isInteger(Number(idx.current)) && Number(idx.current) > 0) {
            const candidate = path.join(dir, `answer_key.v${Number(idx.current)}.json`);
            if (fs.existsSync(candidate)) file = candidate;
        }
        if (!file) {
            const files = fs.existsSync(dir)
                ? fs.readdirSync(dir).filter((name) => /^answer_key\.v\d+\.json$/.test(name)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))
                : [];
            if (files.length > 0) file = path.join(dir, files[0]);
        }
        if (file) {
            result.keyFile = file;
            result.key = readJsonFile(file, null);
        }
    } catch { /* 目录缺失等按未解析处理 */ }
    return result;
}

/** D2 rows：答案基准逐题状态表。 */
export function keyRows(exam) {
    const bankRoot = currentBankRoot();
    const questions = questionRows(exam);
    return questions.map((q) => {
        const ks = readKeyState(exam.id, q.bankId);
        const key = ks.key && ks.key.status === 'frozen' ? ks.key : null;
        let state = 'unparsed';
        if (key) state = 'frozen';
        else if (ks.hasDraft) state = 'draft';
        const draft = ks.draft;
        const draftStats = draft ? {
            subs: Array.isArray(draft.subs) ? draft.subs.length : 0,
            lines: (draft.subs ?? []).reduce((sum, sub) => sum + (Array.isArray(sub.lines) ? sub.lines.length : 0), 0),
            points: (draft.subs ?? []).reduce((sum, sub) => sum + (sub.lines ?? []).filter((line) => line.is_point).length, 0),
            warn: String(draft.warn ?? '')
        } : null;
        const subsMax = key && q.score !== null
            ? splitScore(q.score, Array.isArray(key.subs) ? key.subs.length : 1).map((max, i) => ({ sub: String(key.subs?.[i]?.sub ?? i + 1), max }))
            : null;
        const tex = readQtex(bankRoot, q.bankId);
        return {
            bankId: q.bankId, no: q.no, type: q.type, score: q.score,
            state, hasSolution: ks.hasSolution, hasDraft: ks.hasDraft, frozen: Boolean(key),
            version: key ? key.version : null,
            sha256: key ? key.sha256 : null,
            frozenAt: key?.source?.frozen_at ?? null,
            frozenBy: key?.source?.frozen_by ?? null,
            draftStats, subsMax,
            answerSource: answerSourceOf(bankRoot, q.bankId),
            answerApplied: qtexAnswerApplied(tex),
            answerMissing: key ? keyAnswerMissing(key) : false,
            analysisMissing: !analysisOf(bankRoot, q.bankId) || !qtexAnalysisApplied(tex)
        };
    });
}

/** 客观题冻结 key 是否缺答案行（lock 门禁）。 */
export function keyAnswerMissing(key) {
    if (!key || !isObjectiveType(key.bank_type)) return false;
    const subs = Array.isArray(key.subs) ? key.subs : [];
    if (subs.length === 0) return true;
    return subs.some((sub) => !(sub.lines ?? []).some((line) => line && line.kind === 'answer' && String(line.text ?? '').trim() !== ''));
}

export function readSheets(examId, scanId) {
    const data = readJsonFile(examSubdir(examId, 'scans', scanId, 'sheets.json'), null);
    if (!data || !Array.isArray(data.sheets)) return [];
    return data.sheets.map((sheet, index) => ({
        groupId: String(sheet.group_id ?? `g${String(index + 1).padStart(2, '0')}`),
        bankId: String(sheet.bank_id ?? ''),
        no: sheet.no ?? null,
        studentRaw: sheet.student === undefined || sheet.student === null ? '' : String(sheet.student),
        allBlank: sheet.all_blank === true,
        orphan: sheet.orphan === true
    }));
}

export function doneScans(exam) {
    return (Array.isArray(exam?.scans) ? exam.scans : []).filter((scan) => scan && scan.status === 'done');
}

/**
 * 收集全部 done 扫描的 sheet，并按 E 节规则解析学生身份。
 * @returns {{sheets:Array, duplicates:Array, unresolved:Array, rosterStats:object}}
 */
export function studentSheetResolution(exam) {
    const roster = Array.isArray(exam.roster) ? exam.roster : [];
    const rosterMap = new Map(roster.map((row) => [String(row.studentNo), row]));
    const paperIds = new Set(Array.isArray(exam?.paper?.ids) ? exam.paper.ids : []);
    const sheets = [];
    const seen = new Map();
    const duplicates = [];

    for (const scan of doneScans(exam)) {
        const assignments = scan.assignments && typeof scan.assignments === 'object' ? scan.assignments : {};
        for (const sheet of readSheets(exam.id, scan.scanId)) {
            if (paperIds.size > 0 && !paperIds.has(sheet.bankId)) continue;
            let studentNo = null;
            let status = 'unresolved';
            const assigned = assignments[sheet.groupId];
            if (assigned && isValidBankId(String(assigned.studentNo ?? '')) && (rosterMap.size === 0 || rosterMap.has(String(assigned.studentNo)))) {
                studentNo = String(assigned.studentNo);
                status = 'assigned';
            } else if (sheet.studentRaw !== '') {
                if (rosterMap.size === 0 || rosterMap.has(sheet.studentRaw)) {
                    studentNo = sheet.studentRaw;
                    status = 'matched';
                }
            }
            const row = {
                scanId: scan.scanId, groupId: sheet.groupId, bankId: sheet.bankId, no: sheet.no,
                studentRaw: sheet.studentRaw, studentNo, status, allBlank: sheet.allBlank, orphan: sheet.orphan
            };
            sheets.push(row);
            if (status === 'unresolved') continue;
            const dupKey = `${studentNo}::${sheet.bankId}`;
            if (seen.has(dupKey)) {
                duplicates.push({ key: dupKey, studentNo, bankId: sheet.bankId, scanId: scan.scanId, groupId: sheet.groupId, firstScanId: seen.get(dupKey).scanId, firstGroupId: seen.get(dupKey).groupId });
            } else {
                seen.set(dupKey, row);
            }
        }
    }
    const unresolved = sheets.filter((row) => row.status === 'unresolved');
    const absentStudents = roster.filter((row) => row.absent === true);
    const matched = new Set(sheets.filter((row) => row.status === 'matched').map((row) => row.studentNo));
    const assigned = new Set(sheets.filter((row) => row.status === 'assigned').map((row) => row.studentNo));
    const presentStudents = new Set(sheets.filter((row) => row.studentNo).map((row) => row.studentNo));
    return {
        sheets, duplicates, unresolved,
        rosterStats: {
            matchedStudents: matched.size,
            assignedStudents: assigned.size,
            unresolved: new Set(unresolved.map((row) => `${row.scanId}:${row.groupId}`)).size,
            absent: absentStudents.length,
            present: presentStudents.size
        }
    };
}

/** 读全部判定（judging/judgments/<scanId>/*.json，跳过 _ 开头）。 */
export function loadJudgments(exam) {
    const map = new Map();
    const failed = [];
    for (const scan of doneScans(exam)) {
        const dir = examSubdir(exam.id, 'judging', 'judgments', scan.scanId);
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.json')) continue;
            const file = path.join(dir, name);
            if (name.startsWith('_')) {
                if (name === '_failed.json') {
                    const rows = readJsonFile(file, []);
                    if (Array.isArray(rows)) for (const row of rows) failed.push({ scanId: scan.scanId, groupId: String(row?.group_id ?? row?.groupId ?? ''), bankId: String(row?.bank_id ?? row?.bankId ?? ''), error: String(row?.error ?? row?.message ?? '模型调用失败') });
                }
                continue;
            }
            const judgment = readJsonFile(file, null);
            if (!judgment || typeof judgment !== 'object') continue;
            const groupId = String(judgment?.meta?.group_id ?? name.replace(/\.json$/, ''));
            const bankId = String(judgment.bank_id ?? judgment?.meta?.bank_id ?? '');
            map.set(`${scan.scanId}:${groupId}`, { scanId: scan.scanId, groupId, bankId, judgment, file: path.relative(examSubdir(exam.id), file) });
        }
    }
    return { map, failed };
}

export function loadObjectiveScores(exam) {
    const map = new Map();
    for (const scan of doneScans(exam)) {
        const dir = examSubdir(exam.id, 'scores', 'objective', scan.scanId);
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.json')) continue;
            const data = readJsonFile(path.join(dir, name), null);
            if (data && data.groupId) map.set(`${scan.scanId}:${data.groupId}`, data);
        }
    }
    return map;
}

export function loadManuals(exam) {
    const map = new Map();
    const dir = examSubdir(exam.id, 'manual');
    try {
        for (const scanId of fs.readdirSync(dir)) {
            const scanDir = path.join(dir, scanId);
            if (!fs.statSync(scanDir).isDirectory()) continue;
            for (const groupId of fs.readdirSync(scanDir)) {
                const groupDir = path.join(scanDir, groupId);
                if (!fs.statSync(groupDir).isDirectory()) continue;
                for (const name of fs.readdirSync(groupDir)) {
                    if (!name.endsWith('.json')) continue;
                    const data = readJsonFile(path.join(groupDir, name), null);
                    if (data && data.groupId) map.set(`${scanId}:${data.groupId}`, data);
                }
            }
        }
    } catch { /* 目录不存在 */ }
    return map;
}

/** 单张 sheet 的最终题级分（§7.5）。 */
export function resolveSheet(exam, sheet, ctx) {
    const key = `${sheet.scanId}:${sheet.groupId}`;
    const q = (ctx.questions || []).find((item) => item.bankId === sheet.bankId);
    const max = q && q.score !== null ? q.score : 0;
    const judgment = ctx.judgments.get(key)?.judgment ?? null;
    const objective = ctx.objectiveScores.get(key) ?? null;
    const manual = ctx.manuals.get(key) ?? null;
    const objectiveQuestion = isObjectiveType(q?.type ?? '');
    const resolved = resolveItem({
        manual,
        objective: objectiveQuestion ? objective : null,
        ai: objectiveQuestion ? null : (judgment ? { ...judgmentAiSummary(exam, sheet, judgment, ctx) } : null),
        max
    });
    return { ...resolved, judgment, objective, manualRecord: manual, max, question: q };
}

/** 主观题判定折算为 scoreSubjective 结果（缓存可选）。 */
export function judgmentAiSummary(exam, sheet, judgment, ctx) {
    const snapshot = (exam?.keys?.snapshot ?? []).find((item) => item.bankId === sheet.bankId);
    const keyState = ctx.keyStates?.get(sheet.bankId) ?? readKeyState(exam.id, sheet.bankId);
    const frozenKey = keyState.key;
    const keySubs = Array.isArray(frozenKey?.subs) ? frozenKey.subs : [];
    const subs = Array.isArray(snapshot?.subs) ? snapshot.subs : keySubs.map((sub, i) => ({ sub: String(sub.sub ?? i + 1), max: 0 }));
    // 懒引入避免顶层循环依赖
    return scoreCache(exam, sheet, judgment, frozenKey, subs);
}

import { scoreSubjective } from './exam-score.mjs';
const aiCache = new WeakMap();
function scoreCache(exam, sheet, judgment, frozenKey, subs) {
    let byFile = aiCache.get(exam);
    if (!byFile) { byFile = new Map(); aiCache.set(exam, byFile); }
    const key = `${sheet.scanId}:${sheet.groupId}`;
    let hit = byFile.get(key);
    if (!hit || hit.judgment !== judgment) {
        const scored = scoreSubjective(judgment, subs, frozenKey);
        const errorTag = firstErrorTag(judgment);
        hit = { ...scored, errorTag, score: scored.score };
        byFile.set(key, hit);
    }
    return hit;
}

function firstErrorTag(judgment) {
    const subs = Array.isArray(judgment?.subs) ? judgment.subs : [];
    for (const sub of subs) if (sub && sub.error_tag) return String(sub.error_tag);
    return null;
}

export function objectiveVerdictOf(exam, sheet, ctx) {
    const key = `${sheet.scanId}:${sheet.groupId}`;
    return ctx.objectiveScores.get(key) ?? null;
}

/**
 * 完整派生数据（A3 derived）：status / artifactsFresh / counts / gates。
 */
export function computeDerived(exam) {
    const questions = questionRows(exam);
    const configOk = isConfigComplete(exam);
    const rh = renderHashOf(exam);
    const fresh = (artifact) => Boolean(artifact && artifact.renderHash === rh && artifact.configVersion === exam?.config?.configVersion);
    const artifactsFresh = {
        paper: fresh(exam?.artifacts?.paper),
        cards: fresh(exam?.artifacts?.cards)
    };

    const keys = keyRows(exam);
    const keysFrozen = keys.filter((row) => row.state === 'frozen').length;
    const keysDraft = keys.filter((row) => row.state === 'draft').length;
    const keysUnparsed = keys.filter((row) => row.state === 'unparsed').length;
    const unfrozen = keys.filter((row) => row.state !== 'frozen').map((row) => row.bankId);
    const answerMissing = keys.filter((row) => row.frozen && row.answerMissing).map((row) => row.bankId);

    const res = studentSheetResolution(exam);
    const judgments = loadJudgments(exam);
    const objectiveScores = loadObjectiveScores(exam);
    const manuals = loadManuals(exam);
    const ctx = { questions, judgments: judgments.map, objectiveScores, manuals, keyStates: new Map(keys.map((row) => [row.bankId, readKeyState(exam.id, row.bankId)])) };

    const typeOf = new Map(questions.map((q) => [q.bankId, q.type]));
    const isObj = (bankId) => isObjectiveType(typeOf.get(bankId) ?? '');
    let judged = 0;
    let objectiveDone = 0;
    let aiDone = 0;
    let manualPending = 0;
    let manualResolved = 0;
    let missingObjective = 0;
    let missingSubjective = 0;
    let queued = 0;
    const presentSheets = [];
    for (const sheet of res.sheets) {
        const key = `${sheet.scanId}:${sheet.groupId}`;
        const j = judgments.map.get(key)?.judgment ?? null;
        const obj = objectiveScores.get(key) ?? null;
        const man = manuals.get(key) ?? null;
        const objective = isObj(sheet.bankId);
        const hasJudgment = Boolean(j);
        if (man) manualResolved += 1;
        const hasAny = hasJudgment || Boolean(man) || (objective && Boolean(obj));
        if (hasAny) judged += 1;
        if (objective) { if (hasJudgment || Boolean(man) || Boolean(obj)) objectiveDone += 1; else missingObjective += 1; }
        else if (hasJudgment || Boolean(man)) aiDone += 1;
        else missingSubjective += 1;
        if (!sheet.studentNo) continue;
        presentSheets.push(sheet);
        if (man) continue;
        const reasons = manualReasons({ judgment: j, objective: obj });
        if (reasons.length > 0) {
            queued += 1;
            manualPending += 1;
        }
    }
    const duplicates = res.duplicates;
    const unresolved = res.unresolved;
    const scansDone = doneScans(exam).length;
    const counts = {
        questions: questions.length,
        keysFrozen, keysDraft, keysUnparsed,
        scansDone,
        sheets: res.sheets.length,
        expected: res.sheets.length,
        judged,
        objectiveDone,
        aiDone,
        manualPending,
        manualResolved,
        unresolvedStudents: unresolved.length,
        absent: res.rosterStats.absent,
        duplicates: duplicates.length
    };

    const runningJobs = readJobs(exam.id).filter((job) => job.status === 'running' || job.status === 'queued');
    const gradingRunning = runningJobs.some((job) => job.type === 'exam-grade') || exam?.grading?.objective?.status === 'running' || exam?.grading?.ai?.status === 'running';

    const blockers = [];
    if (scansDone === 0) blockers.push({ code: 'scans-missing', message: '尚未上传答题卡' });
    if (gradingRunning) blockers.push({ code: 'grading-running', message: '判分任务正在运行' });
    const missingTotal = missingObjective + missingSubjective;
    if (missingTotal > 0 && scansDone > 0) {
        const details = [];
        for (const sheet of res.sheets) {
            const key = `${sheet.scanId}:${sheet.groupId}`;
            const hasJ = judgments.map.has(key);
            const hasM = manuals.has(key);
            const hasO = isObj(sheet.bankId) && objectiveScores.has(key);
            if (!hasJ && !hasM && !hasO) details.push({ scanId: sheet.scanId, groupId: sheet.groupId, bankId: sheet.bankId });
            if (details.length >= 20) break;
        }
        blockers.push({ code: 'missing-judgments', message: `仍有 ${missingTotal} 张答题卡没有判定`, details });
    }
    if (manualPending > 0) blockers.push({ code: 'manual-pending', message: `仍有 ${manualPending} 份待人工复核`, details: { pending: manualPending } });
    if (unresolved.length > 0) blockers.push({ code: 'unresolved-student', message: `有 ${unresolved.length} 张答题卡无法识别学号`, details: unresolved.slice(0, 20).map((row) => ({ scanId: row.scanId, groupId: row.groupId, bankId: row.bankId })) });
    if (duplicates.length > 0) blockers.push({ code: 'duplicate-sheet', message: `同一学生同一题出现多张卡（${duplicates.length} 处）`, details: duplicates.slice(0, 20) });

    const artifactsOk = artifactsFresh.paper && artifactsFresh.cards;
    const keysOk = questions.length > 0 && keysFrozen === questions.length;
    const lockOk = keysOk && answerMissing.length === 0;
    const hasGradingRecords = judged > 0 || manualResolved > 0 || objectiveScores.size > 0;
    // 先算状态，再用「本次派生的状态」判定门禁（exam.status 落盘值可能滞后一轮）
    const status = deriveStatus(exam, { configOk, paper: exam?.paper, artifactsFresh, keysOk, scansDone, missingTotal, manualPending, gradingRunning });
    const scansGateOk = configOk && (status === 'keysLocked' || (status === 'scanReady' && !hasGradingRecords)) && runningJobs.length === 0;
    const gates = {
        artifacts: { ok: artifactsOk, reason: artifactsOk ? '' : '考试卷或答题卡尚未生成，或分值/标题已变更需要重新生成' },
        keys: { ok: keysOk, reason: keysOk ? '' : `还有 ${questions.length - keysFrozen} 题未冻结答案` },
        lock: { ok: lockOk, reason: lockOk ? '' : (answerMissing.length > 0 ? `${answerMissing.length} 道客观题缺少标准答案行` : `还有 ${questions.length - keysFrozen} 题未冻结答案`), unfrozen: answerMissing.length > 0 ? answerMissing : unfrozen },
        scans: { ok: scansGateOk, reason: scansGateOk ? '' : (status === 'scanReady' && hasGradingRecords ? '已存在判分记录，清除判分后才能继续上传' : '需先锁定答案并完成卷/卡生成') },
        grading: { ok: configOk && examsHasScansForGrading(exam, res, keysOk), reason: configOk ? '' : '配置不完整' },
        results: { ok: blockers.length === 0 && scansDone > 0, reason: blockers[0]?.message ?? (scansDone === 0 ? '尚未上传答题卡' : '') },
        publish: { ok: blockers.length === 0 && scansDone > 0 && (status === 'graded' || status === 'published' || status === 'archived'), reason: blockers[0]?.message ?? '', blockers: blockers.map((item) => item.code) },
        export: { ok: blockers.length === 0 && scansDone > 0 && ['graded', 'published', 'archived'].includes(status), reason: blockers[0]?.message ?? '' }
    };

    return {
        status, artifactsFresh, counts, gates, renderHash: rh,
        blockers, keys, questions, sheetResolution: res,
        records: { judgments: judgments.map, failed: judgments.failed, objectiveScores, manuals },
        runningJobs
    };
}

function examsHasScansForGrading(exam, res, keysOk) {
    if (!keysOk || res.sheets.length === 0) return false;
    return doneScans(exam).length > 0 && Boolean(exam?.keys?.locked);
}

export function renderHashOf(exam) {
    const ids = Array.isArray(exam?.paper?.ids) ? exam.paper.ids : [];
    const per = (Array.isArray(exam?.config?.perQuestion) ? exam.config.perQuestion : []).map((item) => ({ bankId: item.bankId, no: item.no, score: item.score }));
    // 稳定序列化：字段顺序固定
    return sha256Hex(JSON.stringify({ title: exam?.title ?? '', ids, perQuestion: per }));
}

import { createHash } from 'node:crypto';
export function sha256Hex(input) {
    return createHash('sha256').update(input).digest('hex');
}

/** §4.1 状态派生。 */
export function deriveStatus(exam, s) {
    if (exam?.archivedAt) return 'archived';
    if (exam?.publish) return 'published';
    if (s.gradingRunning) return 'grading';
    if (!s.paper || !Array.isArray(s.paper.ids) || s.paper.ids.length === 0 || !s.configOk) return 'draft';
    if (!exam?.keys?.locked) {
        return (s.artifactsFresh.paper && s.artifactsFresh.cards) ? 'paperReady' : 'configured';
    }
    if (s.scansDone === 0) return 'keysLocked';
    if (s.missingTotal === 0 && s.manualPending === 0) return 'graded';
    return 'scanReady';
}

export { LOW_CONFIDENCE };
