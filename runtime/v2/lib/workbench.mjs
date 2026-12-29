/**
 * 题目精修：gua-qbank-solve 异步求解任务 + 结果应用。
 *
 * 技能原文位于 vendor/gua-qbank-solve/，本模块只做服务端编排：
 *   build_prompt.py → external/chat → validate.py → 前端预览 → apply.py → items/update
 *
 * 模型结果绝不自动写库；apply 必须由用户显式触发。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import platform from '../../platform.cjs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chat as modelChat } from './model-gateway.mjs';
import { JOB_ACTIVE, newJobId } from './job-protocol.mjs';
import { createJobQueue } from './job-queue.mjs';
import { activeBankRoot, localOrigin, internalHeaders } from './bank-root.mjs';
import { readJsonBody, errorStatus } from './http-body.mjs';
import { applySolutionToDir } from './qtex-apply.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');
const PREFIX = '/physics-bank-v2/workbench';
const MAX_BODY = 4 * 1024 * 1024;
const ACTIVE = JOB_ACTIVE;

function bankRoot() {
    return activeBankRoot();
}
function pythonBin() { return platform.pythonBin(); }
function script(name) { return path.join(SKILL_ROOT, 'scripts', name); }
function skillReady() { return fs.existsSync(path.join(SKILL_ROOT, 'prompts', 'solve.md')) && fs.existsSync(script('build_prompt.py')); }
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
function run(command, args, timeout = 300000, cwd = undefined, signal = undefined) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = ''; let err = ''; let settled = false; let timer = null;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (signal) signal.removeEventListener?.('abort', onAbort);
            if (error) reject(error); else resolve(value);
        };
        const onAbort = () => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('任务已取消')); };
        if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener?.('abort', onAbort, { once: true });
        }
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { err += chunk; });
        timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('执行超时')); }, timeout);
        child.on('error', (error) => finish(error));
        child.on('close', (code) => {
            if (code === 0) finish(null, { out, err });
            else finish(new Error((err || out || `退出 ${code}`).slice(-1800)));
        });
    });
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

    async function external(task, providerId, messages) {
        const data = await modelChat({ providerId, messages, temperature: 0.1, timeoutMs: 900000, signal: task._abort?.signal });
        if (data.ok !== true) throw new Error(data.message || '外部模型调用失败');
        return { text: String(data.text ?? ''), model: data.model ?? '', usage: data.usage ?? null };
    }

    async function solve(task) {
        const itemId = task.itemId;
        const qdir = qdirOf(itemId);
        if (!fs.existsSync(path.join(qdir, 'q.tex'))) throw new Error(`题目不存在：${itemId}`);
        if (!skillReady()) throw new Error('gua-qbank-solve 技能文件缺失');
        task.status = 'running'; task.stage = '准备题目'; task.progress = 5; task.updatedAt = new Date().toISOString();
        save(task);
        stage(task, '组装提示词');
        const promptFile = path.join(taskDir(task.id), 'prompt.json');
        const promptRun = await run(pythonBin(), [script('build_prompt.py'), qdir, '--json', '--with-images'], 120000, taskDir(task.id), task._abort?.signal);
        let prompt;
        try { prompt = JSON.parse(promptRun.out); } catch { throw new Error('build_prompt.py 没有返回有效 JSON'); }
        fs.writeFileSync(path.join(taskDir(task.id), 'prompt.txt'), String(prompt.user ?? ''), 'utf8');
        writeJson(promptFile, { id: prompt.id, type: prompt.type, user: prompt.user, images: prompt.images ?? [], image_count: (prompt.image_data ?? []).length });

        const content = [{ type: 'text', text: String(prompt.user ?? '') }];
        for (const image of Array.isArray(prompt.image_data) ? prompt.image_data : []) {
            if (!image || typeof image.b64 !== 'string') continue;
            content.push({ type: 'image_url', image_url: { url: `data:${image.mime || 'image/png'};base64,${image.b64}` } });
        }
        const messages = [];
        if (typeof prompt.system === 'string' && prompt.system.trim() !== '') messages.push({ role: 'system', content: prompt.system });
        messages.push({ role: 'user', content });
        stage(task, '模型求解');
        const answer = await external(task, task.providerId, messages);
        fs.writeFileSync(path.join(taskDir(task.id), 'model-raw.txt'), answer.text, 'utf8');
        task.model = answer.model; task.usage = answer.usage; save(task);

        stage(task, '校验结果');
        const rawFile = path.join(taskDir(task.id), 'model-raw.txt');
        const resultFile = path.join(taskDir(task.id), 'result.json');
        const checked = await run(pythonBin(), [script('validate.py'), rawFile, '--fix', '-o', resultFile, '--qtex', path.join(qdir, 'q.tex')], 120000, taskDir(task.id), task._abort?.signal).catch((error) => {
            throw new Error(`validate.py 未通过：${String(error?.message ?? error)}`);
        });
        fs.writeFileSync(path.join(taskDir(task.id), 'validate.log'), `${checked.out}\n${checked.err}`, 'utf8');
        const result = readJson(resultFile);
        if (!result || typeof result !== 'object') throw new Error('validate.py 没有生成结果 JSON');
        task.result = result;
        task.warn = String(result.warn ?? '');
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
        if (!fs.existsSync(path.join(qdir, 'q.tex'))) throw new Error(`题目不存在：${itemId}`);
        const requestLike = request && typeof request === 'object' ? request : null;
        const origin = requestLike ? localOrigin(requestLike) : (typeof request === 'string' && request !== '' ? request : 'http://127.0.0.1');
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-apply-'));
        const input = path.join(tempDir, 'input.json');
        const validated = path.join(tempDir, 'validated.json');
        try {
            fs.writeFileSync(input, JSON.stringify(rawResult), 'utf8');
            await run(pythonBin(), [script('validate.py'), input, '--fix', '-o', validated, '--qtex', path.join(qdir, 'q.tex')], 120000, tempDir);
            const result = readJson(validated);
            if (!result) throw new Error('应用前校验没有生成结果');
            const applied = await applySolutionToDir(qdir, validated, { cwd: tempDir, timeout: 180000 });
            const backup = (String(applied.out ?? '').match(/备份：(.+)/) ?? [])[1]?.trim() ?? '';
            // q.tex 已改动，必须通过 v1 的 items/update 重建索引与指纹。
            // 内部请求走本机固定 origin + 透传 Cookie + 超时；失败时回滚备份，避免 q.tex 与索引不一致。
            let update = {};
            try {
                const response = await fetch(`${origin}/physics-bank/items/update`, {
                    method: 'POST',
                    headers: requestLike ? internalHeaders(requestLike, { 'content-type': 'application/json' }) : { 'content-type': 'application/json' },
                    body: JSON.stringify({ ids: [itemId], patch: { answer: result.answer ?? '', analysis: result.analysis ?? '', answerSource: 'ai' } }),
                    signal: AbortSignal.timeout(30000)
                });
                update = await response.json().catch(() => ({}));
                if (!response.ok || update.ok !== true) throw new Error(`索引刷新失败：${update.message || update.error || response.status}`);
            } catch (error) {
                if (backup && fs.existsSync(backup)) {
                    try {
                        for (const name of ['q.tex', 'meta.yml']) {
                            const saved = path.join(backup, name);
                            if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(qdir, name));
                        }
                    } catch { /* 回滚尽力而为，原错误仍抛出 */ }
                }
                throw error;
            }
            return { result, backup, update };
        } finally {
            try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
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
