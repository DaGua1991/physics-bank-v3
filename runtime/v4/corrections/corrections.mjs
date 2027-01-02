/**
 * 纠错（M3）：<stateDir>/corrections.json（0600、原子写、旧文件留 .bak）。
 * 业务规则：内容 1–1000 字；24 小时内同人同题最多 5 条（第 6 条 429）；处理仅管理员且只能从 open 转终态。
 */
import path from 'node:path';

import { readJsonFile, writeAtomicJson } from '../util/atomic.mjs';

export const CORRECTION_STATUSES = ['open', 'resolved', 'rejected'];
const DAY_MS = 24 * 60 * 60 * 1000;
const RATE_LIMIT_PER_DAY = 5;

export class CorrectionError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export function createCorrections({ stateDir, now = () => new Date(), log = () => {} }) {
    const file = path.join(stateDir, 'corrections.json');

    /** @type {object[]} */
    let items = load();

    function load() {
        const raw = readJsonFile(file, null);
        const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
        return list.filter((entry) => entry && typeof entry.id === 'string');
    }

    function persist() {
        writeAtomicJson(file, { items });
    }

    function nextId(atIso) {
        const prefix = `COR-${atIso.slice(0, 10).replace(/-/g, '')}-`;
        let max = 0;
        for (const entry of items) {
            if (typeof entry.id === 'string' && entry.id.startsWith(prefix)) {
                const seq = Number(entry.id.slice(prefix.length));
                if (Number.isFinite(seq)) max = Math.max(max, seq);
            }
        }
        return `${prefix}${String(max + 1).padStart(4, '0')}`;
    }

    function create({ questionId, content, submitterId, submitterRole, teacherId }) {
        const text = String(content ?? '').trim();
        if (text.length < 1 || text.length > 1000) {
            throw new CorrectionError(400, 'VALIDATION_FAILED', '纠错内容需为 1–1000 字', { field: 'content' });
        }
        const at = now();
        const since = at.getTime() - DAY_MS;
        const recent = items.filter((entry) => (
            entry.submitterId === submitterId
            && entry.questionId === questionId
            && Number.isFinite(Date.parse(entry.createdAt ?? ''))
            && Date.parse(entry.createdAt) >= since
        )).length;
        if (recent >= RATE_LIMIT_PER_DAY) {
            throw new CorrectionError(429, 'RATE_LIMITED', '同一个题目 24 小时内最多提交 5 条纠错');
        }
        const iso = at.toISOString();
        const record = {
            id: nextId(iso),
            questionId,
            submitterId,
            submitterRole: submitterRole ?? 'student',
            teacherId: teacherId ?? null,
            content: text,
            status: 'open',
            handledBy: null,
            handledAt: null,
            handleNote: '',
            createdAt: iso,
            updatedAt: iso
        };
        items.push(record);
        try {
            persist();
        } catch (error) {
            items.pop();
            log(`[v4-corrections] 落盘失败: ${String(error?.message ?? error)}`);
            throw new CorrectionError(500, 'WRITE_FAILED', '纠错保存失败');
        }
        return record;
    }

    /** 按角色可见范围过滤：student=本人；teacher=本人+名下（teacherId=本人）；admin=全部。 */
    function list({ role, userId, status = null, questionId = null } = {}) {
        return items
            .filter((entry) => {
                if (role === 'student' && entry.submitterId !== userId) return false;
                if (role === 'teacher' && !(entry.submitterId === userId || entry.teacherId === userId)) return false;
                if (status !== null && entry.status !== status) return false;
                if (questionId !== null && entry.questionId !== questionId) return false;
                return true;
            })
            .slice()
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    }

    function get(id) {
        return items.find((entry) => entry.id === id) ?? null;
    }

    function resolve(id, { result, note = '', handledBy }) {
        const record = get(id);
        if (!record) throw new CorrectionError(404, 'NOT_FOUND', '纠错记录不存在');
        if (result !== 'resolved' && result !== 'rejected') {
            throw new CorrectionError(400, 'VALIDATION_FAILED', 'result 必须是 resolved 或 rejected', { field: 'result' });
        }
        const text = String(note ?? '').trim();
        if (text.length > 500) {
            throw new CorrectionError(400, 'VALIDATION_FAILED', '处理说明最多 500 字', { field: 'note' });
        }
        if (record.status !== 'open') {
            throw new CorrectionError(409, 'ALREADY_HANDLED', '该纠错已处理');
        }
        const before = { ...record };
        const at = now().toISOString();
        record.status = result;
        record.handleNote = text;
        record.handledBy = handledBy ?? null;
        record.handledAt = at;
        record.updatedAt = at;
        try {
            persist();
        } catch (error) {
            Object.assign(record, before);
            log(`[v4-corrections] 落盘失败: ${String(error?.message ?? error)}`);
            throw new CorrectionError(500, 'WRITE_FAILED', '纠错保存失败');
        }
        return record;
    }

    return { file, create, list, get, resolve, reload: () => { items = load(); } };
}
