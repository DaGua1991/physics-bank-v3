'use strict';

/**
 * 宿主侧 HTTP 小工具：有界请求体读取、JSON 应答、浏览器认证/来源信任闸门。
 *
 * 与 dsh-ollama-ocr / dsh-tikz-editor 用的是同一套信任模型：每个请求先问组合里的
 * `connection` 服务要不要拒绝（Host/Origin 栅栏 + 浏览器 cookie 认证），拒绝状态
 * 由它给出（403 来源不可信 / 401 未认证），本模块只负责把答案写回 socket。
 *
 * 应答形状沿用 DSH 自带插件：成功 `{ ok: true, … }`，失败
 * `{ ok: false, code, message }`（扁平，不套 error 对象）。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 默认请求体上限：单张截图 base64 后仍在数十 MB 级别，64 MiB 足够且留出余量。 */
const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;

/**
 * 写一个 JSON 应答。
 * @param res node:http 的 ServerResponse。
 * @param status HTTP 状态码。
 * @param payload 可 JSON 化的载荷。
 */
function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', String(body.length));
    res.setHeader('cache-control', 'no-store');
    res.end(body);
}

/**
 * 写一个统一形状的错误应答。
 * @param res node:http 的 ServerResponse。
 * @param status HTTP 状态码。
 * @param code 机器可读的错误码。
 * @param message 人类可读的说明。
 * @param extra 额外字段（可选）。
 */
function sendError(res, status, code, message, extra) {
    sendJson(res, status, Object.assign({ ok: false, code, message }, extra ?? {}));
}

/**
 * 写 405 并声明允许的方法。
 * @param res node:http 的 ServerResponse。
 * @param allow 允许的方法名。
 */
function sendMethodNotAllowed(res, allow) {
    res.setHeader('allow', allow);
    sendError(res, 405, 'method-not-allowed', `use ${allow}`);
}

/**
 * 读一个有上限的请求体。
 * @param req node:http 的 IncomingMessage。
 * @param limit 字节上限。
 * @returns {Promise<Buffer|null>} 超出上限时返回 null；连接中途出错时 reject。
 */
function readBoundedBody(req, limit = DEFAULT_MAX_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                resolve(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

/**
 * 读一个 JSON 请求体。
 * @param req node:http 的 IncomingMessage。
 * @param limit 字节上限。
 * @returns {Promise<{ok: true, value: unknown} | {ok: false, status: number, code: string, message: string}>}
 */
async function readJsonBody(req, limit = DEFAULT_MAX_BODY_BYTES) {
    // content-type 的「要点」必须是 application/json（允许带 charset 等参数）。
    const essence = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
    if (essence !== 'application/json') {
        return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type must be application/json' };
    }

    let raw;
    try {
        raw = await readBoundedBody(req, limit);
    } catch {
        return { ok: false, status: 400, code: 'bad-request', message: 'request body unreadable' };
    }
    if (raw === null) {
        return { ok: false, status: 413, code: 'payload-too-large', message: `request body exceeds ${limit} bytes` };
    }
    if (raw.length === 0) return { ok: true, value: {} };

    try {
        const value = JSON.parse(raw.toString('utf8'));
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            return { ok: false, status: 400, code: 'bad-request', message: 'request body must be a JSON object' };
        }
        return { ok: true, value };
    } catch {
        return { ok: false, status: 400, code: 'bad-request', message: 'request body must be valid JSON' };
    }
}

/**
 * 询问组合的 `connection` 服务是否拒绝该请求；拒绝时自行写回应答。
 * @param ctx cordis 上下文。
 * @param req node:http 的 IncomingMessage。
 * @param res node:http 的 ServerResponse。
 * @returns {boolean} true 表示已经拒绝并写回，调用方应立即返回。
 */
function rejected(ctx, req, res) {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined;
    if (connection === undefined || connection === null) return false;
    if (typeof connection.requestRejection !== 'function') return false;
    const status = connection.requestRejection(req);
    if (status === undefined || status === null) return false;
    res.statusCode = status;
    res.end();
    return true;
}

/** 扩展名 → content-type（题库只服务这几种图片与文本）。 */
const CONTENT_TYPES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.log': 'text/plain; charset=utf-8'
};

/**
 * 按扩展名给 content-type。
 * @param filePath 文件路径。
 * @returns {string} content-type，未知类型退化为二进制流。
 */
function contentTypeOf(filePath) {
    return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 直接把一个文件写进应答（用于回传原图与预览 PNG）。
 * 调用方负责先把路径过一遍白名单。
 * @param res node:http 的 ServerResponse。
 * @param filePath 绝对路径。
 * @returns {boolean} 文件存在并已写出返回 true；不存在返回 false（调用方写 404）。
 */
function sendFile(res, filePath) {
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        return false;
    }
    if (!stat.isFile()) return false;

    res.statusCode = 200;
    res.setHeader('content-type', contentTypeOf(filePath));
    res.setHeader('content-length', String(stat.size));
    // 预览图带 ?v=<hash> 做版本，因此可以放心让浏览器缓存一小会儿。
    res.setHeader('cache-control', 'private, max-age=60');
    // statSync 通过之后文件仍可能消失（被清理/替换）→ 必须处理流错误，
    // 否则是未捕获异常（会掀掉整个进程）
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
        if (!res.headersSent) res.statusCode = 404;
        res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return true;
}

module.exports = {
    DEFAULT_MAX_BODY_BYTES,
    sendJson,
    sendError,
    sendMethodNotAllowed,
    readJsonBody,
    readBoundedBody,
    rejected,
    contentTypeOf,
    sendFile
};
