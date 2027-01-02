/**
 * 认证接口（M2）：POST /auth/login、POST /auth/logout、GET /auth/me、POST /auth/change-password。
 */
import { capabilitiesOf } from '../authz/capabilities.mjs';
import { SESSION_COOKIE } from '../authz/guard.mjs';
import {
    buildClearSessionCookie,
    buildSessionCookie,
    clientIp,
    fail,
    isHttpsRequest,
    noContent,
    ok,
    parseCookies,
    readJsonBody
} from '../http/respond.mjs';

const PREFIX = '/physics-bank-v4/auth';

export function authRoutes({ accounts, sessions, limiter, audit }) {
    const maxAgeSec = Math.floor(sessions.absoluteMs / 1000);

    return [
        {
            kind: 'exact',
            method: 'POST',
            path: `${PREFIX}/login`,
            async handler(req, res) {
                const parsed = await readJsonBody(req);
                if (parsed.error) {
                    fail(res, parsed.error.status, parsed.error.code, parsed.error.message);
                    return;
                }
                const { username, password } = parsed.value;
                if (typeof username !== 'string' || typeof password !== 'string' || username.trim() === '' || password === '') {
                    fail(res, 400, 'VALIDATION_FAILED', '请填写用户名与密码');
                    return;
                }
                const ip = clientIp(req);
                const key = `${ip}|${username.trim().toLowerCase()}`;
                const limit = limiter.hit(key);
                if (!limit.allowed) {
                    res.setHeader('retry-after', String(limit.retryAfterSec));
                    fail(res, 429, 'RATE_LIMITED', `尝试过于频繁，请 ${limit.retryAfterSec} 秒后再试`);
                    return;
                }
                const user = accounts.verifyCredentials(username, password);
                if (!user) {
                    audit.write({ actorId: null, actorRole: null, action: 'login.failure', targetType: 'user', targetId: String(username).slice(0, 32), summary: '用户名或密码错误/账号停用', result: 'denied', ip });
                    fail(res, 401, 'UNAUTHENTICATED', '用户名或密码错误');
                    return;
                }
                limiter.reset(key);
                accounts.touchLogin(user.id);
                const issued = sessions.create(user);
                res.setHeader('set-cookie', buildSessionCookie({ sid: issued.sid, maxAgeSec, secure: isHttpsRequest(req) }));
                audit.write({ actorId: user.id, actorRole: user.role, action: 'login.success', targetType: 'user', targetId: user.id, summary: '登录成功', result: 'ok', ip });
                ok(res, {
                    user: accounts.publicView(user),
                    mustChangePassword: Boolean(user.mustChangePassword),
                    csrfToken: issued.csrfToken
                });
            }
        },
        {
            kind: 'exact',
            method: 'POST',
            path: `${PREFIX}/logout`,
            handler(req, res) {
                const cookies = parseCookies(req);
                const sid = cookies[SESSION_COOKIE] ?? '';
                sessions.destroy(sid);
                res.setHeader('set-cookie', buildClearSessionCookie({ secure: isHttpsRequest(req) }));
                audit.write({ actorId: req.pb4?.user?.id ?? null, actorRole: req.pb4?.user?.role ?? null, action: 'logout', targetType: 'user', targetId: req.pb4?.user?.id ?? null, summary: '退出登录', result: 'ok', ip: clientIp(req) });
                noContent(res);
            }
        },
        {
            kind: 'exact',
            method: 'GET',
            path: `${PREFIX}/me`,
            handler(req, res) {
                const { user, session } = req.pb4;
                ok(res, {
                    user: accounts.publicView(user),
                    capabilities: capabilitiesOf(user.role),
                    csrfToken: session.csrfToken,
                    mustChangePassword: Boolean(user.mustChangePassword)
                });
            }
        },
        {
            kind: 'exact',
            method: 'POST',
            path: `${PREFIX}/change-password`,
            async handler(req, res) {
                const parsed = await readJsonBody(req);
                if (parsed.error) {
                    fail(res, parsed.error.status, parsed.error.code, parsed.error.message);
                    return;
                }
                const { oldPassword, newPassword } = parsed.value;
                if (typeof oldPassword !== 'string' || typeof newPassword !== 'string') {
                    fail(res, 400, 'VALIDATION_FAILED', '请填写原密码与新密码');
                    return;
                }
                const user = req.pb4.user;
                try {
                    accounts.changePassword(user.id, oldPassword, newPassword);
                } catch (error) {
                    if (error?.code && typeof error.status === 'number') {
                        fail(res, error.status, error.code, error.message, error.details);
                        return;
                    }
                    throw error;
                }
                // 改密：吊销该用户全部会话（含当前），随后为当前客户端重新签发并续上 Cookie
                sessions.destroyAllForUser(user.id);
                const fresh = accounts.getById(user.id);
                const issued = sessions.create(fresh);
                res.setHeader('set-cookie', buildSessionCookie({ sid: issued.sid, maxAgeSec, secure: isHttpsRequest(req) }));
                audit.write({ actorId: user.id, actorRole: user.role, action: 'password.changed', targetType: 'user', targetId: user.id, summary: '本人修改密码', result: 'ok', ip: clientIp(req) });
                ok(res, { csrfToken: issued.csrfToken });
            }
        }
    ];
}
