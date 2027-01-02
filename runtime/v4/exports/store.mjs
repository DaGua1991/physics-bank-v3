/**
 * 导出作业存储（M4）：<stateDir>/exports/<EXP-ID>/{job.json, work/, files/}
 * 状态机：queued → running → done / failed；expiresAt = finishedAt + 24h。
 * 过期由 GET/下载惰性判断（route 层）与 sweep()（启动后一次 + 每小时 + 启动延迟一次）清理。
 */
import fs from 'node:fs';
import path from 'node:path';

import { readJsonFile, writeAtomicJson } from '../util/atomic.mjs';

export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
const ID_RE = /^EXP-\d{8}-\d{4}$/;
const DATE_RE = /^\d{8}$/;

export function createExportStore({ stateDir, now = () => new Date(), log = () => {} }) {
    const root = path.join(stateDir, 'exports');
    const seqFile = path.join(root, 'seq.json');

    function ensureRoot() {
        fs.mkdirSync(root, { recursive: true });
    }

    function todayTag() {
        return now().toISOString().slice(0, 10).replace(/-/g, '');
    }

    function nextId() {
        ensureRoot();
        const ymd = todayTag();
        const prev = readJsonFile(seqFile, null);
        const prevTag = prev && DATE_RE.test(String(prev.ymd ?? '')) ? String(prev.ymd) : '';
        const n = prevTag === ymd ? (Number(prev.n) || 0) + 1 : 1;
        writeAtomicJson(seqFile, { ymd, n }, { mode: 0o600, backup: false });
        return `EXP-${ymd}-${String(n).padStart(4, '0')}`;
    }

    function dirOf(id) {
        const key = String(id ?? '');
        if (!ID_RE.test(key)) return null;
        return path.join(root, key);
    }

    function jobFile(id) {
        const dir = dirOf(id);
        return dir === null ? null : path.join(dir, 'job.json');
    }

    function read(id) {
        const file = jobFile(id);
        if (file === null) return null;
        const job = readJsonFile(file, null);
        return job && typeof job === 'object' ? job : null;
    }

    function create(job) {
        const id = String(job?.id ?? '');
        const file = jobFile(id);
        if (file === null) throw new Error('非法导出作业 id');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeAtomicJson(file, job, { mode: 0o600, backup: false });
        return job;
    }

    function update(id, patch) {
        const current = read(id);
        if (!current) return null;
        const next = { ...current, ...patch, updatedAt: now().toISOString() };
        const file = jobFile(id);
        writeAtomicJson(file, next, { mode: 0o600, backup: false });
        return next;
    }

    function remove(id) {
        const dir = dirOf(id);
        if (dir === null) return false;
        try {
            fs.rmSync(dir, { recursive: true, force: true });
            return true;
        } catch { return false; }
    }

    function listIds() {
        if (!fs.existsSync(root)) return [];
        try {
            return fs.readdirSync(root).filter((name) => ID_RE.test(name));
        } catch { return []; }
    }

    /** 同请求人 + 同试卷 + 同格式且仍 queued/running 的任务（去重）。 */
    function findActive(requesterId, paperId, format) {
        for (const id of listIds()) {
            const job = read(id);
            if (!job) continue;
            if (job.status !== 'queued' && job.status !== 'running') continue;
            if (job.requesterId === requesterId && job.paperId === paperId && job.format === format) return job;
        }
        return null;
    }

    function isExpired(job) {
        if (!job || !job.expiresAt) return false;
        const at = Date.parse(job.expiresAt);
        return Number.isFinite(at) && at <= now().getTime();
    }

    /** 启动恢复：queued/running 的作业不再有 worker，统一标 failed(INTERRUPTED)。 */
    function recoverInterrupted() {
        let count = 0;
        const stamp = now().toISOString();
        for (const id of listIds()) {
            const job = read(id);
            if (!job) continue;
            if (job.status !== 'queued' && job.status !== 'running') continue;
            update(id, {
                status: 'failed',
                finishedAt: stamp,
                expiresAt: new Date(now().getTime() + EXPORT_TTL_MS).toISOString(),
                error: { code: 'INTERRUPTED', message: '服务重启中断，请重新发起导出' }
            });
            count += 1;
        }
        return count;
    }

    /** 清理过期目录（done/failed 超过 expiresAt；及损坏/无 job 的目录按目录 mtime 超 24h）。 */
    function sweep() {
        let removed = 0;
        const nowMs = now().getTime();
        for (const id of listIds()) {
            const job = read(id);
            if (!job) {
                const dir = dirOf(id);
                try {
                    const stat = fs.statSync(dir);
                    if (nowMs - stat.mtimeMs > EXPORT_TTL_MS) { fs.rmSync(dir, { recursive: true, force: true }); removed += 1; }
                } catch { /* ignore */ }
                continue;
            }
            if ((job.status === 'done' || job.status === 'failed') && isExpired(job)) {
                if (remove(id)) removed += 1;
            }
        }
        return { removed };
    }

    return { root, nextId, dirOf, read, create, update, remove, listIds, findActive, isExpired, recoverInterrupted, sweep };
}
