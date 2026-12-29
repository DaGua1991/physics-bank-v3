/**
 * 考试阅卷 · 异步任务框架与 /jobs 适配器（exam-export / exam-cards / exam-keys / exam-grade）。
 *
 * 任务快照持久化：<exam>/jobs/<jobId>.json；重启由 recoverExams 把 running/queued 标 failed。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeJsonAtomic, normalizeCapabilities, normalizeJobStatus, isUnfinishedJob } from './job-protocol.mjs';
import { examSubdir, examDir, readJobs, writeJob, loadExam, saveExam, nowIso, listExamIds, invalidateExam } from './exam-store.mjs';
import { refreshExam } from './exam-config.mjs';

export const JOB_PREFIX = {
    'exam-export': 'ex-exp-',
    'exam-cards': 'ex-card-',
    'exam-keys': 'ex-key-',
    'exam-grade': 'ex-grade-'
};

const active = new Map(); // jobId → ctl

export function isJobRunning(jobId) {
    const ctl = active.get(jobId);
    return Boolean(ctl && !ctl.finished);
}

export function findExamJob(jobId) {
    if (!/^ex-(?:exp|card|key|grade)-[a-z0-9]{8}$/.test(String(jobId ?? ''))) return null;
    for (const examId of listExamIds()) {
        const file = examSubdir(examId, 'jobs', `${jobId}.json`);
        if (fs.existsSync(file)) {
            try {
                const job = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (job && job.id === jobId) return { examId, job };
            } catch { /* 损坏任务文件跳过 */ }
        }
    }
    return null;
}

export function newJobId(type) {
    const prefix = JOB_PREFIX[type] || 'ex-job-';
    return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

/** 持久化任务（不启动）。 */
export function createExamJob(examId, { type, title, payload = {} }) {
    const id = newJobId(type);
    const stamp = nowIso();
    return {
        id, type, examId,
        title: String(title ?? '').slice(0, 120),
        status: 'queued', stage: '排队中',
        progress: { percent: 0, stage: '排队中' },
        error: null, createdAt: stamp, updatedAt: stamp, finishedAt: null,
        payload, result: null
    };
}

export function persistJob(job) {
    job.updatedAt = nowIso();
    writeJsonAtomic(examSubdir(job.examId, 'jobs', `${job.id}.json`), job);
    return job;
}

/**
 * 启动任务执行：runner(job, ctl)。ctl.update(patch) 合并进度并落盘；ctl.onAbort(fn) 注册取消回调。
 * 任务结束（无论成功失败取消）都会重算并保存所属考试状态。
 */
export function runExamJob(job, runner) {
    const aborts = new Set();
    const ctl = {
        finished: false,
        cancelled: false,
        onAbort(fn) { aborts.add(fn); },
        abort() {
            this.cancelled = true;
            job.cancelRequested = true;
            for (const fn of aborts) { try { fn(); } catch { /* ignore */ } }
        },
        isCancelled() { return this.cancelled === true || job.status === 'cancelled'; },
        update(patch = {}) {
            if (patch.stage !== undefined) job.stage = String(patch.stage);
            if (patch.percent !== undefined || patch.stage !== undefined) {
                const percent = patch.percent !== undefined ? Math.max(0, Math.min(100, Number(patch.percent) || 0)) : (job.progress?.percent ?? 0);
                job.progress = { percent, stage: job.stage };
            }
            if (patch.error !== undefined) job.error = patch.error;
            if (patch.result !== undefined) job.result = patch.result;
            persistJob(job);
        }
    };
    active.set(job.id, ctl);
    job.status = 'running';
    job.stage = job.stage === '排队中' ? '开始执行' : job.stage;
    if (!job.progress) job.progress = { percent: 0, stage: job.stage };
    job.progress = { percent: Number(job.progress.percent) || 0, stage: job.stage };
    persistJob(job);
    Promise.resolve().then(async () => {
        let outcome = { status: 'done', stage: '完成', error: null };
        try {
            const result = await runner(job, ctl);
            if (result && typeof result === 'object' && result.status) {
                outcome = { status: result.status, stage: result.stage ?? result.status, error: result.error ?? null };
            }
            if (result && typeof result === 'object' && result.result !== undefined) outcome.result = result.result;
            if (ctl.isCancelled()) outcome = { status: 'cancelled', stage: '已取消', error: '任务已取消' };
        } catch (error) {
            if (ctl.isCancelled()) outcome = { status: 'cancelled', stage: '已取消', error: '任务已取消' };
            else outcome = { status: 'failed', stage: '失败', error: String(error?.message ?? error).slice(0, 1200), code: error?.code ?? null };
        }
        ctl.finished = true;
        active.delete(job.id);
        job.status = outcome.status;
        job.stage = outcome.stage;
        if (outcome.error !== null && outcome.error !== undefined) job.error = outcome.error;
        if (outcome.result !== undefined) job.result = outcome.result;
        job.finishedAt = nowIso();
        job.progress = { percent: outcome.status === 'done' ? 100 : (Number(job.progress?.percent) || 0), stage: job.stage };
        try { persistJob(job); } catch { /* ignore */ }
        try { afterJob(job); } catch { /* ignore */ }
    });
    return job;
}

/** 任务收尾：更新 exam.grading 记录 + 重算状态并落盘。 */
export function afterJob(job) {
    try {
        const exam = loadExam(job.examId);
        if (!exam) return;
        if (job.type === 'exam-grade') {
            const mode = job.payload?.mode === 'objective' ? 'objective' : 'ai';
            const g = exam.grading?.[mode];
            if (g) {
                g.status = job.status;
                g.jobId = job.id;
                const r = job.result || {};
                if (Number.isFinite(Number(r.done))) g.done = Number(r.done);
                if (Number.isFinite(Number(r.total))) g.total = Number(r.total);
                if (Number.isFinite(Number(r.failed))) g.failed = Number(r.failed);
                g.updatedAt = nowIso();
            }
        }
        const derived = refreshExam(exam);
        exam.status = derived.status;
        saveExam(exam);
    } catch { /* ignore */ }
}

/** 取消任务（运行中→abort；已结束→409 job-not-cancelable）。 */
export function cancelExamJob(jobId) {
    const found = findExamJob(jobId);
    if (!found) return null;
    const { job } = found;
    const ctl = active.get(jobId);
    if (ctl && !ctl.finished) {
        ctl.abort();
        job.status = 'cancelled';
        job.stage = '已取消';
        job.error = job.error || '任务已取消';
        job.finishedAt = nowIso();
        job.progress = { percent: Number(job.progress?.percent) || 0, stage: '已取消' };
        persistJob(job);
        try { afterJob(job); } catch { /* ignore */ }
        return job;
    }
    if (job.status === 'running' || job.status === 'queued') {
        // 无活跃执行体（例如进程重启后遗留）：直接收尾
        job.status = 'cancelled';
        job.stage = '已取消';
        job.finishedAt = nowIso();
        persistJob(job);
        try { afterJob(job); } catch { /* ignore */ }
        return job;
    }
    throw Object.assign(new Error('任务不在运行中'), { status: 409, code: 'job-not-cancelable' });
}

export function removeExamJob(jobId) {
    const found = findExamJob(jobId);
    if (!found) return null;
    const { examId, job } = found;
    if (isUnfinishedJob(normalizeJobStatus(job.status)) || active.has(jobId)) {
        throw Object.assign(new Error('任务运行中不可删除'), { status: 409, code: 'job-active' });
    }
    try { fs.rmSync(examSubdir(examId, 'jobs', `${jobId}.json`), { force: true }); } catch { /* ignore */ }
    return job;
}

export function getExamJob(jobId) {
    const found = findExamJob(jobId);
    return found ? found.job : null;
}

export function listExamJobs(examId, type) {
    return readJobs(examId).filter((job) => !type || job.type === type);
}

export function runningJobsOf(examId, type) {
    return readJobs(examId).filter((job) => (job.status === 'running' || job.status === 'queued') && (!type || job.type === type));
}

/** 注册 /jobs 的 4 个适配器。 */
export function createExamJobAdapters() {
    const types = Object.keys(JOB_PREFIX);
    return types.map((type) => ({
        type,
        hasPerJobDir: false,
        dirOf: (job) => (job?.examId ? examDir(job.examId) : null),
        async list() {
            const out = [];
            for (const examId of listExamIds()) {
                const exam = (() => { try { return loadExam(examId); } catch { return null; } })();
                for (const job of readJobs(examId)) {
                    if (job.type !== type) continue;
                    out.push({ ...job, title: job.title || (exam ? exam.title : type), examTitle: exam?.title ?? '' });
                }
            }
            return out;
        },
        async get(id) {
            const found = findExamJob(id);
            if (!found || found.job.type !== type) return null;
            return found.job;
        },
        async cancel(id) {
            const found = findExamJob(id);
            if (!found || found.job.type !== type) return null;
            return cancelExamJob(id);
        },
        async remove(id) {
            const found = findExamJob(id);
            if (!found || found.job.type !== type) return null;
            return removeExamJob(id);
        },
        capabilities(job) {
            const status = normalizeJobStatus(job?.status);
            return normalizeCapabilities({ cancel: status === 'running' || status === 'queued', delete: !isUnfinishedJob(status) && status !== 'running' && status !== 'queued' });
        }
    }));
}

export { invalidateExam };
