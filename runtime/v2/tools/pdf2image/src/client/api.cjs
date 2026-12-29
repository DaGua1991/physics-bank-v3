'use strict';

/**
 * 浏览器侧的宿主接口封装。
 *
 * 全部走同源相对路径：DSH 的 web GUI 把 `/pdf2img/*` 交给插件注册的路由，
 * 浏览器的签名 cookie 自动带上，因此这里不需要 token、也不需要 CORS。
 */

/** 路径前缀，与宿主半边 `src/host/routes.cjs` 的 PREFIX 一致。 */
const PREFIX = '/pdf2img';

/** 接口错误。 */
class ApiError extends Error {
    /**
     * @param message 人类可读说明。
     * @param code 机器可读错误码。
     * @param status HTTP 状态码。
     */
    constructor(message, code, status) {
        super(message);
        this.name = 'ApiError';
        this.code = code;
        this.status = status;
    }
}

/**
 * 发一个 JSON 请求。
 * @param pathname 路径。
 * @param options.method / options.body / options.signal。
 * @returns {Promise<object>} 应答。
 */
async function request(pathname, options = {}) {
    let response;
    try {
        response = await fetch(pathname, {
            method: options.method ?? 'GET',
            headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: options.signal,
            credentials: 'same-origin'
        });
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw new ApiError(`连不上宿主接口（${pathname}）：${error?.message ?? error}`, 'network', 0);
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }
    if (!response.ok || payload?.ok === false) {
        const message = typeof payload?.message === 'string' && payload.message !== ''
            ? payload.message
            : `宿主接口返回 HTTP ${response.status}`;
        throw new ApiError(message, payload?.code ?? 'http-error', response.status);
    }
    return payload ?? {};
}

/** 工具链与默认值。 */
const status = (signal) => request(`${PREFIX}/status`, { signal });

/** 弹系统对话框选 PDF。 */
const pickPdf = () => request(`${PREFIX}/pick`, { method: 'POST', body: {} });

/** 弹系统对话框选导出目录。 */
const pickDir = (defaultLocation) => request(`${PREFIX}/pickdir`, { method: 'POST', body: { defaultLocation } });

/** 打开本机路径的 PDF。 */
const open = (path, signal) => request(`${PREFIX}/open`, { method: 'POST', body: { path }, signal });

/**
 * 上传一份 PDF（拖拽进来的）。
 *
 * 用 XHR 而不是 fetch：只有 XHR 能报「上传了多少字节」，几百 MB 的 PDF 拖进来
 * 时界面上得有个进度，不然像卡死了。
 *
 * @param file File/Blob。
 * @param options.onProgress (ratio) => void。
 * @returns {Promise<object>} 文档信息。
 */
function upload(file, options = {}) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${PREFIX}/upload`, true);
        xhr.withCredentials = true;
        xhr.setRequestHeader('content-type', 'application/octet-stream');
        xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name ?? 'upload.pdf'));
        xhr.upload.onprogress = (event) => {
            if (typeof options.onProgress === 'function' && event.lengthComputable) {
                options.onProgress(event.loaded / event.total);
            }
        };
        xhr.onerror = () => reject(new ApiError('上传失败：网络错误', 'network', 0));
        xhr.onabort = () => reject(new ApiError('上传已取消', 'cancelled', 0));
        xhr.onload = () => {
            let payload = null;
            try {
                payload = JSON.parse(xhr.responseText);
            } catch {
                payload = null;
            }
            if (xhr.status >= 200 && xhr.status < 300 && payload?.ok === true) {
                resolve(payload);
                return;
            }
            reject(new ApiError(payload?.message ?? `上传失败（HTTP ${xhr.status}）`, payload?.code ?? 'upload-failed', xhr.status));
        };
        xhr.send(file);
    });
}

/** 批量要缩略图。 */
const thumbs = (body, signal) => request(`${PREFIX}/thumbs`, { method: 'POST', body, signal });

/** 只要计划不要像素。 */
const plan = (body, signal) => request(`${PREFIX}/plan`, { method: 'POST', body, signal });

/** 起一个预览任务（低 dpi 真渲染）。 */
const preview = (body, signal) => request(`${PREFIX}/preview`, { method: 'POST', body, signal });

/** 起一个导出任务。 */
const exportPdf = (body, signal) => request(`${PREFIX}/export`, { method: 'POST', body, signal });

/** 查任务。 */
const task = (id, signal) => request(`${PREFIX}/task?id=${encodeURIComponent(id)}`, { signal });

/** 取消任务。 */
const cancel = (id) => request(`${PREFIX}/cancel`, { method: 'POST', body: { id } });

/** 在访达里显示。 */
const reveal = (path) => request(`${PREFIX}/reveal`, { method: 'POST', body: { path } });

/** 用系统默认应用打开。 */
const openFile = (path) => request(`${PREFIX}/open-file`, { method: 'POST', body: { path } });

/** 预览/缩略图缓存图的完整地址（给 <img> 用）。 */
const cacheUrl = (relative) => (typeof relative === 'string' && relative.startsWith('/') ? relative : `${PREFIX}${relative ?? ''}`);

module.exports = {
    PREFIX,
    ApiError,
    request,
    status,
    pickPdf,
    pickDir,
    open,
    upload,
    thumbs,
    plan,
    preview,
    exportPdf,
    task,
    cancel,
    reveal,
    openFile,
    cacheUrl
};
