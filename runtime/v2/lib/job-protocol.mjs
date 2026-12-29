/**
 * v2 任务公共协议。
 *
 * 各任务模块保留各自的旧路径和领域动作；
 * 这里统一最容易漂移的部分：状态集合、任务 ID、目录枚举、原子 JSON
 * 与「未完成」判断（含等待用户/等待图-题确认等人工等待态）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** 进程正在执行（占队列/不可删除）。 */
export const JOB_RUNNING = new Set(['queued', 'running']);
/** 人工等待态：不会自己推进，但也不算完成，清理不得按 doneDays 删除。 */
export const JOB_WAITING = new Set(['waiting-user', 'waiting-figures', 'waiting-pdf']);
/** 兼容旧命名：活跃 = 进程执行中。 */
export const JOB_ACTIVE = JOB_RUNNING;
export const JOB_TERMINAL = new Set(['done', 'failed', 'cancelled', 'partial']);
export const JOB_STATUSES = new Set([...JOB_RUNNING, ...JOB_WAITING, ...JOB_TERMINAL]);
/** 各模块历史状态别名（对外统一输出规范状态）。 */
const JOB_STATUS_ALIASES = { error: 'failed', finished: 'done' };

/** 统一输出状态：未知值原样保留，不让旧任务字段静默消失。 */
export function normalizeJobStatus(status) {
    const raw = String(status ?? '').trim();
    if (raw === '') return 'unknown';
    return JOB_STATUS_ALIASES[raw] ?? raw;
}
export function jobStatusGroup(status) {
    const value = normalizeJobStatus(status);
    if (JOB_RUNNING.has(value)) return 'running';
    if (JOB_WAITING.has(value)) return 'waiting';
    if (JOB_TERMINAL.has(value)) return 'terminal';
    return 'unknown';
}

/** 任务类型展示名（未知类型回退到 type 本身）。 */
export const JOB_TYPE_LABELS = {
    toolbox: '工具箱任务',
    solve: '题目精修',
    pdf2img: 'PDF 转图片',
    judge: '判卷任务',
    cards: '答题卡生成',
    scans: '答题卡扫描',
    'judge-keys': '整卷解析',
    'intake': '统一识别',
    'solve-draft': '快速求解',
    'solve-batch': '批量求解',
    'exam-export': '生成考试卷',
    'exam-cards': '生成答题卡',
    'exam-keys': '批量解析答案',
    'exam-grade': '考试判分'
};
export function jobTypeLabel(type) {
    const key = String(type ?? '');
    return JOB_TYPE_LABELS[key] ?? key;
}

/** 统一能力位：前端只按 capabilities 渲染动作，不再按 type 硬编码。 */
export const JOB_CAPABILITY_KEYS = [
    'cancel', 'retry', 'delete', 'pin', 'reveal', 'archive', 'artifacts', 'download',
    'confirmFigures', 'applySolve', 'uploadPdf', 'ocrRun', 'ocrResult', 'format', 'prep'
];
export function emptyCapabilities() {
    return Object.fromEntries(JOB_CAPABILITY_KEYS.map((key) => [key, false]));
}
export function normalizeCapabilities(input) {
    const base = emptyCapabilities();
    if (input && typeof input === 'object') {
        for (const key of JOB_CAPABILITY_KEYS) {
            if (input[key] === true) base[key] = true;
        }
    }
    return base;
}

export function newJobId(prefix = 'job') {
    return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}

export function isActiveJob(status) { return JOB_ACTIVE.has(status); }
export function isWaitingJob(status) { return JOB_WAITING.has(status); }
export function isTerminalJob(status) { return JOB_TERMINAL.has(status); }
/** 未完成 = 执行中 或 等待人工确认。清理/统计/列表活跃判断统一用这个。 */
export function isUnfinishedJob(status) { return JOB_RUNNING.has(status) || JOB_WAITING.has(status); }

export function readJsonFile(file, fallback = null) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJsonAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 4)}`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(temp, file);
}

export function listJobIds(root) {
    try {
        return fs.readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
            .map((entry) => entry.name);
    } catch {
        return [];
    }
}

export function normalizeJobError(error) {
    return String(error?.message ?? error ?? '任务失败').slice(0, 1200);
}
