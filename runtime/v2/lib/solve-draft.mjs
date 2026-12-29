/**
 * 快速入库的 AI 求解适配器。
 *
 * 复用题目精修的完整链路：
 *   build_prompt.py → models/chat → validate.py → apply.py
 *
 * 与题目精修的区别：
 *   - 输入不是 bank/<id>，而是尚未入库的 tex + figures；
 *   - 只返回结果，不写 bank；
 *   - 用户确认后再调用 apply-draft 把 \djyda / djyjiexi 写回题文。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import platform from '../../platform.cjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { chat as modelChat } from './model-gateway.mjs';
import { readJsonBody } from './http-body.mjs';
import { writeJsonAtomic, normalizeJobStatus, isUnfinishedJob, normalizeCapabilities } from './job-protocol.mjs';
import { applySolutionToDir } from './qtex-apply.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, '..', 'vendor', 'gua-qbank-solve');
const PREFIX = '/physics-bank-v2/workbench';
const MAX_BODY = 32 * 1024 * 1024;
const tasks = new Map();
const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
/** ⚠️ 不能做成模块加载时的常量：题库根热切换后必须重新解析（2026-12-03）。 */
function taskRoot(root = bankRoot()) {
    const rootDir = path.join(root, '工具箱', 'solve-draft');
    try { fs.mkdirSync(rootDir, { recursive: true }); } catch { /* ignore */ }
    return rootDir;
}
function taskFile(id, root = bankRoot()) { return path.join(taskRoot(root), `${id}.json`); }
function nowIso() { return new Date().toISOString(); }
function normalizeTask(raw, root = bankRoot(), fileId = '') {
    const id = String(raw?.id || fileId || '');
    if (!TASK_ID_RE.test(id)) return null;
    const progress = Number(raw?.progress);
    return {
        ...raw,
        id,
        bankRoot: raw?.bankRoot ? path.resolve(String(raw.bankRoot)) : path.resolve(root),
        status: normalizeJobStatus(raw?.status),
        stage: String(raw?.stage ?? ''),
        progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0,
        result: raw?.result ?? null,
        error: raw?.error ?? null,
        createdAt: raw?.createdAt ?? null,
        updatedAt: raw?.updatedAt ?? raw?.finishedAt ?? raw?.createdAt ?? null,
        finishedAt: raw?.finishedAt ?? null
    };
}
function saveTask(task) {
    if (!TASK_ID_RE.test(String(task?.id ?? ''))) return;
    try {
        const { abort, ...plain } = task;
        plain.bankRoot = task.bankRoot || bankRoot();
        plain.updatedAt = nowIso();
        if (['done', 'failed', 'cancelled'].includes(normalizeJobStatus(task.status)) && !plain.finishedAt) plain.finishedAt = plain.updatedAt;
        writeJsonAtomic(taskFile(task.id, task.bankRoot || bankRoot()), plain);
    } catch { /* ignore */ }
}
function readStoredTask(id, root = bankRoot()) {
    if (!TASK_ID_RE.test(String(id ?? ''))) return null;
    try {
        return normalizeTask(JSON.parse(fs.readFileSync(taskFile(id, root), 'utf8')), root, id);
    } catch { return null; }
}
/** 启动/首次访问：无活跃进程的 queued/running 任务标失败，避免永远转圈。 */
function recoverStaleTasks() {
    const root = bankRoot();
    let names = [];
    try { names = fs.readdirSync(taskRoot(root)).filter((entry) => entry.endsWith('.json')); } catch { return; }
    for (const name of names) {
        const id = name.slice(0, -5);
        if (!TASK_ID_RE.test(id)) continue;
        const live = tasks.get(id);
        if (live && (live.bankRoot || root) === root && ['queued', 'running'].includes(live.status)) continue;
        const task = readStoredTask(id, root);
        if (!task || task.bankRoot !== root) continue;
        if (task.status !== 'queued' && task.status !== 'running') continue;
        task.status = 'failed'; task.stage = '应用重启中断'; task.error = task.error || '应用重启中断，请重新求解';
        task.finishedAt = nowIso();
        saveTask(task);
    }
}
function listStoredTasks() {
    recoverStaleTasks();
    const root = bankRoot();
    const merged = new Map();
    let names = [];
    try { names = fs.readdirSync(taskRoot(root)).filter((entry) => entry.endsWith('.json')); } catch { /* 尚无目录 */ }
    for (const name of names) {
        const id = name.slice(0, -5);
        const stored = readStoredTask(id, root);
        if (!stored || stored.bankRoot !== root) continue;
        const live = tasks.get(id);
        merged.set(id, live && (live.bankRoot || root) === root ? normalizeTask(live, root, id) : stored);
    }
    for (const live of tasks.values()) {
        if ((live.bankRoot || root) !== root || merged.has(live.id)) continue;
        const normalized = normalizeTask(live, root, live.id);
        if (normalized) merged.set(live.id, normalized);
    }
    return [...merged.values()].sort((left, right) => String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? '')));
}
function getTask(id) {
    if (!TASK_ID_RE.test(String(id ?? ''))) return null;
    recoverStaleTasks();
    const root = bankRoot();
    const live = tasks.get(id);
    if (live && (live.bankRoot || root) === root) return live;
    const stored = readStoredTask(id, root);
    return stored && stored.bankRoot === root ? stored : null;
}
function cancelTask(id) {
    const task = getTask(id);
    if (!task) return null;
    if (!['queued', 'running'].includes(normalizeJobStatus(task.status))) {
        throw Object.assign(new Error('任务已结束，无法取消'), { code: 'job-not-cancelable' });
    }
    try { task.abort?.abort(); } catch { /* ignore */ }
    task.status = 'cancelled'; task.stage = '已取消'; task.error = task.error || '已取消';
    task.finishedAt = nowIso();
    tasks.delete(id);
    saveTask(task);
    return task;
}
function removeTask(id) {
    const task = getTask(id);
    if (!task) return null;
    if (isUnfinishedJob(task.status)) throw Object.assign(new Error('任务进行中，无法删除'), { code: 'job-active' });
    tasks.delete(id);
    try { fs.rmSync(taskFile(id, task.bankRoot || bankRoot()), { force: true }); } catch { /* ignore */ }
    return task;
}

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}
function loopback(req) {
    const address = req.socket?.remoteAddress ?? '';
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || req.lanAuthorized === true;
}
function readBody(req) {
    return readJsonBody(req, { limit: MAX_BODY });
}
function pythonBin() { return platform.pythonBin(); }
function script(name) { return path.join(SKILL, 'scripts', name); }
function run(command, args, cwd, timeout = 900000, signal = undefined) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = ''; let err = ''; let done = false;
        const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); error ? reject(error) : resolve(value); };
        const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('求解超时')); }, timeout);
        const onAbort = () => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(new Error('已取消')); };
        signal?.addEventListener?.('abort', onAbort, { once: true });
        if (signal?.aborted) { onAbort(); return; }
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { err += chunk; });
        child.on('error', (error) => finish(error));
        child.on('close', (code) => code === 0 ? finish(null, { out, err }) : finish(new Error((err || out || `退出 ${code}`).slice(-1800))));
    });
}
function writeInput(dir, body) {
    fs.mkdirSync(path.join(dir, 'fig'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'q.tex'), String(body.tex ?? ''), 'utf8');
    fs.writeFileSync(path.join(dir, 'meta.yml'), `id: draft\ntype: ${String(body.type || '计算题').replace(/[\r\n]/g, '')}\n`, 'utf8');
    const figures = Array.isArray(body.figures) ? body.figures : [];
    figures.forEach((figure, index) => {
        const base64 = String(figure?.data ?? '').replace(/^data:[^,]+,/, '');
        if (base64) fs.writeFileSync(path.join(dir, 'fig', `q${index + 1}.png`), Buffer.from(base64, 'base64'));
    });
    return figures.length;
}
function messagesFromPrompt(prompt) {
    const messages = [];
    if (typeof prompt.system === 'string' && prompt.system.trim() !== '') messages.push({ role: 'system', content: prompt.system });
    const content = [{ type: 'text', text: String(prompt.user ?? '') }];
    for (const image of Array.isArray(prompt.image_data) ? prompt.image_data : []) {
        if (image && typeof image.b64 === 'string') content.push({ type: 'image_url', image_url: { url: `data:${image.mime || 'image/png'};base64,${image.b64}` } });
    }
    messages.push({ role: 'user', content });
    return messages;
}
/* 模型偶尔把换行写成字面量 `\n`（反斜杠 + n 两个字符）：tex_jiexi 会变成一行，
   split.py 拆不出小问，回填时还会把 `\n` 原样写进 q.tex。
   `\nabla` / `\neq` / `\nu` 这类命令不能动，所以只在后面不是字母时还原。 */
export function normalizeResultText(result) {
    if (!result || typeof result !== 'object') return result;
    for (const field of ['answer', 'analysis', 'tex_answer', 'tex_jiexi']) {
        const value = result[field];
        if (typeof value === 'string') result[field] = value.replace(/\\n(?![A-Za-z])/g, '\n');
    }
    return result;
}
export async function solve(body, { signal, onProgress } = {}) {
    if (typeof body.tex !== 'string' || body.tex.trim() === '') throw Object.assign(new Error('缺少 tex'), { status: 400 });
    if (typeof body.providerId !== 'string' || body.providerId.trim() === '') throw Object.assign(new Error('请选择外部模型'), { status: 400 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-solve-'));
    try {
        writeInput(dir, body);
        onProgress?.({ percent: 10, stage: '组装提示词' });
        const promptRun = await run(pythonBin(), [script('build_prompt.py'), dir, '--json', '--with-images'], dir, 120000, signal);
        let prompt;
        try { prompt = JSON.parse(promptRun.out); } catch { throw new Error('build_prompt.py 没有返回有效 JSON'); }
        onProgress?.({ percent: 35, stage: '模型求解' });
        const answer = await modelChat({ providerId: body.providerId, messages: messagesFromPrompt(prompt), temperature: 0.1, timeoutMs: 900000, signal, noCache: body.noCache === true });
        if (answer.ok !== true) throw new Error(answer.message || '外部模型调用失败');
        const raw = path.join(dir, 'model-raw.txt');
        fs.writeFileSync(raw, String(answer.text ?? ''), 'utf8');
        const out = path.join(dir, 'result.json');
        onProgress?.({ percent: 70, stage: '校验结果' });
        await run(pythonBin(), [script('validate.py'), raw, '--fix', '-o', out, '--qtex', path.join(dir, 'q.tex')], dir, 120000, signal);
        const result = JSON.parse(fs.readFileSync(out, 'utf8'));
        normalizeResultText(result);
        onProgress?.({ percent: 100, stage: '完成' });
        return { ok: true, result, tex: String(body.tex), model: answer.model ?? '' };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
async function applyResult(body) {
    if (typeof body.tex !== 'string' || body.tex.trim() === '') throw Object.assign(new Error('缺少 tex'), { status: 400 });
    if (!body.result || typeof body.result !== 'object') throw Object.assign(new Error('缺少求解结果'), { status: 400 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-apply-'));
    try {
        writeInput(dir, body);
        const resultFile = path.join(dir, 'result.json');
        fs.writeFileSync(resultFile, JSON.stringify(body.result), 'utf8');
        await applySolutionToDir(dir, resultFile, { cwd: dir, timeout: 180000 });
        return { ok: true, tex: fs.readFileSync(path.join(dir, 'q.tex'), 'utf8'), answer: body.result.answer ?? '', analysis: body.result.analysis ?? '' };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function pruneTasks() {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, task] of tasks) {
        if (task.createdAt < cutoff && !['running', 'queued'].includes(task.status)) tasks.delete(id);
    }
}

function startSolveTask(body) {
    if (typeof body?.tex !== 'string' || body.tex.trim() === '') throw Object.assign(new Error('缺少 tex'), { status: 400 });
    if (typeof body?.providerId !== 'string' || body.providerId.trim() === '') throw Object.assign(new Error('请选择外部模型'), { status: 400 });
    recoverStaleTasks();
    pruneTasks();
    const root = bankRoot();
    const requestKey = createHash('sha256').update(JSON.stringify({ providerId: body.providerId, tex: body.tex, type: body.type ?? '', figures: body.figures ?? [] })).digest('hex');
    const active = [...tasks.values()].find((task) => (task.bankRoot || root) === root && task.requestKey === requestKey && (task.status === 'queued' || task.status === 'running'));
    if (active) return active;
    const id = randomUUID();
    const controller = new AbortController();
    const task = { id, requestKey, bankRoot: root, status: 'queued', progress: 0, stage: '排队中', result: null, error: null, createdAt: Date.now(), updatedAt: nowIso(), finishedAt: null, abort: controller };
    tasks.set(id, task); saveTask(task);
    Promise.resolve().then(async () => {
        if (task.status === 'cancelled') return;
        task.status = 'running'; task.stage = '准备题目'; task.progress = 5; saveTask(task);
        try {
            const result = await solve(body, { signal: controller.signal, onProgress: (next) => { if (task.status === 'running') { task.progress = next.percent; task.stage = next.stage; saveTask(task); } } });
            if (task.status !== 'cancelled') {
                task.result = result; task.status = 'done'; task.stage = '完成'; task.progress = 100;
                task.finishedAt = nowIso();
            }
        } catch (error) {
            if (task.status !== 'cancelled') {
                task.status = controller.signal.aborted ? 'cancelled' : 'failed';
                task.stage = controller.signal.aborted ? '已取消' : '失败';
                task.error = controller.signal.aborted ? '已取消' : String(error?.message ?? error);
                task.finishedAt = nowIso();
            }
        } finally { task.abort = null; saveTask(task); }
    });
    return task;
}

function taskView(task) {
    return { id: task.id, status: task.status, stage: task.stage, progress: task.progress, result: task.result, error: task.error, createdAt: task.createdAt };
}
function isoOf(value) {
    return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : (value ?? null);
}
function taskRecord(task, withResult = true) {
    const out = {
        id: task.id, type: 'solve-draft',
        title: `快速求解 ${String(task.id).slice(0, 8)}`,
        status: task.status, stage: task.stage, progress: task.progress,
        error: task.error ?? null, hasResult: Boolean(task.result),
        createdAt: isoOf(task.createdAt),
        updatedAt: isoOf(task.updatedAt ?? task.finishedAt ?? task.createdAt),
        finishedAt: isoOf(task.finishedAt)
    };
    if (withResult) out.result = task.result ?? null;
    return out;
}

export function registerSolveDraft(ctx) {
    recoverStaleTasks();
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: `${PREFIX}/solve-draft`, method: 'POST',
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            try { const task = startSolveTask(await readBody(req)); json(res, 202, { ok: true, task: taskView(task) }); }
            catch (error) { json(res, Number(error?.status) || 400, { ok: false, code: error?.code ?? 'solve-draft-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: solve draft');
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: `${PREFIX}/solve-draft`, method: 'GET',
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            const list = listStoredTasks().map((task) => taskRecord(task, false));
            json(res, 200, { ok: true, tasks: list, total: list.length });
        }
    }), 'physics-bank-v2: solve draft list');
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix', path: `${PREFIX}/solve-draft`,
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            try {
                const rest = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(`${PREFIX}/solve-draft/`.length).replace(/\/+$/, '');
                const [id, action = ''] = rest.split('/').map((part) => decodeURIComponent(part));
                const task = getTask(id);
                if (!task) { json(res, 404, { ok: false, code: 'task-not-found', message: '求解任务不存在' }); return; }
                if (req.method === 'GET' && action === '') { json(res, 200, { ok: true, task: taskView(task) }); return; }
                if (req.method === 'POST' && action === 'cancel') {
                    try {
                        const cancelled = cancelTask(id);
                        if (!cancelled) { json(res, 404, { ok: false, code: 'task-not-found', message: '求解任务不存在' }); return; }
                        json(res, 200, { ok: true, task: taskView(cancelled) }); return;
                    } catch (error) {
                        json(res, error?.code === 'job-not-cancelable' ? 409 : 400, { ok: false, code: error?.code ?? 'cancel-failed', message: String(error?.message ?? error) }); return;
                    }
                }
                if (req.method === 'DELETE' && action === '') {
                    try {
                        const removed = removeTask(id);
                        if (!removed) { json(res, 404, { ok: false, code: 'task-not-found', message: '求解任务不存在' }); return; }
                        json(res, 200, { ok: true, task: taskView(removed) }); return;
                    } catch (error) {
                        json(res, error?.code === 'job-active' ? 409 : 400, { ok: false, code: error?.code ?? 'delete-failed', message: String(error?.message ?? error) }); return;
                    }
                }
                json(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 GET / DELETE 或 POST .../cancel' });
            } catch (error) { json(res, 400, { ok: false, code: 'solve-task-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: solve draft task');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path: `${PREFIX}/apply-draft`, method: 'POST',
        handler: async (req, res) => {
            if (!loopback(req)) { json(res, 403, { ok: false, code: 'forbidden', message: '需要登录后操作' }); return; }
            try { json(res, 200, await applyResult(await readBody(req))); }
            catch (error) { json(res, Number(error?.status) || 400, { ok: false, code: error?.code ?? 'apply-draft-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: apply draft');

    const adapter = {
        type: 'solve-draft',
        hasPerJobDir: false,
        dirOf: () => null,
        list: () => listStoredTasks().map((task) => taskRecord(task, false)),
        get: (id) => { const task = getTask(id); return task ? taskRecord(task, true) : null; },
        cancel: (id) => { const task = cancelTask(id); return task ? taskRecord(task, false) : null; },
        remove: (id) => { const task = removeTask(id); return task ? taskRecord(task, false) : null; },
        capabilities(job) {
            const statusValue = normalizeJobStatus(job?.status);
            return normalizeCapabilities({
                cancel: isUnfinishedJob(statusValue),
                delete: !isUnfinishedJob(statusValue)
            });
        }
    };
    return { PREFIX, adapter };
}
