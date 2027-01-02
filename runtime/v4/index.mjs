/**
 * v4 宿主入口：由 runtime/server.cjs 在 PB_V4=1 时动态 import 并 apply(ctx)。
 * M0 空壳只挂一个只读健康检查接口；业务接口自 M1 起逐步挂载。
 */
import fs from 'node:fs';
import { loadConfig, V4_VERSION } from './config/load.mjs';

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
        }
    ];

    for (const route of routes) ctx.webServer.register(route);
    logger.info(`[v4] mounted ${routes.length} route(s) version=${V4_VERSION}`);

    return { version: V4_VERSION, routes: routes.map((route) => route.path), configError };
}
