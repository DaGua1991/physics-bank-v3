/**
 * 用户管理接口（M2，仅 admin，由策略默认拒绝保证）：
 *   GET    /physics-bank-v4/users
 *   POST   /physics-bank-v4/users
 *   PATCH  /physics-bank-v4/users/{id}
 *   POST   /physics-bank-v4/users/{id}/status
 *   POST   /physics-bank-v4/users/{id}/reset-password
 */
import { AccountError } from '../auth/accounts.mjs';
import { clientIp, fail, noContent, ok, parsePaging, readJsonBody } from '../http/respond.mjs';

const PREFIX = '/physics-bank-v4/users';

function sendAccountError(res, error) {
    if (error instanceof AccountError) {
        fail(res, error.status, error.code, error.message, error.details);
        return true;
    }
    return false;
}

export function userRoutes({ accounts, sessions, audit, spaceStore = null }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const pathname = url.pathname;
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        const rest = pathname.slice(PREFIX.length);
        const segments = rest.split('/').filter(Boolean);

        try {
            // /users （列表 / 创建）
            if (segments.length === 0) {
                if (method === 'GET') {
                    const { page, pageSize } = parsePaging(url.searchParams);
                    const all = accounts.list({
                        role: url.searchParams.get('role') || undefined,
                        status: url.searchParams.get('status') || undefined,
                        q: url.searchParams.get('q') || undefined
                    });
                    const total = all.length;
                    const start = (page - 1) * pageSize;
                    const items = all.slice(start, start + pageSize).map((user) => accounts.publicView(user, { withCounts: true }));
                    ok(res, { items, total, page, pageSize });
                    return;
                }
                if (method === 'POST') {
                    const parsed = await readJsonBody(req);
                    if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                    const { username, displayName, role, teacherId, initialPassword } = parsed.value;
                    const user = accounts.create({ username, displayName, role, teacherId, initialPassword, createdBy: actor?.id ?? 'system' });
                    // M8：新建教师账号时同步建「我的试卷」锁定根（失败不阻断建号，下次启动 sweep 会补）
                    if (spaceStore !== null && user.role === 'teacher') {
                        try { await spaceStore.ensureFor(user); } catch { /* 忽略；启动 sweep 兜底 */ }
                    }
                    audit.write({ actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'user.created', targetType: 'user', targetId: user.id, summary: `创建用户 ${user.username}（${user.role}）`, result: 'ok', ip });
                    ok(res, accounts.publicView(user, { withCounts: true }), 201);
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET / POST');
                return;
            }

            const id = decodeURIComponent(segments[0]);

            // /users/{id}
            if (segments.length === 1) {
                if (method === 'PATCH') {
                    const parsed = await readJsonBody(req);
                    if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                    const before = accounts.getById(id);
                    if (!before) { fail(res, 404, 'NOT_FOUND', '用户不存在'); return; }
                    const body = parsed.value;
                    const patch = {};
                    if (body.displayName !== undefined) patch.displayName = body.displayName;
                    if (body.role !== undefined) patch.role = body.role;
                    if (body.teacherId !== undefined) patch.teacherId = body.teacherId;
                    const user = accounts.update(id, patch);
                    if (patch.role !== undefined && patch.role !== before.role) {
                        // 角色变更 → 旧会话立即失效
                        sessions.destroyAllForUser(id);
                        // M8：升级为教师时补建空间根（原空间保留，不自动删卷）
                        if (spaceStore !== null && user.role === 'teacher') {
                            try { await spaceStore.ensureFor(user); } catch { /* 启动 sweep 兜底 */ }
                        }
                    }
                    audit.write({ actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'user.updated', targetType: 'user', targetId: id, summary: `修改用户 ${user.username}：${Object.keys(patch).join(',') || '无变化'}`, result: 'ok', ip });
                    ok(res, accounts.publicView(user, { withCounts: true }));
                    return;
                }
                if (method === 'GET') {
                    const user = accounts.getById(id);
                    if (!user) { fail(res, 404, 'NOT_FOUND', '用户不存在'); return; }
                    ok(res, accounts.publicView(user, { withCounts: true }));
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET / PATCH');
                return;
            }

            // /users/{id}/status
            if (segments.length === 2 && segments[1] === 'status' && method === 'POST') {
                const parsed = await readJsonBody(req);
                if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                const before = accounts.getById(id);
                if (!before) { fail(res, 404, 'NOT_FOUND', '用户不存在'); return; }
                const user = accounts.setStatus(id, parsed.value.status);
                if (parsed.value.status === 'disabled') sessions.destroyAllForUser(id);
                audit.write({ actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'user.status', targetType: 'user', targetId: id, summary: `状态 ${before.status} → ${user.status}（${user.username}）`, result: 'ok', ip });
                ok(res, accounts.publicView(user, { withCounts: true }));
                return;
            }

            // /users/{id}/reset-password
            if (segments.length === 2 && segments[1] === 'reset-password' && method === 'POST') {
                const parsed = await readJsonBody(req);
                if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                const user = accounts.resetPassword(id, parsed.value.newPassword);
                sessions.destroyAllForUser(id);
                audit.write({ actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'user.reset_password', targetType: 'user', targetId: id, summary: `重置 ${user.username} 的密码`, result: 'ok', ip });
                noContent(res);
                return;
            }

            fail(res, 404, 'NOT_FOUND', '没有这个用户接口');
        } catch (error) {
            if (!sendAccountError(res, error)) throw error;
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
