/**
 * 收藏接口（M3 · D 组）：
 *   GET    /physics-bank-v4/me/favorites          本人（分页，题卡摘要按观察者投影；?idsOnly=1 仅返回题号数组）
 *   PUT    /physics-bank-v4/me/favorites/{qid}    本人（幂等 204；题不存在 404）
 *   DELETE /physics-bank-v4/me/favorites/{qid}    本人（幂等 204）
 * uid 只取会话用户，忽略任何 query/header 传入的 uid。
 */
import { clientIp, fail, noContent, ok, parsePaging } from '../http/respond.mjs';
import { projectQuestion } from '../authz/projection.mjs';
import { FavoriteError } from '../personal/favorites.mjs';

const PREFIX = '/physics-bank-v4/me/favorites';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

export function favoriteRoutes({ favorites, audit, itemsByIds }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) {
            fail(res, 401, 'UNAUTHENTICATED', '请先登录');
            return;
        }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = (rest === '' ? [] : rest.split('/').filter(Boolean)).map(decodeSegment);
        const uid = actor.id;
        const answerVisible = req.pb4?.answerVisible === true;

        try {
            if (segments.length === 0) {
                if (method !== 'GET') {
                    fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
                    return;
                }
                const all = favorites.list(uid);
                if (url.searchParams.get('idsOnly') === '1') {
                    ok(res, { ids: all.map((entry) => entry.qid) });
                    return;
                }
                const { page, pageSize } = parsePaging(url.searchParams, { defaultSize: 20, maxSize: 50 });
                const total = all.length;
                const pages = Math.max(1, Math.ceil(total / pageSize));
                const current = Math.max(1, Math.min(pages, page));
                const slice = all.slice((current - 1) * pageSize, (current - 1) * pageSize + pageSize);
                const found = itemsByIds(slice.map((entry) => entry.qid));
                const items = [];
                const missing = [];
                for (const entry of slice) {
                    const item = found.get(entry.qid);
                    if (!item) {
                        missing.push(entry.qid);
                        continue;
                    }
                    items.push({ ...projectQuestion(item, answerVisible), favoritedAt: entry.createdAt });
                }
                ok(res, { items, total, page: current, pageSize, pages, missing });
                return;
            }

            if (segments.length === 1) {
                const qid = segments[0];
                if (method === 'PUT') {
                    if (!qid || itemsByIds([qid]).size === 0) {
                        fail(res, 404, 'NOT_FOUND', '题目不存在');
                        return;
                    }
                    const result = favorites.add(uid, qid);
                    if (result.added) {
                        audit.write({
                            actorId: uid, actorRole: actor.role, action: 'favorite.add',
                            targetType: 'question', targetId: qid, summary: '收藏题目', result: 'ok', ip
                        });
                    }
                    noContent(res);
                    return;
                }
                if (method === 'DELETE') {
                    const result = favorites.remove(uid, qid);
                    if (result.removed) {
                        audit.write({
                            actorId: uid, actorRole: actor.role, action: 'favorite.remove',
                            targetType: 'question', targetId: qid, summary: '取消收藏', result: 'ok', ip
                        });
                    }
                    noContent(res);
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PUT / DELETE');
                return;
            }

            fail(res, 404, 'NOT_FOUND', '没有这个收藏接口');
        } catch (error) {
            if (error instanceof FavoriteError) {
                fail(res, error.status, error.code, error.message, error.details);
                return;
            }
            throw error;
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
