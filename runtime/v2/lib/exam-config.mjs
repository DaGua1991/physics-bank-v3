/**
 * 考试阅卷 · 配置域：考试草稿、试卷绑定/组卷、分值配置、名单、配置自检。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { writeJsonAtomic, readJsonFile } from './job-protocol.mjs';
import {
    newExamId, nowIso, ensureExamDirs, isValidBankId, audit
} from './exam-store.mjs';
import {
    computeDerived, isConfigComplete, questionRows, renderHashOf, readQtex, keyRows
} from './exam-view.mjs';

export const PAPER_MAX = 100;
export const EXAM_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function fail(status, code, message, details) {
    const error = new Error(message || code);
    error.status = status;
    error.code = code;
    if (details !== undefined) error.details = details;
    return error;
}

/* ------------------------------- 基础校验 ------------------------------- */

export function requireBy(body) {
    const by = String(body?.by ?? '').trim();
    if (by === '') throw fail(400, 'missing-by', '缺少署名 by（1–30 字）');
    if (by.length > 30) throw fail(400, 'missing-by', '署名 by 过长（≤30 字）');
    return by;
}

export function normalizeTitle(value) {
    const title = String(value ?? '').trim();
    if (title === '' || title.length > 60) throw fail(400, 'bad-title', '考试标题需为 1–60 字');
    return title;
}

export function normalizeExamAt(value) {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value);
    if (!EXAM_AT_RE.test(text)) throw fail(400, 'bad-config', '考试时间格式应为 YYYY-MM-DDTHH:mm', { field: 'examAt' });
    return text;
}

export function normalizeDuration(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 600) throw fail(400, 'bad-config', '考试时长应为 1–600 的整数（分钟）', { field: 'durationMin' });
    return n;
}

export function normalizeClassId(value) {
    const text = String(value ?? '').trim();
    if (text.length > 40) throw fail(400, 'bad-config', '班级名称不能超过 40 字', { field: 'classId' });
    return text;
}

export function normalizeNote(value) {
    const text = String(value ?? '').trim();
    if (text.length > 500) throw fail(400, 'bad-config', '备注不能超过 500 字', { field: 'note' });
    return text;
}

export function emptyExam(body, bankRoot) {
    const by = requireBy(body);
    const title = normalizeTitle(body.title);
    const examAt = normalizeExamAt(body.examAt);
    const durationMin = normalizeDuration(body.durationMin);
    const classId = normalizeClassId(body.classId);
    const note = normalizeNote(body.note);
    const stamp = nowIso();
    return {
        schema: 'pb.exam/1',
        id: newExamId(),
        title,
        status: 'draft',
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: by,
        bankRoot,
        paper: null,
        config: {
            examAt, durationMin, classId, note,
            totalScore: 0, perQuestion: [], configVersion: 0, updatedAt: null
        },
        roster: [],
        keys: { locked: false, lockedAt: null, lockedBy: null, lockVersion: 0, snapshot: [], history: [] },
        artifacts: { paper: null, cards: null },
        scans: [],
        grading: {
            objective: { jobId: null, status: 'idle', done: 0, total: 0, failed: 0, updatedAt: null },
            ai: { jobId: null, status: 'idle', done: 0, total: 0, failed: 0, updatedAt: null },
            manual: { resolved: 0, pending: 0 }
        },
        backfill: { at: null, by: null, rows: [] },
        publish: null,
        publishHistory: [],
        archivedAt: null,
        audit: []
    };
}

export function createExamRecord(body, bankRoot) {
    const exam = emptyExam(body, bankRoot);
    ensureExamDirs(exam.id);
    audit(exam, exam.createdBy, 'exam.create', exam.title);
    return exam;
}

/* ----------------------------- 题库索引读取 ----------------------------- */

function parseYamlScalar(yml, key) {
    const match = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(yml);
    if (!match) return '';
    return match[1].trim().replace(/^['"]|['"]$/g, '');
}

/** 读取题库索引（缺失/损坏时返回空表，不抛错）。 */
export function readBankIndex(bankRoot) {
    const map = new Map();
    try {
        const data = JSON.parse(fs.readFileSync(path.join(bankRoot, 'index.json'), 'utf8'));
        for (const item of Array.isArray(data.items) ? data.items : []) {
            if (item && item.id) map.set(String(item.id), item);
        }
    } catch { /* 索引缺失时逐题读 meta */ }
    return map;
}

/** 题目元数据（索引优先，缺则读 meta.yml）。 */
export function questionMeta(bankRoot, bankId, indexMap) {
    const hit = indexMap?.get?.(bankId);
    if (hit) {
        return {
            bankId,
            type: String(hit.type ?? ''),
            title: String(hit.title ?? ''),
            track: String(hit.track ?? ''),
            source: String(hit.source ?? ''),
            stage: String(hit.stage ?? ''),
            board: String(hit.board ?? ''),
            exists: true
        };
    }
    const dir = path.join(bankRoot, 'bank', bankId);
    const qtex = readQtex(bankRoot, bankId);
    if (qtex === null) return { bankId, type: '', title: '', track: '', source: '', stage: '', board: '', exists: false };
    let yml = '';
    try { yml = fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8'); } catch { /* 无 meta */ }
    const titleMatch = /\\title\{([^}]*)\}/.exec(qtex) || /\\begin\{djyproblem\}\s*\[?[^\]]*\]?\s*([^\n]*)/.exec(qtex);
    return {
        bankId,
        type: parseYamlScalar(yml, 'type'),
        title: parseYamlScalar(yml, 'title') || (titleMatch ? titleMatch[1].trim() : ''),
        track: parseYamlScalar(yml, 'track'),
        source: parseYamlScalar(yml, 'source'),
        stage: parseYamlScalar(yml, 'stage'),
        board: parseYamlScalar(yml, 'board'),
        exists: true
    };
}

/** 从 q.tex 猜分值提示「（N分）」。 */
export function scoreHintOf(bankRoot, bankId) {
    const tex = readQtex(bankRoot, bankId);
    if (!tex) return null;
    const match = /（\s*(\d+(?:\.\d+)?)\s*分\s*）/.exec(tex);
    return match ? Number(match[1]) : null;
}

/* ------------------------------- 精品卷库 ------------------------------- */

export function papersFile(bankRoot) {
    return path.join(bankRoot, '工具箱', '试卷', 'papers.json');
}

export function readPapersStore(bankRoot) {
    const file = papersFile(bankRoot);
    if (!fs.existsSync(file)) return { version: 1, paperTree: { nodes: [] }, sourceGroups: {} };
    const data = readJsonFile(file, null);
    if (!data || typeof data !== 'object' || !data.paperTree || !Array.isArray(data.paperTree.nodes)) {
        return { version: 1, paperTree: { nodes: [] }, sourceGroups: {} };
    }
    return data;
}

export function writePapersStore(bankRoot, store) {
    const file = papersFile(bankRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.bak`); } catch { /* 备份失败不阻断 */ }
    }
    writeJsonAtomic(file, store);
}

/* ------------------------------- 试卷绑定 ------------------------------- */

function dedupeIds(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const value of raw) {
        const id = String(value ?? '').trim();
        if (id === '') continue;
        if (!isValidBankId(id)) throw fail(400, 'bad-paper', `题号不合法：${id.slice(0, 40)}`);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

/**
 * 绑定已有精品卷或组卷并存卷（B1）。
 * @returns {{exam:object, paperNode:object|null}}
 */
export function bindPaper(exam, body, bankRoot) {
    const by = requireBy(body);
    const mode = String(body?.mode ?? '');
    if (mode !== 'existing' && mode !== 'compose') throw fail(400, 'bad-paper', 'mode 必须是 existing 或 compose');
    let ids = [];
    let paperName = '';
    let paperId = null;
    let origin = mode;
    let paperNode = null;

    if (mode === 'existing') {
        const wanted = String(body?.paperId ?? '').trim();
        if (wanted === '') throw fail(400, 'bad-paper', '缺少 paperId');
        const store = readPapersStore(bankRoot);
        const node = store.paperTree.nodes.find((item) => item && item.id === wanted && item.type === 'paper');
        if (!node) throw fail(404, 'paper-not-found', '精品卷不存在');
        ids = dedupeIds(node.ids);
        if (ids.length === 0) throw fail(400, 'paper-empty', '该精品卷没有题目');
        if (ids.length > PAPER_MAX) throw fail(400, 'paper-too-large', `题目数量超过上限 ${PAPER_MAX}`);
        paperName = String(node.name ?? '').trim() || '未命名试卷';
        paperId = String(node.id);
    } else {
        ids = dedupeIds(body?.ids);
        if (ids.length === 0) throw fail(400, 'paper-empty', '至少要选择 1 道题');
        if (ids.length > PAPER_MAX) throw fail(400, 'paper-too-large', `题目数量超过上限 ${PAPER_MAX}`);
        if (body?.saveToPaper !== true) throw fail(400, 'bad-paper', '一期组卷必须同时存入精品卷（saveToPaper:true）');
        const name = String(body?.name ?? '').trim();
        if (name === '' || name.length > 60) throw fail(400, 'bad-paper', '试卷名称需为 1–60 字');
        const indexMap = readBankIndex(bankRoot);
        const missing = ids.filter((id) => !indexMap.has(id) && !fs.existsSync(path.join(bankRoot, 'bank', id, 'q.tex')));
        if (missing.length > 0) throw fail(400, 'unknown-ids', `有 ${missing.length} 个题号不在题库中`, { missing });
        const store = readPapersStore(bankRoot);
        const nodes = store.paperTree.nodes;
        let parent = null;
        if (body?.parent !== undefined && body?.parent !== null && body?.parent !== '') {
            parent = String(body.parent);
            if (!nodes.some((item) => item && item.id === parent && item.type === 'folder')) throw fail(400, 'bad-paper', '归属文件夹不存在');
        }
        const stamp = nowIso();
        const newId = randomUUID().replace(/-/g, '').slice(0, 10);
        paperNode = {
            id: newId, type: 'paper', name, parent, ids: [...ids], origin: 'manual',
            createdAt: stamp, updatedAt: stamp,
            exportConfig: {
                template: 'guaExam', title: '', paperInfo: '', groupBy: 'none', printAnswer: false, compile: true, clean: true
            },
            downloads: 0
        };
        nodes.push(paperNode);
        writePapersStore(bankRoot, store);
        paperName = name;
        paperId = newId;
    }

    exam.paper = {
        paperId, paperName, origin, sourcePaperId: mode === 'existing' ? paperId : null,
        ids: [...ids], startNo: 1, snapshotAt: nowIso(), paperHash: sha256Of(ids.join(','))
    };
    exam.config.perQuestion = []; // 换卷必须重新填分值
    exam.config.totalScore = 0;
    exam.config.configVersion = Number(exam.config.configVersion || 0) + 1;
    exam.config.updatedAt = nowIso();
    exam.keys.snapshot = [];
    audit(exam, by, 'paper.bind', `${paperName}（${ids.length} 题，${mode === 'existing' ? '已有精品卷' : '组卷存卷'}）`);
    return { exam, paperNode };
}

function sha256Of(text) {
    return createHash('sha256').update(String(text)).digest('hex');
}

/* ------------------------------- 配置保存 ------------------------------- */

/** 允许在考试配置中修正的题型（与题库既有题型一致；其它自定义题型仅允许保持题库原值）。 */
const QUESTION_TYPE_ALLOWED = new Set(['选择题', '填空题', '实验题', '计算题']);

export function validatePerQuestion(exam, rawPer, rawTotal, bankRoot) {
    const ids = Array.isArray(exam?.paper?.ids) ? exam.paper.ids : [];
    if (ids.length === 0) throw fail(400, 'bad-config', '尚未绑定试卷', { field: 'paper' });
    if (!Array.isArray(rawPer) || rawPer.length !== ids.length) {
        throw fail(400, 'bad-config', '逐题分值必须与试卷题目一一对应且等长', { field: 'perQuestion', expected: ids.length, got: Array.isArray(rawPer) ? rawPer.length : null });
    }
    const indexMap = readBankIndex(bankRoot);
    const out = [];
    let sum = 0;
    for (let i = 0; i < ids.length; i += 1) {
        const item = rawPer[i];
        if (!item || String(item.bankId) !== ids[i]) {
            throw fail(400, 'bad-config', `第 ${i + 1} 题与试卷顺序不一致`, { field: 'perQuestion', index: i });
        }
        const score = Number(item.score);
        if (!Number.isFinite(score) || score < 0.5 || score > 100 || Math.round(score * 2) !== score * 2) {
            throw fail(400, 'bad-score', `第 ${i + 1} 题分值不合法（需 0.5–100 且 0.5 步进）`, { bankId: ids[i], min: 0.5, max: 100, step: 0.5 });
        }
        const meta = questionMeta(bankRoot, ids[i], indexMap);
        const rawType = String(item.type ?? '').trim();
        if (rawType.length > 20) {
            throw fail(400, 'bad-config', `第 ${i + 1} 题题型过长`, { field: 'perQuestion', index: i, bankId: ids[i] });
        }
        if (rawType && !QUESTION_TYPE_ALLOWED.has(rawType) && rawType !== String(meta.type || '').trim()) {
            throw fail(400, 'bad-config', `第 ${i + 1} 题题型不合法：${rawType}`, { field: 'perQuestion', index: i, bankId: ids[i], allowed: Array.from(QUESTION_TYPE_ALLOWED) });
        }
        const type = rawType || meta.type || '';
        out.push({ bankId: ids[i], no: i + 1, type, score });
        sum += score;
    }
    sum = Math.round(sum * 2) / 2;
    if (rawTotal !== undefined && rawTotal !== null) {
        const total = Number(rawTotal);
        if (!Number.isFinite(total) || Math.round(total * 2) !== total * 2) {
            throw fail(400, 'bad-config', '总分不合法', { field: 'totalScore' });
        }
        if (Math.abs(total - sum) > 1e-9) {
            throw fail(400, 'total-mismatch', `总分 ${total} 与逐题合计 ${sum} 不一致`, { sum, totalScore: total });
        }
    }
    return { perQuestion: out, totalScore: sum };
}

/**
 * 保存基本信息 + 逐题分值（B3）。整请求先校验后写。
 */
export function applyConfig(exam, body, bankRoot) {
    const by = requireBy(body);
    const next = {
        title: body.title !== undefined ? normalizeTitle(body.title) : exam.title,
        examAt: body.examAt !== undefined ? normalizeExamAt(body.examAt) : exam.config.examAt,
        durationMin: body.durationMin !== undefined ? normalizeDuration(body.durationMin) : exam.config.durationMin,
        classId: body.classId !== undefined ? normalizeClassId(body.classId) : exam.config.classId,
        note: body.note !== undefined ? normalizeNote(body.note) : exam.config.note
    };
    const { perQuestion, totalScore } = validatePerQuestion(exam, body.perQuestion, body.totalScore, bankRoot);
    const oldHash = renderHashOf(exam);
    const oldPer = JSON.stringify(exam.config.perQuestion);
    exam.title = next.title;
    exam.config.examAt = next.examAt;
    exam.config.durationMin = next.durationMin;
    exam.config.classId = next.classId;
    exam.config.note = next.note;
    exam.config.perQuestion = perQuestion;
    exam.config.totalScore = totalScore;
    const changed = JSON.stringify(perQuestion) !== oldPer;
    if (changed || next.title !== undefined) exam.config.configVersion = Number(exam.config.configVersion || 0) + 1;
    exam.config.updatedAt = nowIso();
    const newHash = renderHashOf(exam);
    const invalidated = { paper: oldHash !== newHash, cards: oldHash !== newHash };
    audit(exam, by, 'config.save', `${perQuestion.length} 题 / 满分 ${totalScore} / ${next.durationMin ?? '—'} 分钟`);
    return { exam, configVersion: exam.config.configVersion, renderHash: newHash, invalidated, titleChanged: next.title !== undefined };
}

export function updateBasicInfo(exam, body) {
    const by = requireBy(body);
    const keys = ['title', 'examAt', 'durationMin', 'classId', 'note'];
    const present = keys.filter((key) => body[key] !== undefined);
    if (present.length === 0) throw fail(400, 'bad-request', '至少提供 title/examAt/durationMin/classId/note 之一');
    const oldHash = renderHashOf(exam);
    let titleChanged = false;
    if (body.title !== undefined) {
        const title = normalizeTitle(body.title);
        if (title !== exam.title) { exam.title = title; titleChanged = true; }
    }
    if (body.examAt !== undefined) exam.config.examAt = normalizeExamAt(body.examAt);
    if (body.durationMin !== undefined) exam.config.durationMin = normalizeDuration(body.durationMin);
    if (body.classId !== undefined) exam.config.classId = normalizeClassId(body.classId);
    if (body.note !== undefined) exam.config.note = normalizeNote(body.note);
    if (titleChanged) exam.config.configVersion = Number(exam.config.configVersion || 0) + 1;
    const newHash = renderHashOf(exam);
    audit(exam, by, 'exam.update', present.join(','));
    return { exam, titleChanged, invalidated: oldHash !== newHash };
}

/* ------------------------------- 学生名单 ------------------------------- */

const STUDENT_NO_RE = /^[A-Za-z0-9._-]{1,30}$/;

export function applyRoster(exam, body) {
    const by = requireBy(body);
    const mode = body?.mode === 'merge' ? 'merge' : 'replace';
    if (!Array.isArray(body?.rows)) throw fail(400, 'bad-roster', 'rows 必须是数组');
    if (body.rows.length > 500) throw fail(400, 'bad-roster', '名单最多 500 人');
    const seen = new Set();
    const duplicates = [];
    const rows = [];
    for (const raw of body.rows) {
        const studentNo = String(raw?.studentNo ?? '').trim();
        if (!STUDENT_NO_RE.test(studentNo)) throw fail(400, 'bad-roster', `学号不合法：${studentNo.slice(0, 30)}`);
        if (seen.has(studentNo)) { duplicates.push(studentNo); continue; }
        seen.add(studentNo);
        rows.push({
            studentNo,
            name: String(raw?.name ?? '').trim().slice(0, 20),
            seatNo: String(raw?.seatNo ?? '').trim().slice(0, 10),
            absent: false
        });
    }
    if (duplicates.length > 0) throw fail(400, 'bad-roster', `学号重复：${duplicates.slice(0, 10).join('、')}`, { duplicates });
    const old = Array.isArray(exam.roster) ? exam.roster : [];
    const oldMap = new Map(old.map((row) => [row.studentNo, row]));
    let roster;
    if (mode === 'merge') {
        const nextMap = new Map(old.map((row) => [row.studentNo, { ...row }]));
        for (const row of rows) {
            const prev = nextMap.get(row.studentNo);
            nextMap.set(row.studentNo, { ...row, absent: prev ? prev.absent === true : false });
        }
        roster = [...nextMap.values()];
    } else {
        roster = rows.map((row) => ({ ...row, absent: false }));
    }
    exam.roster = roster;
    audit(exam, by, 'roster.save', `${mode === 'merge' ? '合并' : '替换'} ${roster.length} 人`);
    return { roster, counts: { total: roster.length, absent: roster.filter((row) => row.absent === true).length } };
}

/* ------------------------------- 配置自检 ------------------------------- */

export function configIssues(exam, derived, options = {}) {
    const issues = [];
    const add = (code, level, message, targets) => issues.push({ code, level, message, ...(targets ? { targets } : {}) });
    const bankRoot = options.bankRoot || '';
    if (!exam.paper || !Array.isArray(exam.paper.ids)) { add('paper-missing', 'error', '尚未选择试卷', ['paper']); return issues; }
    if (exam.paper.ids.length === 0) add('paper-empty', 'error', '试卷没有题目', ['paper']);

    const questions = questionRows(exam);
    if (bankRoot) {
        const missing = [];
        for (const id of exam.paper.ids) if (!fs.existsSync(path.join(bankRoot, 'bank', id, 'q.tex'))) missing.push(id);
        if (missing.length > 0) add('unknown-ids', 'error', `有 ${missing.length} 道题在题库中已不存在：${missing.slice(0, 5).join('、')}`, ['paper']);
    }

    const per = Array.isArray(exam.config?.perQuestion) ? exam.config.perQuestion : [];
    if (per.length === 0) add('config-missing', 'error', '尚未填写逐题分值', ['config']);
    else if (per.length !== exam.paper.ids.length) add('score-missing', 'error', '逐题分值与题目数量不一致', ['config']);
    else {
        const invalid = per.filter((item) => !(Number.isFinite(Number(item.score)) && Number(item.score) >= 0.5 && Number(item.score) <= 100 && Math.round(Number(item.score) * 2) === Number(item.score) * 2));
        if (invalid.length > 0) add('score-invalid', 'error', `有 ${invalid.length} 题分值不合法（需 0.5–100、0.5 步进）`, ['config']);
        if (per.some((item) => item.score === null || item.score === undefined)) add('score-missing', 'error', '有题目尚未填写分值', ['config']);
        const sum = Math.round(per.reduce((acc, item) => acc + (Number(item.score) || 0), 0) * 2) / 2;
        if (Number.isFinite(Number(exam.config.totalScore)) && Math.abs(Number(exam.config.totalScore) - sum) > 1e-9) {
            add('total-mismatch', 'error', `总分 ${exam.config.totalScore} 与逐题合计 ${sum} 不一致`, ['config']);
        }
    }

    const counts = derived?.counts || {};
    if (counts.questions > 0) {
        if (counts.keysUnparsed > 0) add('keys-unparsed', 'warn', `还有 ${counts.keysUnparsed} 题尚未解析答案基准`, ['keys']);
        if (counts.keysDraft > 0 || counts.keysUnfrozen > 0) {
            const unfrozen = counts.questions - (counts.keysFrozen || 0);
            if (unfrozen > 0) add('keys-unfrozen', 'warn', `还有 ${unfrozen} 题答案未冻结`, ['keys']);
        }
        const keyProblem = (derived?.gates?.lock?.unfrozen || []);
        const missingAnswer = (derived?.keys || []).filter((row) => row.frozen && row.answerMissing).map((row) => row.bankId);
        if (missingAnswer.length > 0) add('key-answer-missing', 'warn', `${missingAnswer.length} 道客观题冻结答案缺少标准答案行`, ['keys']);
        void keyProblem;
    }

    const fresh = derived?.artifactsFresh || {};
    if (!exam.artifacts?.paper) add('artifacts-missing', 'warn', '尚未生成考试卷', ['paper']);
    else if (!fresh.paper) add('artifacts-stale', 'warn', '分值或标题已变更，考试卷需要重新生成', ['paper']);
    if (!exam.artifacts?.cards) add('artifacts-missing', 'warn', '尚未生成答题卡', ['cards']);
    else if (!fresh.cards) add('artifacts-stale', 'warn', '分值或标题已变更，答题卡需要重新生成', ['cards']);

    if ((exam.roster || []).length === 0) add('roster-empty', 'warn', '尚未导入学生名单（可用读出的学号或稍后导入）', ['roster']);
    if ((exam.scans || []).some((scan) => scan && scan.status === 'running')) add('scan-running', 'warn', '有答题卡正在检测中', ['scans']);
    if (counts.scansDone === 0) add('no-scans', 'warn', '尚未上传答题卡', ['scans']);
    if (counts.unresolvedStudents > 0) add('unresolved-students', 'error', `有 ${counts.unresolvedStudents} 张答题卡无法识别学号`, ['students']);
    if (counts.duplicates > 0) add('duplicate-sheet', 'error', `有 ${counts.duplicates} 处同一学生同一题多张卡`, ['results']);
    if (counts.manualPending > 0) add('manual-pending', 'warn', `有 ${counts.manualPending} 份待人工复核`, ['grading']);
    if (options.modelKey === false) add('model-key-missing', 'warn', '未检测到外部模型 Key，AI 解析与判分不可用', ['model']);
    if (options.scanRuntime === false) add('scan-runtime-missing', 'warn', '扫描运行环境未就绪，请先在环境页安装依赖', ['scans']);
    return issues;
}

/** 派生并回写状态（不落盘）。 */
export function refreshExam(exam) {
    const derived = computeDerived(exam);
    exam.status = derived.status;
    exam.grading.manual = { resolved: derived.counts.manualResolved, pending: derived.counts.manualPending };
    return derived;
}

export { isConfigComplete, renderHashOf, keyRows };
