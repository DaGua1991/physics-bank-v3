/**
 * 投稿存储（M3 · 素材制）：<dataRoot>/_submissions/<SUB-YYYYMMDD-nnnn>/
 *   submission.json   投稿记录（0600、原子写、旧文件留 .bak）
 *   files/file-NN.ext 素材文件（序号命名，不信任原文件名做路径）
 * 状态机：pending → processed | rejected | withdrawn（到终态不再流转）。
 */
import fs from 'node:fs';
import path from 'node:path';

import { readJsonFile, writeAtomicJson, writeAtomicText } from '../util/atomic.mjs';
import { SubmissionError } from './files.mjs';

export const SUB_ID_RE = /^SUB-\d{8}-\d{4}$/;
export const SUBMISSION_STATUSES = ['pending', 'processed', 'rejected', 'withdrawn'];

export function createSubmissions({ dataRoot, now = () => new Date(), log = () => {} }) {
    const root = path.join(dataRoot, '_submissions');

    function dirOf(id) {
        if (!SUB_ID_RE.test(String(id))) throw new SubmissionError(404, 'NOT_FOUND', '投稿不存在');
        return path.join(root, String(id));
    }

    function recordPath(id) {
        return path.join(dirOf(id), 'submission.json');
    }

    function read(id) {
        if (!SUB_ID_RE.test(String(id))) return null;
        const record = readJsonFile(recordPath(id), null);
        if (!record || typeof record.id !== 'string' || record.id !== id) return null;
        return record;
    }

    function save(record) {
        writeAtomicJson(recordPath(record.id), record);
    }

    function nextId(atIso) {
        const prefix = `SUB-${atIso.slice(0, 10).replace(/-/g, '')}-`;
        let max = 0;
        let names = [];
        try {
            names = fs.readdirSync(root, { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
                .map((entry) => entry.name);
        } catch {
            names = [];
        }
        for (const name of names) {
            const seq = Number(name.slice(prefix.length));
            if (Number.isFinite(seq)) max = Math.max(max, seq);
        }
        return `${prefix}${String(max + 1).padStart(4, '0')}`;
    }

    /**
     * 落盘一条新投稿（素材已由 files.mjs 校验解码）。
     * @param {{submitterId: string, submitterRole: string, note: string, decoded: Array<{name,ext,mime,buffer,sha256}>}} input
     */
    function create({ submitterId, submitterRole, note = '', decoded }) {
        const at = now();
        const iso = at.toISOString();
        const id = nextId(iso);
        const dir = dirOf(id);
        const filesDir = path.join(dir, 'files');
        try {
            fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
        } catch { /* 目录权限失败由下面写文件时再报错 */ }
        const record = {
            id,
            status: 'pending',
            submitterId,
            submitterRole: submitterRole ?? 'teacher',
            note: String(note ?? ''),
            files: [],
            createdAt: iso,
            updatedAt: iso,
            handledBy: null,
            handledAt: null,
            handleNote: '',
            publishedQuestionId: null,
            intakeJobId: null
        };
        try {
            decoded.forEach((item, order) => {
                const storedName = `file-${String(order + 1).padStart(2, '0')}.${item.ext}`;
                writeAtomicText(path.join(filesDir, storedName), item.buffer, { mode: 0o600, backup: false });
                record.files.push({
                    index: order + 1,
                    name: item.name,
                    size: item.buffer.length,
                    ext: item.ext,
                    mime: item.mime,
                    sha256: item.sha256,
                    file: storedName
                });
            });
            save(record);
        } catch (error) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
            log(`[v4-submissions] 创建失败，已清理 ${id}: ${String(error?.message ?? error)}`);
            throw new SubmissionError(500, 'WRITE_FAILED', '投稿保存失败');
        }
        return record;
    }

    /** 列表：按创建时间倒序；submitterId=null 表示全部（管理员）。 */
    function list({ submitterId = null, status = null } = {}) {
        let names = [];
        try {
            names = fs.readdirSync(root, { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && SUB_ID_RE.test(entry.name))
                .map((entry) => entry.name);
        } catch {
            names = [];
        }
        const records = [];
        for (const name of names) {
            const record = read(name);
            if (!record) continue;
            if (submitterId !== null && record.submitterId !== submitterId) continue;
            if (status !== null && record.status !== status) continue;
            records.push(record);
        }
        records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return records;
    }

    /** 状态流转（只允许从 allowedFrom 中的状态迁出，否则 409 INVALID_STATE）。 */
    function transition(id, allowedFrom, patch) {
        const record = read(id);
        if (!record) throw new SubmissionError(404, 'NOT_FOUND', '投稿不存在');
        if (!allowedFrom.includes(record.status)) {
            throw new SubmissionError(409, 'INVALID_STATE', `当前状态 ${record.status} 不允许该操作`);
        }
        const next = { ...record, ...patch, updatedAt: now().toISOString() };
        try {
            save(next);
        } catch (error) {
            log(`[v4-submissions] 更新失败 ${id}: ${String(error?.message ?? error)}`);
            throw new SubmissionError(500, 'WRITE_FAILED', '投稿保存失败');
        }
        return next;
    }

    /** 非状态类补丁（如记录 intakeJobId），不动状态机。 */
    function patch(id, patchFields) {
        const record = read(id);
        if (!record) throw new SubmissionError(404, 'NOT_FOUND', '投稿不存在');
        const next = { ...record, ...patchFields, updatedAt: now().toISOString() };
        try {
            save(next);
        } catch (error) {
            log(`[v4-submissions] 补丁失败 ${id}: ${String(error?.message ?? error)}`);
            throw new SubmissionError(500, 'WRITE_FAILED', '投稿保存失败');
        }
        return next;
    }

    /** 取第 index 个素材（1 起）的元数据与绝对路径；不存在 → 404。 */
    function fileOf(record, index) {
        const idx = Number(index);
        if (!Number.isInteger(idx)) throw new SubmissionError(404, 'NOT_FOUND', '文件不存在');
        const entry = (record.files ?? []).find((file) => file.index === idx);
        if (!entry) throw new SubmissionError(404, 'NOT_FOUND', '文件不存在');
        const absPath = path.join(dirOf(record.id), 'files', entry.file);
        return { entry, absPath };
    }

    return { root, create, read, list, transition, patch, fileOf, nextId };
}
