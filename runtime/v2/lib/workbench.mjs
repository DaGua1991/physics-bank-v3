/**
 * 题目精修：gua-qbank-solve 异步求解任务 + 结果应用。
 *
 * 技能原文位于 vendor/gua-qbank-solve/，本模块只做服务端编排：
 *   build_prompt.py → external/chat → validate.py → 前端预览 → apply.py → items/update
 *
 * 模型结果绝不自动写库；apply 必须由用户显式触发。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOB_ACTIVE, newJobId } from './job-protocol.mjs';
import { createJobQueue } from './job-queue.mjs';
import { activeBankRoot, localOrigin } from './bank-root.mjs';
import { readJsonBody, errorStatus } from './http-body.mjs';
import { solveItemOnce, solveSkillReady, applySolveResult } from './solve-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = '/physics-bank-v2/workbench';
const MAX_BODY = 4 * 1024 * 1024;
const ACTIVE = JOB_ACTIVE;

function bankRoot() {
    return activeBankRoot();
}
function skillReady() { return solveSkillReady(); }
function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function safeId(id) {
    const value = String(id ?? '');
    return value !== '' && value === path.basename(value) && value !== '.' && value !== '..' ? value : null;
}
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2));
    fs.renameSync(temp, file);
}
function body(req) {
    return readJsonBody(req, { limit: MAX_BODY });
}
function taskSummary(task) {
    return {
        id: task.id, kind: task.kind, itemId: task.itemId, status: task.status,
        stage: task.stage, progress: task.progress, createdAt: task.createdAt,
        updatedAt: task.updatedAt, error: task.error ?? null,
        result: task.result ?? null, model: task.model ?? '', usage: task.usage ?? null,
        warn: task.warn ?? ''
    };
}

export function registerWorkbench(ctx, options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => console.log(`[workbench] ${message}`);
    const rootDir = () => path.join(bankRoot(), '工具箱', 'workbench');
    try { fs.mkdirSync(rootDir(), { recursive: true }); } catch { /* handler reports */ }
    const tasks = new Map();
    const aborts = new Map();

    function taskDir(id) { return path.join(rootDir(), id); }
    function save(task) { writeJson(path.join(taskDir(task.id), 'task.json'), task); tasks.set(task.id, task); }
    function load(id) {
        if (tasks.has(id)) {
            const cached = tasks.get(id);
            if (!aborts.has(id) && !fs.existsSync(path.join(taskDir(id), 'task.json'))) { tasks.delete(id); return null; }
            return cached;
        }
        const task = readJson(path.join(taskDir(id), 'task.json'));
        if (task) tasks.set(id, task);
        return task;
    }
    function qdirOf(id) { return path.join(bankRoot(), 'bank', id); }
    function stage(task, name) {
        if (task.cancelRequested) throw new Error('任务已取消');
        task.stage = name;
        task.progress = name === '模型求解' ? 35 : name === '校验结果' ? 70 : 10;
        task.updatedAt = new Date().toISOString();
        save(task);
    }

    async function solve(task) {
        const itemId = task.itemId;
        const qdir = qdirOf(itemId);
        if (!fs.existsSync(path.join(qdir, 'q.tex'))) throw new Error(`题目不存在：${itemId}`);
        if (!skillReady()) throw new Error('gua-qbank-solve 技能文件缺失');
        task.status = 'running'; task.stage = '准备题目'; task.progress = 5; task.updatedAt = new Date().toISOString();
        save(task);
        const solved = await solveItemOnce({
            itemId,
            qdir,
            workDir: taskDir(task.id),
            providerId: task.providerId,
            signal: task._abort?.signal,
            onStage: (name) => stage(task, name)
        });
        task.model = solved.model; task.usage = solved.usage; task.result = solved.result; task.warn = solved.warn; save(task);
        task.status = 'done'; task.stage = '完成'; task.progress = 100; task.updatedAt = new Date().toISOString();
        save(task);
    }

    const queue = createJobQueue({
        concurrency: 1,
        run: async (task) => {
            if (task.cancelRequested || task.status === 'cancelled') return;
            const abort = new AbortController();
            aborts.set(task.id, abort);
            Object.defineProperty(task, '_abort', { value: abort, writable: true, configurable: true, enumerable: false });
            try { await solve(task); }
            catch (error) {
                if (task.cancelRequested) { task.status = 'cancelled'; task.stage = '已取消'; task.error = null; }
                else { task.status = 'failed'; task.stage = '失败'; task.error = String(error?.message ?? error); }
                task.updatedAt = new Date().toISOString(); save(task);
            } finally {
                if (aborts.get(task.id) === abort) aborts.delete(task.id);
                task._abort = null;
            }
        }
    });
    function enqueue(task) { queue.enqueue(task); }

    async function applyResult(itemId, rawResult, request) {
        const qdir = qdirOf(itemId);
        return applySolveResult({ itemId, qdir, rawResult, request });
    }

    function createTask(payload, origin = 'http://127.0.0.1') {
        const kind = String(payload?.kind ?? 'solve');
        if (kind !== 'solve') throw Object.assign(new Error('目前只支持 solve 任务'), { code: 'bad-kind' });
        const itemId = safeId(payload?.itemId);
        if (itemId === null) throw Object.assign(new Error('题目编号不合法'), { code: 'bad-item' });
        const providerId = String(payload?.providerId ?? '').trim();
        if (providerId === '') throw Object.assign(new Error('请选择外部模型'), { code: 'bad-provider' });
        if (!skillReady()) throw Object.assign(new Error('求解技能文件缺失'), { code: 'skill-missing' });
        const task = {
            id: newJobId('wb'), kind, itemId, providerId, origin,
            status: 'queued', stage: '排队中', progress: 0,
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
        };
        save(task); enqueue(task);
        return task;
    }

    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        try {
            if (parts.length === 1 && parts[0] === 'tasks' && req.method === 'POST') {
                const payload = await body(req);
                const task = createTask(payload, localOrigin(req));
                json(res, 202, { ok: true, task: taskSummary(task) }); return;
            }
            if (parts.length === 2 && parts[0] === 'tasks' && req.method === 'GET') {
                const id = safeId(parts[1]); const task = id ? load(id) : null;
                if (!task) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
                json(res, 200, { ok: true, task: taskSummary(task) }); return;
            }
            if (parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'cancel' && req.method === 'POST') {
                const id = safeId(parts[1]); const task = id ? load(id) : null;
                if (!task) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
                task.cancelRequested = true;
                aborts.get(task.id)?.abort();
                queue.remove(task.id);
                task.status = 'cancelled'; task.stage = '已取消'; task.updatedAt = new Date().toISOString(); save(task);
                json(res, 200, { ok: true, task: taskSummary(task) }); return;
            }
            if (parts.length === 1 && parts[0] === 'tasks' && req.method === 'GET') {
                const list = fs.existsSync(rootDir()) ? fs.readdirSync(rootDir()).map(load).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(taskSummary) : [];
                json(res, 200, { ok: true, tasks: list }); return;
            }
            if (parts.length === 1 && parts[0] === 'apply' && req.method === 'POST') {
                const payload = await body(req);
                const itemId = safeId(payload.itemId);
                if (itemId === null) { json(res, 400, { ok: false, error: '题目编号不合法' }); return; }
                const result = payload.result;
                if (!result || typeof result !== 'object') { json(res, 400, { ok: false, error: '缺少求解结果' }); return; }
                const applied = await applyResult(itemId, result, req);
                json(res, 200, { ok: true, ...applied });
                return;
            }
            json(res, 404, { ok: false, error: '路由不存在' });
        } catch (error) {
            json(res, errorStatus(error, 400), { ok: false, error: String(error?.message ?? error) });
        }
    }

    // 重启后 queued/running 不会自动恢复；明确标失败，用户可重试。
    try {
        for (const id of fs.readdirSync(rootDir())) {
            const task = load(id);
            if (task && ACTIVE.has(task.status)) {
                task.status = 'failed'; task.stage = '应用重启中断';
                task.error = '应用重启中断，请重新求解';
                task.updatedAt = new Date().toISOString(); save(task);
            }
        }
    } catch { /* ignore */ }

    function cancelTask(id) {
        const task = load(id);
        if (!task) return null;
        task.cancelRequested = true;
        aborts.get(task.id)?.abort();
        queue.remove(task.id);
        task.status = 'cancelled'; task.stage = '已取消'; task.updatedAt = new Date().toISOString(); save(task);
        return task;
    }

    const adapter = {
        type: 'solve',
        get root() { return rootDir(); },
        create: (payload, origin) => createTask(payload, origin),
        list: () => fs.existsSync(rootDir()) ? fs.readdirSync(rootDir()).map(load).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) : [],
        get: (id) => load(id),
        cancel: (id) => cancelTask(id),
        retry: (id) => { const task = load(id); if (!task) return null; if (!['failed', 'cancelled'].includes(task.status)) throw Object.assign(new Error('只有失败/取消任务可重试'), { code: 'job-not-retryable' }); task.cancelRequested = false; task.status = 'queued'; task.stage = '排队中'; task.progress = 0; task.error = null; task.result = null; task.warn = ''; task.updatedAt = new Date().toISOString(); save(task); enqueue(task); return task; },
        apply: (id, result, request) => { const task = load(id); if (!task) return null; return applyResult(task.itemId, result || task.result, request); },
        pin: (id, pinned) => { const task = load(id); if (!task) return null; task.pinned = pinned === true; task.updatedAt = new Date().toISOString(); save(task); return task; },
        remove: (id) => { const task = load(id); if (!task) return null; if (ACTIVE.has(task.status)) throw Object.assign(new Error('运行中任务不能删除'), { code: 'job-active' }); fs.rmSync(taskDir(id), { recursive: true, force: true }); tasks.delete(id); return task; }
    };
    if (options.exposeRoutes !== false) ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }, 'physics-bank-v2: 题目精修'), 'physics-bank-v2: 题目精修');
    log(`workbench ready ${rootDir()}`);
    return { PREFIX, adapter };
}
