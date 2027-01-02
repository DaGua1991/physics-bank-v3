/**
 * 请求守卫（M2 · CR-02）：认证 → 强制改密 → CSRF → 路由策略 → 学生响应投影。
 * 由 server.cjs 在路由分派前调用：
 *   const outcome = await guard.handle(req, res, { pathname, method });
 *   if (outcome === 'handled') return;
 * 通过时在 req.pb4 上挂 { user, teacher, session, capabilities }。
 * 仅在 PB_V4=1 且 guard 已装配时由宿主调用；未装配时本模块不生效（v3 行为不变）。
 */
import crypto from 'node:crypto';

import { capabilitiesOf } from './capabilities.mjs';
import { isAllowedAssetForNonAdmin, isPublicRequest, matchPolicy } from './policy.mjs';
import { resolveAnswerVisible, projectJsonText } from './projection.mjs';
import { searchContext } from '../index/search-context.mjs';
import { clientIp, parseCookies, fail, sendJson } from '../http/respond.mjs';

export const SESSION_COOKIE = 'pb4_sid';

const CHANGE_PASSWORD_PATHS = new Set([
    'POST /physics-bank-v4/auth/change-password',
    'POST /physics-bank-v4/auth/logout',
    'GET /physics-bank-v4/auth/me'
]);

function safeEqual(left, right) {
    const a = Buffer.from(String(left ?? ''));
    const b = Buffer.from(String(right ?? ''));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/**
 * 学生响应投影包装：拦截 res.writeHead 与 res.end，把 JSON 响应里的 answer/analysis/answerSource 剥掉。
 * 覆盖 v1（setHeader 后 end）与 v2（writeHead 后 end）两种写法。
 */
export function wrapStudentProjection(res, transform = null) {
    const origWriteHead = res.writeHead.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let captured = null;
    let flushed = false;

    function collectHeaders() {
        const merged = { ...res.getHeaders() };
        if (captured && captured.headers) {
            for (const [key, value] of Object.entries(captured.headers)) merged[key.toLowerCase()] = value;
        }
        return merged;
    }

    /** v1 走 setHeader+end（不调 writeHead）：Node 的 _implicitHeader 会调用被接管的 writeHead，因此必须由这里真正写出头。 */
    function flush(status, headers) {
        if (flushed) return;
        flushed = true;
        captured = null;
        origWriteHead(status, headers);
    }

    res.writeHead = function wrappedWriteHead(status, reason, headers) {
        let extra = headers;
        if (reason && typeof reason === 'object') extra = reason;
        captured = { status, headers: extra && typeof extra === 'object' ? extra : {} };
        return res;
    };

    res.write = function wrappedWrite(chunk, encoding, callback) {
        // 流式/分块响应（非 JSON 投影对象）直接原样放行：先冲刷已捕获的头
        if (!flushed && (captured !== null || !res.headersSent)) flush(captured ? captured.status : res.statusCode, collectHeaders());
        return origWrite(chunk, encoding, callback);
    };

    res.end = function wrappedEnd(chunk, encoding, callback) {
        if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        if (res.writableEnded) return origEnd(chunk, encoding, callback);
        try {
            if (!flushed) {
                const status = captured ? captured.status : res.statusCode;
                const headers = collectHeaders();
                if (chunk && typeof chunk !== 'function') {
                    const contentType = String(headers['content-type'] ?? '');
                    if (contentType.includes('application/json')) {
                        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
                        const next = typeof transform === 'function' ? transform(text) : projectJsonText(text, false);
                        if (next !== text) {
                            chunk = Buffer.from(next, 'utf8');
                            headers['content-length'] = String(chunk.length);
                        }
                    }
                }
                flush(status, headers);
            }
        } catch {
            /* 投影失败不得吞掉响应：继续按原样 end */
        }
        return origEnd(chunk, encoding, callback);
    };
}

export function createGuard({ accounts, sessions, audit, log = () => {}, hooks = {} }) {
    function deny(res, status, code, message, extraHeaders) {
        if (extraHeaders) for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
        fail(res, status, code, message);
    }

    return {
        /**
         * @returns {Promise<'handled'|'pass'>}
         */
        async handle(req, res, { pathname, method }) {
            const m = String(method || 'GET').toUpperCase();
            if (isPublicRequest(m, pathname)) return 'pass';

            // —— 会话识别 ——
            const cookies = parseCookies(req);
            const sid = cookies[SESSION_COOKIE] ?? '';
            const session = sid ? sessions.resolve(sid) : null;
            const user = session ? accounts.getById(session.uid) : null;
            if (!session || !user) {
                deny(res, 401, 'UNAUTHENTICATED', '未登录或会话已过期');
                return 'handled';
            }
            if (user.status !== 'active' || Number(session.sessionVersion) !== Number(user.sessionVersion)) {
                // 禁用/改密/重置后旧会话立即失效
                sessions.destroyByHash(session.sidHash);
                deny(res, 401, 'UNAUTHENTICATED', '会话已失效，请重新登录');
                return 'handled';
            }
            sessions.touch(session);

            const teacher = user.role === 'student' ? accounts.teacherOf(user) : null;
            // M4：学生按卷上下文（X-PB4-Paper 头）可启用该卷的 answerOverride（allow/deny）；头指向不可见卷则忽略、回落统一开关
            let answerVisible = resolveAnswerVisible({ user, teacher }, null);
            let paperContext = null;
            if (user.role === 'student' && typeof hooks.answerContextForPaper === 'function') {
                const rawHeader = req.headers['x-pb4-paper'];
                const paperId = typeof rawHeader === 'string' ? rawHeader.trim() : '';
                if (paperId !== '') {
                    try {
                        const ctx = hooks.answerContextForPaper(user, teacher, paperId);
                        if (ctx && ctx.publish) {
                            paperContext = paperId;
                            answerVisible = resolveAnswerVisible({ user, teacher }, { publish: ctx.publish });
                        }
                    } catch { /* 查卷失败：回落统一开关 */ }
                }
            }
            req.pb4 = { user, teacher, session, capabilities: capabilitiesOf(user.role), ip: clientIp(req), answerVisible, paperContext };

            // —— 强制改密 ——
            const key = `${m} ${pathname}`;
            if (user.mustChangePassword && !CHANGE_PASSWORD_PATHS.has(key)) {
                deny(res, 403, 'MUST_CHANGE_PASSWORD', '首次登录或密码重置后需先修改密码');
                return 'handled';
            }

            // —— CSRF（非安全方法） ——
            if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
                const token = req.headers['x-csrf-token'];
                const tokenOk = token !== undefined && safeEqual(token, session.csrfToken);
                if (!tokenOk) {
                    // 浏览器特征（Origin / Referer / Sec-Fetch-Site 任一存在）必须带对令牌；
                    // 进程内自请求（v2 聚合路由 / 导入编排）与脚本不带这些头，凭会话 Cookie 放行。
                    const browserLike = Boolean(req.headers.origin || req.headers.referer || req.headers['sec-fetch-site']);
                    const explicitWrongToken = token !== undefined && token !== '';
                    if (browserLike || explicitWrongToken) {
                        deny(res, 403, 'CSRF_INVALID', 'CSRF 校验失败');
                        return 'handled';
                    }
                }
            }

            // —— 路由策略 ——
            const policy = matchPolicy(m, pathname);
            if (policy.roles.length === 0) {
                const code = policy.code || 'FORBIDDEN';
                const message = policy.message || '该操作在当前版本不可用';
                // M5：被拒的 GET/HEAD 只回 403，不写审计（消掉页面加载期只读请求的 permission.denied 噪声）；写操作照旧审计
                if (m !== 'GET' && m !== 'HEAD') audit.write({ actorId: user.id, actorRole: user.role, action: code === 'DISABLED_IN_V4' ? 'settings.write_blocked' : 'permission.denied', targetType: 'route', targetId: `${m} ${pathname}`, summary: message, result: 'denied', ip: req.pb4.ip });
                deny(res, 403, code, message);
                return 'handled';
            }
            if (!policy.roles.includes(user.role)) {
                if (m !== 'GET' && m !== 'HEAD') audit.write({ actorId: user.id, actorRole: user.role, action: 'permission.denied', targetType: 'route', targetId: `${m} ${pathname}`, summary: `policy=${policy.id}`, result: 'denied', ip: req.pb4.ip });
                fail(res, 403, 'FORBIDDEN', '无权限执行该操作', policy.hint ? { hint: policy.hint } : undefined);
                if (policy.hint) {
                    // 兼容旧客户端对 message 的展示：不加 hint 到 message，details.hint 已给
                }
                return 'handled';
            }

            // —— M10（D1）：asset 读取收紧 ——
            // 非管理员仅可读题图（scope=bank 且 <题号>/fig/<图片>）；q.tex / meta.yml / drafts / staging / preview 一律 403。
            if (pathname === '/physics-bank/asset' && user.role !== 'admin') {
                let assetAllowed = false;
                try {
                    const assetUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
                    assetAllowed = isAllowedAssetForNonAdmin(assetUrl.searchParams.get('scope') ?? '', assetUrl.searchParams.get('path') ?? '');
                } catch { assetAllowed = false; }
                if (!assetAllowed) {
                    fail(res, 403, 'FORBIDDEN', '无权读取该题库文件');
                    return 'handled';
                }
            }

            // —— 精品卷树响应过滤（GET /physics-bank-v2/papers）——
            // 学生：可见已发布卷 + 祖先文件夹；教师：公共域 + 本人空间（剔除他人空间）并标注可写；
            // 管理员：全量 + 标注（锁定空间根/所有者名）。由 hooks.filterPapersText 按角色分派（M8）。
            if (m === 'GET' && pathname === '/physics-bank-v2/papers' && typeof hooks.filterPapersText === 'function') {
                wrapStudentProjection(res, (text) => hooks.filterPapersText(text, user, teacher));
                return 'pass';
            }
            // —— 学生答案投影（题库类读出口；有老师开答案/按卷 allow 的按可见放行） ——
            if (user.role === 'student' && !answerVisible && (m === 'GET' || m === 'POST') && (pathname.startsWith('/physics-bank/') || pathname === '/physics-bank' || pathname === '/physics-bank-v2/items')) {
                wrapStudentProjection(res);
            }
            return 'pass';
        },

        /**
         * 把"当前请求的检索口径"带进路由 handler（AsyncLocalStorage）：
         * 学生且看不到答案 → store 检索只用去答案的 haystack。
         */
        withViewer(req, fn) {
            const publicOnly = req.pb4?.user?.role === 'student' && req.pb4?.answerVisible !== true;
            return searchContext.run({ publicOnly }, fn);
        }
    };
}
