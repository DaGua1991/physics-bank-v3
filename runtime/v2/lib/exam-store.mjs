/**
 * 考试阅卷 · 工作区存储（状态目录）。
 *
 * 落点：<stateDir>/exams/<examId>/…（与 v2 题库根隔离；stateDir 由 config-store 决定，支持 PB3_STATE_DIR）。
 * 约束：原子写（tmp+rename）、按考试串行互斥、审计写 exam.json.audit（上限 500）、备份到 backups/。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import configStore from '../../config-store.cjs';
import { writeJsonAtomic, readJsonFile } from './job-protocol.mjs';

export const EXAM_ID_RE = /^EX-\d{8}-[a-z0-9]{4}$/;
export const SCAN_ID_RE = /^s-[a-z0-9]{8}$/;
export const BANK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const AUDIT_LIMIT = 500;
export const MAX_SCANS = 10;
export const UPLOAD_LIMIT = 100 * 1024 * 1024;

export function stateDir() {
    return path.resolve(configStore.stateDir());
}
export function examsRoot() {
    return path.join(stateDir(), 'exams');
}
export function trashRoot() {
    return path.join(examsRoot(), '_trash');
}
export function examDir(examId) {
    return path.join(examsRoot(), examId);
}
export function examFile(examId) {
    return path.join(examDir(examId), 'exam.json');
}
export function isValidExamId(id) {
    return EXAM_ID_RE.test(String(id ?? ''));
}
export function isValidBankId(id) {
    return BANK_ID_RE.test(String(id ?? '')) && !String(id).includes('..');
}
export function isValidScanId(id) {
    return SCAN_ID_RE.test(String(id ?? ''));
}
export function isInside(root, target) {
    const rel = path.relative(path.resolve(root), path.resolve(target));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** 本地日期 EX-YYYYMMDD-xxxx（4 位小写 hex）。 */
export function newExamId() {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `EX-${stamp}-${randomUUID().replace(/-/g, '').slice(0, 4)}`;
}

export function newScanId() {
    return `s-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

export function nowIso() {
    return new Date().toISOString();
}

export function examSubdir(examId, ...parts) {
    return path.join(examDir(examId), ...parts);
}

export function ensureExamDirs(examId) {
    for (const sub of ['keys', 'exports', 'exports/_history', 'cards', 'cards/_history', 'jobs', 'scans', 'judging', 'judging/judgments', 'judging/runs', 'scores', 'scores/objective', 'manual', 'publish', 'backups']) {
        fs.mkdirSync(examSubdir(examId, sub), { recursive: true });
    }
}

const cache = new Map();

export function invalidateExam(id) {
    if (id) cache.delete(id);
    else cache.clear();
}

/** 读取 exam.json；不存在返回 null；损坏抛 500。 */
export function loadExam(examId) {
    if (!isValidExamId(examId)) return null;
    const file = examFile(examId);
    let stat = null;
    try { stat = fs.statSync(file); } catch { stat = null; }
    if (!stat) { cache.delete(examId); return null; }
    const cached = cache.get(examId);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return JSON.parse(JSON.stringify(cached.data));
    }
    try {
        const raw = fs.readFileSync(file, 'utf8');
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || data.id !== examId) {
            throw Object.assign(new Error('考试状态文件损坏'), { status: 500, code: 'internal' });
        }
        cache.set(examId, { mtimeMs: stat.mtimeMs, size: stat.size, data });
        return JSON.parse(raw);
    } catch (error) {
        if (error?.status === 500) throw error;
        throw Object.assign(new Error('考试状态文件损坏'), { status: 500, code: 'internal' });
    }
}

export function saveExam(exam) {
    if (!exam || !isValidExamId(exam.id)) throw Object.assign(new Error('考试 ID 不合法'), { status: 400, code: 'bad-id' });
    exam.updatedAt = nowIso();
    if (Array.isArray(exam.audit) && exam.audit.length > AUDIT_LIMIT) {
        exam.audit = exam.audit.slice(exam.audit.length - AUDIT_LIMIT);
    }
    ensureExamDirs(exam.id);
    writeJsonAtomic(examFile(exam.id), exam);
    try { const st = fs.statSync(examFile(exam.id)); cache.set(exam.id, { mtimeMs: st.mtimeMs, size: st.size, data: JSON.parse(JSON.stringify(exam)) }); } catch { cache.delete(exam.id); }
    return exam;
}

export function audit(exam, by, action, detail = '') {
    if (!Array.isArray(exam.audit)) exam.audit = [];
    exam.audit.push({ at: nowIso(), by: String(by ?? '').slice(0, 30), action: String(action), detail: String(detail ?? '').slice(0, 300) });
    if (exam.audit.length > AUDIT_LIMIT) exam.audit = exam.audit.slice(exam.audit.length - AUDIT_LIMIT);
}

export function listExamIds() {
    try {
        return fs.readdirSync(examsRoot(), { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && isValidExamId(entry.name))
            .map((entry) => entry.name);
    } catch { return []; }
}

/** 按考试串行互斥：同一考试的写操作排队，不同考试互不阻塞。 */
const chains = new Map();
export function withExamMutex(examId, fn) {
    const key = String(examId ?? '');
    const previous = chains.get(key) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(() => fn());
    const guard = run.catch(() => {}).finally(() => {
        if (chains.get(key) === guard) chains.delete(key);
    });
    chains.set(key, guard);
    return run;
}

/** 备份考试内指定相对路径到 backups/<ts>-<label>/，返回相对 exam 目录的备份目录名。 */
export function backupExamParts(examId, parts, label) {
    const stamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
    const rel = path.join('backups', `${stamp}-${String(label || 'backup').replace(/[^\w-]/g, '')}`);
    const dest = examSubdir(examId, rel);
    try {
        fs.mkdirSync(dest, { recursive: true });
        for (const part of parts) {
            const src = examSubdir(examId, part);
            if (!fs.existsSync(src)) continue;
            const target = path.join(dest, part);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.cpSync(src, target, { recursive: true });
        }
    } catch (error) {
        throw Object.assign(new Error(`备份失败：${error?.message ?? error}`), { status: 500, code: 'backup-failed' });
    }
    return rel;
}

/** 删除考试：整目录备份到 exams/_trash/<ts>-<id>/ 后再删原目录。 */
export function trashExam(examId) {
    const stamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
    const target = path.join(trashRoot(), `${stamp}-${examId}`);
    try {
        fs.mkdirSync(trashRoot(), { recursive: true });
        fs.cpSync(examDir(examId), target, { recursive: true });
        if (!fs.existsSync(target)) throw new Error('备份目录不存在');
    } catch (error) {
        throw Object.assign(new Error(`备份失败：${error?.message ?? error}`), { status: 500, code: 'backup-failed' });
    }
    fs.rmSync(examDir(examId), { recursive: true, force: true });
    invalidateExam(examId);
    return target;
}

/* ----------------------------- 任务快照（读用） ----------------------------- */

export function readJobs(examId) {
    const dir = examSubdir(examId, 'jobs');
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const job = readJsonFile(path.join(dir, name), null);
        if (job && typeof job === 'object') out.push(job);
    }
    return out;
}

export function writeJob(examId, job) {
    const file = examSubdir(examId, 'jobs', `${job.id}.json`);
    writeJsonAtomic(file, job);
    return job;
}

export function activeJobs(examId) {
    return readJobs(examId).filter((job) => job.status === 'running' || job.status === 'queued');
}
