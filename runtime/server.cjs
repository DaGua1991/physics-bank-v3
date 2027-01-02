'use strict';

/**
 * 物理题库 v2 · 独立宿主。
 *
 * 不依赖 DSH：
 *   - /physics-bank-v2/*  由 v2 host.mjs 注册（静态页面、Ollama 状态、外部模型）
 *   - /physics-bank/*     由 v1 host 路由表直接挂载（题库、草稿、切图、入库、导出、TeX...）
 *
 * v1/v2 的宿主代码已经随本目录打包；v1 只保留 host 半边与模板/知识点数据。
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const configStore = require('./config-store.cjs');
const { resolveConfig } = require('./v1/lib/host/config.cjs');
const { createRoutes: createV1Routes } = require('./v1/lib/host/routes.cjs');
const { PreviewService } = require('./v1/lib/host/preview.cjs');
const { OllamaClient, endpointFor } = require('./v1/lib/host/ollama.cjs');
const { createLanAuth } = require('./lan-auth.cjs');

const V1_PREFIX = '/physics-bank';
const V2_PREFIX = '/physics-bank-v2';
const BODY_LIMIT = 40 * 1024 * 1024;

function defaultBankRoot() {
    // 未配置时只取建议值占位；前端首启向导会强制用户确认/改路径。
    return configStore.resolveBankRoot() || configStore.suggestedBankRoot();
}

function json(res, status, payload) {
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

function methodNotAllowed(res, route) {
    res.writeHead(405, { allow: route.allow ?? '', 'content-type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
}

/**
 * 启动独立 HTTP 宿主。
 * @param {{bankRoot?: string, port?: number, host?: string, log?: Function}} options
 * @returns {Promise<{origin: string, port: number, close: Function, routes: number}>}
 */
async function startServer(options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => console.log(message);
    // CR-03：v4 模式下配置单一来源（端口/主机/数据根/状态目录），并注入 v3 既有环境变量
    let v4Config = null;
    if (process.env.PB_V4 === '1') {
        try {
            const cfgModule = await import(pathToFileURL(path.join(__dirname, 'v4', 'config', 'load.mjs')).href);
            const cfgHook = require(path.join(__dirname, 'v4', 'config', 'hook.cjs'));
            const loadedCfg = cfgModule.loadConfig();
            if (loadedCfg.meta.errors.length === 0) {
                v4Config = loadedCfg.config;
                cfgHook.setConfig(v4Config);
                if (v4Config.dataRoot && !process.env.PHYSICS_BANK_ROOT) process.env.PHYSICS_BANK_ROOT = v4Config.dataRoot;
                if (!process.env.DSH_HOME) process.env.DSH_HOME = path.join(v4Config.stateDir, 'dsh');
                process.env.PB3_STATE_DIR = v4Config.stateDir;
                // M6（CR-03 扩面）：工具链配置 xelatexBin/gsBin/pythonBin → v3 读取的 env（目标 env 未显式设置时）
                const toolEnvModule = await import(pathToFileURL(path.join(__dirname, 'v4', 'config', 'toolchain-env.mjs')).href);
                const toolEnvApplied = toolEnvModule.applyToolchainEnv(v4Config, process.env);
                if (toolEnvApplied.length > 0) log(`v4 toolchain env applied: ${toolEnvApplied.join(',')}`);
            } else {
                log(`v4 config errors: ${loadedCfg.meta.errors.join('; ')}`);
            }
        } catch (error) { log(`v4 config load failed: ${error?.stack ?? error}`); }
    }
    const bankRoot = path.resolve(options.bankRoot || defaultBankRoot());
    const config = resolveConfig({
        bankRoot,
        followSessionWorkspace: false
    });

    // v2 host.mjs 在模块加载时读 DSH_HOME；独立版固定放在 App 的用户数据目录。
    if (!process.env.DSH_HOME) process.env.DSH_HOME = path.join(configStore.stateDir(), 'dsh');
    process.env.PB3_STATE_DIR = configStore.stateDir();
    // ⚠️ 不要把"建议值"写进 env：否则 setupStatus 会误判为已配置，首启向导永不出现。
    // 只有调用方显式给了 bankRoot（测试隔离）或用户自己设了环境变量时才注入。
    if (options.bankRoot || process.env.PHYSICS_BANK_ROOT) process.env.PHYSICS_BANK_ROOT = bankRoot;

    const preview = new PreviewService({ config, log });
    const ollama = new OllamaClient({
        endpoint: endpointFor(config.ocr),
        keepAlive: config.ocr?.keepAlive,
        log
    });
    const v1Routes = createV1Routes({ ctx: {}, config, preview, ollama, log });

    const v2Routes = [];
    const v2Host = path.join(__dirname, 'v2', 'lib', 'index.js');
    const v2Module = await import(pathToFileURL(v2Host).href);
    const disposeList = [];
    const fakeCtx = {
        // v1 config 对象引用：设置 API 热切换题库根时要 mutate 它（v1 路由闭包捕获同一对象）。
        config,
        logger: { info: (message) => log(message) },
        get: () => null,
        effect(fn) {
            const dispose = fn();
            if (typeof dispose === 'function') disposeList.push(dispose);
            return dispose;
        },
        webServer: {
            register(route) {
                v2Routes.push(route);
                return () => {};
            }
        }
    };
    v2Module.apply(fakeCtx);
    try {
        const pdfHost = path.join(__dirname, 'v2', 'tools', 'pdf2image', 'lib', 'index.js');
        const pdfModule = await import(pathToFileURL(pdfHost).href);
        // v3 独立状态：PDF 上传暂存不写进题库真源（v2 原实现写在 bankRoot 内）。
        const pdfUpload = path.join(configStore.stateDir(), 'pdf2image', 'uploads');
        pdfModule.apply(fakeCtx, {
            uploadDir: pdfUpload,
            cacheRoot: path.join(os.tmpdir(), 'physics-bank-v2-pdf2image', 'thumbs'),
            workRoot: path.join(os.tmpdir(), 'physics-bank-v2-pdf2image', 'work')
        });
    } catch (error) {
        log(`pdf2image mount failed: ${error?.stack ?? error}`);
    }

    // CR-10：v4 挂载钩子。仅 PB_V4=1 时启用；不设该环境变量时不执行，行为与 v3 逐字一致。
    // CR-02：apply() 返回的 guard 用于请求入口的认证/授权/投影与检索口径上下文。
    let v4Mount = null;
    const v4Routes = [];
    if (process.env.PB_V4 === '1') {
        try {
            const v4Module = await import(pathToFileURL(path.join(__dirname, 'v4', 'index.mjs')).href);
            v4Mount = await v4Module.apply({ ...fakeCtx, webServer: { register(route) { v4Routes.push(route); return () => {}; } } });
        } catch (error) { log(`v4 mount failed: ${error?.stack ?? error}`); }
    }
    const v4Guard = v4Mount !== null && v4Mount.guard ? v4Mount.guard : null;
    // CR-20：v4 可按路由包装 v3 handler（M8 教师空间写守卫）；未开启/未装配时不生效
    const v4WrapRoute = v4Mount !== null && typeof v4Mount.wrapRoute === 'function' ? v4Mount.wrapRoute : null;
    const invokeHandler = (route, req, res) => {
        if (v4Guard !== null && typeof v4Guard.withViewer === 'function' && req.pb4) return v4Guard.withViewer(req, () => route.handler(req, res));
        return route.handler(req, res);
    };

    const baseRoutes = [
        ...v1Routes.map((route) => ({ ...route, source: 'v1' })),
        ...v2Routes.map((route) => ({ ...route, source: 'v2' })),
        ...v4Routes.map((route) => ({ ...route, source: 'v4' }))
    ].filter((route) => typeof route.path === 'string' && typeof route.handler === 'function');
    // CR-20：仅当 PB_V4=1 且 v4 装配成功（存在 wrapRoute）时包装；纯 v3 逐字不变
    const routes = v4WrapRoute === null ? baseRoutes : baseRoutes.map((route) => {
        try {
            const wrapped = v4WrapRoute(route);
            return wrapped && typeof wrapped.handler === 'function' && typeof wrapped.path === 'string' ? wrapped : route;
        } catch {
            return route;
        }
    });

    const exact = new Map();
    const prefixes = [];
    for (const route of routes) {
        if (route.kind === 'prefix') {
            prefixes.push(route);
            continue;
        }
        const list = exact.get(route.path) ?? [];
        list.push(route);
        exact.set(route.path, list);
    }
    prefixes.sort((left, right) => right.path.length - left.path.length);

    const auth = options.auth ? createLanAuth(options.auth) : null;
    const publicMode = Boolean(auth?.publicMode);
    // 公网入口下，v2 的聚合路由会用 req.headers.host 自请求 v1 接口。
    // 花生壳传进来的是外网域名 → 自请求会跑出公网绕一圈（甚至 502）。
    // 统一改写为本机 origin，让内部转发始终留在进程内。
    // listen 拿到真实端口后赋值（请求回调执行时已就绪）。
    let internalHost = '127.0.0.1';
    // 公网入口 = 只读：除了明确的 GET 只读接口，写操作一律 403。
    // 下面两类：
    //   1. PUBLIC_DENY_PREFIXES —— 连 GET 都不应暴露的本机专属接口（模型配置/设置/文件管理/快照/题图钥匙编辑器）。
    //   2. PUBLIC_READONLY_POST_PATHS —— 语义只读、但历史上用 POST 的查询接口（选择集解析、片段读取、相似检索）。
    // 注意：/physics-bank-v2/jobs/** 的 actions、storage/** 写操作、toolbox/workbench 写操作
    // 都不是 GET，会被下面的「非 GET 默认拒绝」自动挡住，不再依赖枚举黑名单。
    const PUBLIC_DENY_PREFIXES = [
        '/physics-bank-v2/ollama/', '/physics-bank-v2/external', '/physics-bank-v2/providers',
        '/physics-bank-v2/models/', '/physics-bank-v2/prefs', '/physics-bank-v2/settings/',
        '/physics-bank-v2/intake/', '/physics-bank-v2/workbench/solve-draft',
        '/physics-bank-v2/workbench/apply-draft',
        '/physics-bank-v2/storage/files', '/physics-bank-v2/storage/snapshots',
        '/physics-bank-v2/judge/keys/editor', '/physics-bank-v2/exams',
        '/physics-bank/polish', '/physics-bank/config',
        '/physics-bank/knowledge/save', '/physics-bank/catalog/save',
        '/physics-bank/draft', '/physics-bank/commit', '/physics-bank/build',
        '/physics-bank/items/update', '/physics-bank/items/figure', '/physics-bank/items/delete', '/physics-bank/items/derived',
        '/physics-bank/items/rebuild', '/physics-bank/trash/restore', '/physics-bank/trash/purge'
    ];
    const PUBLIC_READONLY_POST_PATHS = new Set([
        '/physics-bank/selection/resolve',
        '/physics-bank/item-texts',
        '/physics-bank/similar',
        '/physics-bank/tex/file-bodies',
        '/physics-bank-v2/selection/resolve'
    ]);
    function matchesPrefix(pathname, prefix) {
        const base = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
        return pathname === base || pathname.startsWith(base + '/');
    }

    const server = http.createServer(async (req, res) => {
        try {
            res.setHeader('x-content-type-options', 'nosniff');
            res.setHeader('referrer-policy', 'same-origin');
            const declaredLength = Number(req.headers['content-length']);
            if (Number.isFinite(declaredLength) && declaredLength > 100 * 1024 * 1024) {
                json(res, 413, { ok: false, code: 'payload-too-large', message: '请求体过大' });
                return;
            }
            if (publicMode) req.headers.host = internalHost;
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            if (auth) {
                if (await auth.handle(req, res, url)) return;
                if (!auth.allow(req)) { auth.deny(req, res, url); return; }
            }
            let pathname;
            try {
                pathname = decodeURIComponent(url.pathname || '/');
            } catch {
                json(res, 400, { ok: false, code: 'bad-path', message: '路径编码不合法' });
                return;
            }
            if (publicMode) {
                const method = String(req.method || 'GET').toUpperCase();
                const denied = PUBLIC_DENY_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix));
                const writeAttempt = method !== 'GET' && method !== 'HEAD' && !PUBLIC_READONLY_POST_PATHS.has(pathname);
                if (denied || writeAttempt) {
                    json(res, 403, { ok: false, code: 'forbidden-on-public', message: '公网入口仅支持只读访问，该操作请在本机 127.0.0.1 上完成' });
                    return;
                }
            }

            if (pathname === '/' || pathname === '/index.html') {
                res.writeHead(302, { location: `${V2_PREFIX}/` });
                res.end();
                return;
            }
            if (pathname === '/healthz') {
                json(res, 200, auth ? { ok: true, service: 'physics-bank-lan' } : { ok: true, bankRoot: config.bankRoot, routes: routes.length });
                return;
            }

            // CR-02：v4 守卫（认证/强制改密/CSRF/路由策略/学生投影）；未开启或未装配时跳过，v3 行为不变
            if (v4Guard !== null) {
                const guardOutcome = await v4Guard.handle(req, res, { pathname, method: req.method });
                if (guardOutcome === 'handled') return;
            }

            const exactHits = exact.get(pathname);
            if (exactHits !== undefined) {
                const hit = exactHits.find((route) => route.method === req.method || route.method === undefined);
                if (hit === undefined) {
                    const allow = [...new Set(exactHits.map((route) => route.method))].join(', ');
                    methodNotAllowed(res, { allow });
                    return;
                }
                await invokeHandler(hit, req, res);
                return;
            }

            const prefix = prefixes.find((route) => pathname === route.path || pathname.startsWith(route.path + '/'));
            if (prefix !== undefined) {
                if (prefix.method !== undefined && prefix.method !== req.method) {
                    methodNotAllowed(res, { allow: prefix.method });
                    return;
                }
                await invokeHandler(prefix, req, res);
                return;
            }

            json(res, 404, { ok: false, code: 'not-found', message: `没有这个路由：${pathname}` });
        } catch (error) {
            log(`request failed: ${error?.stack ?? error}`);
            if (!res.headersSent) {
                json(res, 500, { ok: false, code: 'internal', message: String(error?.message ?? error) });
            } else {
                res.end();
            }
        }
    });

    server.requestTimeout = 300000;
    server.headersTimeout = 310000;

    // CR-03：v4 模式下监听地址/端口来自配置（显式 options 优先，测试用）
    const listenHost = options.host ?? (v4Config ? v4Config.host : '127.0.0.1');
    const listenPort = options.port ?? (v4Config ? v4Config.port : 0);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(listenPort, listenHost, () => resolve());
    });
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    internalHost = `127.0.0.1:${port}`;
    const origin = `http://${listenHost}:${port}`;
    log(`standalone host ready ${origin} bankRoot=${bankRoot} routes=${routes.length}`);

    return {
        origin,
        port,
        routes: routes.length,
        close() {
            try { preview.dispose(); } catch { /* ignore */ }
            for (const dispose of disposeList) {
                try { dispose(); } catch { /* ignore */ }
            }
            return new Promise((resolve) => server.close(() => resolve()));
        }
    };
}

if (require.main === module) {
    const arg = process.argv.find((value) => value.startsWith('--port='));
    const port = arg ? Number(arg.slice('--port='.length)) : undefined;
    startServer({ port }).then((instance) => {
        console.log(instance.origin);
    }).catch((error) => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = { startServer, defaultBankRoot, BODY_LIMIT };
