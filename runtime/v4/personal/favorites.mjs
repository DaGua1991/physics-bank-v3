/**
 * 收藏（M3）：<stateDir>/personal/<uid>/favorites.json（0600、原子写、旧文件留 .bak）。
 * 真源是各用户的 favorites.json；收藏计数在内存里跨用户聚合（启动扫描 + 增删时维护），不写 meta.yml。
 */
import fs from 'node:fs';
import path from 'node:path';

import { readJsonFile, writeAtomicJson } from '../util/atomic.mjs';

const UID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export class FavoriteError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export function createFavorites({ stateDir, now = () => new Date(), log = () => {} }) {
    const root = path.join(stateDir, 'personal');
    /** @type {Map<string, Map<string, string>>} uid -> (qid -> createdAt) */
    const cache = new Map();
    /** @type {Map<string, number>} qid -> count（跨用户） */
    const counts = new Map();

    function fileOf(uid) {
        return path.join(root, uid, 'favorites.json');
    }

    function normalizeItems(raw) {
        const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
        const map = new Map();
        for (const entry of list) {
            if (!entry || typeof entry.qid !== 'string' || entry.qid === '') continue;
            const createdAt = typeof entry.createdAt === 'string' && entry.createdAt !== '' ? entry.createdAt : new Date(0).toISOString();
            if (!map.has(entry.qid)) map.set(entry.qid, createdAt);
        }
        return map;
    }

    function loadUser(uid) {
        if (cache.has(uid)) return cache.get(uid);
        const map = normalizeItems(readJsonFile(fileOf(uid), null));
        cache.set(uid, map);
        return map;
    }

    function sweepCounts() {
        counts.clear();
        let dirs = [];
        try {
            dirs = fs.readdirSync(root, { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && UID_RE.test(entry.name))
                .map((entry) => entry.name);
        } catch {
            dirs = [];
        }
        for (const uid of dirs) {
            cache.delete(uid); // 让 loadUser 从盘上重读
            for (const qid of loadUser(uid).keys()) {
                counts.set(qid, (counts.get(qid) ?? 0) + 1);
            }
        }
    }

    function persist(uid) {
        const map = loadUser(uid);
        const items = [...map.entries()].map(([qid, createdAt]) => ({ qid, createdAt }));
        writeAtomicJson(fileOf(uid), { items });
    }

    function verifyUid(uid) {
        if (typeof uid !== 'string' || !UID_RE.test(uid)) {
            throw new FavoriteError(400, 'VALIDATION_FAILED', '用户标识不合法');
        }
    }

    /** 按收藏时间倒序（同一毫秒按后加入的靠前）。 */
    function list(uid) {
        verifyUid(uid);
        const map = loadUser(uid);
        return [...map.entries()]
            .map(([qid, createdAt], order) => ({ qid, createdAt, order }))
            .sort((a, b) => {
                if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
                return b.order - a.order;
            })
            .map(({ qid, createdAt }) => ({ qid, createdAt }));
    }

    function add(uid, qid) {
        verifyUid(uid);
        if (typeof qid !== 'string' || qid === '') throw new FavoriteError(400, 'VALIDATION_FAILED', '题目编号不合法');
        const map = loadUser(uid);
        if (map.has(qid)) return { added: false, count: counts.get(qid) ?? 0 };
        const createdAt = now().toISOString();
        map.set(qid, createdAt);
        counts.set(qid, (counts.get(qid) ?? 0) + 1);
        try {
            persist(uid);
        } catch (error) {
            map.delete(qid);
            counts.set(qid, Math.max(0, (counts.get(qid) ?? 1) - 1));
            log(`[v4-favorites] 落盘失败 uid=${uid}: ${String(error?.message ?? error)}`);
            throw new FavoriteError(500, 'WRITE_FAILED', '收藏保存失败');
        }
        return { added: true, count: counts.get(qid) ?? 0 };
    }

    function remove(uid, qid) {
        verifyUid(uid);
        const map = loadUser(uid);
        const before = map.get(qid);
        if (before === undefined) return { removed: false, count: counts.get(qid) ?? 0 };
        map.delete(qid);
        counts.set(qid, Math.max(0, (counts.get(qid) ?? 1) - 1));
        try {
            persist(uid);
        } catch (error) {
            map.set(qid, before);
            counts.set(qid, (counts.get(qid) ?? 0) + 1);
            log(`[v4-favorites] 落盘失败 uid=${uid}: ${String(error?.message ?? error)}`);
            throw new FavoriteError(500, 'WRITE_FAILED', '收藏保存失败');
        }
        return { removed: true, count: counts.get(qid) ?? 0 };
    }

    function countOf(qid) {
        return counts.get(qid) ?? 0;
    }

    sweepCounts();

    return { root, list, add, remove, countOf, sweepCounts };
}
