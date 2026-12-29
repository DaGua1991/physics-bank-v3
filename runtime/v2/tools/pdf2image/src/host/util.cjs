'use strict';

/**
 * `/pdf2img/*` 路由的一些小工具：请求体解析、统一应答、Host/Origin 校验。
 *
 * 与 DSH 自带插件的做法一致：浏览器走同源相对路径，DSH 的 web GUI 已经做了
 * cookie 鉴权，这里再补一道 Host/Origin 栅栏，防止别的页面把本机 Ghostscript
 * 当成免费的渲染服务用。
 */

/** 默认 JSON 请求体上限。 */
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/** 上传 PDF 的体积上限（300 MB）。 */
const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;

/** 允许的 Host（本机各写法）。 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * 是不是「明显来自别的站点」的请求。
 * @param ctx 插件上下文。
 * @param req 请求。
 * @returns {boolean} 应该拒绝则 true。
 */
function rejected(ctx, req) {
    const origin = req.headers?.origin;
    if (typeof origin === 'string' && origin !== '' && origin !== 'null') {
        try {
            const host = new URL(origin).hostname;
            if (!LOCAL_HOSTS.has(host)) return true;
        } catch {
            return true;
        }
    }
    const host = String(req.headers?.host ?? '');
    const hostname = host.replace(/:\d+$/, '');
    if (hostname !== '' && !LOCAL_HOSTS.has(hostname) && typeof ctx?.webServer?.trustHost === 'function') {
        return ctx.webServer.trustHost(host) === false;
    }
    return false;
}

/**
 * 读 JSON 请求体。
 * @param req 请求。
 * @param maxBytes 上限。
 * @returns {Promise<object>} 解析结果。
 */
function readJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(Object.assign(new Error('请求体过大'), { code: 'too-large' }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (text.trim() === '') {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(text);
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    reject(Object.assign(new Error('请求体必须是 JSON 对象'), { code: 'bad-json' }));
                    return;
                }
                resolve(parsed);
            } catch (error) {
                reject(Object.assign(new Error(`JSON 解析失败：${error.message}`), { code: 'bad-json' }));
            }
        });
        req.on('error', (error) => reject(error));
    });
}

/**
 * 读原始二进制请求体（上传 PDF 用）。
 * @param req 请求。
 * @param maxBytes 上限。
 * @returns {Promise<Buffer>} 字节。
 */
function readBinaryBody(req, maxBytes = MAX_UPLOAD_BYTES) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(Object.assign(new Error(`文件太大（超过 ${Math.round(maxBytes / 1024 / 1024)} MB）`), { code: 'too-large' }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', (error) => reject(error));
    });
}

/** 发 JSON。 */
function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': body.length,
        'cache-control': 'no-store'
    });
    res.end(body);
}

/** 发错误。 */
function sendError(res, status, code, message) {
    sendJson(res, status, { ok: false, code, message });
}

/** 发「方法不允许」。 */
function sendMethodNotAllowed(res, allowed) {
    res.setHeader('allow', allowed);
    sendError(res, 405, 'method-not-allowed', `只支持 ${allowed}`);
}

/** 发二进制。 */
function sendBinary(res, status, contentType, buffer, filename) {
    const headers = {
        'content-type': contentType,
        'content-length': buffer.length,
        'cache-control': 'no-store'
    };
    if (filename) headers['content-disposition'] = `attachment; filename="${filename}"`;
    res.writeHead(status, headers);
    res.end(buffer);
}

/**
 * 发图片并允许浏览器缓存（缩略图按内容寻址，内容不会变）。
 * @param res 响应。
 * @param buffer PNG 字节。
 * @param immutable 是否长缓存。
 */
function sendImage(res, buffer, immutable = true) {
    res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': buffer.length,
        'cache-control': immutable ? 'private, max-age=86400' : 'no-store'
    });
    res.end(buffer);
}

module.exports = {
    DEFAULT_MAX_BODY_BYTES,
    MAX_UPLOAD_BYTES,
    rejected,
    readJsonBody,
    readBinaryBody,
    sendJson,
    sendError,
    sendMethodNotAllowed,
    sendBinary,
    sendImage
};
