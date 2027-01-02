/**
 * 教师个人空间 · 写守卫（M8 · CR-20）：包裹 v3 `/physics-bank-v2/papers` 前缀路由。
 *
 * 职责：
 *   - 管理员：仅保护「锁定空间根」（PATCH/DELETE/复制源为 space 根 → 403 SPACE_ROOT_LOCKED），其余透传。
 *   - 教师：写请求先按空间归属校验/改写，再以「重放流」交给 v3 原子 handler：
 *       POST   /nodes              parent 空→本人根；给定须在本人子树文件夹内
 *       PATCH  /nodes/:id          目标须在本人子树（非根）；parent 同规则
 *       DELETE /nodes/:id          目标须在本人子树（非根）
 *       POST   /nodes/:id/copy     源须为公共域或本人子树；parent 空→本人根，否则须在本人子树
 *       POST   /reorder            items 仅保留本人子树节点
 *       POST   /import-exports     教师 403 TEACHER_IMPORT_DISABLED
 *   - 学生：由策略拦（v2.papers.write → AT），不在此处理。
 *   - 读过滤（GET）在 guard 里通过 spaceStore.filterPapersResponse 完成，不在此。
 */
import { Readable } from 'node:stream';

import { clientIp, sendJson } from '../http/respond.mjs';
import { isLockedSpaceRoot, ownerIdOfNode, spaceRootIdOf } from './space.mjs';

const PAPERS_PREFIX = '/physics-bank-v2/papers';
const BODY_LIMIT = 2 * 1024 * 1024;

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBodyBuffer(req, limit) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            if (Buffer.isBuffer(chunk)) chunks.push(chunk);
            else if (typeof chunk === 'string') chunks.push(Buffer.from(chunk, 'utf8'));
            size += chunk.length;
            if (size > limit) {
                const error = new Error('payload too large');
                error.code = 'PAYLOAD_TOO_LARGE';
                reject(error);
                try { req.resume(); } catch { /* ignore */ }
            }
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', (error) => reject(error));
    });
}

function buildReplayReq(req, bodyBuffer) {
    const stream = Readable.from(bodyBuffer.length > 0 ? [bodyBuffer] : []);
    const headers = { ...(req.headers ?? {}), 'content-length': String(bodyBuffer.length) };
    delete headers['transfer-encoding'];
    stream.method = req.method;
    stream.url = req.url;
    stream.headers = headers;
    stream.httpVersion = req.httpVersion ?? '1.1';
    stream.socket = req.socket;
    stream.pb4 = req.pb4;
    return stream;
}

export function createPapersSpaceScope({ spaceStore, audit = null, log = () => {}, bodyLimit = BODY_LIMIT }) {
    function deny(res, status, code, message) {
        // 兼容 v3 旧前端（requestJson 取 payload.message）与 v4 风格（error.code）
        sendJson(res, status, { ok: false, code, message, error: message, errorInfo: { code, message } });
    }

    function auditDeny(actor, ip, method, rest, code, message) {
        if (!audit || typeof audit.write !== 'function') return;
        try {
            audit.write({
                actorId: actor?.id ?? null, actorRole: actor?.role ?? null,
                action: 'permission.denied', targetType: 'paper',
                targetId: `${method} ${rest || '/'}`, summary: `space:${code} ${message}`,
                result: 'denied', ip
            });
        } catch { /* 审计失败不影响拒绝 */ }
    }

    async function rootIdFor(actor) {
        try {
            return await spaceStore.ensureRootId(actor);
        } catch (error) {
            log(`[v4-space-scope] 获取空间根失败 ${actor?.id}: ${String(error?.message ?? error)}`);
            return null;
        }
    }

    const SYSTEM_LOCK_MESSAGE = '「教师试卷」是系统分组，不能在其中新建、移动或复制内容';

    async function adminFlow(req, res, handler, { method, rest, actor, ip }) {
        let targetId = null;
        const copyMatch = /^\/nodes\/([^/]+)\/copy$/.exec(rest);
        const nodeMatch = /^\/nodes\/([^/]+)$/.exec(rest);
        if (copyMatch && method === 'POST') targetId = copyMatch[1];
        else if (nodeMatch && (method === 'PATCH' || method === 'DELETE')) targetId = nodeMatch[1];
        if (targetId !== null) {
            const id = decodeSegment(targetId);
            const node = spaceStore.readNodes().find((entry) => entry && entry.id === id);
            if (node && isLockedSpaceRoot(node)) {
                const message = '「我的试卷」是锁定文件夹，不能改名、移动、删除或复制';
                auditDeny(actor, ip, method, rest, 'SPACE_ROOT_LOCKED', message);
                deny(res, 403, 'SPACE_ROOT_LOCKED', message);
                return;
            }
        }
        // M9：管理员也不得往「教师试卷」系统组里新建/移动/复制节点（检查请求体 parent）
        const needsBody = (method === 'POST' && (rest === '/nodes' || copyMatch !== null)) || (method === 'PATCH' && nodeMatch !== null);
        if (!needsBody) return handler(req, res);
        let buffer;
        try {
            buffer = await readBodyBuffer(req, bodyLimit);
        } catch {
            auditDeny(actor, ip, method, rest, 'PAYLOAD_TOO_LARGE', '请求体过大');
            deny(res, 413, 'PAYLOAD_TOO_LARGE', '请求体过大');
            return;
        }
        let body = {};
        if (buffer.length > 0) {
            try {
                const parsed = JSON.parse(buffer.toString('utf8'));
                body = isPlainObject(parsed) ? parsed : null;
            } catch {
                body = null;
            }
        }
        if (body && body.parent !== undefined) {
            const parentRaw = body.parent === null || body.parent === '' ? '' : String(body.parent);
            if (parentRaw !== '') {
                const parentNode = spaceStore.readNodes().find((entry) => entry && entry.id === parentRaw);
                if (parentNode && parentNode.system === true) {
                    auditDeny(actor, ip, method, rest, 'SYSTEM_FOLDER_LOCKED', SYSTEM_LOCK_MESSAGE);
                    deny(res, 403, 'SYSTEM_FOLDER_LOCKED', SYSTEM_LOCK_MESSAGE);
                    return;
                }
                if (parentNode && isLockedSpaceRoot(parentNode)) {
                    const message = '「我的试卷」是锁定文件夹，不能作为新建、移动或复制的落点';
                    auditDeny(actor, ip, method, rest, 'SPACE_ROOT_LOCKED', message);
                    deny(res, 403, 'SPACE_ROOT_LOCKED', message);
                    return;
                }
            }
        }
        return handler(buildReplayReq(req, buffer), res);
    }

    async function teacherFlow(req, res, handler, { method, rest, actor, ip }) {
        const denyWith = (status, code, message) => {
            auditDeny(actor, ip, method, rest, code, message);
            deny(res, status, code, message);
        };

        if (method === 'POST' && rest === '/import-exports') {
            denyWith(403, 'TEACHER_IMPORT_DISABLED', '教师不能导入导出工程；请从公共精品卷「复制到我的试卷」');
            return;
        }

        const nodeMatch = /^\/nodes\/([^/]+)$/.exec(rest);
        const copyMatch = /^\/nodes\/([^/]+)\/copy$/.exec(rest);
        const isCreate = method === 'POST' && rest === '/nodes';
        const isPatch = method === 'PATCH' && nodeMatch !== null;
        const isDelete = method === 'DELETE' && nodeMatch !== null;
        const isCopy = method === 'POST' && copyMatch !== null;
        const isReorder = method === 'POST' && rest === '/reorder';

        if (!isCreate && !isPatch && !isDelete && !isCopy && !isReorder) {
            return handler(req, res);
        }

        // 先读体（需要体的分支统一缓冲后重放）
        let buffer = Buffer.alloc(0);
        if (!isDelete) {
            try {
                buffer = await readBodyBuffer(req, bodyLimit);
            } catch (error) {
                denyWith(413, 'PAYLOAD_TOO_LARGE', '请求体过大');
                return;
            }
        }
        const replay = (bodyObject) => {
            const next = Buffer.from(JSON.stringify(bodyObject), 'utf8');
            return handler(buildReplayReq(req, next), res);
        };
        const replayRaw = () => handler(buildReplayReq(req, buffer), res);
        const parseBody = () => {
            if (buffer.length === 0) return {};
            try {
                const parsed = JSON.parse(buffer.toString('utf8'));
                return isPlainObject(parsed) ? parsed : null;
            } catch {
                return null;
            }
        };

        // —— DELETE /nodes/:id ——
        if (isDelete) {
            const id = decodeSegment(nodeMatch[1]);
            const nodes = spaceStore.readNodes();
            const node = nodes.find((entry) => entry && entry.id === id);
            if (!node) return handler(req, res);
            if (isLockedSpaceRoot(node)) {
                denyWith(403, 'SPACE_ROOT_LOCKED', '「我的试卷」是锁定文件夹，不能改名、移动或删除');
                return;
            }
            if (ownerIdOfNode(nodes, node) !== actor.id) {
                denyWith(403, 'OUT_OF_SPACE', '只能管理「我的试卷」里的内容');
                return;
            }
            return handler(req, res);
        }

        const body = parseBody();
        if (body === null) {
            denyWith(400, 'BAD_REQUEST', '请求体必须是 JSON 对象');
            return;
        }

        // —— POST /nodes ——
        if (isCreate) {
            const rootId = await rootIdFor(actor);
            if (!rootId) { denyWith(503, 'SPACE_UNAVAILABLE', '教师空间不可用，请联系管理员'); return; }
            const nodes = spaceStore.readNodes();
            const parentRaw = body.parent === undefined || body.parent === null || body.parent === '' ? '' : String(body.parent);
            if (parentRaw === '') {
                body.parent = rootId;
            } else {
                const parentNode = nodes.find((entry) => entry && entry.id === parentRaw);
                if (parentNode && ownerIdOfNode(nodes, parentNode) !== actor.id) {
                    denyWith(403, 'OUT_OF_SPACE', '只能在「我的试卷」里新建文件夹或试卷');
                    return;
                }
                body.parent = parentRaw;
            }
            return replay(body);
        }

        // —— PATCH /nodes/:id ——
        if (isPatch) {
            const id = decodeSegment(nodeMatch[1]);
            const nodes = spaceStore.readNodes();
            const node = nodes.find((entry) => entry && entry.id === id);
            if (!node) return replayRaw();
            if (isLockedSpaceRoot(node)) {
                denyWith(403, 'SPACE_ROOT_LOCKED', '「我的试卷」是锁定文件夹，不能改名、移动或删除');
                return;
            }
            if (ownerIdOfNode(nodes, node) !== actor.id) {
                denyWith(403, 'OUT_OF_SPACE', '只能管理「我的试卷」里的内容');
                return;
            }
            if (body.parent !== undefined) {
                const parentRaw = body.parent === null || body.parent === '' ? '' : String(body.parent);
                if (parentRaw === '') {
                    const rootId = await rootIdFor(actor);
                    if (!rootId) { denyWith(503, 'SPACE_UNAVAILABLE', '教师空间不可用，请联系管理员'); return; }
                    body.parent = rootId;
                } else {
                    const parentNode = nodes.find((entry) => entry && entry.id === parentRaw);
                    if (parentNode && ownerIdOfNode(nodes, parentNode) !== actor.id) {
                        denyWith(403, 'OUT_OF_SPACE', '只能移动到「我的试卷」里的文件夹');
                        return;
                    }
                    body.parent = parentRaw;
                }
            }
            return replay(body);
        }

        // —— POST /nodes/:id/copy ——
        if (isCopy) {
            const sourceId = decodeSegment(copyMatch[1]);
            const nodes = spaceStore.readNodes();
            const source = nodes.find((entry) => entry && entry.id === sourceId);
            if (!source) return replayRaw();
            if (isLockedSpaceRoot(source)) {
                denyWith(403, 'SPACE_ROOT_LOCKED', '「我的试卷」是锁定文件夹，不能复制');
                return;
            }
            const owner = ownerIdOfNode(nodes, source);
            if (owner !== null && owner !== actor.id) {
                denyWith(403, 'OUT_OF_SPACE', '不能复制其他教师的试卷');
                return;
            }
            const rootId = await rootIdFor(actor);
            if (!rootId) { denyWith(503, 'SPACE_UNAVAILABLE', '教师空间不可用，请联系管理员'); return; }
            const parentRaw = body.parent === undefined || body.parent === null || body.parent === '' ? '' : String(body.parent);
            if (parentRaw === '') {
                body.parent = rootId;
            } else {
                const parentNode = nodes.find((entry) => entry && entry.id === parentRaw);
                if (parentNode && ownerIdOfNode(nodes, parentNode) !== actor.id) {
                    denyWith(403, 'OUT_OF_SPACE', '副本只能放到「我的试卷」里的文件夹');
                    return;
                }
                body.parent = parentRaw;
            }
            return replay(body);
        }

        // —— POST /reorder ——
        if (isReorder) {
            const nodes = spaceStore.readNodes();
            const byId = new Map(nodes.map((entry) => [entry?.id, entry]));
            const items = Array.isArray(body.items) ? body.items : [];
            const own = items.filter((item) => {
                const node = byId.get(String(item?.id ?? ''));
                return node && ownerIdOfNode(nodes, node) === actor.id;
            });
            if (own.length === 0) {
                sendJson(res, 200, { ok: true, updated: 0 });
                return;
            }
            body.items = own;
            return replay(body);
        }

        return handler(req, res);
    }

    return {
        /** 包装 v3 `/physics-bank-v2/papers` 前缀 handler。 */
        wrap(handler) {
            return async function wrapped(req, res) {
                const actor = req?.pb4?.user ?? null;
                const method = String(req.method || 'GET').toUpperCase();
                if (!actor || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return handler(req, res);
                let pathname;
                try {
                    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname || '/');
                } catch {
                    return handler(req, res);
                }
                if (pathname !== PAPERS_PREFIX && !pathname.startsWith(`${PAPERS_PREFIX}/`)) return handler(req, res);
                const rest = pathname.slice(PAPERS_PREFIX.length);
                const ip = clientIp(req);
                if (actor.role === 'admin') return adminFlow(req, res, handler, { method, rest, actor, ip });
                if (actor.role !== 'teacher') return handler(req, res);
                return teacherFlow(req, res, handler, { method, rest, actor, ip });
            };
        },
        spaceRootIdOf
    };
}
