'use strict';

/**
 * 路由表：目前是 M0/M1 的三条（配置、预览、静态资源）。
 *
 * 与 dsh-ollama-ocr 同样的注册方式：每条路由声明 kind / path / method / handler，
 * 由 `registerRoutes` 逐条挂到组合的 `webServer` 上，并包一层统一的信任栅栏与
 * 异常兜底。后续里程碑（草稿、切图、入库、筛选、导出）往这个数组里加即可。
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { toolchain } = require('./proc.cjs');
const { readSessionCwd } = require('./session.cjs');
const { ensureLayout, layout, resolveBankRoot, resolveInside, PathEscapeError } = require('./paths.cjs');
const { ensureTemplates } = require('./templates.cjs');
const drafts = require('./drafts.cjs');
const stagingMod = require('./staging.cjs');
const commit = require('./commit.cjs');
const builder = require('./build.cjs');
const itemDelete = require('./delete-items.cjs');
const trashMod = require('./trash.cjs');
const { describeError } = require('./ollama.cjs');
const { polishText, POLISH_PROMPT, DEFAULT_POLISH_MODEL } = require('./polish.cjs');

const { analyzeLayout } = require('./layout.cjs');
const { loadKnowledge } = require('./knowledge.cjs');
const catalog = require('./catalog.cjs');
const texImport = require('./tex-import.cjs');
const { compileProject } = require('./compile.cjs');
const similar = require('./similar.cjs');
const similarCache = require('./similar-cache.cjs');
const metaRules = require('./meta-rules.cjs');
const knowledgeSuggest = require('./knowledge-suggest.cjs');
const knowledgeLib = require('./knowledge.cjs');
const indexerMod = require('./indexer.cjs');
const commitMod = require('./commit.cjs');
const similarMod = require('./similar.cjs');
const draftsMod = require('./drafts.cjs');
const yamlMod = require('./yaml.cjs');
const { writeMetaAtomic } = require('./meta-write.cjs');
const yaml = require('./yaml.cjs');
const { sendJson, sendError, sendMethodNotAllowed, readJsonBody, rejected, sendFile } = require('./util.cjs');

/** 本插件的路由前缀。 */
const PREFIX = '/physics-bank';

/**
 * 宿主接口版本。
 *
 * 客户端的 bundle 刷新页面就更新，而**宿主半边只在插件组合时加载一次**——所以
 * "客户端是新的、宿主还是旧的"是这套架构里会反复出现的情形。宿主把这个版本号与
 * 接口清单一并报给客户端，客户端就能在动手之前发现自己要调的接口不存在，
 * 而不是等某个请求撞出一个看不懂的 405。
 *
 * 加/改宿主路由时 +1。
 */
const HOST_API_VERSION = 4;

/** 解析查询串。 */
function search(req) {
    return new URL(String(req.url), 'http://localhost').searchParams;
}

/** 读一个 JSON 请求体；失败时已写回应答，返回 null。 */
async function body(req, res) {
    const parsed = await readJsonBody(req);
    if (parsed.ok) return parsed.value;
    sendError(res, parsed.status, parsed.code, parsed.message);
    return null;
}

/** 数一个目录里的条目（不存在返回 0）。 */
function countEntries(dir, { filesOnly = false } = {}) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((entry) => (filesOnly ? entry.isFile() : entry.isFile() || entry.isDirectory()))
            .filter((entry) => !entry.name.startsWith('.'))
            .length;
    } catch {
        return 0;
    }
}

/**
 * 建立路由表。
 * @param options.ctx cordis 上下文。
 * @param options.config 归一后的配置。
 * @param options.preview 预览服务。
 * @param options.log 日志函数。
 * @returns {Array<object>} 路由描述数组。
 */
function createRoutes({ ctx, config, preview, ollama, log }) {
    /**
     * 路由表本身（下面那个数组）。
     *
     * 先声明再填充，是因为 `/config` 的处理器要把整张表报给客户端——而它就在这张表里，
     * 直接引用会踩"常量在初始化中"（真实请求会 500）。
     */
    let routeTable = [];

    /** 接口清单：路径 → 允许的方法（/config 用它告诉客户端"宿主有哪些接口"）。 */
    const describeRoutes = () => groupByPath(routeTable).map((entry) => ({
        path: entry.path,
        methods: [...entry.methods.keys()]
    }));

    /** 把路径越界异常翻成 400。 */
    const sendPathError = (res, error) => {
        sendError(res, 400, 'bad-path', error?.message ?? 'path not allowed');
    };

    /** 把草稿仓库的异常翻成 HTTP（不存在的 404，其余 400）。 */
    const sendDraftError = (res, error) => {
        if (!(error instanceof drafts.DraftError)) throw error;
        const status = error.code === 'draft-not-found' ? 404 : 400;
        sendError(res, status, error.code, error.message);
    };

    /**
     * 解析一次请求对应的题库目录。
     * @param sessionId 请求里的会话 id。
     * @returns {{root: string, dirs: object, sessionCwd: string|null}}
     */
    const contextFor = (sessionId) => {
        const sessionCwd = readSessionCwd(ctx, typeof sessionId === 'string' ? sessionId : '');
        const root = resolveBankRoot(config, sessionCwd);
        return { root, dirs: ensureLayout(root), sessionCwd };
    };

    const routes = [
        {
            kind: 'exact',
            path: `${PREFIX}/config`,
            method: 'GET',
            handler: async (req, res) => {
                const sessionId = search(req).get('sessionId') ?? '';
                const sessionCwd = readSessionCwd(ctx, sessionId);
                const root = resolveBankRoot(config, sessionCwd);

                let templates;
                let dirs;
                try {
                    dirs = ensureLayout(root);
                    templates = ensureTemplates(root, config);
                } catch (error) {
                    sendError(res, 500, 'bank-root-unusable', `题库目录不可用：${error?.message ?? error}`, { root });
                    return;
                }

                /**
                 * 首页仪表盘需要的轻量统计：最近入库、今日/本周新增、组卷数、草稿数。
                 * 这些值只从索引与目录算，不读题目正文；索引损坏时返回 0/空，不影响配置读取。
                 */
                let dashboard = { builds: 0, drafts: 0, today: 0, week: 0, recent: [] };
                try {
                    const index = builder.listItems(dirs, {});
                    const items = Array.isArray(index.items) ? index.items : [];
                    const startOfToday = new Date();
                    startOfToday.setHours(0, 0, 0, 0);
                    const todayAt = startOfToday.getTime();
                    const weekAt = Date.now() - 7 * 24 * 60 * 60 * 1000;
                    const timeOf = (value) => {
                        const time = Date.parse(value ?? '');
                        return Number.isFinite(time) ? time : 0;
                    };
                    const daily = Array.from({ length: 7 }, (_unused, index) => {
                        const from = new Date(todayAt);
                        from.setDate(from.getDate() - (6 - index));
                        const fromAt = from.getTime();
                        const to = new Date(fromAt);
                        to.setDate(to.getDate() + 1);
                        const toAt = to.getTime();
                        return items.filter((item) => {
                            const created = timeOf(item.created);
                            return created >= fromAt && created < toAt;
                        }).length;
                    });
                    let recentBuilds = [];
                    try {
                        recentBuilds = fs.readdirSync(dirs.build, { withFileTypes: true })
                            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
                            .map((entry) => {
                                const full = path.join(dirs.build, entry.name);
                                let mtime = 0;
                                try { mtime = fs.statSync(full).mtimeMs; } catch { mtime = 0; }
                                return { name: entry.name, mtime };
                            })
                            .sort((left, right) => right.mtime - left.mtime)
                            .slice(0, 3)
                            .map((entry) => entry.name);
                    } catch {
                        recentBuilds = [];
                    }
                    const draftList = drafts.listDrafts(dirs);
                    dashboard = {
                        builds: countEntries(dirs.build),
                        recentBuilds,
                        drafts: draftList.length,
                        pendingDrafts: draftList.filter((draft) => draft.committed === null || draft.committed === undefined).length,
                        today: items.filter((item) => timeOf(item.created) >= todayAt).length,
                        week: items.filter((item) => timeOf(item.created) >= weekAt).length,
                        daily,
                        recent: [...items]
                            .sort((left, right) => timeOf(right.updated) - timeOf(left.updated))
                            .slice(0, 5)
                            .map((item) => ({
                                id: item.id,
                                type: item.type ?? '',
                                source: item.source ?? '',
                                track: item.track ?? '',
                                created: item.created ?? null,
                                updated: item.updated ?? null,
                                excerpt: String(item.excerpt ?? '').slice(0, 100)
                            }))
                    };
                } catch {
                    // 索引坏了：仪表盘数字退回 0，但 /config 仍可打开设置页
                }

                sendJson(res, 200, {
                    ok: true,
                    config: {
                        bankRoot: config.bankRoot,
                        followSessionWorkspace: config.followSessionWorkspace === true,
                        preview: {
                            dpi: config.preview.dpi,
                            timeoutMs: config.preview.timeoutMs,
                            cacheSize: config.preview.cacheSize,
                            maxAgeDays: config.preview.maxAgeDays
                        },
                        build: { outDir: config.build.outDir, printAnswer: config.build.printAnswer === true },
                        ocr: {
                            provider: config.ocr.provider,
                            model: config.ocr.model,
                            polishPrompt: POLISH_PROMPT,
                            polishModel: DEFAULT_POLISH_MODEL
                        }
                    },
                    sessionId: sessionId === '' ? null : sessionId,
                    sessionCwd,
                    resolvedRoot: root,
                    host: {
                        version: HOST_API_VERSION,
                        routes: describeRoutes()
                    },
                    toolchain: toolchain(),
                    templates: {
                        ok: templates.ok,
                        dir: templates.dir,
                        missing: templates.missing,
                        synced: templates.synced,
                        sources: templates.sources
                    },
                    stats: {
                        bank: countEntries(dirs.bank),
                        ...dashboard,
                        // 预览缓存占用：让"临时文件"这件事在面板上可见
                        preview: preview.cacheStats(sessionCwd)
                    }
                });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/preview`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;

                const { root, dirs, sessionCwd } = contextFor(parsed.sessionId);

                // 题图目录：编译时要软链进预览工程，否则 \includegraphics 找不到图。
                //
                // 由**宿主**按草稿 id 定位，而不是让客户端传路径——草稿 id 本身就是白名单
                // （d- + 8 位十六进制），拼出来的路径不可能越界，客户端也不必知道目录布局。
                let figsDir = null;
                if (typeof parsed.draftId === 'string' && drafts.isDraftId(parsed.draftId)) {
                    figsDir = path.join(dirs.drafts, parsed.draftId, 'fig');
                } else if (typeof parsed.figsRelative === 'string' && parsed.figsRelative !== '') {
                    // 兜底：显式给相对路径（将来预览已入库的题目时会用到 bank/<id>/fig）
                    try {
                        figsDir = resolveInside(root, parsed.figsRelative);
                    } catch (error) {
                        if (error instanceof PathEscapeError) {
                            sendPathError(res, error);
                            return;
                        }
                        throw error;
                    }
                }

                const result = await preview.preview({
                    tex: parsed.tex,
                    title: typeof parsed.title === 'string' ? parsed.title : '',
                    sessionCwd,
                    figsDir,
                    force: parsed.force === true,
                    // 草稿 id 用来给交叉引用留"种子"：内容没长大时省掉一遍编译。
                    draftId: typeof parsed.draftId === 'string' ? parsed.draftId : null
                });

                if (result.ok === false && typeof result.code === 'string' && result.code.endsWith('-missing')) {
                    log(`预览不可用（${result.code}）：${result.message}`);
                }

                // 编译失败是**预期结果**，不是 HTTP 错误：原样交给面板渲染。
                sendJson(res, 200, result);
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/preview/clean`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { sessionCwd } = contextFor(parsed.sessionId);
                const result = preview.clean(sessionCwd, { keep: parsed.keep });
                sendJson(res, 200, { ok: true, ...result });
            }
        },
        // —— 草稿：编辑态的落盘与恢复（M2） ——
        {
            kind: 'exact',
            path: `${PREFIX}/draft`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const draft = drafts.createDraft(dirs, {
                    source: parsed.source,
                    tex: typeof parsed.tex === 'string' ? parsed.tex : ''
                });
                sendJson(res, 200, { ok: true, draft });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/draft`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    const draft = drafts.readDraft(dirs, params.get('id'));
                    if (draft === null) {
                        sendError(res, 404, 'draft-not-found', `草稿不存在：${params.get('id') ?? ''}`);
                        return;
                    }
                    sendJson(res, 200, { ok: true, draft });
                } catch (error) {
                    sendDraftError(res, error);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/draft/save`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const draft = drafts.saveDraft(dirs, parsed.id, {
                        tex: parsed.tex,
                        title: parsed.title,
                        meta: parsed.meta,
                        // 正文宽度标定：跟着草稿走，同一来源的截图不用重复标
                        calibration: parsed.calibration
                    });
                    sendJson(res, 200, { ok: true, draft });
                } catch (error) {
                    sendDraftError(res, error);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/draft/source`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const draft = drafts.saveSource(dirs, parsed.id, {
                        data: parsed.data,
                        name: parsed.name,
                        kind: parsed.kind
                    });
                    sendJson(res, 200, { ok: true, draft });
                } catch (error) {
                    sendDraftError(res, error);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/draft/figs`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    // 整批替换：顺序即编号，重排/删除都由这一次调用表达。
                    const draft = drafts.saveFigures(dirs, parsed.id, parsed.figures);
                    sendJson(res, 200, { ok: true, draft });
                } catch (error) {
                    sendDraftError(res, error);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/draft`,
            method: 'DELETE',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    const removed = drafts.deleteDraft(dirs, params.get('id'));
                    if (!removed) {
                        sendError(res, 404, 'draft-not-found', `草稿不存在：${params.get('id') ?? ''}`);
                        return;
                    }
                    sendJson(res, 200, { ok: true, removed: params.get('id') });
                } catch (error) {
                    sendDraftError(res, error);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/commit`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const draft = drafts.readDraft(dirs, parsed.id);
                    if (draft === null) {
                        sendError(res, 404, 'draft-not-found', `草稿不存在：${parsed.id ?? ''}`);
                        return;
                    }
                    const overwriteTarget = typeof parsed.overwriteTarget === 'string' ? parsed.overwriteTarget : null;
                    const appendSource = parsed.appendSource === true;
                    const result = await commit.commit(dirs, draft, { overwriteTarget, appendSource });

                    // 在草稿上留个"已入库"标记：界面据此禁用按钮并显示编号
                    const saved = drafts.saveDraft(dirs, draft.id, {
                        committed: { id: result.id, at: new Date().toISOString() }
                    });
                    sendJson(res, 200, { ok: true, ...result, draft: saved });
                } catch (error) {
                    if (error instanceof commit.CommitError) {
                        sendError(res, 400, error.code, error.message);
                        return;
                    }
                    throw error;
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/items`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    const result = builder.listItems(dirs, {
                        q: params.get('q') ?? '',
                        tags: params.get('tags') ?? '',
                        boards: params.get('boards') ?? '',
                        types: params.get('types') ?? '',
                        sources: params.get('sources') ?? '',
                        ids: params.get('ids') ?? '',
                        knowledge: params.get('knowledge') ?? '',
                        knowledgeGroups: params.get('knowledgeGroups') ?? '',
                        catalog: params.get('catalog') ?? '',
                        tracks: params.get('tracks') ?? '',
                        stages: params.get('stages') ?? '',
                        difficulties: params.get('difficulties') ?? '',
                        kinds: params.get('kinds') ?? '',
                        reviews: params.get('reviews') ?? '',
                        answerSources: params.get('answerSources') ?? '',
                        // 服务端分页：不传就照旧返回全部（老客户端/测试桩兼容）
                        page: params.get('page') ?? undefined,
                        pageSize: params.get('pageSize') ?? undefined
                    });
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'index-unreadable', `索引读不出来：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/items/update`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const ids = Array.isArray(parsed.ids)
                    ? parsed.ids.filter((id) => typeof id === 'string' && id !== '')
                    : [];
                if (ids.length === 0) {
                    sendError(res, 400, 'bad-request', '至少要给一个题目编号（ids）');
                    return;
                }
                if (parsed.patch === null || typeof parsed.patch !== 'object' || Array.isArray(parsed.patch)) {
                    sendError(res, 400, 'bad-request', 'patch 必须是对象');
                    return;
                }
                try {
                    // 只改元数据（绝不碰 q.tex 与题图）；改完重算指纹并重建索引
                    const result = builder.updateItems(dirs, { ids, patch: parsed.patch });
                    log(`批量改元数据 ${result.updated.length} 题`);
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'update-failed', `改元数据失败：${error?.message ?? error}`);
                }
            }
        },
        {
            // 替换单张题图：把框选裁出的 PNG 覆盖到 bank/<id>/<file>（或草稿对应目录）。
            // 只换字节、不碰 q.tex / meta.yml —— 对齐环境与 width 由 tex 保持原样，
            // 前端在"确认"时才调用本接口，取消/关闭不会触发。
            kind: 'exact',
            path: `${PREFIX}/items/figure`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const id = String(parsed.id ?? '');
                const file = String(parsed.file ?? '');
                // id 必须是裸目录名（题库编号 / 草稿 id 都是 basename），杜绝 .. 与分隔符。
                if (id === '' || id !== path.basename(id) || id === '.' || id === '..') {
                    sendError(res, 400, 'bad-id', '题目编号不合法'); return;
                }
                // file 形如 fig/q1.png：只许 fig/ 下的一层图片文件名。
                if (!/^fig\/[A-Za-z0-9_.\-]+\.(png|jpe?g|webp)$/i.test(file)) {
                    sendError(res, 400, 'bad-file', '题图文件名不合法'); return;
                }
                const raw = String(parsed.data ?? '').replace(/^data:[^,]+,/, '');
                if (raw === '') { sendError(res, 400, 'bad-data', '缺少图片数据'); return; }
                if (!/^[A-Za-z0-9+/=\s]*$/.test(raw)) { sendError(res, 400, 'bad-data', '图片数据不是合法的 base64'); return; }
                const buffer = Buffer.from(raw, 'base64');
                if (buffer.length === 0 || buffer.length > 24 * 1024 * 1024) {
                    sendError(res, 400, 'bad-data', '图片为空或超过 24MB'); return;
                }
                const scope = parsed.scope === 'drafts' ? 'drafts' : 'bank';
                const { dirs } = contextFor(parsed.sessionId);
                const base = scope === 'drafts' ? dirs.drafts : dirs.bank;
                // resolveInside 只做越界校验：它内部 realpath 会把"尚不存在的新文件"
                // 解析到最近的父目录，返回值不能直接拿来拼目标文件名。
                let safeDir;
                try {
                    safeDir = resolveInside(base, id, 'fig');
                } catch (error) {
                    if (error instanceof PathEscapeError) { sendPathError(res, error); return; }
                    throw error;
                }
                const fileName = path.basename(file); // file 已限定 fig/xxx.png
                const target = path.join(safeDir, fileName);
                try {
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
                    fs.writeFileSync(temp, buffer);
                    fs.renameSync(temp, target);
                    log(`替换题图 ${scope}/${id}/${file}（${buffer.length} 字节）`);
                    sendJson(res, 200, { ok: true, scope, id, file, bytes: buffer.length });
                } catch (error) {
                    sendError(res, 500, 'write-failed', `写入题图失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/trash`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                const result = trashMod.listTrash(dirs);
                sendJson(res, 200, { ok: true, ...result });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/trash/restore`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const ids = Array.isArray(parsed.trashIds) ? parsed.trashIds : (typeof parsed.trashId === 'string' ? [parsed.trashId] : []);
                if (ids.length === 0) { sendError(res, 400, 'bad-request', '至少给一个回收站条目'); return; }
                const result = trashMod.restoreTrash(dirs, ids);
                sendJson(res, 200, { ok: true, ...result });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/trash/purge`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const ids = Array.isArray(parsed.trashIds) ? parsed.trashIds : (typeof parsed.trashId === 'string' ? [parsed.trashId] : []);
                if (ids.length === 0) { sendError(res, 400, 'bad-request', '至少给一个回收站条目'); return; }
                const result = trashMod.purgeTrash(dirs, ids);
                sendJson(res, 200, { ok: true, ...result });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/items/delete`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const ids = Array.isArray(parsed.ids) ? parsed.ids : (typeof parsed.id === 'string' ? [parsed.id] : []);
                if (ids.length === 0) { sendError(res, 400, 'bad-request', '至少给一个题目编号'); return; }
                try {
                    const result = itemDelete.deleteItems(dirs, ids);
                    log(`删除题目 ${result.removed.length} 道（${result.trash}）`);
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'delete-failed', `删除题目失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/items/derived`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const result = builder.updateDerived(dirs, {
                        ids: Array.isArray(parsed.ids) ? parsed.ids : [],
                        figs: Array.isArray(parsed.figs) ? parsed.figs : [],
                        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
                        answer: typeof parsed.answer === 'string' ? parsed.answer : '',
                        analysis: typeof parsed.analysis === 'string' ? parsed.analysis : ''
                    });
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'derived-failed', `同步题图派生元数据失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/items/rebuild`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const index = indexerMod.rebuildIndex(dirs);
                    log(`重建索引 ${index.items?.length ?? 0} 题`);
                    sendJson(res, 200, { ok: true, items: index.items?.length ?? 0 });
                } catch (error) {
                    sendError(res, 500, 'rebuild-failed', `重建索引失败：${error?.message ?? error}`);
                }
            }
        },
        {
            /**
             * 按需取"某个 tex 文件的各段正文"。
             *
             * 为什么单独一个接口：扫描结果为了轻量**不带 body**（一个目录可能上千段），
             * 而判重要用正文。所以选中某个文件时再单独取这个文件的正文。
             */
            kind: 'exact',
            path: `${PREFIX}/tex/file-bodies`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const rawFile = typeof parsed.file === 'string' ? parsed.file : '';
                    // `file` 可能只是文件名（扫描结果里 file=name、path=绝对路径）→ 相对路径时按 dir 解析
                    const file = rawFile === ''
                        ? ''
                        : (path.isAbsolute(rawFile) ? rawFile : path.resolve(String(parsed.dir ?? '.'), rawFile));
                    if (file === '' || !fs.existsSync(file)) {
                        sendError(res, 400, 'file-missing', '找不到这个 tex 文件');
                        return;
                    }
                    const text = fs.readFileSync(file, 'utf8');
                    // ⚠️ splitSegments 的返回项**没有 index**：用数组下标（与扫描结果里的 index 一致）
                    const segments = texImport.splitSegments(text).map((segment, order) => ({
                        index: typeof segment.index === 'number' ? segment.index : order,
                        body: segment.body
                    }));

                    /**
                     * TeX 导入卡的预览图（与一键入库同构）。
                     * 扫描结果只带 figures 元数据、不带 assets，前端曾把每张图都误报成"图 N 缺失"。
                     * 这里把源 tex 里 found 的 \includegraphics 转成 PNG，落到 drafts 下隔离的
                     * tex-preview-<hash>/fig/qN.png，并给每个 segment 附上 assets + assetRoot，
                     * 前端即可按 scope=drafts 预览真图（缺图仍如实报告，不静默造图）。
                     * 不写 bank/、不改题库真源；hash 由文件绝对路径决定，同一文件反复打开都覆盖同一处。
                     */
                    // 原始扫描根（上传树根 / 本机扫描目录）：单文件重扫时沿用它建图片索引，
                    // 否则只索引 tex 所在目录，兄弟备份目录里的图会全部判成缺失。
                    let imageRoot = null;
                    const rawScanDir = typeof parsed.dir === 'string' ? parsed.dir.trim() : '';
                    if (rawScanDir !== '') {
                        try {
                            const absScanDir = path.resolve(rawScanDir);
                            if (fs.statSync(absScanDir).isDirectory()) {
                                const relToRoot = path.relative(absScanDir, file);
                                if (relToRoot !== '' && !relToRoot.startsWith('..') && !path.isAbsolute(relToRoot)) {
                                    imageRoot = absScanDir;
                                }
                            }
                        } catch { /* 扫描根无效 → 退回 tex 所在目录 */ }
                    }
                    let previewAssetRoot = null;
                    try {
                        const scan = texImport.scanRequest(dirs, imageRoot === null ? { dir: file } : { dir: file, imageRoot });
                        const parsedFile = scan.files?.[0]?.full;
                        if (parsedFile) {
                            const hash = require('node:crypto').createHash('sha1').update(file).digest('hex').slice(0, 16);
                            previewAssetRoot = `tex-preview-${hash}`;
                            const previewDir = path.join(dirs.drafts, previewAssetRoot, 'fig');
                            fs.mkdirSync(previewDir, { recursive: true });
                            const assetsByIndex = new Map();
                            // ⚠️ slot 必须跨段全局递增：所有段落共用同一个 tex-preview-<hash>/fig/ 目录，
                            // 每段都从 q1.png 开始会互相覆盖，导致所有题卡渲染出同一张图（2026-12-13 实测）。
                            // 文件名只用于取图，前端按各段 assets 数组下标对应 ［图 N］，全局唯一不影响下标映射。
                            let previewSlot = 0;
                            for (const seg of (parsedFile.segments ?? [])) {
                                const assets = [];
                                for (const graphic of (seg.graphics ?? [])) {
                                    if (graphic.found !== true || typeof graphic.path !== 'string') continue;
                                    const converted = texImport.convertToPng(graphic.path, { pythonConfigured: config.layout?.python });
                                    if (converted.ok !== true || !converted.buffer) continue;
                                    previewSlot += 1;
                                    const rel = `fig/q${previewSlot}.png`;
                                    fs.writeFileSync(path.join(path.dirname(previewDir), rel), converted.buffer);
                                    assets.push({ file: rel, widthCm: Number.isFinite(graphic.widthCm) ? graphic.widthCm : null });
                                }
                                assetsByIndex.set(seg.index, assets);
                            }
                            for (const segment of segments) {
                                const assets = assetsByIndex.get(segment.index);
                                if (assets !== undefined) {
                                    segment.assets = assets;
                                    segment.assetRoot = previewAssetRoot;
                                }
                            }
                        }
                    } catch (previewError) {
                        // 预览图准备失败不能挡住判重：正文照常返回，卡片退回"图 N 缺失"提示。
                        log(`TeX 预览图准备失败（${path.basename(file)}）：${previewError?.message ?? previewError}`);
                    }
                    sendJson(res, 200, { ok: true, segments });
                } catch (error) {
                    sendError(res, 500, 'file-bodies-failed', `读取文件失败：${error?.message ?? error}`);
                }
            }
        },
        {
            /**
             * 相似度判重：给一批"候选片段"，回到题库里找**已经入库的那一道**。
             *
             * 采集卡拆题后、TeX 导入卡扫描后，在"存入草稿箱"之前用它提示
             * 「这道题已经在题库里了（PHY-…，相似度 0.97）」。
             * 与 `commit` 的指纹不同：那是精确判重，这里是"很像"（用户口径 ≥ 90%）。
             */
            kind: 'exact',
            path: `${PREFIX}/similar`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const candidates = Array.isArray(parsed.items) ? parsed.items : [];
                    /**
                     * 题库语料：走**磁盘缓存**（`_similar-cache.json`，只比 mtime/体积）。
                     * 早先每次都把全库 q.tex 读一遍：1314 条约 240ms，到 1 万条就是 1.8s+，
                     * 而这段在"选一个 tex 文件"时就会触发 —— 缓存后只剩"变过的那些"要读盘。
                     */
                    const { corpus, stats: cacheStats } = similarCache.loadCorpus(dirs.root, dirs.bank);
                    log(`判重语料 ${cacheStats.items} 条（缓存命中 ${cacheStats.hits} / 重算 ${cacheStats.misses}，${cacheStats.ms}ms）`);
                    const matches = similar.matchCandidates(candidates, corpus.map((entry) => ({ id: entry.id, grams: entry.grams })), {
                        threshold: typeof parsed.threshold === 'number' ? parsed.threshold : 0.8,
                        limit: typeof parsed.limit === 'number' ? parsed.limit : 3
                    });
                    /**
                     * 顺带把命中题的"卡片信息"带回去（类型/标签/配图清单）。
                     * 悬停卡要长得像真题卡：有 chip、**也有图**（图要靠 assets 拼 URL）。
                     */
                    const ids = new Set(Object.values(matches).flat().map((hit) => hit.id));
                    const items = {};
                    for (const id of ids) {
                        const metaFile = path.join(dirs.bank, id, 'meta.yml');
                        if (!fs.existsSync(metaFile)) continue;
                        const meta = yaml.parseMeta(fs.readFileSync(metaFile, 'utf8'));
                        items[id] = {
                            id,
                            type: meta.type ?? '',
                            track: meta.track ?? '',
                            difficulty: meta.difficulty ?? null,
                            tags: Array.isArray(meta.tags) ? meta.tags : [],
                            assets: (Array.isArray(meta.assets) ? meta.assets : []).map((entry) => ({
                                file: String(entry?.file ?? ''),
                                // 与 indexer 同口径：null/缺失不转成 0（否则悬停卡按 width:0cm 渲染）
                                widthCm: entry?.widthCm === null || entry?.widthCm === undefined || !(Number(entry.widthCm) > 0)
                                    ? null
                                    : Number(entry.widthCm)
                            })),
                            figs: Array.isArray(meta.figs) ? meta.figs : []
                        };
                    }
                    sendJson(res, 200, { ok: true, matches, items, corpus: corpus.length });
                } catch (error) {
                    sendError(res, 500, 'similar-failed', `相似度判重失败：${error?.message ?? error}`);
                }
            }
        },
        {
            /**
             * **一键自动导入**（TeX 导入卡里的「自动导入」）。
             *
             * 把工具链里那四步串起来（与 `tools/auto-import.cjs` 同一套模块）：
             *   ① 扫描目标文件 → 相似度去重（阈值由界面传，默认 0.8）→ 找出"新题"；
             *      `overwrite: true` 时，判重命中的题不跳过，记入覆盖目标（段号 → 命中 id）；
             *      `indices: number[]` 可选，只处理这些段（尊重用户在题段的勾选）；不传则处理全文；
             *   ② 逐题入库：新题普通入库；覆盖题带 overwriteTarget 提交（复用原 id、保留人工 meta）；
             *      commit 自带精确指纹去重，`skipIndex` 省 O(n²)；
             *   ③ 元数据：仅对新题写板块/轨道/复核 + 题型规则 + 阶段 + 种类；
             *      覆盖题跳过这步，避免把老师人工标注冲掉；
             *   ④ 知识点：**关键词建议**（仅新题；无模型兜底，见 tools/knowledge-*）；
             *   最后统一重建一次索引。
             *
             * `dry: true` 只算不写，返回"将导入几条/覆盖几条/跳过几条"。
             */
            kind: 'exact',
            path: `${PREFIX}/tex/auto-import`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const threshold = typeof parsed.threshold === 'number' ? parsed.threshold : 0.8;
                    // 覆盖开关：勾选时，判重命中的题不再"跳过"，而是带 overwriteTarget 覆盖写入。
                    // 不勾选时维持原行为（重复段直接剔除）。
                    const overwrite = parsed.overwrite === true;
                    const stageForce = typeof parsed.stage === 'string' ? parsed.stage : '';
                    // 轨道由界面传入：normalizeMeta 内部把 track 写死为 TRACK('高考')，
                    // 所以这里在 normalize 之后按用户选择覆盖，避免一键自动导入丢失轨道。
                    const trackForce = typeof parsed.track === 'string' ? parsed.track : '';
                    const dry = parsed.dry === true;
                    const scan = texImport.scanRequest(dirs, {
                        dir: typeof parsed.dir === 'string' ? parsed.dir : parsed.file,
                        uploads: Array.isArray(parsed.uploads) ? parsed.uploads : undefined
                    });
                    const requestedFile = typeof parsed.file === 'string' ? parsed.file.trim() : '';
                    const target = requestedFile === ''
                        ? scan.files[0]
                        : (scan.files.find((file) => file.rel === requestedFile)
                            ?? scan.files.find((file) => file.path === requestedFile)
                            ?? scan.files.find((file) => file.file === requestedFile));
                    if (target === undefined) {
                        sendJson(res, 400, { ok: false, message: requestedFile === '' ? '没有解析到题目片段' : '找不到所选 TeX 文件，请重新扫描后再试' });
                        return;
                    }

                    // ① 语料（走缓存）+ 找出"新题"
                    const { corpus } = similarCache.loadCorpus(dirs.root, dirs.bank);
                    const gramsCorpus = corpus.map((entry) => ({ id: entry.id, grams: entry.grams }));
                    const segments = texImport.splitSegments(fs.readFileSync(target.path ?? target.file, 'utf8'));
                    const fresh = [];
                    /**
                     * 覆盖目标：段内 index → 命中题 id。
                     * 判重时同时记住最高分的 id；勾选覆盖时，重复段不再剔除，而是记到这里，
                     * 后面建草稿后带 overwriteTarget 走 commit（复用原 id、保留人工 meta）。
                     */
                    const overwriteTargets = new Map();
                    /**
                     * 图一致性护栏：相似度高说明是同一题，就该"要么都有图、要么都没有图"。
                     * 若新段引用了图却没找到（上传时只选了 tex、没带 fig），绝不能用这份无图内容
                     * 去覆盖一个本来有图的题——否则会把人家的图覆盖没（2026-12-15 实测踩坑）。
                     * 这种段不进覆盖目标，记入 figureMissing 并在结果里如实报出。
                     */
                    const figureMissing = [];
                    const bankIndexItems = indexerMod.ensureIndex(dirs).items ?? [];
                    const targetHasFigure = (id) => {
                        const item = bankIndexItems.find((entry) => entry.id === id);
                        return item && (Array.isArray(item.assets) ? item.assets.length > 0 : (Array.isArray(item.figs) && item.figs.length > 0));
                    };
                    // 勾选范围：前端按需传 indices（段号数组）。只处理这些段；不传时处理全文（原行为）。
                    // 段号与 importTexToDrafts 返回的 item.index 同源，均为数组下标。
                    const selectedIndices = Array.isArray(parsed.indices) && parsed.indices.length > 0
                        ? new Set(parsed.indices.map((value) => Number(value))) : null;
                    let considered = 0;
                    for (const [order, segment] of segments.entries()) {
                        const segIndex = target.full?.segments?.[order]?.index ?? order;
                        if (selectedIndices && !selectedIndices.has(segIndex)) continue;
                        considered += 1;
                        const grams = similarMod.shingles(similarMod.normalizeForSimilarity(segment.body ?? ''));
                        let best = 0;
                        let bestId = '';
                        for (const entry of gramsCorpus) {
                            let shared = 0;
                            for (const gram of grams) if (entry.grams.has(gram)) shared += 1;
                            const score = grams.size === 0 ? 0 : shared / (grams.size + entry.grams.size - shared);
                            if (score > best) { best = score; bestId = entry.id; }
                        }
                        if (best < threshold) fresh.push(segIndex);
                        else if (overwrite && bestId !== '') {
                            // 覆盖前先查图一致性：新段缺图 + 目标题有图 → 拒绝覆盖，报出来让用户补图重来。
                            const graphics = target.full?.segments?.[order]?.graphics ?? [];
                            const missingFigure = graphics.some((graphic) => graphic.found !== true);
                            if (missingFigure && targetHasFigure(bestId)) {
                                figureMissing.push(segIndex);
                            } else {
                                overwriteTargets.set(segIndex, bestId);
                            }
                        }
                    }
                    // 建草稿的段号 = 新题 + 需覆盖的重复题（合并、去重，保持原出现顺序）
                    const importIndices = [...new Set([...fresh, ...overwriteTargets.keys()])];
                    if (dry) {
                        sendJson(res, 200, {
                            ok: true, dry: true, file: target.file, total: considered,
                            fresh: fresh.length, overwrite: overwriteTargets.size,
                            figureMissing: figureMissing.length,
                            duplicate: considered - fresh.length - overwriteTargets.size
                        });
                        return;
                    }
                    if (importIndices.length === 0) {
                        sendJson(res, 200, { ok: true, file: target.file, total: considered, fresh: 0, duplicate: considered, figureMissing: figureMissing.length, created: 0, committed: 0, overwritten: 0, failed: 0, knowledge: 0 });
                        return;
                    }

                    // ② 导入 + 入库（跳过中间索引重建）
                    const out = texImport.importTexToDrafts(dirs, {
                        scan: target.full,
                        indices: importIndices,
                        meta: { source: String(target.file).replace(/\.tex$/, '') },
                        draftsModule: draftsMod
                    });
                    const knowledgePoints = (knowledgeLib.loadKnowledge(dirs.root).points ?? []);
                    // —— 暂存模式：先临时入库为 STG 批次，等待用户在编辑确认框逐题确认后再正式入库 ——
                    if (parsed.staging === true) {
                        const draftIds = [];
                        const overwriteByDraft = {};
                        for (const item of out.created ?? []) {
                            const draft = draftsMod.readDraft(dirs, item.id);
                            if (!draft) continue;
                            const overwriteTarget = overwriteTargets.get(item.index) ?? null;
                            try {
                                const meta = draft.meta && typeof draft.meta === 'object' ? draft.meta : {};
                                const sourceHeading = typeof item.heading === 'string' ? item.heading : '';
                                const { next } = metaRules.normalizeMeta(meta, draft.tex ?? '', { stageForce, heading: sourceHeading });
                                if (trackForce !== '') next.track = trackForce;
                                const suggested = knowledgeSuggest.suggestKnowledge(draft.tex ?? '', draft.meta?.source ?? '', knowledgePoints);
                                if (suggested.length > 0) next.knowledge = suggested;
                                draftsMod.saveDraft(dirs, item.id, { meta: next });
                            } catch { /* 保留原 meta */ }
                            draftIds.push(item.id);
                            if (overwriteTarget) overwriteByDraft[item.id] = overwriteTarget;
                        }
                        const staged = stagingMod.createBatch(dirs, {
                            source: { kind: 'tex', name: target.file },
                            draftIds,
                            overwriteByDraft
                        });
                        for (const draftId of draftIds) {
                            try { draftsMod.deleteDraft(dirs, draftId); } catch { /* ignore */ }
                            try { fs.rmSync(path.join(dirs.drafts, draftId), { recursive: true, force: true }); } catch { /* ignore */ }
                        }
                        log(`TeX 自动导入→暂存 ${target.file}: 处理 ${considered}，暂存 ${staged.batch.items.length} 条`);
                        sendJson(res, 200, {
                            ok: true,
                            staged: true,
                            file: target.file,
                            total: considered,
                            fresh: fresh.length,
                            duplicate: considered - fresh.length - overwriteTargets.size,
                            figureMissing: figureMissing.length,
                            draftCount: draftIds.length,
                            batch: staged.batch,
                            items: staged.items.map((item) => stagingMod.itemFull(item, staged.batch))
                        });
                        return;
                    }
                    let committed = 0;
                    let overwritten = 0;
                    const committedIds = [];
                    let duplicate = 0;
                    let failed = 0;
                    let knowledge = 0;
                    for (const item of out.created ?? []) {
                        try {
                            // 该段命中的覆盖目标（null = 新题，走普通入库）
                            const overwriteTarget = overwriteTargets.get(item.index) ?? null;
                            let result;
                            try {
                                const canonicalId = await canonicalizeTexDraft(dirs, draftsMod.readDraft(dirs, item.id), req, parsed.sessionId);
                                if (canonicalId) {
                                    const response = await fetch(`http://${req.headers.host || '127.0.0.1'}/physics-bank-v2/intake/commit`, {
                                        method: 'POST', headers: { 'content-type': 'application/json', cookie: req.headers.cookie || '' },
                                        body: JSON.stringify({ sessionId: parsed.sessionId, draftId: canonicalId, options: { deleteDraft: true, overwriteTarget, appendSource: true } })
                                    });
                                    result = await response.json().catch(() => ({}));
                                    if (!response.ok || result.ok !== true) throw new Error(result.message || 'canonical commit failed');
                                    item.id = canonicalId;
                                }
                            } catch { result = null; }
                            if (!result) result = await commitMod.commit(dirs, draftsMod.readDraft(dirs, item.id), { skipIndex: true, overwriteTarget, appendSource: overwriteTarget !== null });
                            if (result.duplicate === true) { duplicate += 1; continue; }
                            committedIds.push(result.id);
                            if (result.overwritten === true) {
                                // 覆盖写入已由 commitInner 保留人工 meta（知识点/轨道/阶段/难度/标签/来源/答案等），
                                // 绝不能再跑下面的 normalizeMeta/知识点建议——那会把老师批注冲掉。
                                overwritten += 1;
                            } else {
                                committed += 1;
                                // ③ 元数据 + ④ 关键词知识点（同一个事务里写完，避免中间态被人读到）
                                const metaFile = path.join(dirs.bank, result.id, 'meta.yml');
                                const texFile = path.join(dirs.bank, result.id, 'q.tex');
                                const meta = yamlMod.parseMeta(fs.readFileSync(metaFile, 'utf8'));
                                const tex = fs.readFileSync(texFile, 'utf8');
                                // 题型优先取源文件的 \section 标题（importTexToDrafts 已把它写进草稿 meta.heading），
                                // 没标题时再由 detectType 按字段/题干判定。
                                const sourceHeading = typeof item.heading === 'string' ? item.heading : '';
                                const { next } = metaRules.normalizeMeta(meta, tex, { stageForce, heading: sourceHeading });
                                if (trackForce !== '') next.track = trackForce;
                                const suggested = knowledgeSuggest.suggestKnowledge(tex, meta.source, knowledgePoints);
                                if (suggested.length > 0) { next.knowledge = suggested; knowledge += 1; }
                                writeMetaAtomic(path.dirname(metaFile), yamlMod.dumpMeta(next));
                            }
                            // 入库后草稿就没用了（题库已自包含，覆盖题同样清理）
                            try { fs.rmSync(path.join(dirs.drafts, item.id), { recursive: true, force: true }); } catch { /* 无所谓 */ }
                        } catch (error) {
                            failed += 1;
                        }
                    }
                    // M1 · CR-01：批量入库改为增量 upsert（不再全量重建），再取一次当前视图返回题数
                    indexerMod.applyIndexDelta(dirs, { upsert: committedIds });
                    const index = indexerMod.ensureIndex(dirs);
                    log(`自动导入 ${target.file}: 处理 ${considered}，新 ${fresh.length}，入库 ${committed}，覆盖 ${overwritten}，重复跳过 ${duplicate}，图不一致跳过 ${figureMissing.length}，失败 ${failed}`);
                    sendJson(res, 200, {
                        ok: true,
                        file: target.file,
                        total: considered,
                        fresh: fresh.length,
                        duplicate: considered - fresh.length - overwriteTargets.size,
                        figureMissing: figureMissing.length,
                        created: (out.created ?? []).length,
                        committed,
                        overwritten,
                        duplicateCommitted: duplicate,
                        failed,
                        knowledge,
                        index: index.items.length
                    });
                } catch (error) {
                    sendError(res, 500, 'auto-import-failed', `自动导入失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/build`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const result = builder.build(dirs, config, {
                        ids: Array.isArray(parsed.ids) ? parsed.ids : [],
                        title: typeof parsed.title === 'string' ? parsed.title : '物理题库导出',
                        printAnswer: parsed.printAnswer === true,
                        groupBy: typeof parsed.groupBy === 'string' ? parsed.groupBy : 'none',
                        template: typeof parsed.template === 'string' && parsed.template !== '' ? parsed.template : 'guaExam',
                        paperInfo: typeof parsed.paperInfo === 'string' ? parsed.paperInfo : ''
                    });
                    log(`导出 ${result.count} 题到 ${result.outDir}`);
                    /**
                     * 导出后仅编译 PDF（可选，可关）：
                     *   - `compile`：把工程编译成 PDF（xelatex **两遍**，之后清理中间文件）；
                     * 编译失败**不算导出失败**（文件已经产出了），如实把日志尾部带回去。
                     * 导出完成后结果面板只提供「下载 PDF」「下载工程 ZIP」，不再打开文件夹。
                     */
                    let compile = null;
                    if (parsed.compile === true) {
                        compile = await compileProject({
                            outDir: result.outDir,
                            mainTex: path.basename(result.mainTex),
                            passes: 2,
                            clean: parsed.clean !== false
                        });
                    }
                    // 浏览器下载所需相对路径（相对题库根；前端走 storage/files/download 取走 PDF / 工程 ZIP）
                    const toPosix = (p) => path.relative(dirs.root, p).split(path.sep).join('/');
                    const outRel = toPosix(result.outDir);
                    const pdfRel = compile?.ok === true && compile.pdfPath && fs.existsSync(compile.pdfPath)
                        ? toPosix(compile.pdfPath)
                        : null;
                    sendJson(res, 200, { ok: true, ...result, compile, outRel, pdfRel });
                } catch (error) {
                    if (error instanceof builder.BuildError) {
                        sendError(res, 400, error.code, error.message);
                        return;
                    }
                    throw error;
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/selection/resolve`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const mode = ['ids', 'filter', 'paper'].includes(parsed.mode)
                        ? parsed.mode
                        : (parsed.paperId ? 'paper' : parsed.filter && typeof parsed.filter === 'object' ? 'filter' : 'ids');
                    const result = builder.resolveSelection(dirs, {
                        mode,
                        ids: Array.isArray(parsed.ids) ? parsed.ids : [],
                        filter: parsed.filter && typeof parsed.filter === 'object' && !Array.isArray(parsed.filter) ? parsed.filter : {},
                        paperId: typeof parsed.paperId === 'string' ? parsed.paperId : '',
                        countOnly: parsed.countOnly === true
                    });
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'resolve-failed', `解析选择集失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/item-texts`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                const ids = Array.isArray(parsed.ids) ? parsed.ids.slice(0, 200) : [];
                try {
                    const result = builder.readItemTexts(dirs, ids);
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    sendError(res, 500, 'read-failed', `读取片段失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/report`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);

                // 浏览器侧的事实（例如"宿主渲染器为什么拿不到"）在宿主这边看不见，
                // 而我又没法登录应用去读界面。所以让客户端把它写到题库根下的一个文件里——
                // 那个文件用普通文件读取就能看，排查不必再靠"把弹窗文字复制给我"。
                const file = path.join(dirs.root, '_diagnostics.jsonl');
                const line = `${JSON.stringify({
                    at: new Date().toISOString(),
                    kind: typeof parsed.kind === 'string' ? parsed.kind : 'unknown',
                    data: parsed.data ?? null
                })}\n`;
                try {
                    // 题库根可能还不存在（全新安装、第一个动作就是上报）——自己建，别 500
                    fs.mkdirSync(dirs.root, { recursive: true });
                    /**
                     * **追加**而不是"读全文件→改→写回"：后者并发上报时互相覆盖会丢行
                     * （诊断恰恰是出问题时高频上报的）。裁剪改成按体积偶尔做一次。
                     */
                    fs.appendFileSync(file, line, 'utf8');
                    let lines = 0;
                    try {
                        const info = fs.statSync(file);
                        if (info.size > 256 * 1024) {
                            const kept = fs.readFileSync(file, 'utf8').split('\n').filter((item) => item !== '').slice(-200);
                            fs.writeFileSync(file, kept.length === 0 ? '' : `${kept.join('\n')}\n`, 'utf8');
                        }
                        lines = fs.readFileSync(file, 'utf8').split('\n').filter((item) => item !== '').length;
                    } catch {
                        lines = 0;
                    }
                    sendJson(res, 200, { ok: true, file: '_diagnostics.jsonl', lines });
                } catch (error) {
                    sendError(res, 500, 'report-failed', `写入诊断文件失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/polish`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const ocr = config.ocr ?? {};
                const text = typeof parsed.text === 'string' ? parsed.text : '';
                if (text.trim() === '') {
                    sendError(res, 400, 'bad-text', 'polish 需要 { text: string }');
                    return;
                }
                const model = typeof parsed.model === 'string' && parsed.model !== ''
                    ? parsed.model
                    : (ocr.polishModel ?? DEFAULT_POLISH_MODEL);

                try {
                    const result = await polishText(ollama, {
                        text,
                        model,
                        numCtx: ocr.polishNumCtx ?? 8192,
                        // 系统提示词：留空用内置（`prompt_system.txt` 逐字照抄）
                        system: typeof parsed.system === 'string' && parsed.system !== ''
                            ? parsed.system
                            : (ocr.polishPrompt ?? ''),
                        keepAlive: ocr.keepAlive,
                        timeoutMs: ocr.timeoutMs,
                        think: typeof parsed.think === 'boolean' || typeof parsed.think === 'string'
                            ? parsed.think
                            : (ocr.polishThink ?? false),
                        autofix: parsed.autofix !== false,
                        keepLines: parsed.keepLines !== false
                    });
                    // verdict 是继承来的保真校验结论：界面据此决定直接采用还是提示核对
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    const described = describeError(error, { model });
                    sendError(res, described.code === 'timeout' ? 504 : 502, described.code, described.message);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/tex-scan`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const result = texImport.scanRequest(dirs, parsed);
                    // full（含原始正文）只在宿主内部用于导入，不发给浏览器
                    sendJson(res, 200, {
                        ok: true,
                        ...result,
                        files: result.files.map(({ full, ...rest }) => rest)
                    });
                } catch (error) {
                    sendError(res, 400, error?.code ?? 'tex-scan-failed', String(error?.message ?? error));
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/knowledge-points`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                const data = loadKnowledge(dirs.root, { refresh: params.get('refresh') === '1' });
                if (!data.ok) {
                    sendError(res, 404, 'knowledge-not-found', data.error);
                    return;
                }
                // 一次性全给（709 个点约 120KB）：客户端本地过滤，输入时**零延迟**
                sendJson(res, 200, {
                    ok: true,
                    name: data.name,
                    origin: data.origin,
                    /** 有哪几份库（界面在候选项上标出"这条来自哪份"）。 */
                    libraries: data.libraries,
                    generatedAt: data.generatedAt,
                    stats: data.stats,
                    count: data.points.length,
                    groupCount: data.groups.length,
                    points: data.points,
                    groups: data.groups
                });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/catalog`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                const loaded = catalog.loadCatalog(dirs.root, { refresh: params.get('refresh') === '1' });
                if (!loaded.ok) { sendError(res, 404, 'catalog-not-found', loaded.error); return; }
                const filterOf = (keys) => Object.fromEntries(keys.map((key) => [key, params.get(key) ?? '']));
                const filters = filterOf(['q', 'tags', 'boards', 'types', 'sources', 'knowledge', 'knowledgeGroups', 'catalog', 'tracks', 'stages', 'difficulties', 'kinds', 'reviews', 'answerSources']);
                const result = builder.listItems(dirs, filters);
                const counts = {};
                let unmapped = 0;
                for (const node of catalog.flattenCatalog(loaded).values()) counts[node.id] = 0;
                for (const item of result.items) {
                    const ids = (item.catalog ?? []).map((entry) => String(entry.id ?? '')).filter(Boolean);
                    if (ids.length === 0) { unmapped += 1; continue; }
                    for (const [id] of catalog.flattenCatalog(loaded)) {
                        if (ids.some((entry) => entry === id || entry.startsWith(`${id}-`))) counts[id] += 1;
                    }
                }
                sendJson(res, 200, {
                    ok: true,
                    track: loaded.track,
                    name: loaded.name,
                    source: loaded.source,
                    origin: loaded.origin,
                    books: loaded.books,
                    counts,
                    unmapped
                });
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/catalog/save`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                try {
                    const result = catalog.saveCatalog(contextFor(parsed.sessionId).dirs.root, parsed);
                    sendJson(res, 200, { ok: true, file: result.file, data: result.data });
                } catch (error) {
                    sendError(res, 400, 'catalog-save-failed', String(error?.message ?? error));
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/knowledge/save`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const current = knowledgeLib.loadKnowledge(dirs.root, { refresh: true });
                    const library = current.libraries.find((entry) => entry.id === parsed.library) ?? current.libraries[0];
                    if (!library) throw new Error('找不到知识点库');
                    const key = path.basename(library.file, '.json');
                    const file = path.join(dirs.root, '_knowledge', `${key}.json`);
                    fs.mkdirSync(path.dirname(file), { recursive: true });
                    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
                    const payload = { schema: 'gua-kp/1', name: library.name, groups: parsed.groups ?? [], points: parsed.points ?? [] };
                    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
                    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
                    fs.renameSync(temp, file);
                    sendJson(res, 200, { ok: true, file, library: library.id });
                } catch (error) {
                    sendError(res, 400, 'knowledge-save-failed', String(error?.message ?? error));
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/layout/image`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const raw = String(parsed.data ?? '').replace(/^data:[^,]+,/, '');
                if (raw === '') { sendError(res, 400, 'bad-request', 'layout/image 需要 { data: "base64" }'); return; }
                const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-layout-'));
                try {
                    const source = path.join(temp, 'source.png');
                    const deskewDir = path.join(temp, 'deskew');
                    fs.writeFileSync(source, Buffer.from(raw, 'base64'));
                    const result = analyzeLayout({
                        imagePath: source,
                        saveDeskewDir: parsed.deskew === false ? null : deskewDir,
                        deskew: parsed.deskew !== false,
                        denoise: parsed.denoise,
                        python: config.layout?.python,
                        maxWidth: config.layout?.maxWidth,
                        timeoutMs: config.layout?.timeoutMs
                    });
                    if (!result.ok) { sendError(res, 502, 'layout-failed', result.error || '版面分析失败'); return; }
                    const file = result.deskewedPath || source;
                    const data = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
                    // 版面测量结果一并透出：正文宽 / 题图 bbox / 行高 / 版本坐标。
                    // 分析脚本已经算好（见 gua-layout-probe 的 --json 契约）：
                    // 前端做"自动分析版面 → 候选框"时直接复用，不再重复分析。
                    sendJson(res, 200, {
                        ok: true,
                        data,
                        size: result.data?.size ?? null,
                        origSize: result.data?.orig_size ?? null,
                        denoise: ['off', 'light', 'strong'].includes(String(parsed.denoise)) ? parsed.denoise : 'off',
                        rotation: result.data?.rotation ?? null,
                        text: result.data?.text ?? null,
                        textH: Number.isFinite(Number(result.data?.text_h)) ? Number(result.data.text_h) : null,
                        figures: Array.isArray(result.data?.figures) ? result.data.figures : [],
                        deskewed: result.deskewedPath !== null
                    });
                } catch (error) {
                    sendError(res, 502, 'layout-failed', String(error?.message ?? error));
                } finally {
                    fs.rmSync(temp, { recursive: true, force: true });
                }
            }
        },
        {
            // 版面分析测试窗口专用路由（只读）：可指定探针脚本；不写题库、不落盘结果。
            // 引擎白名单：split = P0 + 图框拆分（默认拆多联图/相邻图）；p0 = 候选优化版；current = 现有版。
            kind: 'exact',
            path: `${PREFIX}/layout/test`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const raw = String(parsed.data ?? '').replace(/^data:[^,]+,/, '');
                if (raw === '') { sendError(res, 400, 'bad-request', 'layout/test 需要 { data: "base64" }'); return; }
                const LAYOUT_TEST_ENGINES = {
                    split: 'layout_probe_split.py',
                    p0: 'layout_probe_p0.py',
                    current: 'layout_probe.py'
                };
                const engine = Object.prototype.hasOwnProperty.call(LAYOUT_TEST_ENGINES, parsed.engine) ? parsed.engine : null;
                if (engine === null) { sendError(res, 400, 'bad-request', 'layout/test 的 engine 只能是 split、p0 或 current'); return; }
                const script = path.join(__dirname, 'layout', LAYOUT_TEST_ENGINES[engine]);
                if (!fs.existsSync(script)) {
                    sendError(res, 502, 'layout-failed', `找不到测试脚本：${path.basename(script)}`);
                    return;
                }
                const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-layout-test-'));
                try {
                    const source = path.join(temp, 'source.png');
                    const deskewDir = path.join(temp, 'deskew');
                    fs.writeFileSync(source, Buffer.from(raw, 'base64'));
                    const started = Date.now();
                    const result = analyzeLayout({
                        script,
                        imagePath: source,
                        saveDeskewDir: parsed.deskew === false ? null : deskewDir,
                        deskew: parsed.deskew !== false,
                        denoise: 'off',              // 测试模式降噪固定为关（两引擎同条件对比）
                        python: config.layout?.python,
                        maxWidth: config.layout?.maxWidth,
                        timeoutMs: config.layout?.timeoutMs
                    });
                    const elapsedMs = Date.now() - started;
                    if (!result.ok) { sendError(res, 502, 'layout-failed', result.error || '版面分析失败'); return; }
                    const file = result.deskewedPath || source;
                    const data = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
                    sendJson(res, 200, {
                        ok: true,
                        engine,
                        elapsedMs,
                        data,
                        size: result.data?.size ?? null,
                        origSize: result.data?.orig_size ?? null,
                        rotation: result.data?.rotation ?? null,
                        text: result.data?.text ?? null,
                        textH: Number.isFinite(Number(result.data?.text_h)) ? Number(result.data.text_h) : null,
                        figures: Array.isArray(result.data?.figures) ? result.data.figures : [],
                        deskewed: result.deskewedPath !== null
                    });
                } catch (error) {
                    sendError(res, 502, 'layout-failed', String(error?.message ?? error));
                } finally {
                    fs.rmSync(temp, { recursive: true, force: true });
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/asset`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const scope = params.get('scope') ?? '';
                const relative = params.get('path') ?? '';

                if (relative === '') {
                    sendError(res, 400, 'bad-request', 'path is required');
                    return;
                }

                const sessionCwd = readSessionCwd(ctx, params.get('sessionId') ?? '');
                const dirs = layout(resolveBankRoot(config, sessionCwd));
                const roots = {
                    preview: dirs.preview,
                    bank: dirs.bank,
                    drafts: dirs.drafts,
                    staging: dirs.staging
                };
                const base = roots[scope];
                if (base === undefined) {
                    sendError(res, 400, 'bad-scope', `scope must be one of: ${Object.keys(roots).join(', ')}`);
                    return;
                }

                let target;
                try {
                    target = resolveInside(base, relative);
                } catch (error) {
                    if (error instanceof PathEscapeError) {
                        sendPathError(res, error);
                        return;
                    }
                    throw error;
                }

                if (!sendFile(res, target)) {
                    sendError(res, 404, 'not-found', `no such asset: ${path.basename(relative)}`);
                }
            }
        },
        // —— 临时入库（STG）：独立于草稿箱的 24h 暂存区 ——
        {
            kind: 'exact',
            path: `${PREFIX}/staging/batches`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    sendJson(res, 200, { ok: true, batches: stagingMod.listBatches(dirs) });
                } catch (error) {
                    sendError(res, 500, 'staging-list-failed', `暂存批次读取失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/batches`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const created = stagingMod.createBatch(dirs, parsed);
                    sendJson(res, 200, {
                        ok: true,
                        batch: created.batch,
                        items: created.items.map((item) => stagingMod.itemFull(item, created.batch))
                    });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-create-failed', `创建暂存批次失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/batches/close`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const batch = stagingMod.closeBatch(dirs, parsed.id);
                    sendJson(res, 200, { ok: true, batch });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-close-failed', `关闭暂存批次失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/batches`,
            method: 'DELETE',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    const removed = stagingMod.deleteBatch(dirs, params.get('id'));
                    if (!removed) { sendError(res, 404, 'batch-not-found', `暂存批次不存在：${params.get('id') ?? ''}`); return; }
                    sendJson(res, 200, { ok: true, removed: params.get('id') });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-delete-failed', `放弃暂存批次失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/item`,
            method: 'GET',
            handler: async (req, res) => {
                const params = search(req);
                const { dirs } = contextFor(params.get('sessionId'));
                try {
                    const full = stagingMod.readItemFull(dirs, params.get('id'));
                    sendJson(res, 200, { ok: true, item: stagingMod.itemFull(full.item, full.batch) });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-item-failed', `暂存题读取失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/item`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const item = stagingMod.updateItem(dirs, parsed.id, parsed);
                    sendJson(res, 200, { ok: true, item, tex: item.tex, hash: item.hash, figs: item.figs, assets: item.assets, answer: item.meta?.answer ?? '', analysis: item.meta?.analysis ?? '', specFixed: item.specFixed ?? 0, specWarnings: item.specWarnings ?? [] });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-item-save-failed', `暂存题保存失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/item/preview`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : '';
                const { dirs, sessionCwd } = contextFor(sessionId);
                try {
                    const full = stagingMod.readItemFull(dirs, parsed.id);
                    const tex = typeof parsed.tex === 'string' ? parsed.tex : full.item.tex;
                    const figsDir = path.join(stagingMod.itemDir(dirs, full.batch.id, full.item.id), 'fig');
                    const result = await preview.preview({
                        tex,
                        title: typeof parsed.title === 'string' ? parsed.title : (full.item.title || full.item.id),
                        sessionCwd,
                        figsDir: fs.existsSync(figsDir) ? figsDir : null,
                        force: parsed.force === true,
                        draftId: null
                    });
                    sendJson(res, 200, result);
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-preview-failed', `暂存题预览失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/item/confirm`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const result = await stagingMod.confirmItem(dirs, parsed.id, { overwriteTarget: parsed.overwriteTarget });
                    sendJson(res, 200, result);
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-confirm-failed', `确认入库失败：${error?.message ?? error}`);
                }
            }
        },
        {
            kind: 'exact',
            path: `${PREFIX}/staging/item/discard`,
            method: 'POST',
            handler: async (req, res) => {
                const parsed = await body(req, res);
                if (parsed === null) return;
                const { dirs } = contextFor(parsed.sessionId);
                try {
                    const result = stagingMod.discardItem(dirs, parsed.id);
                    sendJson(res, 200, { ok: true, ...result });
                } catch (error) {
                    const status = error instanceof stagingMod.StagingError ? error.status : 400;
                    sendError(res, status, error?.code || 'staging-discard-failed', `放弃暂存题失败：${error?.message ?? error}`);
                }
            }
        }
    ];

    // 到这里路由表才完整，/config 的处理器在请求时通过 describeRoutes() 读到它
    routeTable = routes;
    return routes;
}

/** 将 v1 TeX 导入产生的草稿转成 v2 canonical 草稿；失败时保留旧草稿。 */
async function canonicalizeTexDraft(dirs, draft, req, sessionId) {
    if (!draft || typeof draft.id !== 'string') return draft?.id ?? null;
    const entries = [...(Array.isArray(draft.figs) ? draft.figs : []), ...(Array.isArray(draft.optionFigs) ? draft.optionFigs : [])]
        .sort((a, b) => Number(a.slot) - Number(b.slot));
    const figures = [];
    const figDir = path.join(dirs.drafts, draft.id, 'fig');
    for (const [index, entry] of entries.entries()) {
        const file = path.join(figDir, path.basename(String(entry.file ?? '')));
        if (!fs.existsSync(file)) continue;
        figures.push({
            key: `f${index + 1}`,
            role: entry.role === 'option' ? 'option' : (entry.role === 'answer' ? 'answer' : entry.role === 'analysis' ? 'analysis' : 'stem'),
            slot: entry.option ?? '',
            placement: entry.placement ?? 'stemCenter',
            widthCm: entry.widthCm ?? null,
            data: `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
        });
    }
    const origin = `http://${req.headers.host || '127.0.0.1'}`;
    const response = await fetch(`${origin}/physics-bank-v2/intake/drafts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: req.headers.cookie || '' },
        body: JSON.stringify({
            sessionId,
            source: draft.source ?? { kind: 'tex', name: draft.title || 'tex' },
            title: draft.title || 'TeX 导入',
            tex: draft.tex ?? '',
            meta: draft.meta ?? {},
            figures
        })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok !== true || !result.draft?.id) throw new Error(result.message || 'canonical tex draft failed');
    drafts.deleteDraft(dirs, draft.id);
    return result.draft.id;
}

/**
 * 把路由表按**路径**归组，同一路径只注册一次。
 *
 * 这是踩过的坑：DSH 的 webServer 以路径为键去重，同一路径注册两次会抛
 * `webserver: duplicate exact route "..."`。而那个异常发生在 apply() 里，后果是
 * **整行插件激活失败**——表现是所有路由一起 404、面板显示"宿主不可用"，却看不到
 * 任何与我们代码有关的报错。草稿那一组天然就是"一个路径三种方法"（POST 建 / GET 读 /
 * DELETE 删），所以必须在这里合并，而不能交给 webServer 去撞。
 *
 * @param routes 路由描述数组（每条带 method）。
 * @returns {{kind: string, path: string, methods: Map<string, Function>, allow: string}[]}
 */
function groupByPath(routes) {
    const grouped = new Map();
    for (const route of routes) {
        const existing = grouped.get(route.path);
        if (existing === undefined) {
            grouped.set(route.path, {
                kind: route.kind,
                path: route.path,
                methods: new Map([[route.method, route.handler]])
            });
            continue;
        }
        if (existing.methods.has(route.method)) {
            // 同一路径同一方法注册两次是代码错误：说出来，别让 webServer 事后抱怨。
            throw new Error(`duplicate route in table: ${route.method} ${route.path}`);
        }
        existing.methods.set(route.method, route.handler);
    }

    return [...grouped.values()].map((entry) => ({
        ...entry,
        allow: [...entry.methods.keys()].join(', ')
    }));
}

/**
 * 把路由挂到组合的 `webServer` 上（卸载时随 effect 一起回收）。
 *
 * 同一路径合并成一条注册、在内部按方法分派——理由见 groupByPath。
 *
 * @param ctx cordis 上下文。
 * @param routes 路由描述数组。
 * @param log 日志函数。
 * @returns {Array<() => void>} disposer 数组。
 */
function registerRoutes(ctx, routes, log) {
    const disposers = [];
    for (const route of groupByPath(routes)) {
        disposers.push(ctx.effect(() => ctx.webServer.register({
            kind: route.kind,
            path: route.path,
            handler: async (req, res) => {
                if (rejected(ctx, req, res)) return;

                const handler = route.methods.get(req.method);
                if (handler === undefined) {
                    sendMethodNotAllowed(res, route.allow);
                    return;
                }

                try {
                    await handler(req, res);
                } catch (error) {
                    log(`${req.method} ${route.path} 失败：${error?.stack ?? error}`);
                    if (!res.headersSent) {
                        // 本地单用户插件：把原因回给调用方，比一句 "internal error" 有用得多。
                        // （之前因为只看得到 "internal error"，多花了一轮排查。）
                        sendError(res, 500, 'internal', `内部错误：${error?.message ?? error}`, {
                            detail: String(error?.stack ?? '').split('\n').slice(0, 4).join('\n')
                        });
                    } else {
                        res.end();
                    }
                }
            }
        }), `physics-bank: ${route.path}`));
    }
    return disposers;
}

module.exports = {
    PREFIX, HOST_API_VERSION, POLISH_PROMPT, createRoutes, registerRoutes, groupByPath
};
