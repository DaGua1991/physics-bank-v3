'use strict';

/**
 * 本地 Ollama 客户端 —— **继承自 `dsh-ollama-ocr` 的精简版**。
 *
 * 继承了什么：接口调用（`/api/version` `/api/tags` `/api/show` `/api/generate`）、
 * 生成参数（`temperature: 0`、`keep_alive`、`think` 开关）、以及**错误分类**——
 * 把"服务没起""模型没装""超时"翻译成能照着做的提示，而不是裸的 fetch 报错。
 *
 * **没有**继承什么：进程管理（spawn `ollama serve`）、租约、模型切换与卸载。
 * 那些是"管理 Ollama 生命周期"的职责，已经由 `dsh-ollama-ocr` 承担；本插件只是使用者。
 * 两边都去拉进程、卸模型，只会互相打架（我这边卸掉它正要用的模型）。
 * 代价：Ollama 没运行时这里只给出可照做的提示，不会替你启动。
 *
 * `fetchImpl` 可注入，所以整条链路（含错误分支）都能在单测里跑，不必真有 Ollama。
 */

/** Ollama 领域错误：`code` 用来给界面挑提示语。 */
class OllamaError extends Error {
    constructor(code, message, detail = {}) {
        super(message);
        this.name = 'OllamaError';
        this.code = code;
        this.detail = detail;
    }
}

/** 服务没起来时给一句能照做的话。 */
/**
 * glm-ocr 这类"专用 OCR"模型的提示词其实是**模式选择**，不是指令。
 *
 * 实测（本机 glm-ocr，同一张题图）：长提示词 2.8s、固定词 0.5s，**识别结果一模一样**
 * —— 长提示词只是白烧 800 多个 prompt token（还更慢）。
 * 固定词用用户指定的 `text recognition`（`识别文本` 实测等价）。
 *
 * @param model 模型名。
 * @returns {string|null} 固定提示词；不是这类模型时返回 null（用调用方自己的提示词）。
 */
function fixedPromptFor(model) {
    const name = String(model ?? '').toLowerCase();
    if (name.includes('glm-ocr') || name.includes('glmocr')) return 'text recognition';
    return null;
}


const UNREACHABLE_HINT = 'Ollama 未运行。先启动它（终端执行 ollama serve，或到「本地 OCR」插件点一下启动），再回来重试。';

/**
 * 把任意异常翻译成 OllamaError。
 * @param error 原始异常。
 * @param options.model 相关模型名（用于"模型没装"的提示）。
 * @returns {OllamaError}
 */
function describeError(error, options = {}) {
    if (error instanceof OllamaError) return error;

    const name = error?.name ?? '';
    const message = String(error?.message ?? error);
    const causeCode = error?.cause?.code ?? error?.code ?? '';

    if (name === 'TimeoutError' || name === 'AbortError' || /aborted|timed out/i.test(message)) {
        return new OllamaError('timeout', `Ollama 响应超时（${message}）。图片太大或模型太大时会这样，可以换小一点的图或换模型。`);
    }
    if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'EPIPE'].includes(causeCode)
        || /fetch failed|socket hang up|connect ECONNREFUSED/i.test(message)) {
        return new OllamaError('unreachable', UNREACHABLE_HINT, { cause: causeCode || message });
    }
    if (/not found|try pulling|no such model/i.test(message)) {
        const model = options.model ?? '';
        return new OllamaError('model-missing',
            `模型 ${model} 未安装：先执行 ollama pull ${model}，或换一个已装的视觉模型。`, { model });
    }
    return new OllamaError('ollama-error', message);
}

/** 默认端点与生成参数（与 OCR 插件保持一致，便于互相替代）。 */
const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
const DEFAULT_KEEP_ALIVE = '5m';

/**
 * 从插件配置算出生效端点。
 * @param ocrConfig 配置里的 `ocr` 块。
 * @returns {string} 端点（不带尾斜杠）。
 */
function endpointFor(ocrConfig) {
    const explicit = String(ocrConfig?.endpoint ?? '').trim();
    if (explicit !== '') return normalizeEndpoint(explicit);
    const host = String(ocrConfig?.host ?? '127.0.0.1').trim() || '127.0.0.1';
    const port = Number(ocrConfig?.port ?? 11434) || 11434;
    return normalizeEndpoint(`http://${host}:${port}`);
}

/** 把端点整理成不带尾斜杠的字符串。 */
function normalizeEndpoint(value) {
    const text = String(value ?? '').trim().replace(/\/+$/, '');
    return text === '' ? DEFAULT_ENDPOINT : text;
}

class OllamaClient {
    /**
     * @param options.endpoint 服务地址。
     * @param options.keepAlive 模型驻留时间。
     * @param options.log 日志函数。
     * @param options.fetchImpl 注入的 fetch（单测用）。
     */
    constructor(options = {}) {
        this.endpoint = normalizeEndpoint(options.endpoint);
        this.keepAlive = options.keepAlive ?? DEFAULT_KEEP_ALIVE;
        this.log = options.log ?? (() => {});
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    }

    /**
     * 发一次请求。
     * @param path 接口路径（如 `/api/tags`）。
     * @param options.method / body / timeoutMs / signal。
     * @returns {Promise<object>} 解析后的 JSON。
     */
    async request(path, options = {}) {
        const url = `${this.endpoint}${path}`;
        const init = { method: options.method ?? 'GET', headers: {} };
        if (options.body !== undefined) {
            init.headers['content-type'] = 'application/json';
            init.body = JSON.stringify(options.body);
        }
        // 超时与调用方取消都要能生效：两者合成一个 signal
        const timeout = AbortSignal.timeout(options.timeoutMs ?? 15000);
        init.signal = options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);

        let response;
        try {
            response = await this.fetchImpl(url, init);
        } catch (error) {
            throw describeError(error, options);
        }

        const text = await response.text().catch(() => '');
        let payload = null;
        try {
            payload = JSON.parse(text);
        } catch {
            payload = null;
        }

        if (response.ok !== true) {
            const message = typeof payload?.error === 'string' && payload.error !== ''
                ? payload.error
                : `HTTP ${response.status} ${text.slice(0, 200)}`;
            throw describeError(new Error(message), options);
        }
        if (payload === null) {
            throw new OllamaError('bad-response', `Ollama 返回了非 JSON 内容：${text.slice(0, 200)}`);
        }
        return payload;
    }

    /** 服务版本；也用来判断"服务在不在"。 */
    async version() {
        const payload = await this.request('/api/version', { timeoutMs: 4000 });
        return String(payload?.version ?? '');
    }

    /** 已安装的模型清单。 */
    async tags() {
        const payload = await this.request('/api/tags', { timeoutMs: 10000 });
        const models = Array.isArray(payload?.models) ? payload.models : [];
        return models.map((entry) => ({
            name: String(entry?.name ?? entry?.model ?? 'unknown'),
            sizeBytes: Number(entry?.size ?? 0),
            family: entry?.details?.family ?? null,
            parameterSize: entry?.details?.parameter_size ?? null,
            modifiedAt: entry?.modified_at ?? null
        }));
    }

    /**
     * 当前**已载入内存**的模型（含显存占用与自动释放时间）。
     *
     * 这是"看得见"的第一步：没有它，用户只能靠猜"我刚才那两次识别还占着多少内存"。
     * @returns {Promise<object[]>}
     */
    async ps() {
        const payload = await this.request('/api/ps', { timeoutMs: 5000 });
        const models = Array.isArray(payload?.models) ? payload.models : [];
        return models.map((entry) => ({
            name: String(entry?.name ?? entry?.model ?? 'unknown'),
            sizeBytes: Number(entry?.size ?? 0),
            sizeVramBytes: Number(entry?.size_vram ?? 0),
            expiresAt: entry?.expires_at ?? null
        }));
    }

    /**
     * 让指定模型（或全部）立刻从内存里退出。
     *
     * **继承自 OCR 插件的三个细节**（这三点是"卸载"这个动作本身的正确写法，
     * 与租约/进程管理无关，所以照搬；我第一版漏了它们，真机验证时立刻露馅）：
     *
     *   1. 请求体是 `{ model, keep_alive: 0 }`——**不带 prompt**；
     *   2. 卸载后**轮询 `/api/ps` 直到模型真的消失**：Ollama 是异步回收的，
     *      不轮询的话界面会显示"已释放"而其实还占着内存（我第一版就是这样说谎的）；
     *   3. 匹配名字要认 `:tag`：`ps` 报的是 `glm-ocr:latest`，而调用方可能传 `glm-ocr`。
     *
     * 仍然**不做**租约与自动收工：那需要和 OCR 插件抢同一套生命周期（会互相卸掉对方在用的模型）。
     *
     * @param model 模型名、模型名数组；省略/空 = 释放当前所有已载入的。
     * @param options.waitMs 等内存真的空出来的上限（默认 8000ms）。
     * @returns {Promise<{unloaded: string[], freedBytes: number, remaining: string[]}>}
     */
    async unload(model, options = {}) {
        const waitMs = Number(options.waitMs ?? 8000);
        const before = await this.ps().catch(() => []);

        const names = model === undefined || model === null || model === ''
            ? before.map((entry) => entry.name)
            : (Array.isArray(model) ? model : [model]).filter((name) => typeof name === 'string' && name !== '');
        if (names.length === 0) {
            // 空模型名**不等于**"全部"：调用方要显式传 null/undefined 才表示全部，
            // 否则打错一个空串就把所有模型卸了。
            if (model === '') throw new OllamaError('bad-model', 'unload 传了空模型名');
            return { unloaded: [], freedBytes: 0, remaining: [] };
        }

        const matches = (entryName, name) => entryName === name || entryName.startsWith(`${name}:`);
        const freedBytes = before
            .filter((entry) => names.some((name) => matches(entry.name, name)))
            .reduce((sum, entry) => sum + (entry.sizeVramBytes || entry.sizeBytes || 0), 0);

        const unloaded = [];
        for (const name of names) {
            try {
                await this.request('/api/generate', {
                    method: 'POST',
                    body: { model: name, keep_alive: 0 },
                    timeoutMs: 15000
                });
                unloaded.push(name);
            } catch (error) {
                this.log(`卸载 ${name} 失败：${error?.message ?? error}`);
            }
        }

        // 等内存真的空出来（ollama 异步回收），否则界面会显示"已释放"而其实还占着
        const deadline = Date.now() + waitMs;
        let remaining = before;
        while (Date.now() < deadline) {
            remaining = await this.ps().catch(() => []);
            const stillLoaded = remaining.some((entry) => names.some((name) => matches(entry.name, name)));
            if (!stillLoaded) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
        }

        return { unloaded, freedBytes, remaining: remaining.map((entry) => entry.name) };
    }

    /** 单个模型的能力（是否支持视觉）。 */
    async show(model) {
        const payload = await this.request('/api/show', { method: 'POST', body: { model }, timeoutMs: 10000 });
        return { capabilities: Array.isArray(payload?.capabilities) ? payload.capabilities : [] };
    }

    /**
     * 只保留能做视觉识别的模型。
     *
     * `/api/show` 拿不到能力时**不**武断排除（旧版本 Ollama 没有 capabilities 字段），
     * 否则用户会看到"一个模型都没有"却不知道为什么。
     * @returns {Promise<{models: object[], unknown: number}>}
     */
    async visionModels() {
        const models = await this.tags();
        let unknown = 0;
        const annotated = [];
        for (const entry of models) {
            let capabilities = [];
            try {
                ({ capabilities } = await this.show(entry.name));
            } catch {
                unknown += 1;
                annotated.push({ ...entry, capabilities: [], vision: null });
                continue;
            }
            if (capabilities.length === 0) {
                unknown += 1;
                annotated.push({ ...entry, capabilities, vision: null });
                continue;
            }
            annotated.push({ ...entry, capabilities, vision: capabilities.includes('vision') });
        }
        return { models: annotated.filter((entry) => entry.vision !== false), unknown };
    }

    /**
     * 生成（这里只用于 OCR：图片 + 提示词 → 文本）。
     * @param options.model 模型名。
     * @param options.prompt 提示词。
     * @param options.images base64 图片数组（不带 data: 前缀）。
     * @param options.numCtx 上下文长度。
     * @param options.think 是否让模型"思考"（Qwen3 等默认会，OCR 不需要）。
     * @param options.signal 取消信号。
     * @returns {Promise<{text: string, model: string, stats: object}>}
     */
    async generate(options) {
        const started = Date.now();
        const runOptions = { temperature: options.temperature ?? 0 };
        if (typeof options.numCtx === 'number' && options.numCtx > 0) runOptions.num_ctx = options.numCtx;

        const body = {
            model: options.model,
            prompt: options.prompt ?? '',
            images: options.images ?? [],
            stream: false,
            keep_alive: options.keepAlive ?? this.keepAlive,
            options: runOptions
        };
        if (options.think === false) body.think = false;

        const payload = await this.request('/api/generate', { method: 'POST', body, signal: options.signal });
        // 200 但缺 response 字段 = 服务端行为异常；静默成空串会变成"识别成功但没有内容"
        if (typeof payload?.response !== 'string' || payload.response.trim() === '') {
            throw new OllamaError('bad-response', 'Ollama 返回了 200 但没有文本内容（模型或接口异常）');
        }

        return {
            text: payload.response,
            model: options.model,
            stats: {
                wallMs: Date.now() - started,
                totalMs: Math.round(Number(payload?.total_duration ?? 0) / 1e6),
                loadMs: Math.round(Number(payload?.load_duration ?? 0) / 1e6),
                evalMs: Math.round(Number(payload?.eval_duration ?? 0) / 1e6),
                promptTokens: Number(payload?.prompt_eval_count ?? 0),
                outputTokens: Number(payload?.eval_count ?? 0)
            }
        };
    }
    /**
     * 走 `/api/chat` 的一次调用（system + user 两条消息）。
     *
     * 物理量规范化那条链用的是 chat：系统提示词单独放 system 角色，
     * 正文放 user——与用户 `run_norm.py` 的调用方式一致，提示词在那里是"唯一真源"。
     *
     * @param options.model 模型名。
     * @param options.system 系统提示词。
     * @param options.prompt 用户正文。
     * @param options.options 采样参数（temperature / top_p / repeat_penalty / num_ctx）。
     * @param options.think 传 false 关思考链。
     * @param options.keepAlive keep_alive。
     * @param options.signal 取消信号。
     * @returns {Promise<{text: string, thinking: string, model: string, stats: object}>}
     */
    async chat(options) {
        const started = Date.now();
        const runOptions = { temperature: 0, ...(options.options ?? {}) };
        if (typeof options.numCtx === 'number' && options.numCtx > 0) runOptions.num_ctx = options.numCtx;

        const body = {
            model: options.model,
            messages: [
                ...(typeof options.system === 'string' && options.system !== ''
                    ? [{ role: 'system', content: options.system }]
                    : []),
                { role: 'user', content: options.prompt ?? '' }
            ],
            stream: false,
            keep_alive: options.keepAlive ?? this.keepAlive,
            options: runOptions
        };
        if (options.think === false || typeof options.think === 'string') body.think = options.think;

        const payload = await this.request('/api/chat', { method: 'POST', body, signal: options.signal });
        const message = payload?.message ?? {};

        return {
            text: typeof message.content === 'string' ? message.content : '',
            thinking: typeof message.thinking === 'string' ? message.thinking : '',
            model: options.model,
            stats: {
                wallMs: Date.now() - started,
                totalMs: Math.round(Number(payload?.total_duration ?? 0) / 1e6),
                loadMs: Math.round(Number(payload?.load_duration ?? 0) / 1e6),
                evalMs: Math.round(Number(payload?.eval_duration ?? 0) / 1e6),
                promptTokens: Number(payload?.prompt_eval_count ?? 0),
                outputTokens: Number(payload?.eval_count ?? 0)
            }
        };
    }
}

module.exports = {
    fixedPromptFor,
    endpointFor,
    OllamaClient,
    OllamaError,
    describeError,
    normalizeEndpoint,
    DEFAULT_ENDPOINT,
    DEFAULT_KEEP_ALIVE,
    UNREACHABLE_HINT
};
