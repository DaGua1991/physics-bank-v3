/**
 * 纠错接口（M3 · E 组）：
 *   POST /physics-bank-v4/corrections                  登录（纠错内容 + 题号）
 *   GET  /physics-bank-v4/corrections                  登录（按角色范围过滤）
 *   POST /physics-bank-v4/corrections/{id}/resolve     仅 admin（resolved / rejected + 说明）
 * 可见范围：student=本人；teacher=本人+名下学生；admin=全部。
 */
import { clientIp, fail, ok, parsePaging, readJsonBody } from '../http/respond.mjs';
import { CORRECTION_STATUSES, CorrectionError } from '../corrections/corrections.mjs';

const PREFIX = '/physics-bank-v4/corrections';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

export function correctionRoutes({ corrections, accounts, audit, itemsByIds }) {
    function submitterInfo(id) {
        const user = accounts.getById(id);
        return {
            submitterName: user ? (user.displayName || user.username) : id,
            submitterRole: user?.role ?? null
        };
    }

    function teacherIdFor(actor) {
        if (actor.role === 'student') return accounts.teacherOf(actor)?.id ?? null;
        if (actor.role === 'teacher') return actor.id;
        return null;
    }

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

        try {
            if (segments.length === 0) {
                if (method === 'POST') {
                    const parsed = await readJsonBody(req);
                    if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                    const questionId = String(parsed.value.questionId ?? '').trim();
                    const content = String(parsed.value.content ?? '');
                    if (questionId === '' || itemsByIds([questionId]).size === 0) {
                        fail(res, questionId === '' ? 400 : 404, questionId === '' ? 'VALIDATION_FAILED' : 'NOT_FOUND', questionId === '' ? '缺少 questionId' : '题目不存在', questionId === '' ? { field: 'questionId' } : undefined);
                        return;
                    }
                    const record = corrections.create({
                        questionId, content,
                        submitterId: actor.id, submitterRole: actor.role,
                        teacherId: teacherIdFor(actor)
                    });
                    audit.write({
                        actorId: actor.id, actorRole: actor.role, action: 'correction.create',
                        targetType: 'question', targetId: questionId, summary: `提交纠错 ${record.id}`, result: 'ok', ip
                    });
                    ok(res, { id: record.id, status: 'open' }, 201);
                    return;
                }
                if (method === 'GET') {
                    const status = url.searchParams.get('status') || '';
                    if (status && !CORRECTION_STATUSES.includes(status)) {
                        fail(res, 400, 'VALIDATION_FAILED', 'status 不合法', { field: 'status' });
                        return;
                    }
                    const questionId = (url.searchParams.get('questionId') || '').trim();
                    const { page, pageSize } = parsePaging(url.searchParams, { defaultSize: 20, maxSize: 50 });
                    const rows = corrections.list({
                        role: actor.role, userId: actor.id,
                        status: status || null,
                        questionId: questionId || null
                    });
                    const total = rows.length;
                    const pages = Math.max(1, Math.ceil(total / pageSize));
                    const current = Math.max(1, Math.min(pages, page));
                    const items = rows.slice((current - 1) * pageSize, (current - 1) * pageSize + pageSize).map((entry) => ({
                        ...entry,
                        ...submitterInfo(entry.submitterId)
                    }));
                    ok(res, { items, total, page: current, pageSize, pages });
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET / POST');
                return;
            }

            if (segments.length === 2 && segments[1] === 'resolve' && method === 'POST') {
                if (actor.role !== 'admin') {
                    fail(res, 403, 'FORBIDDEN', '仅管理员可处理纠错');
                    return;
                }
                const parsed = await readJsonBody(req);
                if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                const record = corrections.resolve(segments[0], {
                    result: parsed.value.result,
                    note: parsed.value.note,
                    handledBy: actor.id
                });
                audit.write({
                    actorId: actor.id, actorRole: actor.role, action: 'correction.resolve',
                    targetType: 'correction', targetId: record.id, summary: `纠错 ${record.id} → ${record.status}`, result: 'ok', ip
                });
                ok(res, { id: record.id, status: record.status });
                return;
            }

            fail(res, 404, 'NOT_FOUND', '没有这个纠错接口');
        } catch (error) {
            if (error instanceof CorrectionError) {
                fail(res, error.status, error.code, error.message, error.details);
                return;
            }
            throw error;
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
