/**
 * 教师设置接口（M2）：
 *   GET  /physics-bank-v4/teacher/profile   teacher 本人 / admin（?teacherId=）
 *   PUT  /physics-bank-v4/teacher/settings  teacher 本人 / admin（body.teacherId）
 */
import { clientIp, fail, ok, readJsonBody } from '../http/respond.mjs';

const PREFIX = '/physics-bank-v4/teacher';

export function teacherRoutes({ accounts, audit }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const pathname = url.pathname;
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        const rest = pathname.slice(PREFIX.length);
        const segments = rest.split('/').filter(Boolean);

        function resolveTarget(queryTeacherId) {
            if (actor.role === 'teacher') {
                if (queryTeacherId && queryTeacherId !== actor.id) {
                    fail(res, 403, 'FORBIDDEN', '教师只能查看/修改自己的设置');
                    return null;
                }
                return actor;
            }
            // admin 代管：必须显式指定 teacherId
            const teacherId = queryTeacherId;
            if (!teacherId) {
                fail(res, 400, 'VALIDATION_FAILED', 'admin 需指定 teacherId');
                return null;
            }
            const target = accounts.getById(teacherId);
            if (!target || target.role !== 'teacher') {
                fail(res, 404, 'NOT_FOUND', '教师不存在');
                return null;
            }
            return target;
        }

        if (segments.length === 1 && segments[0] === 'profile' && method === 'GET') {
            const target = resolveTarget(url.searchParams.get('teacherId') || '');
            if (!target) return;
            const students = accounts.studentsOf(target.id).map((student) => accounts.publicView(student));
            ok(res, { teacherId: target.id, studentAnswerAccess: Boolean(target.studentAnswerAccess), students });
            return;
        }

        if (segments.length === 1 && segments[0] === 'settings' && method === 'PUT') {
            const parsed = await readJsonBody(req);
            if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
            if (typeof parsed.value.studentAnswerAccess !== 'boolean') {
                fail(res, 400, 'VALIDATION_FAILED', 'studentAnswerAccess 必须是布尔值', { field: 'studentAnswerAccess' });
                return;
            }
            const target = resolveTarget(parsed.value.teacherId || url.searchParams.get('teacherId') || '');
            if (!target) return;
            const updated = accounts.setTeacherAnswerAccess(target.id, parsed.value.studentAnswerAccess);
            audit.write({ actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'teacher.settings.updated', targetType: 'user', targetId: target.id, summary: `学生可见答案 → ${updated.studentAnswerAccess ? '开' : '关'}`, result: 'ok', ip });
            ok(res, { teacherId: updated.id, studentAnswerAccess: Boolean(updated.studentAnswerAccess), updatedAt: updated.updatedAt });
            return;
        }

        fail(res, 404, 'NOT_FOUND', '没有这个教师接口');
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
