/**
 * 统一模型网关：外部 OpenAI 兼容模型 + 本机 Ollama。
 *
 * 宿主路由和内部任务（toolbox / workbench / intake 等）都走这里，避免服务端
 * 再通过 HTTP 调用自己的 /ollama/* 或 /external/chat。
 * format 仍调用 v1 的 /physics-bank/polish（题库整理逻辑在 v1 宿主里）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const DSH_HOME = process.env.DSH_HOME || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh');
export const EXTERNAL_STORE = path.join(DSH_HOME, 'physics-bank-v2', 'external-models.json');
export const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const CACHE_DIR = path.join(DSH_HOME, 'physics-bank-v2', 'model-cache');
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX_FILES = 500;
const inflight = new Map();

function cacheKeyFor(provider, messages, temperature) {
    return createHash('sha256').update(JSON.stringify({
        provider: provider.id,
        baseUrl: provider.baseUrl,
        model: provider.model,
        temperature: Number(temperature) || 0,
        messages
    })).digest('hex');
}
function readCache(key) {
    try {
        const file = path.join(CACHE_DIR, `${key}.json`);
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || data.expiresAt < Date.now() || typeof data.text !== 'string') { try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } return null; }
        return { ok: true, text: data.text, model: data.model, provider: data.provider, usage: data.usage ?? null, cached: true };
    } catch { return null; }
}
function writeCache(key, value) {
    try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const file = path.join(CACHE_DIR, `${key}.json`);
        const temp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify({ ...value, expiresAt: Date.now() + CACHE_TTL_MS }), 'utf8');
        fs.renameSync(temp, file);
        const files = fs.readdirSync(CACHE_DIR).filter((name) => name.endsWith('.json')).map((name) => ({ name, mtime: fs.statSync(path.join(CACHE_DIR, name)).mtimeMs })).sort((a, b) => a.mtime - b.mtime);
        for (const entry of files.slice(0, Math.max(0, files.length - CACHE_MAX_FILES))) { try { fs.rmSync(path.join(CACHE_DIR, entry.name), { force: true }); } catch { /* ignore */ } }
    } catch { /* cache is best effort */ }
}

export class ModelGatewayError extends Error {
    constructor(message, { code = 'model-error', status = 400, httpStatus = 200 } = {}) {
        super(String(message));
        this.name = 'ModelGatewayError';
        this.code = code;
        this.status = status;
        this.httpStatus = httpStatus;
    }
}

export function readExternalStore() {
    try {
        const parsed = JSON.parse(fs.readFileSync(EXTERNAL_STORE, 'utf8'));
        return { version: 1, providers: Array.isArray(parsed.providers) ? parsed.providers.filter((item) => item && typeof item === 'object') : [] };
    } catch {
        return { version: 1, providers: [] };
    }
}

export function writeExternalStore(store) {
    const dir = path.dirname(EXTERNAL_STORE);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${EXTERNAL_STORE}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(temp, EXTERNAL_STORE);
    try { fs.chmodSync(EXTERNAL_STORE, 0o600); } catch { /* ignore */ }
}

function maskKey(key) {
    const value = typeof key === 'string' ? key : '';
    return value === '' ? '' : (value.length <= 8 ? '••••' : `••••${value.slice(-4)}`);
}

export function publicExternal(provider) {
    return {
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        role: provider.role,
        enabled: provider.enabled !== false,
        hasKey: typeof provider.apiKey === 'string' && provider.apiKey !== '',
        keyHint: maskKey(provider.apiKey),
        createdAt: provider.createdAt ?? null,
        updatedAt: provider.updatedAt ?? null
    };
}

export function normalizeBaseUrl(value) {
    const raw = String(value ?? '').trim();
    if (raw === '') throw new ModelGatewayError('请填写 Base URL', { code: 'bad-base-url' });
    let url;
    try { url = new URL(raw); } catch { throw new ModelGatewayError('Base URL 不是合法地址', { code: 'bad-base-url' }); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ModelGatewayError('Base URL 只支持 http/https', { code: 'bad-base-url' });
    return url.toString().replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/models$/, '');
}

export function upsertExternalProvider(body) {
    const store = readExternalStore();
    const requestedId = typeof body?.id === 'string' ? body.id : '';
    const existing = requestedId === '' ? null : store.providers.find((item) => item.id === requestedId) ?? null;
    const id = existing?.id ?? `ext-${randomUUID()}`;
    const baseUrl = normalizeBaseUrl(body?.baseUrl ?? existing?.baseUrl);
    const model = String(body?.model ?? existing?.model ?? '').trim();
    if (model === '') throw new ModelGatewayError('请填写模型名', { code: 'bad-model' });
    const name = String(body?.name ?? existing?.name ?? '').trim() || new URL(baseUrl).hostname;
    const role = ['ocr', 'clean', 'both'].includes(body?.role) ? body.role : (existing?.role ?? 'clean');
    let apiKey = existing?.apiKey ?? '';
    if (typeof body?.apiKey === 'string' && body.apiKey.trim() !== '') apiKey = body.apiKey.trim();
    if (body?.clearKey === true) apiKey = '';
    const provider = {
        id, name: name.slice(0, 80), baseUrl, model: model.slice(0, 200), role,
        enabled: body?.enabled !== false, apiKey: apiKey.slice(0, 4096),
        createdAt: existing?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    store.providers = existing ? store.providers.map((item) => (item.id === id ? provider : item)) : [...store.providers, provider];
    writeExternalStore(store);
    return publicExternal(provider);
}

export async function testExternalProvider(input) {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const model = String(input.model ?? '').trim();
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const headers = { accept: 'application/json' };
    if (apiKey !== '') headers.authorization = `Bearer ${apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
        let response;
        try { response = await fetch(`${baseUrl}/models`, { headers, signal: controller.signal }); }
        catch (error) { return { ok: false, code: 'network', message: `连接失败：${error?.name === 'AbortError' ? '超时' : String(error?.message ?? error)}` }; }
        if (response.ok) {
            let payload = null; try { payload = await response.json(); } catch { payload = null; }
            const names = Array.isArray(payload?.data) ? payload.data.map((item) => item?.id).filter((value) => typeof value === 'string' && value !== '') : [];
            return { ok: true, mode: 'models', status: response.status, models: names.slice(0, 20), modelFound: model === '' ? null : names.includes(model) };
        }
        const bodyText = (await response.text().catch(() => '')).slice(0, 300);
        if (response.status !== 404 && response.status !== 405) {
            return { ok: false, mode: 'models', status: response.status, code: response.status === 401 || response.status === 403 ? 'unauthorized' : 'http-error', message: `模型列表返回 HTTP ${response.status}${bodyText === '' ? '' : `：${bodyText}`}` };
        }
        if (model === '') return { ok: false, code: 'need-model', message: '端点没有 /models，请填写模型名后测试聊天接口' };
        let chat;
        try {
            chat = await fetch(`${baseUrl}/chat/completions`, {
                method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, signal: controller.signal,
                body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0, stream: false })
            });
        } catch (error) { return { ok: false, mode: 'chat', code: 'network', message: `聊天接口连接失败：${error?.name === 'AbortError' ? '超时' : String(error?.message ?? error)}` }; }
        const chatText = (await chat.text().catch(() => '')).slice(0, 500);
        if (!chat.ok) return { ok: false, mode: 'chat', status: chat.status, code: chat.status === 401 || chat.status === 403 ? 'unauthorized' : 'http-error', message: `聊天接口返回 HTTP ${chat.status}${chatText === '' ? '' : `：${chatText}`}` };
        let parsed = null; try { parsed = JSON.parse(chatText); } catch { parsed = null; }
        return { ok: true, mode: 'chat', status: chat.status, reply: typeof parsed?.choices?.[0]?.message?.content === 'string' ? parsed.choices[0].message.content.slice(0, 120) : '' };
    } finally { clearTimeout(timer); }
}

/** 外部 OpenAI 兼容聊天；返回 {ok:true,text,...}，业务错误返回 ok:false。 */
export async function chat({ providerId, messages, temperature = 0, timeoutMs = 180000, signal, noCache = false } = {}) {
    const provider = readExternalStore().providers.find((item) => item.id === providerId) ?? null;
    if (provider === null) throw new ModelGatewayError('外部模型不存在', { code: 'provider-not-found' });
    if (provider.enabled === false) throw new ModelGatewayError('外部模型已停用', { code: 'provider-disabled' });
    const allMessages = Array.isArray(messages)
        ? messages.filter((message) => message && typeof message === 'object' && ((typeof message.content === 'string') || Array.isArray(message.content)))
        : null;
    if (allMessages === null) throw new ModelGatewayError('messages 不能为空', { code: 'bad-messages' });
    const normalizedTemperature = Number.isFinite(Number(temperature)) ? Number(temperature) : 0;
    const cacheKey = cacheKeyFor(provider, allMessages, normalizedTemperature);
    const cached = noCache ? null : readCache(cacheKey);
    if (cached) return cached;
    if (inflight.has(cacheKey)) return inflight.get(cacheKey);
    const task = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || 180000);
    const onAbort = () => { try { controller.abort(); } catch { /* ignore */ } };
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener?.('abort', onAbort, { once: true });
    }
    try {
        const headers = { 'content-type': 'application/json', accept: 'application/json' };
        if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
        const response = await fetch(`${provider.baseUrl}/chat/completions`, {
            method: 'POST', headers, signal: controller.signal,
            body: JSON.stringify({ model: provider.model, messages: allMessages, temperature: normalizedTemperature, stream: false })
        });
        const text = await response.text().catch(() => '');
        if (!response.ok) {
            return { ok: false, code: response.status === 401 || response.status === 403 ? 'unauthorized' : 'http-error', status: response.status, message: `外部模型返回 HTTP ${response.status}${text === '' ? '' : `：${text.slice(0, 300)}`}` };
        }
        let parsed = null; try { parsed = JSON.parse(text); } catch { parsed = null; }
        const content = parsed?.choices?.[0]?.message?.content;
        const output = typeof content === 'string' ? content : (Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : '');
        const result = { ok: true, text: output, model: provider.model, provider: provider.name, usage: parsed?.usage ?? null };
        if (output !== '' && !noCache) writeCache(cacheKey, result);
        return result;
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener?.('abort', onAbort);
    }
    })();
    inflight.set(cacheKey, task);
    try { return await task; } finally { inflight.delete(cacheKey); }
}

/** 本机 Ollama OCR。 */
export async function ocr({ images = [], model = 'glm-ocr:latest', endpoint = DEFAULT_OLLAMA, signal } = {}) {
    const list = Array.isArray(images) ? images.filter((item) => typeof item === 'string').map((item) => item.replace(/^data:[^,]+,/, '')) : [];
    if (list.length === 0) throw new ModelGatewayError('ocr 需要 { images: [base64] }', { code: 'bad-images' });
    const started = Date.now();
    const response = await fetch(`${endpoint}/api/generate`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ model, prompt: 'text recognition', images: list, stream: false, options: { temperature: 0 } })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ModelGatewayError(data.error || `Ollama HTTP ${response.status}`, { code: 'ocr-failed', status: 502 });
    return { ok: true, text: String(data.response ?? '').trim(), model, stats: { wallMs: Date.now() - started } };
}

/** 格式清洗：v1 题库已有唯一实现，v2 只做转发。 */
export async function format({ text = '', origin = 'http://127.0.0.1', signal } = {}) {
    if (String(text).trim() === '') throw new ModelGatewayError('format 需要 text', { code: 'bad-text' });
    const response = await fetch(`${origin}/physics-bank/polish`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ text })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ModelGatewayError(data.message || `整理失败 HTTP ${response.status}`, { code: 'format-failed', status: response.status || 502 });
    return data;
}
