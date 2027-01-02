/**
 * 试卷收藏（M8）：<stateDir>/personal/<uid>/paper-favorites.json（0600、原子写、旧文件留 .bak）。
 * 只存 paperId 引用（不复制试卷节点）；与题目收藏 favorites.mjs 分文件、互不影响。
 */
import fs from 'node:fs';
import path from 'node:path';

import { readJsonFile, writeAtomicJson } from '../util/atomic.mjs';

const UID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_ITEMS = 2000;

export class PaperFavoriteError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export function createPaperFavorites({ stateDir, now = () => new Date(), log = () => {} }) {
    const root = path.join(stateDir, 'personal');
    /** @type {Map<string, Map<string, string>>} uid -> (paperId -> createdAt) */
    const cache = new Map();

    function fileOf(uid) {
        return path.join(root, uid, 'paper-favorites.json');
    }

    function normalize(raw) {
        const list = Array.isArray(raw?.items) ? raw.items : [];
        const map = new Map();
        for (const entry of list) {
            if (!entry || typeof entry.paperId !== 'string' || entry.paperId === '') continue;
            const createdAt = typeof entry.createdAt === 'string' && entry.createdAt !== '' ? entry.createdAt : new Date(0).toISOString();
            if (!map.has(entry.paperId)) map.set(entry.paperId, createdAt);
        }
        return map;
    }

    function loadUser(uid) {
        if (cache.has(uid)) return cache.get(uid);
        const map = normalize(readJsonFile(fileOf(uid), null));
        cache.set(uid, map);
        return map;
    }

    function persist(uid) {
        const items = [...loadUser(uid).entries()].map(([paperId, createdAt]) => ({ paperId, createdAt }));
        writeAtomicJson(fileOf(uid), { items });
    }

    function verifyUid(uid) {
        if (typeof uid !== 'string' || !UID_RE.test(uid)) {
            throw new PaperFavoriteError(400, 'VALIDATION_FAILED', '用户标识不合法');
        }
    }

    /** 按收藏时间倒序（同一毫秒后加入的靠前）。 */
    function list(uid) {
        verifyUid(uid);
        return [...loadUser(uid).entries()]
            .map(([paperId, createdAt], order) => ({ paperId, createdAt, order }))
            .sort((a, b) => {
                if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
                return b.order - a.order;
            })
            .map(({ paperId, createdAt }) => ({ paperId, createdAt }));
    }

    function add(uid, paperId) {
        verifyUid(uid);
        if (typeof paperId !== 'string' || paperId === '' || paperId.length > 64) {
            throw new PaperFavoriteError(400, 'VALIDATION_FAILED', '试卷编号不合法');
        }
        const map = loadUser(uid);
        if (map.has(paperId)) return { added: false };
        if (map.size >= MAX_ITEMS) {
            throw new PaperFavoriteError(409, 'FAVORITES_LIMIT', `试卷收藏已达上限（${MAX_ITEMS} 套）`);
        }
        const createdAt = now().toISOString();
        map.set(paperId, createdAt);
        try {
            persist(uid);
        } catch (error) {
            map.delete(paperId);
            log(`[v4-paper-favorites] 落盘失败 uid=${uid}: ${String(error?.message ?? error)}`);
            throw new PaperFavoriteError(500, 'WRITE_FAILED', '试卷收藏保存失败');
        }
        return { added: true };
    }

    function remove(uid, paperId) {
        verifyUid(uid);
        const map = loadUser(uid);
        const before = map.get(paperId);
        if (before === undefined) return { removed: false };
        map.delete(paperId);
        try {
            persist(uid);
        } catch (error) {
            map.set(paperId, before);
            log(`[v4-paper-favorites] 落盘失败 uid=${uid}: ${String(error?.message ?? error)}`);
            throw new PaperFavoriteError(500, 'WRITE_FAILED', '试卷收藏保存失败');
        }
        return { removed: true };
    }

    return { root, list, add, remove };
}
