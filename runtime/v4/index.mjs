/**
 * v4 宿主入口：由 runtime/server.cjs 在 PB_V4=1 时动态 import 并 apply(ctx)。
 * M0：health；M1：装配内存索引（CR-01）+ index/status + admin/reindex。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig, V4_VERSION } from './config/load.mjs';
import { createIndexStore } from './index/store.mjs';

const require = createRequire(import.meta.url);

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function sendJson(res, status, body) {
    if (res.headersSent) {
        res.end();
        return;
    }
    const payload = JSON.stringify(body);
    res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
}

function readJsonBody(req, limit = 1024 * 1024) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                req.destroy();
                resolve(null);
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (chunks.length === 0) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                resolve(parsed && typeof parsed === 'object' ? parsed : null);
            } catch {
                resolve(null);
            }
        });
        req.on('error', () => resolve(null));
    });
}

export async function apply(ctx) {
    const logger = ctx?.logger ?? { info() {} };
    let loaded = null;
    let configError = null;
    try {
        loaded = loadConfig();
    } catch (error) {
        configError = String(error?.message ?? error);
        logger.info(`[v4] config error: ${configError}`);
    }

    const config = loaded?.config ?? null;
    const meta = loaded?.meta ?? { errors: [], warnings: [] };

    let dataRootWritable = false;
    if (config?.dataRoot) {
        try {
            fs.accessSync(config.dataRoot, fs.constants.R_OK | fs.constants.W_OK);
            dataRootWritable = true;
        } catch {
            dataRootWritable = false;
        }
    }

    // M1 · CR-01：内存索引（数据根来自 config.dataRoot；状态目录来自 config.stateDir）
    let store = null;
    if (config?.dataRoot && config?.stateDir && meta.errors.length === 0) {
        try {
            const { layout } = require('../v1/lib/host/paths.cjs');
            const dirs = layout(config.dataRoot);
            store = createIndexStore({ dirs, stateDir: config.stateDir, log: (message) => logger.info(String(message)) });
            logger.info(`[v4] index store attached bank=${dirs.bank} ready=${store.ready} building=${store.building}`);
        } catch (error) {
            logger.info(`[v4] index store failed: ${error?.stack ?? error}`);
            store = null;
        }
    }

    const routes = [
        {
            kind: 'exact',
            method: 'GET',
            path: '/physics-bank-v4/health',
            handler(req, res) {
                sendJson(res, 200, {
                    ok: true,
                    version: V4_VERSION,
                    configLoaded: Boolean(loaded) && meta.errors.length === 0,
                    dataRootWritable
                });
            }
        },
        {
            /** M1 内部观测接口（M2 起由守卫接管为 admin 可见）。 */
            kind: 'exact',
            method: 'GET',
            path: '/physics-bank-v4/index/status',
            handler(req, res) {
                if (!store) {
                    sendJson(res, 503, { ok: false, code: 'INDEX_UNCONFIGURED', message: '索引未装配（配置无效或未提供 dataRoot）' });
                    return;
                }
                sendJson(res, 200, { ok: true, ...store.status() });
            }
        },
        {
            /** 重建/核对：后台分片执行，期间事件循环照常服务；请求返回时已完成（并已热替换/落盘）。 */
            kind: 'exact',
            method: 'POST',
            path: '/physics-bank-v4/admin/reindex',
            async handler(req, res) {
                if (!store) {
                    sendJson(res, 503, { ok: false, code: 'INDEX_UNCONFIGURED', message: '索引未装配（配置无效或未提供 dataRoot）' });
                    return;
                }
                const body = await readJsonBody(req);
                if (body === null) {
                    sendJson(res, 400, { ok: false, code: 'bad-json', message: '请求体不是合法 JSON' });
                    return;
                }
                const mode = body.mode === 'reconcile' ? 'reconcile' : 'full';
                try {
                    const result = await store.reindex(mode);
                    sendJson(res, 200, { ok: true, ...result, status: store.status() });
                } catch (error) {
                    sendJson(res, 500, { ok: false, code: 'REINDEX_FAILED', message: String(error?.message ?? error) });
                }
            }
        }
    ];

    for (const route of routes) ctx.webServer.register(route);
    logger.info(`[v4] mounted ${routes.length} route(s) version=${V4_VERSION}`);

    return { version: V4_VERSION, routes: routes.map((route) => route.path), configError, store };
}
