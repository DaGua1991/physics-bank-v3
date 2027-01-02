/**
 * 试卷收藏接口（M8）：仅 admin/teacher（策略 v4.paper-favorites → AT）。
 *   GET    /physics-bank-v4/me/paper-favorites            本人（分页 + 摘要；?idsOnly=1 仅卷号）
 *   PUT    /physics-bank-v4/me/paper-favorites/{paperId}  幂等 204（卷不存在/不可见 → 404）
 *   DELETE /physics-bank-v4/me/paper-favorites/{paperId}  幂等 204
 * uid 只取会话用户；可见性：管理员=任意卷；教师=公共域或本人空间卷（他人空间卷视为不存在）。
 * 只存 paperId 引用，不修改 papers.json。
 */
import { clientIp, fail, noContent, ok, parsePaging } from '../http/respond.mjs';
import { PaperFavoriteError } from '../personal/paper-favorites.mjs';
import { folderPathOf, isLockedSpaceRoot, ownerIdOfNode } from '../papers/space.mjs';

const PREFIX = '/physics-bank-v4/me/paper-favorites';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

export function paperFavoriteRoutes({ paperFavorites, papersAccess, audit }) {
    function visiblePaper(nodes, node, actor) {
        if (!node || node.type !== 'paper') return null;
        const owner = ownerIdOfNode(nodes, node);
        if (actor.role === 'admin') return { owner };
        if (owner === null || owner === actor.id) return { owner };
        return null;
    }

    function summaryOf(nodes, node, owner, actor, favoritedAt) {
        const publish = node.publish && node.publish.status === 'published' ? node.publish : null;
        return {
            paperId: node.id,
            name: String(node.name ?? ''),
            folderPath: folderPathOf(nodes, node),
            questionCount: Array.isArray(node.ids) ? node.ids.length : 0,
            published: Boolean(publish),
            publishedAt: publish ? String(publish.publishedAt ?? '') : '',
            publisherId: publish ? String(publish.publishedBy ?? '') : '',
            publisherName: publish ? String(publish.publishedByName ?? '') : '',
            origin: owner ? 'space' : 'public',
            mine: owner === actor.id,
            writable: actor.role === 'admin' ? !isLockedSpaceRoot(node) : (owner === actor.id && !isLockedSpaceRoot(node)),
            favoritedAt
        };
    }

    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) { fail(res, 401, 'UNAUTHENTICATED', '请先登录'); return; }
        if (actor.role !== 'admin' && actor.role !== 'teacher') {
            fail(res, 403, 'FORBIDDEN', '仅教师与管理员可使用试卷收藏');
            return;
        }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = rest === '' ? [] : rest.split('/').filter(Boolean).map(decodeSegment);
        const uid = actor.id;

        try {
            if (segments.length === 0) {
                if (method !== 'GET') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET'); return; }
                const entries = paperFavorites.list(uid);
                const nodes = papersAccess.readNodes();
                const byId = new Map(nodes.map((node) => [node?.id, node]));
                const visibleOf = (entry) => {
                    const node = byId.get(entry.paperId);
                    const vis = visiblePaper(nodes, node, actor);
                    return vis ? { node, owner: vis.owner } : null;
                };
                if (url.searchParams.get('idsOnly') === '1') {
                    const ids = [];
                    for (const entry of entries) {
                        if (visibleOf(entry)) ids.push(entry.paperId);
                    }
                    ok(res, { ids });
                    return;
                }
                const { page, pageSize } = parsePaging(url.searchParams, { defaultSize: 20, maxSize: 50 });
                const total = entries.length;
                const pages = Math.max(1, Math.ceil(total / pageSize));
                const current = Math.max(1, Math.min(pages, page));
                const slice = entries.slice((current - 1) * pageSize, (current - 1) * pageSize + pageSize);
                const items = [];
                const missing = [];
                for (const entry of slice) {
                    const hit = visibleOf(entry);
                    if (!hit) { missing.push(entry.paperId); continue; }
                    items.push(summaryOf(nodes, hit.node, hit.owner, actor, entry.createdAt));
                }
                ok(res, { items, total, page: current, pageSize, pages, missing });
                return;
            }

            if (segments.length === 1) {
                const paperId = segments[0];
                if (method === 'PUT' || method === 'DELETE') {
                    const nodes = papersAccess.readNodes();
                    const node = nodes.find((entry) => entry && entry.id === paperId);
                    if (!visiblePaper(nodes, node, actor)) {
                        fail(res, 404, 'PAPER_NOT_FOUND', '试卷不存在或不可见');
                        return;
                    }
                    if (method === 'PUT') {
                        const result = paperFavorites.add(uid, paperId);
                        if (result.added) {
                            audit.write({
                                actorId: uid, actorRole: actor.role, action: 'favorite.paper.add',
                                targetType: 'paper', targetId: paperId, summary: '收藏试卷', result: 'ok', ip
                            });
                        }
                        noContent(res);
                        return;
                    }
                    const result = paperFavorites.remove(uid, paperId);
                    if (result.removed) {
                        audit.write({
                            actorId: uid, actorRole: actor.role, action: 'favorite.paper.remove',
                            targetType: 'paper', targetId: paperId, summary: '取消收藏试卷', result: 'ok', ip
                        });
                    }
                    noContent(res);
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PUT / DELETE');
                return;
            }

            fail(res, 404, 'NOT_FOUND', '没有这个试卷收藏接口');
        } catch (error) {
            if (error instanceof PaperFavoriteError) {
                fail(res, error.status, error.code, error.message, error.details);
                return;
            }
            throw error;
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
