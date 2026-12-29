/**
 * 统一任务目录：/physics-bank-v2/jobs
 *
 * 聚合所有异步任务模块（通过固定适配器注册），提供统一列表、详情、
 * 产物下载与动作分派（动作仅接受 POST）。
 *
 * 契约（2026-12-24）：
 *   - 每个任务模块导出一个 adapter：{ type, list/get/create/cancel/... }；
 *     统一由 registerJobs 的 options.adapters 注册，重复 type 直接报错；
 *   - 输出统一视图：typeLabel / statusGroup / capabilities（动作能力位）；
 *   - 题库根每次请求现算（热切换后立刻生效）；
 *   - 内部自请求固定 127.0.0.1 + 本机端口、透传 Cookie、带超时；
 *   - 动作仅 POST；reveal 仅允许本机；
 *   - 标准适配器优先于 pdf2img 代理，避免 id 前缀冲突。
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { jobSummary } from './job-store.mjs';
import { jobTypeLabel } from './job-protocol.mjs';
import { activeBankRoot, isLoopbackRequest, localOrigin, internalHeaders } from './bank-root.mjs';
import { readJsonBody, errorStatus, pipeStream } from './http-body.mjs';
import { invalidateStorageCache } from './storage-cache.mjs';
import { isActiveJob, isUnfinishedJob, normalizeJobStatus, normalizeCapabilities } from './job-protocol.mjs';

const PREFIX = '/physics-bank-v2/jobs';

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function clampPercent(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

export function registerJobs(ctx, options = {}) {
    // ---- 固定适配器注册表（重复 type 视为接线错误，直接失败便于发现） ----
    const adapters = [];
    const byType = new Map();
    for (const adapter of Array.isArray(options.adapters) ? options.adapters : []) {
        if (!adapter || typeof adapter !== 'object' || typeof adapter.type !== 'string' || adapter.type.trim() === '') {
            throw new Error('任务适配器缺少合法 type');
        }
        const type = adapter.type.trim();
        if (type === 'pdf2img') throw new Error('pdf2img 为内置适配器，禁止重复注册');
        if (byType.has(type)) throw new Error(`重复注册任务适配器：${type}`);
        adapter.type = type;
        byType.set(type, adapter);
        adapters.push(adapter);
    }

    // ---- pdf2img 内置适配器（HTTP 代理到 /pdf2img/*） ----
    async function pdfTasks(req) {
        try {
            const response = await fetch(`${localOrigin(req)}/pdf2img/tasks`, {
                headers: internalHeaders(req),
                signal: AbortSignal.timeout(5000)
            });
            const data = await response.json().catch(() => ({}));
            return Array.isArray(data.tasks) ? data.tasks : [];
        } catch { return []; }
    }
    const PDF_ID_PREFIX = 'pdf2img-';
    const pdfTaskIdOf = (id) => {
        const value = String(id ?? '');
        if (!value.startsWith(PDF_ID_PREFIX)) return null;
        const taskId = value.slice(PDF_ID_PREFIX.length);
        return /^[A-Za-z0-9_-]{1,64}$/.test(taskId) ? taskId : null;
    };
    function pdfSummary(task) {
        const rawStatus = String(task.status ?? '');
        const status = normalizeJobStatus(rawStatus === 'error' ? 'failed' : rawStatus);
        const stage = task.detail || task.kind || '';
        const percent = clampPercent(Number(task.ratio ?? (task.done && task.total ? task.done / task.total : 0)) * 100);
        const startedAt = Number.isFinite(Number(task.startedAt)) && Number(task.startedAt) > 0 ? new Date(Number(task.startedAt)).toISOString() : null;
        const finishedAt = Number.isFinite(Number(task.finishedAt)) && Number(task.finishedAt) > 0 ? new Date(Number(task.finishedAt)).toISOString() : null;
        const taskId = String(task.id ?? '');
        const jobId = `${PDF_ID_PREFIX}${taskId}`;
        const files = Array.isArray(task.result?.files) ? task.result.files : [];
        const outputUrls = {};
        files.forEach((file, index) => {
            const full = String(file?.path ?? '');
            if (full === '') return;
            outputUrls[String(index)] = `/physics-bank-v2/jobs/${encodeURIComponent(jobId)}/artifacts/${index}/${encodeURIComponent(path.basename(full))}`;
        });
        return {
            id: jobId, type: 'pdf2img', toolId: 'pdf-to-image',
            title: task.label || 'PDF 导出', status, stage,
            progress: { percent, stage },
            percent,
            createdAt: startedAt,
            updatedAt: finishedAt ?? startedAt,
            error: task.error?.message ?? task.error ?? null, pinned: false,
            pdf: true, pdfTaskId: taskId, dir: '', outputUrls: Object.keys(outputUrls).length > 0 ? outputUrls : null,
            resultSummary: task.result?.summary ?? null
        };
    }
    async function pdfFetch(req, pathname, method = 'GET', body = undefined, timeout = 15000) {
        const response = await fetch(`${localOrigin(req)}${pathname}`, {
            method,
            headers: internalHeaders(req, method === 'GET' ? {} : { 'content-type': 'application/json' }),
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(timeout)
        });
        const data = await response.json().catch(() => ({}));
        return { response, data };
    }
    const pdfAdapter = {
        type: 'pdf2img',
        hasPerJobDir: false,
        dirOf: () => null,
        async create(payload, _origin, req) {
            const body = { ...(payload ?? {}) };
            delete body.type;
            const { response, data } = await pdfFetch(req, '/pdf2img/export', 'POST', body, 30000);
            if (!response.ok || data?.ok === false) {
                throw Object.assign(new Error(data?.message || data?.error || '创建 PDF 任务失败'), { code: data?.code ?? 'create-failed', status: response.status >= 400 ? response.status : 500 });
            }
            if (!data?.task) throw Object.assign(new Error('PDF 任务创建没有返回任务信息'), { code: 'create-failed', status: 502 });
            return pdfSummary(data.task);
        },
        async list(req) { return (await pdfTasks(req)).map(pdfSummary); },
        async get(id, req) {
            const taskId = pdfTaskIdOf(id);
            if (taskId === null) return null;
            const tasks = await pdfTasks(req);
            const task = tasks.find((entry) => String(entry.id) === taskId);
            return task ? pdfSummary(task) : null;
        },
        async cancel(id, req) {
            const taskId = pdfTaskIdOf(id);
            if (taskId === null) return null;
            const { response, data } = await pdfFetch(req, '/pdf2img/cancel', 'POST', { id: taskId });
            if (!response.ok || data?.ok === false) throw Object.assign(new Error(data?.message || data?.error || '取消 PDF 任务失败'), { code: data?.code ?? 'cancel-failed', status: response.status >= 400 ? response.status : 500 });
            const tasks = await pdfTasks(req);
            const task = tasks.find((entry) => String(entry.id) === taskId);
            return task ? pdfSummary(task) : pdfSummary({ ...(data.task ?? {}), id: taskId, status: data.task?.status ?? 'cancelled' });
        },
        async remove(id, req) {
            const taskId = pdfTaskIdOf(id);
            if (taskId === null) return null;
            const { response, data } = await pdfFetch(req, '/pdf2img/remove', 'POST', { id: taskId });
            if (!response.ok || data?.ok === false) {
                throw Object.assign(new Error(data?.message || data?.error || '删除 PDF 任务失败'), { code: data?.code ?? 'delete-failed', status: response.status >= 400 ? response.status : 500 });
            }
            return data?.task ? pdfSummary(data.task) : pdfSummary({ id: taskId, status: 'done' });
        },
        async reveal(job, req) {
            const taskId = job?.pdfTaskId || pdfTaskIdOf(job?.id);
            if (!taskId) throw Object.assign(new Error('PDF 任务不存在'), { code: 'not-found', status: 404 });
            const tasks = await pdfTasks(req);
            const task = tasks.find((entry) => String(entry.id) === taskId);
            if (!task) throw Object.assign(new Error('PDF 任务不存在或已过期'), { code: 'not-found', status: 404 });
            const target = String(task.result?.files?.[0]?.path || task.result?.outDir || '');
            if (!target) throw Object.assign(new Error('任务尚未导出产物'), { code: 'no-output', status: 400 });
            const { response, data } = await pdfFetch(req, '/pdf2img/reveal', 'POST', { path: target });
            if (!response.ok || data?.ok === false) {
                throw Object.assign(new Error(data?.message || data?.error || '打开文件夹失败'), { code: data?.code ?? 'reveal-failed', status: response.status >= 400 ? response.status : 400 });
            }
            return { ok: true, message: data?.message ?? '' };
        },
        async serveArtifact(job, restParts, req, res) {
            const taskId = job?.pdfTaskId || pdfTaskIdOf(job?.id);
            if (!taskId) throw Object.assign(new Error('PDF 任务不存在'), { code: 'not-found', status: 404 });
            const index = Number(restParts?.[0]);
            if (!Number.isInteger(index) || index < 0) throw Object.assign(new Error('产物序号不合法'), { code: 'bad-path', status: 400 });
            let requested = '';
            try { requested = decodeURIComponent(restParts.slice(1).join('/')); } catch { requested = restParts.slice(1).join('/'); }
            if (requested === '' || requested.includes('/') || requested.includes('\\') || requested === '.' || requested === '..') {
                throw Object.assign(new Error('产物文件名不合法'), { code: 'bad-path', status: 400 });
            }
            const { response, data } = await pdfFetch(req, `/pdf2img/task?id=${encodeURIComponent(taskId)}`);
            const task = data?.task ?? null;
            if (!response.ok || data?.ok === false || !task) throw Object.assign(new Error('PDF 任务不存在或已过期'), { code: 'not-found', status: 404 });
            const files = Array.isArray(task.result?.files) ? task.result.files : [];
            const entry = files[index];
            if (!entry) throw Object.assign(new Error('产物不存在'), { code: 'not-found', status: 404 });
            const full = path.resolve(String(entry.path ?? ''));
            if (path.basename(full) !== requested) throw Object.assign(new Error('产物文件名不匹配'), { code: 'bad-path', status: 403 });
            let stat;
            try { stat = fs.statSync(full); } catch { throw Object.assign(new Error('产物文件不存在'), { code: 'not-found', status: 404 }); }
            if (!stat.isFile()) throw Object.assign(new Error('产物文件不存在'), { code: 'not-found', status: 404 });
            const ext = path.extname(full).toLowerCase();
            const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }[ext] || 'application/octet-stream';
            res.writeHead(200, { 'content-type': mime, 'content-length': stat.size, 'cache-control': 'no-store' });
            pipeStream(res, fs.createReadStream(full));
            return true;
        },
        capabilities(job) {
            const status = normalizeJobStatus(job?.status);
            const files = Boolean(job?.outputUrls && Object.keys(job.outputUrls).length > 0);
            return normalizeCapabilities({
                cancel: isUnfinishedJob(status),
                delete: !isUnfinishedJob(status),
                reveal: Boolean(job?.pdfTaskId) && status === 'done',
                artifacts: files,
                download: files
            });
        }
    };
    byType.set('pdf2img', pdfAdapter);
    adapters.push(pdfAdapter);

    function jobDirOf(found) {
        const { adapter, job } = found ?? {};
        if (!adapter || !job) return null;
        try {
            if (typeof adapter.dirOf === 'function') {
                const dir = adapter.dirOf(job);
                return dir ? path.resolve(dir) : null;
            }
            if (job.dir) return path.resolve(job.dir);
            if (adapter.hasPerJobDir === false) return null;
            if (adapter.root) return path.resolve(path.join(adapter.root, String(job.id ?? '')));
        } catch { /* ignore */ }
        return null;
    }

    function adapterCapabilities(adapter, job) {
        if (typeof adapter.capabilities === 'function') return normalizeCapabilities(adapter.capabilities(job));
        if (adapter.capabilities && typeof adapter.capabilities === 'object') return normalizeCapabilities(adapter.capabilities);
        const status = normalizeJobStatus(job?.status);
        const dir = jobDirOf({ adapter, job });
        const isLegacy = job?.legacy === true;
        const has = (name) => typeof adapter[name] === 'function';
        return normalizeCapabilities({
            cancel: !isLegacy && has('cancel') && isUnfinishedJob(status),
            retry: !isLegacy && has('retry') && ['failed', 'cancelled'].includes(status),
            delete: has('remove') && !isActiveJob(status) && (!isLegacy || (adapter.type === 'toolbox' && job?.toolId === 'docx-images')),
            pin: !isLegacy && has('pin'),
            reveal: has('reveal') || Boolean(dir),
            archive: Boolean(dir) && adapter.type !== 'judge',
            artifacts: Boolean(dir) && adapter.type !== 'judge',
            download: has('download'),
            confirmFigures: has('confirmFigures') && status === 'waiting-figures',
            applySolve: has('apply') && status === 'done',
            uploadPdf: has('uploadPdf') && ['waiting-pdf', 'failed'].includes(status),
            ocrRun: has('ocrRun') && job?.toolId === 'ocr',
            ocrResult: has('ocrResult') && job?.toolId === 'ocr',
            format: has('format') && job?.toolId === 'ocr',
            prep: has('prep') && status === 'waiting-user'
        });
    }

    function metaFor(adapter, job) {
        const type = adapter.type;
        return {
            type,
            typeLabel: jobTypeLabel(type),
            capabilities: adapterCapabilities(adapter, job)
        };
    }
    function summarize(adapter, job) {
        const full = { ...job, type: adapter.type };
        return { ...full, ...jobSummary(full, metaFor(adapter, full)) };
    }
    function publicJob(adapter, job) {
        const full = { ...job, type: adapter.type };
        return { ...full, ...jobSummary(full, metaFor(adapter, full)) };
    }

    async function findJob(id, req) {
        for (const adapter of adapters) {
            let job = null;
            try { job = await adapter.get(id, req); } catch { job = null; }
            if (job) return { adapter, job };
        }
        return null;
    }

    /** 系统运行态：判卷扫描运行环境 + 答案基准复核编辑器会话（非异步任务，不混进 /jobs 列表）。 */
    async function systemRuntime(req) {
        const result = { judgeScan: null, judgeKeysEditor: null, errors: [] };
        const read = async (pathname) => {
            const response = await fetch(`${localOrigin(req)}${pathname}`, {
                headers: internalHeaders(req),
                signal: AbortSignal.timeout(3000)
            });
            const data = await response.json().catch(() => null);
            return { ok: response.ok, data };
        };
        try {
            const { ok, data } = await read('/physics-bank-v2/judge/scans/runtime');
            if (ok && data?.ok === true) result.judgeScan = data.runtime ?? null;
            else result.errors.push('judgeScan');
        } catch { result.errors.push('judgeScan'); }
        try {
            const { ok, data } = await read('/physics-bank-v2/judge/keys/editor/status');
            if (ok && data?.ok === true) result.judgeKeysEditor = data.session ?? null;
            else result.errors.push('judgeKeysEditor');
        } catch { result.errors.push('judgeKeysEditor'); }
        return result;
    }

    const typeList = [...byType.keys()];
    const typeError = `type 必须是 all/${typeList.join('/')}`;
    let listCache = null;
    let listCacheAt = 0;

    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
            json(res, 405, { ok: false, code: 'method-not-allowed', error: '只支持 GET/POST/DELETE' });
            return;
        }
        if (req.method === 'POST' || req.method === 'DELETE') { listCache = null; listCacheAt = 0; }

        // 0) 系统运行态：GET /jobs/system/runtime（编辑器会话、扫描运行环境）
        if (parts.length === 2 && parts[0] === 'system' && parts[1] === 'runtime' && req.method === 'GET') {
            try { json(res, 200, { ok: true, system: await systemRuntime(req) }); }
            catch (error) { json(res, 500, { ok: false, code: 'runtime-failed', error: String(error?.message ?? error) }); }
            return;
        }

        // 1) 创建任务：POST /jobs
        if (parts.length === 0 && req.method === 'POST') {
            try {
                const payload = await readJsonBody(req);
                const type = String(payload?.type ?? (payload?.kind === 'solve' ? 'solve' : 'toolbox'));
                const adapter = byType.get(type);
                if (!adapter) { json(res, 400, { ok: false, code: 'bad-type', error: typeError }); return; }
                if (typeof adapter.create !== 'function') { json(res, 501, { ok: false, code: 'unsupported-type', error: `不支持通过 /jobs 创建 ${type}` }); return; }
                const job = await adapter.create(payload, localOrigin(req), req);
                invalidateStorageCache();
                json(res, 202, { ok: true, job: summarize(adapter, job) });
            } catch (error) {
                json(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'create-failed', error: String(error?.message ?? error), ...(error?.extra && typeof error.extra === 'object' ? error.extra : {}) });
            }
            return;
        }
        // 2) 列表：GET /jobs?type=&limit=&offset=
        if (parts.length === 0) {
            const type = url.searchParams.get('type') ?? 'all';
            if (type !== 'all' && !byType.has(type)) { json(res, 400, { ok: false, code: 'bad-type', error: typeError }); return; }
            const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
            const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0));
            const cacheKey = `${activeBankRoot()}:${type}:${limit}:${offset}`;
            if (listCache && listCache.key === cacheKey && Date.now() - listCacheAt < 1500) { json(res, 200, listCache.data); return; }
            const all = [];
            for (const adapter of adapters) {
                if (type !== 'all' && adapter.type !== type) continue;
                let list = [];
                try { list = await adapter.list(req); } catch { list = []; }
                for (const job of Array.isArray(list) ? list : []) {
                    if (job && typeof job === 'object') all.push(summarize(adapter, job));
                }
            }
            all.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
            const payload = { ok: true, jobs: all.slice(offset, offset + limit), total: all.length, limit, offset };
            listCache = { key: cacheKey, data: payload };
            listCacheAt = Date.now();
            json(res, 200, payload);
            return;
        }
        // 3) 产物 ZIP：GET /jobs/:id/archive
        if (parts.length === 2 && parts[1] === 'archive' && req.method === 'GET') {
            const id = parts[0];
            const found = await findJob(id, req);
            if (!found) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
            const base = jobDirOf(found);
            if (!base) { json(res, 400, { ok: false, code: 'not-supported', error: '该任务没有可打包的任务目录' }); return; }
            const rootReal = path.resolve(activeBankRoot());
            if (base !== rootReal && !base.startsWith(rootReal + path.sep)) { json(res, 403, { ok: false, code: 'path-escape', error: '任务目录越界' }); return; }
            if (!fs.existsSync(base)) { json(res, 404, { ok: false, code: 'not-found', error: '任务目录不存在' }); return; }
            const zipPath = path.join(os.tmpdir(), `physics-bank-job-${id.replace(/[^\w.-]/g, '_')}-${Date.now()}-${randomUUID().slice(0, 6)}.zip`);
            const cleanup = () => { try { fs.rmSync(zipPath, { force: true }); } catch { /* ignore */ } };
            try {
                const source = fs.existsSync(path.join(base, 'output')) ? 'output' : '.';
                await new Promise((resolve, reject) => {
                    const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
                    const child = process.platform === 'win32'
                        ? spawn('powershell', ['-NoProfile', '-Command', `Compress-Archive -LiteralPath ${quote(source)} -DestinationPath ${quote(zipPath)} -Force`], { cwd: base })
                        : spawn('zip', ['-r', '-q', zipPath, source], { cwd: base });
                    let done = false;
                    const finish = (error) => { if (done) return; done = true; clearTimeout(timer); if (error) { try { child.kill('SIGKILL'); } catch { /* ignore */ } reject(error); } else resolve(); };
                    const timer = setTimeout(() => finish(new Error('打包超时')), 180000);
                    child.on('error', (error) => finish(new Error(`打包失败：${error?.message ?? error}`)));
                    child.on('close', (code) => code === 0 ? finish(null) : finish(new Error(`打包退出 ${code}`)));
                });
                if (!fs.existsSync(zipPath)) throw new Error('打包结果不存在');
                const filename = `${id.replace(/[^\w.-]/g, '_')}.zip`;
                res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
                const stream = fs.createReadStream(zipPath);
                stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } cleanup(); });
                res.on('close', cleanup);
                pipeStream(res, stream);
            } catch (error) {
                cleanup();
                json(res, 500, { ok: false, code: 'archive-failed', error: String(error?.message ?? error) });
            }
            return;
        }
        // 4) 产物文件：GET /jobs/:id/artifacts/<rel>
        if (parts.length >= 3 && parts[1] === 'artifacts' && req.method === 'GET') {
            const id = parts[0];
            const found = await findJob(id, req);
            if (!found) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
            if (typeof found.adapter.serveArtifact === 'function') {
                try {
                    const served = await found.adapter.serveArtifact(found.job, parts.slice(2), req, res);
                    if (served !== false) return;
                } catch (error) {
                    json(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'artifact-failed', error: String(error?.message ?? error) });
                    return;
                }
            }
            const base = jobDirOf(found);
            if (!base) { json(res, 400, { ok: false, code: 'not-supported', error: '该任务没有可下载的产物目录' }); return; }
            const rootReal = path.resolve(activeBankRoot());
            if (base !== rootReal && !base.startsWith(rootReal + path.sep)) { json(res, 403, { ok: false, code: 'path-escape', error: '任务目录越界' }); return; }
            let relative;
            try { relative = decodeURIComponent(parts.slice(2).join('/')); } catch { json(res, 400, { ok: false, code: 'bad-path', error: '路径不合法' }); return; }
            if (relative === '') { json(res, 400, { ok: false, code: 'bad-path', error: '路径不合法' }); return; }
            const target = path.resolve(base, relative);
            if (target !== base && !target.startsWith(base + path.sep)) { json(res, 403, { ok: false, code: 'path-escape', error: '路径不合法' }); return; }
            let stat;
            try { stat = fs.statSync(target); } catch { json(res, 404, { ok: false, code: 'not-found', error: '产物不存在' }); return; }
            if (!stat.isFile()) { json(res, 404, { ok: false, code: 'not-found', error: '产物不存在' }); return; }
            const ext = path.extname(target).toLowerCase();
            const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.tex': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8' }[ext] || 'application/octet-stream';
            const headers = { 'content-type': mime, 'cache-control': 'no-store', 'content-length': stat.size };
            // 同源 HTML 产物必须按附件下载，避免直接渲染成同源页面后可调用本机 API
            if (ext === '.html' || ext === '.htm') headers['content-disposition'] = `attachment; filename="${path.basename(target).replace(/["\r\n]/g, '_')}"`;
            res.writeHead(200, headers);
            pipeStream(res, fs.createReadStream(target));
            return;
        }
        // 5) 动作：POST /jobs/:id/actions/<action>
        if (parts.length === 3 && parts[1] === 'actions') {
            if (req.method !== 'POST') {
                res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST', 'cache-control': 'no-store' });
                res.end(JSON.stringify({ ok: false, code: 'method-not-allowed', error: '任务动作只允许 POST' }));
                return;
            }
            const id = parts[0];
            const action = parts[2];
            let payload;
            try { payload = await readJsonBody(req); }
            catch (error) { json(res, errorStatus(error, 400), { ok: false, code: error?.code ?? 'bad-json', error: String(error?.message ?? error) }); return; }
            const found = await findJob(id, req);
            if (!found) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
            try {
                if (action === 'reveal') {
                    if (!isLoopbackRequest(req)) { json(res, 403, { ok: false, code: 'forbidden-reveal', error: '只有本机可以打开文件夹' }); return; }
                    if (typeof found.adapter.reveal === 'function') {
                        const out = await found.adapter.reveal(found.job, req);
                        json(res, 200, { ok: true, ...(out && typeof out === 'object' ? out : {}) });
                        return;
                    }
                    const dir = jobDirOf(found);
                    if (!dir) { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持打开文件夹' }); return; }
                    const rootReal = path.resolve(activeBankRoot());
                    if (dir !== rootReal && !dir.startsWith(rootReal + path.sep)) { json(res, 403, { ok: false, code: 'path-escape', error: '任务目录越界' }); return; }
                    if (!fs.existsSync(dir)) { json(res, 404, { ok: false, code: 'not-found', error: '任务目录不存在' }); return; }
                    spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref();
                    json(res, 200, { ok: true, dir });
                    return;
                }
                if (action === 'confirm-figures') {
                    if (typeof found.adapter.confirmFigures !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持图-题复核' }); return; }
                    const job = await found.adapter.confirmFigures(id, payload.figures, payload.continue !== false);
                    invalidateStorageCache();
                    json(res, 200, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                if (action === 'apply-solve') {
                    if (typeof found.adapter.apply !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持应用求解结果' }); return; }
                    const applied = await found.adapter.apply(id, payload.result, req);
                    invalidateStorageCache();
                    json(res, 200, { ok: true, ...applied });
                    return;
                }
                if (action === 'upload-pdf') {
                    if (typeof found.adapter.uploadPdf !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持补传 PDF' }); return; }
                    const job = await found.adapter.uploadPdf(id, payload);
                    invalidateStorageCache();
                    json(res, 200, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                if (action === 'ocr-run') {
                    if (typeof found.adapter.ocrRun !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持重跑 OCR' }); return; }
                    const job = await found.adapter.ocrRun(id, payload, req);
                    invalidateStorageCache();
                    json(res, 202, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                if (action === 'ocr-result') {
                    if (typeof found.adapter.ocrResult !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持保存 OCR 结果' }); return; }
                    const job = await found.adapter.ocrResult(id, payload);
                    invalidateStorageCache();
                    json(res, 200, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                if (action === 'format') {
                    if (typeof found.adapter.format !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持格式清洗' }); return; }
                    const job = await found.adapter.format(id, payload, req);
                    invalidateStorageCache();
                    json(res, 202, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                if (action === 'prep') {
                    if (typeof found.adapter.prep !== 'function') { json(res, 400, { ok: false, code: 'not-supported', error: '该任务不支持图片预处理' }); return; }
                    const job = await found.adapter.prep(id, payload, req);
                    invalidateStorageCache();
                    json(res, 202, { ok: true, job: summarize(found.adapter, job) });
                    return;
                }
                let job;
                if (action === 'cancel' || action === 'retry' || action === 'pin' || action === 'unpin' || action === 'delete') {
                    const method = action === 'delete' ? 'remove' : (action === 'pin' || action === 'unpin') ? 'pin' : action;
                    if (typeof found.adapter[method] !== 'function') {
                        json(res, 501, { ok: false, code: 'not-supported', error: `该任务不支持 ${action}` });
                        return;
                    }
                    if (method === 'pin') job = await found.adapter.pin(id, action === 'pin');
                    else if (method === 'remove') job = await found.adapter.remove(id, req);
                    else job = await found.adapter[method](id, req);
                } else {
                    json(res, 400, { ok: false, code: 'bad-action', error: 'action 必须是 cancel/retry/pin/unpin/delete/reveal/confirm-figures/apply-solve/upload-pdf/ocr-run/ocr-result/format/prep' });
                    return;
                }
                if (!job) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
                listCache = null;
                invalidateStorageCache();
                json(res, 200, { ok: true, job: summarize(found.adapter, job) });
            } catch (error) {
                const code = error?.code ?? 'action-failed';
                const mapped = { 'not-supported': 501, 'job-active': 409, 'job-busy': 409, 'legacy-job': 409, 'job-not-retryable': 409, 'job-not-cancelable': 409, 'job-not-found': 404, 'not-found': 404 }[code];
                const status = mapped ?? errorStatus(error, 400);
                json(res, status, { ok: false, code, error: String(error?.message ?? error) });
            }
            return;
        }
        // 6) DELETE /jobs/:id
        if (parts.length === 1 && req.method === 'DELETE') {
            const id = parts[0];
            const found = await findJob(id, req);
            if (!found) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
            try {
                if (typeof found.adapter.remove !== 'function') { json(res, 501, { ok: false, code: 'not-supported', error: '该任务不支持删除' }); return; }
                const job = await found.adapter.remove(id, req);
                if (!job) { json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' }); return; }
                listCache = null;
                invalidateStorageCache();
                json(res, 200, { ok: true, job: summarize(found.adapter, job) });
            } catch (error) {
                json(res, errorStatus(error, 409), { ok: false, code: error?.code ?? 'delete-failed', error: String(error?.message ?? error) });
            }
            return;
        }
        // 7) 详情：GET /jobs/:id
        if (parts.length === 1 && req.method === 'GET') {
            const found = await findJob(parts[0], req);
            if (found) { json(res, 200, { ok: true, job: publicJob(found.adapter, found.job) }); return; }
            json(res, 404, { ok: false, code: 'not-found', error: '任务不存在' });
            return;
        }
        json(res, 404, { ok: false, code: 'not-found', error: '没有任务接口' });
    }

    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'physics-bank-v2: unified jobs');
    return {
        PREFIX,
        get adapters() { return adapters.slice(); },
        get types() { return [...byType.keys()]; }
    };
}
