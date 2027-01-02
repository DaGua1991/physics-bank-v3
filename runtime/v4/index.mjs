/**
 * v4 宿主入口：由 runtime/server.cjs 在 PB_V4=1 时动态 import 并 apply(ctx)。
 * M0：health；M1：内存索引（CR-01）；M2：账号/会话/CSRF/守卫/投影（CR-02）+ 登录相关接口 + 前端静态资源。
 * apply() 的返回值里 guard 供 server.cjs 在请求入口调用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { loadConfig, V4_VERSION } from './config/load.mjs';
import { createIndexStore } from './index/store.mjs';
import { createAccounts } from './auth/accounts.mjs';
import { createSessions } from './auth/sessions.mjs';
import { createRateLimiter } from './auth/rate-limit.mjs';
import { createAudit } from './audit/audit.mjs';
import { createGuard, SESSION_COOKIE } from './authz/guard.mjs';
import { authRoutes } from './routes/auth-routes.mjs';
import { userRoutes } from './routes/user-routes.mjs';
import { teacherRoutes } from './routes/teacher-routes.mjs';
import { createFavorites } from './personal/favorites.mjs';
import { createCorrections } from './corrections/corrections.mjs';
import { createSubmissions } from './submissions/store.mjs';
import { favoriteRoutes } from './routes/favorite-routes.mjs';
import { correctionRoutes } from './routes/correction-routes.mjs';
import { submissionRoutes } from './routes/submission-routes.mjs';
import { createPapersAccess } from './papers/visibility.mjs';
import { createPapersStore } from './papers/papers-store.mjs';
import { createSpaceStore } from './papers/space-store.mjs';
import { createPapersSpaceScope } from './papers/space-scope.mjs';
import { ownerIdOfNode } from './papers/space.mjs';
import { createPublishStore, PublishError } from './papers/publish-store.mjs';
import { createPaperFavorites } from './personal/paper-favorites.mjs';
import { paperFavoriteRoutes } from './routes/paper-favorite-routes.mjs';
import { spaceRoutes } from './routes/space-routes.mjs';
import { createExportStore } from './exports/store.mjs';
import { createExportRunner } from './exports/runner.mjs';
import { publishRoutes } from './routes/publish-routes.mjs';
import { myPaperRoutes } from './routes/mypaper-routes.mjs';
import { exportRoutes } from './routes/export-routes.mjs';
import { adminRoutes } from './routes/admin-routes.mjs';
import { fail, ok, sendJson } from './http/respond.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(HERE, 'public', 'assets');

const MIME = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
};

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

function serveAsset(req, res) {
    try {
        const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        const relative = decodeURIComponent(pathname.slice('/physics-bank-v4/assets'.length)).replace(/^\/+/, '');
        if (!relative || relative.includes('/') || relative.includes('\\') || relative.startsWith('.')) {
            fail(res, 404, 'NOT_FOUND', '资源不存在');
            return;
        }
        const ext = path.extname(relative).toLowerCase();
        if (!MIME[ext]) {
            fail(res, 404, 'NOT_FOUND', '资源不存在');
            return;
        }
        const target = path.join(ASSETS_DIR, relative);
        if (!target.startsWith(ASSETS_DIR + path.sep)) {
            fail(res, 404, 'NOT_FOUND', '资源不存在');
            return;
        }
        const body = fs.readFileSync(target);
        res.writeHead(200, {
            'content-type': MIME[ext],
            'content-length': String(body.length),
            'cache-control': 'no-cache'
        });
        res.end(body);
    } catch {
        fail(res, 404, 'NOT_FOUND', '资源不存在');
    }
}

export async function apply(ctx) {
    const logger = ctx?.logger ?? { info() {} };
    const log = (message) => logger.info(String(message));
    let loaded = null;
    let configError = null;
    try {
        loaded = loadConfig();
    } catch (error) {
        configError = String(error?.message ?? error);
        log(`[v4] config error: ${configError}`);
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

    const routes = [];
    let store = null;
    let guard = null;
    let dirs = null;
    let buildMod = null;
    // M5：供 adminRoutes（overview/audit）引用的业务实例
    let accountsMod = null;
    let submissionsMod = null;
    let correctionsMod = null;
    let papersAccessMod = null;
    let wrapRouteImpl = null;

    const configUsable = Boolean(config?.dataRoot && config?.stateDir && meta.errors.length === 0);

    // —— 内存索引（M1） ——
    if (configUsable) {
        try {
            const { layout } = require('../v1/lib/host/paths.cjs');
            dirs = layout(config.dataRoot);
            buildMod = require('../v1/lib/host/build.cjs');
            store = createIndexStore({ dirs, stateDir: config.stateDir, log });
            log(`[v4] index store attached bank=${dirs.bank} ready=${store.ready} building=${store.building}`);
        } catch (error) {
            log(`[v4] index store failed: ${error?.stack ?? error}`);
            store = null;
        }
    }

    // 按题号取题卡（供收藏列表等使用；投影在调用方做）
    const itemsByIds = (qids) => {
        const wanted = (Array.isArray(qids) ? qids : []).filter((qid) => typeof qid === 'string' && qid !== '');
        const out = new Map();
        if (wanted.length === 0 || dirs === null || buildMod === null) return out;
        try {
            const result = buildMod.listItems(dirs, { ids: wanted.join(',') });
            for (const item of result.items ?? []) out.set(item.id, item);
        } catch (error) {
            log(`[v4] itemsByIds failed: ${String(error?.message ?? error)}`);
        }
        return out;
    };

    // —— 账号 / 会话 / 守卫（M2）；协作域（M3） ——
    if (configUsable) {
        try {
            const accounts = createAccounts({
                stateDir: config.stateDir,
                log,
                initialPasswordEnv: process.env.PB4_ADMIN_INITIAL_PASSWORD ?? ''
            });
            const boot = accounts.bootstrap();
            if (boot.created) log(`[v4] 首次启动：已创建管理员 admin（初始口令文件 ${boot.passwordFile}）`);
            const sessions = createSessions({ stateDir: config.stateDir, log });
            const limiter = createRateLimiter();
            const audit = createAudit({ stateDir: config.stateDir, log });
            // M4：卷发布/可见性先于 guard 装配，供其挂 answerContextForPaper / filterPapersText 钩子
            const papersAccess = createPapersAccess({ dataRoot: config.dataRoot, log });
            // M8：papers.json 共享存储 + 教师个人空间（空间根 sweep；读过滤/写守卫共用）
            const papersStore = createPapersStore({
                dataRoot: config.dataRoot, log,
                makeError: (status, code, message) => new PublishError(status, code, message)
            });
            const spaceStore = createSpaceStore({ papersStore, accounts, audit, log });
            try {
                const swept = await spaceStore.sweep();
                if (swept.created > 0 || swept.failed > 0) log(`[v4] 教师空间 sweep：新建 ${swept.created} 已存在 ${swept.existing} 失败 ${swept.failed}`);
            } catch (error) {
                log(`[v4] 教师空间 sweep 失败：${error?.stack ?? error}`);
            }
            const papersSpaceScope = createPapersSpaceScope({ spaceStore, audit, log });
            wrapRouteImpl = (route) => {
                if (route && route.kind === 'prefix' && route.path === '/physics-bank-v2/papers' && typeof route.handler === 'function') {
                    return { ...route, handler: papersSpaceScope.wrap(route.handler) };
                }
                return route;
            };
            accountsMod = accounts;
            papersAccessMod = papersAccess;
            guard = createGuard({
                accounts, sessions, audit, log,
                hooks: {
                    answerContextForPaper: (user, teacher, paperId) => papersAccess.answerContextForPaper(user, teacher, paperId),
                    filterPapersText: (text, user) => (user.role === 'student'
                        ? papersAccess.filterPapersText(text, user, accounts)
                        : spaceStore.filterPapersResponse(text, user))
                }
            });
            routes.push(...authRoutes({ accounts, sessions, limiter, audit }));
            routes.push(...userRoutes({ accounts, sessions, audit, spaceStore }));
            routes.push(...teacherRoutes({ accounts, audit }));
            log(`[v4] auth ready users=${accounts.list().length}`);

            // M3：收藏 / 纠错 / 投稿（素材制）
            try {
                const favorites = createFavorites({ stateDir: config.stateDir, log });
                const paperFavorites = createPaperFavorites({ stateDir: config.stateDir, log });
                const corrections = createCorrections({ stateDir: config.stateDir, log });
                const submissions = createSubmissions({ dataRoot: config.dataRoot, log });
                correctionsMod = corrections;
                submissionsMod = submissions;
                routes.push(...favoriteRoutes({ favorites, audit, itemsByIds }));
                routes.push(...paperFavoriteRoutes({ paperFavorites, papersAccess, audit }));
                routes.push(...correctionRoutes({ corrections, accounts, audit, itemsByIds }));
                routes.push(...submissionRoutes({ submissions, accounts, audit, itemsByIds }));
                log(`[v4] collaboration routes ready (favorites/corrections/submissions)`);
            } catch (error) {
                log(`[v4] collaboration init failed: ${error?.stack ?? error}`);
            }
            // M4：试卷发布 / 我的试卷 / 学生导出
            try {
                const publishStore = createPublishStore({ dataRoot: config.dataRoot, papersStore, accounts, audit, log });
                const exportsStore = createExportStore({ stateDir: config.stateDir, log });
                const exportsRunner = createExportRunner({ store: exportsStore, dataRoot: config.dataRoot, config, log });
                exportsRunner.start();
                routes.push(...publishRoutes({ publishStore, audit }));
                routes.push(...myPaperRoutes({ papersAccess, accounts, exportsStore, exportsRunner, audit }));
                routes.push(...spaceRoutes({ spaceStore }));
                routes.push(...exportRoutes({ exportsStore, audit }));
                log(`[v4] paper publish/export routes ready (exportConcurrency=${exportsRunner.concurrency})`);
            } catch (error) {
                log(`[v4] paper publish/export init failed: ${error?.stack ?? error}`);
            }
            // M5：管理与系统（overview / audit）
            try {
                routes.push(...adminRoutes({
                    store,
                    accounts: accountsMod,
                    submissions: submissionsMod,
                    corrections: correctionsMod,
                    papersAccess: papersAccessMod,
                    audit
                }));
                log('[v4] admin routes ready (overview/audit)');
            } catch (error) {
                log(`[v4] admin routes init failed: ${error?.stack ?? error}`);
            }
        } catch (error) {
            log(`[v4] auth init failed: ${error?.stack ?? error}`);
            guard = null;
        }
    }

    routes.push(
        {
            kind: 'exact',
            method: 'GET',
            path: '/physics-bank-v4/health',
            handler(req, res) {
                sendJson(res, 200, {
                    ok: true,
                    version: V4_VERSION,
                    configLoaded: Boolean(loaded) && meta.errors.length === 0,
                    dataRootWritable,
                    indexReady: Boolean(store && store.ready),
                    indexGramsReady: Boolean(store && store.gramsReady)
                });
            }
        },
        {
            kind: 'exact',
            method: 'GET',
            path: '/physics-bank-v4/public/landing',
            handler(req, res) {
                // 登录舞台公开只读计数：仅 4 个字段，无题面/卷名/用户数据
                let totalQuestions = null;
                let totalPapers = null;
                let paperQuestions = null;
                try {
                    if (store && typeof store.status === 'function') {
                        const st = store.status();
                        if (st && st.ready === true && typeof st.count === 'number') totalQuestions = st.count;
                    }
                } catch { /* 保持 null */ }
                try {
                    const nodes = papersAccessMod && typeof papersAccessMod.readNodes === 'function' ? papersAccessMod.readNodes() : [];
                    let papers = 0;
                    let questions = 0;
                    for (const node of nodes) {
                        if (!node || node.type !== 'paper') continue;
                        // M8：公开计数只算公共域（ownerId 为空）的卷；教师个人空间草稿不对外体现
                        if (ownerIdOfNode(nodes, node) !== null) continue;
                        papers += 1;
                        questions += Array.isArray(node.ids) ? node.ids.length : 0;
                    }
                    totalPapers = papers;
                    paperQuestions = questions;
                } catch { /* 保持 null */ }
                ok(res, { totalQuestions, totalPapers, paperQuestions, updatedAt: new Date().toISOString() });
            }
        },
        {
            kind: 'prefix',
            method: 'GET',
            path: '/physics-bank-v4/assets',
            handler: serveAsset
        },
        {
            kind: 'exact',
            method: 'GET',
            path: '/physics-bank-v4/index/status',
            handler(req, res) {
                if (!store) {
                    fail(res, 503, 'INDEX_UNCONFIGURED', '索引未装配（配置无效或未提供 dataRoot）');
                    return;
                }
                const status = store.status();
                delete status.bankDir;
                delete status.stateFile;
                ok(res, status);
            }
        },
        {
            kind: 'exact',
            method: 'POST',
            path: '/physics-bank-v4/admin/reindex',
            async handler(req, res) {
                if (!store) {
                    fail(res, 503, 'INDEX_UNCONFIGURED', '索引未装配（配置无效或未提供 dataRoot）');
                    return;
                }
                const body = await readJsonBody(req);
                if (body === null) {
                    fail(res, 400, 'BAD_REQUEST', '请求体不是合法 JSON');
                    return;
                }
                const mode = body.mode === 'reconcile' ? 'reconcile' : 'full';
                try {
                    const result = await store.reindex(mode);
                    ok(res, { ...result });
                } catch (error) {
                    fail(res, 500, 'REINDEX_FAILED', String(error?.message ?? error));
                }
            }
        }
    );

    for (const route of routes) ctx.webServer.register(route);
    log(`[v4] mounted ${routes.length} route(s) version=${V4_VERSION}`);
    return {
        version: V4_VERSION,
        routes: routes.map((route) => route.path),
        configError, store, guard, SESSION_COOKIE,
        // CR-20：v4 可按路由包装 v3 handler（仅 PB_V4=1 且 v4 成功装配时生效）
        wrapRoute: (route) => (wrapRouteImpl ? wrapRouteImpl(route) : route)
    };
}
