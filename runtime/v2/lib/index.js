/**
 * 物理题库 v2 —— 宿主半边。
 *
 * 两件事：
 *   1. 把 public/ 下的页面文件挂到 /physics-bank-v2/，供主区 iframe 加载；
 *   2. 给设置页提供 Ollama 状态、启动、停止三个本机端点。
 *
 * 题库数据仍走旧插件已有的 /physics-bank/* 路由，这里不重复实现。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import platformApi from '../../platform.cjs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { registerToolboxJobs } from './toolbox-jobs.mjs';
import { registerStorage } from './storage.mjs';
import { registerStorageFiles } from './storage-files.mjs';
import { registerJudge } from './judge-jobs.mjs';
import { registerCardJobs } from './card-jobs.mjs';
import { registerJudgeKeys } from './judge-keys.mjs';
import { registerPapers } from './papers.mjs';
import { registerExams } from './exams.mjs';
import { createExamJobAdapters } from './exam-jobs.mjs';
import { registerSettingsApi } from './settings-api.mjs';
import { registerJudgeScan } from './judge-scan.mjs';
import { registerMetaSheet } from './meta-sheet.mjs';
import { registerReviewCard } from './review-card.mjs';
import { registerTikz } from './tikz-render.mjs';
import { registerWorkbench } from './workbench.mjs';
import { registerJobs } from './jobs-api.mjs';
import { registerWorkbenchSource } from './workbench-source.mjs';
import { registerIntake } from './intake-api.mjs';
import { registerSolveDraft } from './solve-draft.mjs';
import { registerSolveBatch } from './solve-batch.mjs';
import { registerIntakeJobs } from './intake-jobs.mjs';
import { readExternalStore, publicExternal, upsertExternalProvider, testExternalProvider, chat as modelChat, ocr as modelOcr, format as modelFormat } from './model-gateway.mjs';
import { featuresForUser, resolveUser } from './features.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = '/physics-bank-v2';
const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const START_WAIT_MS = 20000;
const STOP_WAIT_MS = 12000;
const execFileAsync = promisify(execFile);

/** 外部模型配置存在 DSH 用户目录，权限 0600，避免把 Key 写进插件包。 */
const DSH_HOME = process.env.DSH_HOME || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh');
const PREFS_STORE = path.join(DSH_HOME, 'physics-bank-v2', 'prefs.json');
const EXTERNAL_BODY_LIMIT = 64 * 1024;

/** 宿主能力：注册静态路由需要 webServer。 */
export const inject = ['webServer'];

/** 白名单：路径 → 文件。 */
const FILES = {
    [PREFIX + '/']: ['public/index.html', 'text/html; charset=utf-8'],
    [PREFIX + '/index.html']: ['public/index.html', 'text/html; charset=utf-8'],
    [PREFIX + '/styles.css']: ['public/styles.css', 'text/css; charset=utf-8'],
    [PREFIX + '/pdf2img.html']: ['public/pdf2img.html', 'text/html; charset=utf-8']
};
const ASSET_ROOT = path.join(PKG_ROOT, 'public', 'assets');
const ASSET_TYPES = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf'
};

const VENDOR_ROOT = path.join(PKG_ROOT, 'public', 'vendor');
const VENDOR_TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.svg': 'image/svg+xml'
};

function sendJson(res, status, payload) {
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

/** 只允许本机回环地址，避免把“启停服务”暴露给局域网。 */
function isLoopback(req) {
    const address = req.socket?.remoteAddress ?? '';
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** 把查询串里的端点限制在本机回环 HTTP(S)。 */
function endpointOf(req) {
    const raw = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('endpoint') || DEFAULT_OLLAMA;
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw Object.assign(new Error('Ollama 端点只支持 http/https'), { code: 'bad-endpoint' });
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
        throw Object.assign(new Error('Ollama 端点必须是本机回环地址'), { code: 'bad-endpoint' });
    }
    return url.origin;
}

async function fetchJson(endpoint, route, timeoutMs = 1800) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(endpoint + route, {
            signal: controller.signal,
            headers: { accept: 'application/json' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

/** 读一次 Ollama 的版本、模型清单和已加载模型。 */
async function probeOllama(endpoint) {
    let version;
    try {
        version = await fetchJson(endpoint, '/api/version');
    } catch (error) {
        return {
            running: false,
            version: null,
            models: [],
            loaded: [],
            error: { code: 'unreachable', message: String(error?.message ?? error) }
        };
    }

    const [tagsResult, psResult] = await Promise.allSettled([fetchJson(endpoint, '/api/tags'), fetchJson(endpoint, '/api/ps')]);
    const tags = tagsResult.status === 'fulfilled' ? (tagsResult.value?.models ?? []) : [];
    const ps = psResult.status === 'fulfilled' ? (psResult.value?.models ?? []) : [];

    return {
        running: true,
        version: typeof version?.version === 'string' ? version.version : null,
        models: tags.map((model) => ({
            name: model.name ?? model.model ?? '',
            size: model.size ?? null,
            modified_at: model.modified_at ?? null,
            family: model.details?.family ?? null,
            parameter_size: model.details?.parameter_size ?? null,
            quantization_level: model.details?.quantization_level ?? null
        })).filter((model) => model.name !== ''),
        loaded: ps.map((model) => ({
            name: model.name ?? model.model ?? '',
            size: model.size ?? null,
            expires_at: model.expires_at ?? null
        })).filter((model) => model.name !== '')
    };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForState(endpoint, shouldRun, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        const state = await probeOllama(endpoint);
        if (state.running === shouldRun) return state;
        await sleep(450);
    }
    return probeOllama(endpoint);
}

/** macOS 上优先启动 Ollama.app；没有 App 时退回 `ollama serve`。 */
async function startOllama(endpoint) {
    const before = await probeOllama(endpoint);
    if (before.running) return { ...before, ok: true, started: false };

    const errors = [];
    if (process.platform === 'darwin') {
        try {
            await execFileAsync('/usr/bin/open', ['-g', '-a', 'Ollama'], { timeout: 6000 });
            // 给 Ollama.app 一点启动时间；App 已存在时通常 1–3 秒内监听 11434。
            await sleep(1200);
            const opened = await probeOllama(endpoint);
            if (opened.running) {
                return { ...opened, ok: true, started: true, action: 'start', errors };
            }
        } catch (error) {
            errors.push(`open Ollama: ${error?.message ?? error}`);
        }
    }

    // App 没有起来（或非 macOS）时，直接起 CLI 服务。
    try {
        const spawned = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore' });
        spawned.unref();
    } catch (error) {
        errors.push(`ollama serve: ${error?.message ?? error}`);
    }

    const after = await waitForState(endpoint, true, START_WAIT_MS);
    return {
        ...after,
        ok: after.running,
        started: after.running,
        action: 'start',
        errors
    };
}

/** macOS 上先请 Ollama.app 正常退出，再按精确路径兜底 SIGTERM。 */
async function stopOllama(endpoint) {
    const before = await probeOllama(endpoint);
    if (!before.running) return { ...before, ok: true, stopped: false, action: 'stop' };

    const errors = [];
    if (process.platform === 'darwin') {
        // 精确匹配 Ollama.app 的二进制路径，避免 osascript 的自动化权限弹窗。
        try {
            platformApi.killByPattern('/Applications/Ollama.app/Contents/Resources/ollama');
        } catch (error) {
            errors.push(`stop Ollama.app: ${error?.message ?? error}`);
        }
    }

    const remaining = await waitForState(endpoint, false, 4000);
    if (!remaining.running) return { ...remaining, ok: true, stopped: true, action: 'stop', errors };

    // 再兜底杀掉命令行 `ollama serve`（非 App 安装时）。
    try {
        platformApi.killByPattern('ollama serve');
    } catch { /* 进程已经不存在 */ }

    const after = await waitForState(endpoint, false, STOP_WAIT_MS);
    return {
        ...after,
        ok: !after.running,
        stopped: !after.running,
        action: 'stop',
        errors
    };
}


/* ------------------------------------------------------------------ */
/* 外部模型（OpenAI 兼容）                                            */
/* ------------------------------------------------------------------ */

function readJsonBody(req, limit = EXTERNAL_BODY_LIMIT) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) { reject(Object.assign(new Error('请求体过大'), { code: 'body-too-large' })); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try { const text = Buffer.concat(chunks).toString('utf8'); resolve(text.trim() === '' ? {} : JSON.parse(text)); }
            catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'bad-json' })); }
        });
        req.on('error', reject);
    });
}

function readPrefs() {
    try {
        const parsed = JSON.parse(fs.readFileSync(PREFS_STORE, 'utf8'));
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function writePrefs(patch) {
    const prefs = { ...readPrefs(), ...patch };
    const dir = path.dirname(PREFS_STORE);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${PREFS_STORE}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(prefs, null, 2), { mode: 0o600 });
    fs.renameSync(temp, PREFS_STORE);
    try { fs.chmodSync(PREFS_STORE, 0o600); } catch { /* ignore */ }
}

/** 注册四个静态文件 + 三个 Ollama 本机端点。 */
export function apply(ctx) {
    // 侧栏 / 工具箱的功能清单：前端只根据这里下发的内容显示入口。
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/features`,
        method: 'GET',
        handler: (req, res) => {
            const user = resolveUser(req);
            sendJson(res, 200, featuresForUser(user));
        }
    }), 'physics-bank-v2: features');

    for (const [route, [file, type]] of Object.entries(FILES)) {
        ctx.effect(() => ctx.webServer.register({
            kind: 'exact',
            path: route,
            method: 'GET',
            handler: (req, res) => {
                try {
                    const body = fs.readFileSync(path.join(PKG_ROOT, file));
                    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
                    res.end(body);
                } catch (error) {
                    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
                    res.end('读不到页面文件：' + (error?.message ?? error));
                }
            }
        }), 'physics-bank-v2: ' + route);
    }

    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: `${PREFIX}/assets`,
        method: 'GET',
        handler: (req, res) => {
            let relative;
            try { relative = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice((PREFIX + '/assets').length)); }
            catch { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); res.end('bad path'); return; }
            const target = path.resolve(ASSET_ROOT, '.' + relative);
            if (target !== ASSET_ROOT && !target.startsWith(ASSET_ROOT + path.sep)) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end('forbidden'); return; }
            try {
                const body = fs.readFileSync(target);
                const type = ASSET_TYPES[path.extname(target).toLowerCase()] ?? 'application/octet-stream';
                res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
                res.end(body);
            } catch {
                res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('not found');
            }
        }
    }), 'physics-bank-v2: assets');

    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: `${PREFIX}/vendor`,
        method: 'GET',
        handler: (req, res) => {
            let relative;
            try {
                const url = new URL(req.url ?? '/', 'http://127.0.0.1');
                relative = decodeURIComponent(url.pathname.slice((PREFIX + '/vendor').length));
            } catch {
                res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('bad path');
                return;
            }
            const target = path.resolve(VENDOR_ROOT, '.' + relative);
            if (target !== VENDOR_ROOT && !target.startsWith(VENDOR_ROOT + path.sep)) {
                res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('forbidden');
                return;
            }
            try {
                if (!fs.statSync(target).isFile()) throw new Error('not a file');
                const body = fs.readFileSync(target);
                res.writeHead(200, {
                    'content-type': VENDOR_TYPES[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
                    'cache-control': 'public, max-age=31536000, immutable'
                });
                res.end(body);
            } catch {
                res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
                res.end('not found');
            }
        }
    }), 'physics-bank-v2: vendor assets');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/ollama/status`,
        method: 'GET',
        handler: async (req, res) => {
            let endpoint;
            try {
                endpoint = endpointOf(req);
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'bad-endpoint', message: String(error?.message ?? error) });
                return;
            }
            const state = await probeOllama(endpoint);
            sendJson(res, 200, { ok: true, endpoint, ...state });
        }
    }), 'physics-bank-v2: ollama status');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/ollama/ocr`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用 OCR' });
                return;
            }
            let body;
            let endpoint;
            try {
                body = await readJsonBody(req, 80 * 1024 * 1024);
                endpoint = endpointOf(req);
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'bad-request', message: String(error?.message ?? error) });
                return;
            }
            try {
                const result = await modelOcr({ images: body?.images, model: body?.model, endpoint });
                sendJson(res, 200, result);
            } catch (error) {
                sendJson(res, 502, { ok: false, message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: ollama ocr');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/ollama/format`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用格式清洗' });
                return;
            }
            let body;
            try {
                body = await readJsonBody(req, 16 * 1024 * 1024);
            } catch (error) {
                sendJson(res, 400, { ok: false, message: String(error?.message ?? error) });
                return;
            }
            try {
                const data = await modelFormat({ text: body?.text, origin: `http://${req.headers.host || '127.0.0.1'}` });
                sendJson(res, 200, data);
            } catch (error) {
                sendJson(res, Number(error?.status) || 502, { ok: false, message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: ollama format');

    for (const [action, handler] of [['start', startOllama], ['stop', stopOllama]]) {
        ctx.effect(() => ctx.webServer.register({
            kind: 'exact',
            path: `${PREFIX}/ollama/${action}`,
            method: 'POST',
            handler: async (req, res) => {
                if (!isLoopback(req)) {
                    sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机操作 Ollama 服务' });
                    return;
                }
                let endpoint;
                try {
                    endpoint = endpointOf(req);
                } catch (error) {
                    sendJson(res, 400, { ok: false, code: error?.code ?? 'bad-endpoint', message: String(error?.message ?? error) });
                    return;
                }
                const result = await handler(endpoint);
                sendJson(res, 200, { endpoint, ...result });
            }
        }), `physics-bank-v2: ollama ${action}`);
    }

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/external`,
        method: 'GET',
        handler: (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机读取外部模型配置' });
                return;
            }
            const store = readExternalStore();
            sendJson(res, 200, { ok: true, providers: store.providers.map(publicExternal) });
        }
    }), 'physics-bank-v2: external list');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/external/save`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机保存外部模型配置' });
                return;
            }
            try {
                const body = await readJsonBody(req);
                const provider = upsertExternalProvider(body);
                sendJson(res, 200, { ok: true, provider });
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'save-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: external save');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/external/delete`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机删除外部模型配置' });
                return;
            }
            try {
                const body = await readJsonBody(req);
                const id = typeof body.id === 'string' ? body.id : '';
                const store = readExternalStore();
                const before = store.providers.length;
                store.providers = store.providers.filter((item) => item.id !== id);
                if (store.providers.length === before) {
                    sendJson(res, 404, { ok: false, code: 'not-found', message: '没有这个外部模型配置' });
                    return;
                }
                writeExternalStore(store);
                sendJson(res, 200, { ok: true, removed: id });
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'delete-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: external delete');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/external/test`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机测试外部模型' });
                return;
            }
            try {
                const body = await readJsonBody(req);
                const saved = typeof body.id === 'string'
                    ? readExternalStore().providers.find((item) => item.id === body.id) ?? null
                    : null;
                const baseUrl = body.baseUrl || saved?.baseUrl;
                const model = body.model || saved?.model;
                const key = typeof body.apiKey === 'string' && body.apiKey.trim() !== ''
                    ? body.apiKey.trim()
                    : (saved?.apiKey ?? '');
                if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
                    sendJson(res, 400, { ok: false, code: 'bad-base-url', message: '请填写 Base URL' });
                    return;
                }
                const result = await testExternalProvider({ baseUrl, model, apiKey: key });
                sendJson(res, 200, result);
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'test-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: external test');

    /**
     * 统一模型调用的外部通道：OpenAI 兼容 /chat/completions。
     * Key 只在宿主侧读取；浏览器只传 providerId 与 messages。
     */
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/external/chat`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用外部模型' });
                return;
            }
            try {
                const body = await readJsonBody(req, 32 * 1024 * 1024);
                const data = await modelChat(body);
                sendJson(res, 200, data);
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'chat-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: external chat');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/providers`,
        method: 'GET',
        handler: (req, res) => {
            if (!isLoopback(req)) { sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机读取模型配置' }); return; }
            sendJson(res, 200, {
                ok: true,
                providers: readExternalStore().providers.map(publicExternal),
                ollama: { endpoint: DEFAULT_OLLAMA }
            });
        }
    }), 'physics-bank-v2: providers alias');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/models/chat`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) { sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用模型' }); return; }
            try { sendJson(res, 200, await modelChat(await readJsonBody(req, 32 * 1024 * 1024))); }
            catch (error) { sendJson(res, 400, { ok: false, code: error?.code ?? 'chat-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: models chat alias');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/models/ocr`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) { sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用模型' }); return; }
            try {
                const body = await readJsonBody(req, 80 * 1024 * 1024);
                sendJson(res, 200, await modelOcr({ images: body?.images, model: body?.model, endpoint: endpointOf(req) }));
            } catch (error) { sendJson(res, 502, { ok: false, code: error?.code ?? 'ocr-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: models ocr alias');

    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/models/format`,
        method: 'POST',
        handler: async (req, res) => {
            if (!isLoopback(req)) { sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机调用模型' }); return; }
            try {
                const body = await readJsonBody(req, 16 * 1024 * 1024);
                sendJson(res, 200, await modelFormat({ text: body?.text, origin: `http://${req.headers.host || '127.0.0.1'}` }));
            } catch (error) { sendJson(res, Number(error?.status) || 502, { ok: false, code: error?.code ?? 'format-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: models format alias');

    /**
     * 主题偏好：独立 App 与 DSH Web 都按 origin 存 localStorage，
     * 但 127.0.0.1:随机端口 / DSH 重启都会换 origin。把 scene 写回宿主，
     * 下次打开无论端口是什么都能恢复。
     *
     * 同一条 path 的 GET/POST 必须合成**一次** webServer.register：
     * DSH 的 webServer 路径是单条注册，直接注册两条同 path 路由会让插件
     * 激活失败，表现为 /physics-bank-v2/ 整页 404 或黑屏。
     */
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/prefs`,
        handler: async (req, res) => {
            if (!isLoopback(req)) {
                sendJson(res, 403, { ok: false, code: 'forbidden', message: '只允许本机读写偏好' });
                return;
            }
            if (req.method === 'GET') {
                const prefs = readPrefs();
                sendJson(res, 200, {
                    ok: true,
                    scene: typeof prefs.scene === 'string' && prefs.scene !== '' ? prefs.scene : null,
                    favorites: Array.isArray(prefs.favorites) ? prefs.favorites : []
                });
                return;
            }
            if (req.method !== 'POST') {
                res.writeHead(405, { allow: 'GET, POST', 'content-type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, code: 'method-not-allowed', message: '只支持 GET / POST' }));
                return;
            }
            try {
                const body = await readJsonBody(req);
                const patch = {};
                if (body.scene !== undefined) {
                    const scene = typeof body.scene === 'string' ? body.scene.trim() : '';
                    if (!/^[a-z0-9-]{1,40}$/.test(scene)) {
                        sendJson(res, 400, { ok: false, code: 'bad-scene', message: 'scene 不合法' });
                        return;
                    }
                    patch.scene = scene;
                }
                if (body.favorites !== undefined) {
                    if (!Array.isArray(body.favorites)) {
                        sendJson(res, 400, { ok: false, code: 'bad-favorites', message: 'favorites 必须是数组' });
                        return;
                    }
                    patch.favorites = [...new Set(body.favorites.filter((id) => /^[a-z0-9:-]{1,40}$/.test(String(id))))].slice(0, 5);
                }
                if (Object.keys(patch).length === 0) {
                    sendJson(res, 400, { ok: false, code: 'empty-patch', message: '没有可保存的偏好' });
                    return;
                }
                writePrefs(patch);
                sendJson(res, 200, { ok: true, ...patch });
            } catch (error) {
                sendJson(res, 400, { ok: false, code: error?.code ?? 'save-failed', message: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: prefs');


    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: `${PREFIX}/items`,
        method: 'GET',
        handler: async (req, res) => {
            try {
                const incoming = new URL(req.url ?? '/', 'http://127.0.0.1');
                const params = incoming.searchParams;
                const include = params.get('include') ?? '';
                params.delete('include');
                const origin = `http://${req.headers.host || '127.0.0.1'}`;
                // 公网模式（花生壳）下宿主会改写 host 为本机并强制验票；
                // 内部自请求必须透传登录 Cookie，否则会被自己的鉴权拦成 401。
                const internalHeaders = { accept: 'application/json' };
                if (req.headers.cookie) internalHeaders.cookie = req.headers.cookie;
                // M10（CR-22）：按卷答案上下文头透传给内部自请求（否则按卷 allow 在聚合出口会丢失 answer/analysis）
                if (req.headers['x-pb4-paper']) internalHeaders['x-pb4-paper'] = req.headers['x-pb4-paper'];
                const response = await fetch(`${origin}/physics-bank/items?${params.toString()}`, { headers: internalHeaders });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || data.ok !== true) { sendJson(res, response.status || 502, data); return; }
                if (include.split(',').includes('texts') && Array.isArray(data.items) && data.items.length > 0) {
                    const ids = data.items.map((item) => item.id).filter(Boolean);
                    const textResponse = await fetch(`${origin}/physics-bank/item-texts`, {
                        method: 'POST', headers: { 'content-type': 'application/json', ...internalHeaders }, body: JSON.stringify({ ids, sessionId: params.get('sessionId') ?? undefined })
                    });
                    const texts = await textResponse.json().catch(() => ({}));
                    data.texts = texts.ok === true && texts.texts && typeof texts.texts === 'object' ? texts.texts : {};
                }
                sendJson(res, 200, data);
            } catch (error) { sendJson(res, 502, { ok: false, code: 'items-proxy-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: items aggregate');

    // selection/resolve：只读解析选择集（决策 1），publicMode 下透传 Cookie，与 items 代理同法
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/selection/resolve`,
        method: 'POST',
        handler: async (req, res) => {
            try {
                const body = await readJsonBody(req);
                const origin = `http://${req.headers.host || '127.0.0.1'}`;
                const headers = { 'content-type': 'application/json', accept: 'application/json' };
                if (req.headers.cookie) headers.cookie = req.headers.cookie;
                const response = await fetch(`${origin}/physics-bank/selection/resolve`, {
                    method: 'POST', headers, body: JSON.stringify(body ?? {})
                });
                const data = await response.json().catch(() => ({}));
                sendJson(res, response.ok ? 200 : (response.status || 502), data);
            } catch (error) { sendJson(res, 502, { ok: false, code: 'selection-proxy-failed', message: String(error?.message ?? error) }); }
        }
    }), 'physics-bank-v2: selection resolve');

    // 工具箱任务的原始产物 URL（/toolbox/jobs/<id>/raw/...）必须由本宿主注册，
    // 否则 Word 提图 / 图片预处理的图片、预览页全部 404。
    const toolbox = registerToolboxJobs(ctx, { exposeRoutes: true, log: (message) => (typeof ctx.logger?.info === 'function' ? ctx.logger.info(message) : console.log(message)) });
    registerStorage(ctx, { log: (message) => (typeof ctx.logger?.info === 'function' ? ctx.logger.info(message) : console.log(message)) });
    const workbench = registerWorkbench(ctx, { exposeRoutes: false, log: (message) => (typeof ctx.logger?.info === 'function' ? ctx.logger.info(message) : console.log(message)) });
    registerWorkbenchSource(ctx);
    registerIntake(ctx);
    const solveDraftJobs = registerSolveDraft(ctx);
    const solveBatchJobs = registerSolveBatch(ctx, { log: (message) => (typeof ctx.logger?.info === 'function' ? ctx.logger.info(message) : console.log(message)) });
    const intakeJobs = registerIntakeJobs(ctx);
    registerStorageFiles(ctx);
    const judgeJobs = registerJudge(ctx);
    const cardJobs = registerCardJobs(ctx);
    const judgeKeyJobs = registerJudgeKeys(ctx);
    registerPapers(ctx);
    registerExams(ctx, { log: (message) => (typeof ctx.logger?.info === 'function' ? ctx.logger.info(message) : console.log(message)) });
    registerSettingsApi(ctx);
    const judgeScanJobs = registerJudgeScan(ctx);
    registerMetaSheet(ctx);
    registerReviewCard(ctx);
    registerTikz(ctx);
    registerJobs(ctx, {
        adapters: [toolbox?.adapter, workbench?.adapter, solveDraftJobs?.adapter, solveBatchJobs?.adapter, intakeJobs?.adapter, judgeJobs?.adapter, cardJobs?.adapter, judgeKeyJobs?.adapter, judgeScanJobs?.adapter, ...createExamJobAdapters()].filter(Boolean)
    });


}
