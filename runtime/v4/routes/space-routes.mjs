/**
 * 我的空间接口（M8）：教师个人空间概要（前端定位「我的试卷」根与空态引导用）。
 *   GET /physics-bank-v4/me/space
 *   - 教师：{ role:'teacher', space:{ rootId, name, papers, folders } | null, writable:true }
 *   - 管理员：{ role:'admin', space:null, writable:true }
 */
import { fail, ok } from '../http/respond.mjs';

const PREFIX = '/physics-bank-v4/me/space';

export function spaceRoutes({ spaceStore }) {
    return [{
        kind: 'prefix',
        path: PREFIX,
        handler(req, res) {
            const method = String(req.method || 'GET').toUpperCase();
            const actor = req.pb4?.user ?? null;
            if (actor === null) { fail(res, 401, 'UNAUTHENTICATED', '请先登录'); return; }
            const rest = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(PREFIX.length).replace(/^\/+/, '');
            if (rest !== '') { fail(res, 404, 'NOT_FOUND', '没有这个空间接口'); return; }
            if (method !== 'GET') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET'); return; }
            if (actor.role === 'admin') {
                ok(res, { role: 'admin', space: null, writable: true });
                return;
            }
            if (actor.role !== 'teacher') {
                fail(res, 403, 'FORBIDDEN', '仅教师与管理员可用');
                return;
            }
            const root = spaceStore.rootOf(actor.id);
            if (!root) {
                ok(res, { role: 'teacher', space: null, writable: true });
                return;
            }
            const counts = spaceStore.countsFor(actor.id);
            ok(res, {
                role: 'teacher',
                space: { rootId: root.id, name: String(root.name ?? '我的试卷'), papers: counts.papers, folders: counts.folders },
                writable: true
            });
        }
    }];
}
