/**
 * v4 统一 HTTP 响应/请求工具（M2）。
 * 响应包按技术文档 §6.1：成功 {ok:true,data}；失败 {ok:false,error:{code,message,details?}}。
 */
export const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function sendJson(res, status, payload) {
    if (res.headersSent) {
        res.end();
        return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(body) });
    res.end(body);
}

export function ok(res, data, status = 200) {
    sendJson(res, status, { ok: true, data: data ?? null });
}

/** 失败响应。error.code 用大写下划线；details 可选（不放堆栈）。
 *  顶层 message 为兼容 v3 旧前端（其错误展示读 payload.message，缺失时会把 error 对象渲染成 [object Object]）。 */
export function fail(res, status, code, message, details) {
    sendJson(res, status, { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) }, message });
}

export function noContent(res) {
    if (res.headersSent) {
        res.end();
        return;
    }
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
}

/**
 * 读 JSON 请求体（带大小上限与解析错误区分）。
 * @returns {Promise<{value: any} | {error: {status:number, code:string, message:string}}>}
 */
export function readJsonBody(req, limit = 1024 * 1024) {
    return new Promise((resolve) => {
        const limitText = `请求体过大（上限 ${Math.round(limit / 1024 / 1024)}MB）`;
        let size = 0;
        const chunks = [];
        let done = false;
        let overflow = false;
        const finish = (result) => {
            if (done) return;
            done = true;
            resolve(result);
        };
        const declared = Number(req.headers?.['content-length']);
        if (Number.isFinite(declared) && declared > limit) {
            overflow = true;
            finish({ error: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: limitText } });
            try { req.resume(); } catch { /* 读空请求体即可 */ }
            return;
        }
        req.on('data', (chunk) => {
            if (overflow) return; // 已超限：不缓存后续数据，但仍需把请求读完才能稳定回 413
            size += chunk.length;
            if (size > limit) {
                overflow = true;
                chunks.length = 0;
                finish({ error: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: limitText } });
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (chunks.length === 0) {
                finish({ value: {} });
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    finish({ error: { status: 400, code: 'BAD_REQUEST', message: '请求体必须是 JSON 对象' } });
                    return;
                }
                finish({ value: parsed });
            } catch {
                finish({ error: { status: 400, code: 'BAD_REQUEST', message: '非法 JSON' } });
            }
        });
        req.on('error', () => finish({ error: { status: 400, code: 'BAD_REQUEST', message: '读取请求体失败' } }));
    });
}

/** 分页参数：page ≥1，pageSize 1–50（默认 20）；非法值回落默认（与 v4 约定一致）。 */
export function parsePaging(searchParams, { defaultSize = 20, maxSize = 50 } = {}) {
    const page = Math.max(1, Math.floor(Number(searchParams.get('page')) || 1));
    const pageSize = Math.max(1, Math.min(maxSize, Math.floor(Number(searchParams.get('pageSize')) || defaultSize)));
    return { page, pageSize };
}

export function parseCookies(req) {
    const header = String(req?.headers?.cookie ?? '');
    const out = {};
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        const key = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!key) continue;
        try {
            out[key] = decodeURIComponent(value);
        } catch {
            out[key] = value;
        }
    }
    return out;
}

export function clientIp(req) {
    const raw = String(req?.socket?.remoteAddress ?? '');
    if (raw === '::1') return '127.0.0.1';
    if (raw.startsWith('::ffff:')) return raw.slice(7);
    return raw || 'unknown';
}

/** 组织浏览器侧 Cookie 字符串（Set-Cookie 用）。 */
export function buildSessionCookie({ sid, maxAgeSec, secure }) {
    return `pb4_sid=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export function buildClearSessionCookie({ secure }) {
    return `pb4_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** 请求是否来自 HTTPS 反代（决定 Cookie 是否加 Secure）。 */
export function isHttpsRequest(req) {
    return String(req?.headers?.['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
}
