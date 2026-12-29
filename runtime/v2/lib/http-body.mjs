/**
 * 请求体读取（带大小上限）+ 统一 HTTP 错误。
 *
 * 之前 BODY_LIMIT 只在 server.cjs 定义却从未使用，上传/JSON 可无限灌内存。
 * 所有 storage / jobs 相关路由统一走这里；默认 40MB，超限返回 413。
 */

export const DEFAULT_BODY_LIMIT = 40 * 1024 * 1024;
export const MAX_DECLARED_BODY = 100 * 1024 * 1024;

export function httpError(status, code, message) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
}

/**
 * 读取 JSON 请求体。
 * @param {import('http').IncomingMessage} req
 * @param {{limit?: number}} options
 * @returns {Promise<object>}
 */
export function readJsonBody(req, options = {}) {
    const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : DEFAULT_BODY_LIMIT;
    return new Promise((resolve, reject) => {
        const declared = Number(req.headers?.['content-length']);
        if (Number.isFinite(declared) && declared > limit) {
            try { req.resume(); } catch { /* ignore */ }
            reject(httpError(413, 'payload-too-large', `请求体过大（上限 ${Math.round(limit / 1024 / 1024)}MB）`));
            return;
        }
        const chunks = [];
        let size = 0;
        let settled = false;
        const fail = (error) => {
            if (settled) return;
            settled = true;
            try { req.resume(); } catch { /* ignore */ }
            reject(error);
        };
        req.on('data', (chunk) => {
            if (settled) return;
            size += chunk.length;
            if (size > limit) {
                fail(httpError(413, 'payload-too-large', `请求体过大（上限 ${Math.round(limit / 1024 / 1024)}MB）`));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (settled) return;
            settled = true;
            const text = Buffer.concat(chunks).toString('utf8');
            if (text.trim() === '') { resolve({}); return; }
            try {
                const parsed = JSON.parse(text);
                resolve(parsed !== null && typeof parsed === 'object' ? parsed : {});
            } catch {
                reject(httpError(400, 'bad-json', '请求体不是合法 JSON'));
            }
        });
        req.on('error', (error) => {
            if (settled) return;
            settled = true;
            reject(error);
        });
    });
}

/** 从任意 error 提取响应状态与错误码（默认 400 / bad-request）。 */
export function errorStatus(error, fallback = 400) {
    const status = Number(error?.status);
    return Number.isFinite(status) && status >= 400 && status <= 599 ? status : fallback;
}

export function errorBody(error, fallbackCode = 'bad-request') {
    return {
        ok: false,
        code: typeof error?.code === 'string' && error.code !== '' ? error.code : fallbackCode,
        error: String(error?.message ?? error)
    };
}

/**
 * 把文件流安全 pipe 到响应：附带 error 处理，避免文件被删/读失败时
 * 产生未捕获流错误或悬挂响应。
 */
export function pipeStream(res, stream, fallbackStatus = 500) {
    let done = false;
    const fail = () => {
        if (done) return;
        done = true;
        try { stream.destroy(); } catch { /* ignore */ }
        if (!res.headersSent) {
            res.writeHead(fallbackStatus, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ ok: false, code: 'stream-failed', error: '文件读取失败' }));
        } else {
            try { res.end(); } catch { /* ignore */ }
        }
    };
    stream.on('error', fail);
    res.on('close', () => { if (!done) { done = true; try { stream.destroy(); } catch { /* ignore */ } } });
    stream.pipe(res);
}
