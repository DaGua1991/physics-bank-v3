/**
 * 试卷发布接口（M4 · G 组 #26–#29）：
 *   POST  /physics-bank-v4/papers/{paperId}/publish    首次发布 / 更新发布（刷新快照）
 *   POST  /physics-bank-v4/papers/{paperId}/unpublish  撤回（published → draft）
 *   GET   /physics-bank-v4/papers/{paperId}/publish    发布信息 + 接收学生答案生效预览
 *   PATCH /physics-bank-v4/papers/{paperId}/publish    只改范围/答案覆盖（不动快照）
 * 策略：v4.papers.publish → admin / teacher；归属（发布人本人或 admin）由 publish-store 判定。
 */
import { clientIp, fail, ok, readJsonBody } from '../http/respond.mjs';
import { PublishError } from '../papers/publish-store.mjs';

const PREFIX = '/physics-bank-v4/papers';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

export function publishRoutes({ publishStore, audit }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) { fail(res, 401, 'UNAUTHENTICATED', '请先登录'); return; }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = rest === '' ? [] : rest.split('/').filter(Boolean).map(decodeSegment);

        try {
            // /papers/{paperId}/publish
            if (segments.length === 2 && segments[1] === 'publish') {
                const paperId = segments[0];
                if (method === 'GET') {
                    ok(res, publishStore.summary(actor, paperId));
                    return;
                }
                if (method === 'POST' || method === 'PATCH') {
                    const parsed = await readJsonBody(req);
                    if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                    const body = parsed.value ?? {};
                    const result = method === 'POST'
                        ? await publishStore.publish(actor, ip, paperId, body)
                        : await publishStore.patch(actor, ip, paperId, body);
                    ok(res, result);
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET / POST / PATCH');
                return;
            }
            // /papers/{paperId}/unpublish
            if (segments.length === 2 && segments[1] === 'unpublish') {
                if (method !== 'POST') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST'); return; }
                const result = await publishStore.unpublish(actor, ip, segments[0]);
                ok(res, result);
                return;
            }
            fail(res, 404, 'NOT_FOUND', '没有这个发布接口');
        } catch (error) {
            if (error instanceof PublishError) {
                if ((error.code === 'NOT_PUBLISHER' || error.code === 'OUT_OF_SPACE') && audit) {
                    audit.write({ actorId: actor.id, actorRole: actor.role, action: 'permission.denied', targetType: 'paper', targetId: segments[0] ?? '', summary: `publish:${error.code}`, result: 'denied', ip });
                }
                fail(res, error.status, error.code, error.message, error.details);
                return;
            }
            fail(res, 500, 'PUBLISH_FAILED', String(error?.message ?? error));
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
