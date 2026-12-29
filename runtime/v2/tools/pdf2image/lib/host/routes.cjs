'use strict';

/**
 * `/pdf2img/*` 路由表：面板要的每一件事都从这里过。
 *
 * 接口一览（浏览器侧相对路径，同源、带 DSH 的 cookie）：
 *
 *   GET  /pdf2img/status          工具链自检（gs 版本、缓存占用…）
 *   POST /pdf2img/pick            弹系统对话框选 PDF（拿到真实路径）
 *   POST /pdf2img/pickdir         弹系统对话框选导出目录
 *   POST /pdf2img/open            打开一个本机路径的 PDF
 *   POST /pdf2img/upload          上传 PDF 字节（拖拽进面板的走这里）
 *   POST /pdf2img/thumbs          批量要缩略图（一次 gs 跑一段连续页，落盘缓存）
 *   GET  /pdf2img/thumb           取一张已缓存的缩略图（秒回）
 *   POST /pdf2img/plan            只算不渲染：输出文件数、像素尺寸、纸张判定
 *   POST /pdf2img/preview         低 dpi 真渲染一张预览图（同参数命中缓存就秒回）
 *   GET  /pdf2img/cached          取预览缓存图（只允许文档缓存目录里的文件名）
 *   POST /pdf2img/export          开一个导出任务，立刻返回 taskId
 *   GET  /pdf2img/task            查任务进度 / 结果
 *   POST /pdf2img/cancel          取消任务
 *   POST /pdf2img/reveal          在访达里显示导出的文件
 *   POST /pdf2img/open-file       用系统默认应用打开导出的文件
 *
 * 逐页导出走 gs 的 PNG/JPEG 设备直接出图；长图与拼接要走像素合成，
 * 所以先用 gs 出 PPM，再由 compose.cjs 拼成一张 PNG。
 */

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const {
    readJsonBody,
    readBinaryBody,
    sendJson,
    sendError,
    sendMethodNotAllowed,
    sendImage,
    MAX_UPLOAD_BYTES
} = require('./util.cjs');
const { renderName, uniquePath, parsePageRange, pngPixelSize } = require('./documents.cjs');
const { composeLong, composeSheet, previewDpi, CancelledError, throwIfAborted } = require('./compose.cjs');
const pick = require('./pick.cjs');
const paper = require('./paper.cjs');

/** 路径前缀，同时也是浏览器侧相对请求的根。 */
const PREFIX = '/pdf2img';

/** 一次导出的页数上限（防手滑把 2000 页都倒出来）。 */
const MAX_PAGES = 2000;

/** 分辨率范围。 */
const MIN_DPI = 24;
const MAX_DPI = 1200;

/** 支持的导出模式。 */
const MODES = new Set(['pages', 'long', 'sheet2', 'sheet4']);

/** 预览图长边上限（像素）。 */
const PREVIEW_MAX_PX = 1400;

/** 长图预览的目标宽度（像素）—— 这个宽度下字是看得清的。 */
const PREVIEW_LONG_WIDTH_PX = 900;

/**
 * 长图预览的预算。
 *
 * 预览的第一要务是「跟成品长得一样」：所以默认**整张都渲染**，只是把 dpi 压到
 * 预算里；压到看不清了（MIN_WHOLE_DPI）才退化成「只预览前几页」并明确标注。
 * 不然用户看到的是「前 9 页的形状」，成品却是 20 页 —— 那就叫比例失真。
 */
const PREVIEW_LONG_MAX_PX = 40000;

/** 整张预览的总像素预算。 */
const PREVIEW_TOTAL_PIXEL_BUDGET = 120 * 1000 * 1000;

/** 整张预览的 dpi 低于这个数就没法看了，改成只预览前几页。 */
const PREVIEW_MIN_WHOLE_DPI = 14;

/** 只预览前几页时允许的高度。 */
const PREVIEW_PARTIAL_MAX_PX = 8000;

/** 拼接模式下最多预览多少张纸（再多就只画前面的，并如实标注）。 */
const PREVIEW_SHEET_LIMIT = 40;

/** 所有预览图加起来的像素预算（防止超大纸张 × 很多张纸把内存吃光）。 */
const PREVIEW_TOTAL_SHEET_PIXEL_BUDGET = 150 * 1000 * 1000;

/** 预览缓存清单的版本号（格式一变，旧缓存自然失效）。 */
const PREVIEW_MANIFEST_VERSION = 2;

/** 各模式默认值。 */
const DEFAULTS = {
    dpi: 300,
    format: 'png',
    quality: 90,
    background: 'white',
    marginMm: 0,
    gutterMm: 0,
    gapMm: 0,
    cropMarks: false,
    target: 'auto',
    orientation: 'auto'
};

/**
 * 建路由表。
 * @param options.store DocumentStore。
 * @param options.engine GsEngine。
 * @param options.tasks TaskRegistry。
 * @param options.log 日志函数。
 * @param options.config 插件配置。
 * @returns {Array<object>} 路由。
 */
function createRoutes(options) {
    const { store, engine, tasks, log } = options;
    const config = options.config ?? {};

    return [
        route('GET', '/tasks', async (req, res) => {
            sendJson(res, 200, { ok: true, tasks: tasks.list() });
        }),
        route('GET', '/status', async (req, res) => {
            sendJson(res, 200, {
                ok: true,
                tools: engine.status(),
                cache: store.cacheUsage(),
                uploadDir: store.uploadDir,
                defaults: DEFAULTS,
                limits: { maxPages: MAX_PAGES, minDpi: MIN_DPI, maxDpi: MAX_DPI, maxUploadMb: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) },
                papers: paper.PAPERS.map((item) => ({ name: item.name, family: item.family, mm: item.mm }))
            });
        }),

        route('POST', '/pick', async (req, res) => {
            const result = await pick.pickPdf({});
            sendJson(res, 200, result);
        }),

        route('POST', '/pickdir', async (req, res) => {
            const body = await readJsonBody(req);
            const result = await pick.pickDirectory({ defaultLocation: typeof body.defaultLocation === 'string' ? body.defaultLocation : undefined });
            sendJson(res, 200, result);
        }),

        route('POST', '/open', async (req, res) => {
            const body = await readJsonBody(req);
            const doc = await store.open(body.path);
            sendJson(res, 200, { ok: true, doc: publicDoc(doc) });
        }),

        route('POST', '/upload', async (req, res) => {
            const rawName = req.headers['x-file-name'];
            let fileName = 'upload.pdf';
            if (typeof rawName === 'string' && rawName !== '') {
                try {
                    fileName = decodeURIComponent(rawName);
                } catch {
                    fileName = rawName;
                }
            }
            const buffer = await readBinaryBody(req, MAX_UPLOAD_BYTES);
            const doc = await store.upload(buffer, fileName);
            sendJson(res, 200, { ok: true, doc: publicDoc(doc) });
        }),

        route('POST', '/thumbs', async (req, res) => {
            const body = await readJsonBody(req);
            const doc = store.get(body.doc);
            const result = await store.thumbnails(doc, {
                pages: body.pages,
                from: body.from,
                count: body.count,
                width: body.width
            });
            sendJson(res, 200, {
                ok: true,
                dpi: result.dpi,
                rendered: result.rendered,
                pages: result.pages.map((item) => ({
                    page: item.page,
                    width: item.width,
                    height: item.height,
                    url: `${PREFIX}/thumb?doc=${encodeURIComponent(doc.id)}&page=${item.page}&dpi=${result.dpi}`
                }))
            });
        }),

        route('GET', '/thumb', async (req, res, url) => {
            const doc = store.get(url.searchParams.get('doc'));
            const page = Number(url.searchParams.get('page'));
            const dpi = Number(url.searchParams.get('dpi'));
            const buffer = store.thumbnailBuffer(doc, page, dpi);
            if (buffer === null) {
                sendError(res, 404, 'no-thumb', '这张缩略图还没生成，先请求一次 /thumbs。');
                return;
            }
            sendImage(res, buffer);
        }),

        route('POST', '/plan', async (req, res) => {
            const body = await readJsonBody(req);
            const doc = store.get(body.doc);
            const params = normalizeExport(body, doc, config);
            const plan = planOutputs({ doc, pages: params.pages, mode: params.mode, params });
            sendJson(res, 200, { ok: true, plan: publicPlan(plan, params) });
        }),

        route('POST', '/preview', async (req, res) => {
            const body = await readJsonBody(req);
            const doc = store.get(body.doc);
            const params = normalizeExport(body, doc, config);
            const key = previewKey(doc.id, params);
            const dir = store.thumbDir(doc.id);
            fs.mkdirSync(dir, { recursive: true });
            const plan = planOutputs({ doc, pages: params.pages, mode: params.mode, params });
            const manifestFile = path.join(dir, `pv-${key}.json`);

            /** 命中缓存：清单里已经写清了每一张预览（拼接模式就是全部纸），直接回。 */
            const manifest = readPreviewManifest(manifestFile);
            if (manifest !== null) {
                sendJson(res, 200, {
                    ok: true,
                    cached: true,
                    ...publicPreview(manifest, doc, dir, plan, params)
                });
                return;
            }

            const task = tasks.start({
                kind: 'preview',
                label: '生成导出预览',
                total: Math.max(1, previewMeta(plan, params).previewPages),
                run: async (current, signal) => {
                    const result = await renderPreview({ store, engine, doc, params, plan, dir, key, signal, task: current, config });
                    /** 清单落盘：下次同样的参数就是秒回。 */
                    fs.writeFileSync(manifestFile, JSON.stringify({ version: PREVIEW_MANIFEST_VERSION, ...result }));
                    return {
                        ...publicPreview({ ...result, version: PREVIEW_MANIFEST_VERSION }, doc, dir, plan, params)
                    };
                }
            });
            sendJson(res, 200, { ok: true, task });
        }),

        route('GET', '/cached', async (req, res, url) => {
            const doc = store.get(url.searchParams.get('doc'));
            const name = String(url.searchParams.get('file') ?? '');
            if (!/^[A-Za-z0-9._-]+\.png$/.test(name)) {
                sendError(res, 400, 'bad-name', '文件名不合法。');
                return;
            }
            const file = path.join(store.thumbDir(doc.id), name);
            let buffer = null;
            try {
                buffer = fs.readFileSync(file);
            } catch {
                buffer = null;
            }
            if (buffer === null) {
                sendError(res, 404, 'no-cache', '这张预览图已经不在缓存里了，重新生成即可。');
                return;
            }
            sendImage(res, buffer);
        }),

        route('POST', '/export', async (req, res) => {
            const body = await readJsonBody(req);
            const doc = store.get(body.doc);
            const params = normalizeExport(body, doc, config);
            const task = tasks.start({
                kind: params.mode,
                label: labelFor(params),
                total: params.pages.length,
                run: async (current, signal) => runExport({ store, engine, doc, params, signal, task: current, config })
            });
            sendJson(res, 200, { ok: true, task });
        }),

        route('GET', '/task', async (req, res, url) => {
            const task = tasks.get(url.searchParams.get('id'));
            if (task === null) {
                sendError(res, 404, 'no-task', '没有这个任务。');
                return;
            }
            sendJson(res, 200, { ok: true, task });
        }),

        route('POST', '/cancel', async (req, res) => {
            const body = await readJsonBody(req);
            const task = tasks.cancel(body.id);
            sendJson(res, 200, { ok: task !== null, task });
        }),

        route('POST', '/remove', async (req, res) => {
            const body = await readJsonBody(req);
            let task;
            try { task = tasks.remove(body.id); }
            catch (error) {
                if (error?.code === 'busy') { sendError(res, 409, 'busy', '任务进行中，不能删除'); return; }
                throw error;
            }
            if (task === null) { sendError(res, 404, 'no-task', '没有这个任务。'); return; }
            sendJson(res, 200, { ok: true, task });
        }),

        route('POST', '/reveal', async (req, res) => {
            const body = await readJsonBody(req);
            const result = pick.reveal(String(body.path ?? ''));
            sendJson(res, 200, { ok: result.ok, message: result.message });
        }),

        route('POST', '/open-file', async (req, res) => {
            const body = await readJsonBody(req);
            const result = pick.openWithDefaultApp(String(body.path ?? ''));
            sendJson(res, 200, { ok: result.ok, message: result.message });
        })
    ];
}

/** 这些错误是「用户/参数的问题」，回 4xx，并且不往日志里灌堆栈。 */
const CLIENT_ERROR_CODES = new Set([
    'bad-json', 'bad-mode', 'bad-outdir', 'no-pages', 'too-many-pages', 'compose-jpg-unsupported',
    'jpg-no-alpha', 'not-writable', 'not-pdf', 'not-a-file', 'empty', 'too-large', 'unsupported',
    'busy', 'cancelled', 'unknown-doc', 'not-found', 'no-thumb', 'no-cache', 'no-task', 'bad-name'
]);

/**
 * 错误码 → HTTP 状态码。
 * @param code 错误码。
 * @returns {number} 状态码。
 */
function statusForErrorCode(code) {
    if (code === 'unknown-doc' || code === 'not-found' || code === 'no-task' || code === 'no-thumb' || code === 'no-cache') return 404;
    if (CLIENT_ERROR_CODES.has(code)) return 400;
    return 500;
}

/**
 * 声明一条路由。
 * @param method HTTP 方法。
 * @param suffix 路径后缀。
 * @param handler 处理函数。
 * @returns {object} 路由描述。
 */
function route(method, suffix, handler) {
    return { kind: 'exact', method, path: `${PREFIX}${suffix}`, handler };
}

/**
 * 把路由挂到 DSH 的 webServer 上。
 * @param ctx 插件上下文（已注入 webServer）。
 * @param routes 路由表。
 * @param log 日志函数。
 * @returns {Function[]} 卸载函数列表。
 */
function registerRoutes(ctx, routes, log) {
    const { rejected } = require('./util.cjs');
    const disposers = [];
    for (const item of routes) {
        disposers.push(ctx.effect(() => ctx.webServer.register({
            kind: item.kind,
            method: item.method,
            path: item.path,
            handler: async (req, res) => {
                if (rejected(ctx, req)) return;
                if (req.method !== item.method) {
                    sendMethodNotAllowed(res, item.method);
                    return;
                }
                const url = new URL(req.url ?? item.path, `http://${req.headers?.host ?? '127.0.0.1'}`);
                try {
                    await item.handler(req, res, url);
                } catch (error) {
                    if (error instanceof CancelledError) {
                        if (!res.headersSent) sendError(res, 499, 'cancelled', '已取消');
                        else res.end();
                        return;
                    }
                    const code = error?.code ?? 'internal';
                    if (!CLIENT_ERROR_CODES.has(code)) log(`${item.method} ${item.path} 失败：${error?.stack ?? error}`);
                    if (!res.headersSent) {
                        sendError(res, statusForErrorCode(code), code, error?.message ?? '内部错误');
                    } else {
                        res.end();
                    }
                }
            }
        }), `pdf2image: ${item.method} ${item.path}`));
    }
    return disposers;
}

/** 文档的公开字段。 */
function publicDoc(doc) {
    return {
        id: doc.id,
        path: doc.path,
        dir: doc.dir,
        name: doc.name,
        stem: doc.stem,
        size: doc.size,
        pages: doc.pages,
        sizes: doc.sizes.map((size) => ({ w: round2(size.w), h: round2(size.h), rotate: size.rotate })),
        box: doc.box,
        source: doc.source,
        paper: doc.sizes.length > 0 ? paperMatchName(doc.sizes[0]) : null
    };
}

/** 第 1 页是什么纸（给面板显示）。 */
function paperMatchName(size) {
    const match = paper.matchPaper(size.w, size.h);
    if (match === null) return null;
    return { name: match.name, orientation: match.orientation, mm: [Math.round(paper.ptToMm(size.w)), Math.round(paper.ptToMm(size.h))] };
}

/** 四舍五入两位。 */
function round2(value) {
    return Math.round(value * 100) / 100;
}

/**
 * 校验并规整一次导出请求。
 * @param body 请求体。
 * @param doc 文档。
 * @param config 插件配置。
 * @returns {object} 规整后的参数。
 */
function normalizeExport(body, doc, config) {
    const mode = String(body.mode ?? 'pages');
    if (!MODES.has(mode)) {
        throw badRequest('bad-mode', `不支持的导出模式 ${mode}（可选 ${[...MODES].join(' / ')}）`);
    }
    const pages = normalizePages(body.pages, doc.pages);
    const dpi = clampNumber(body.dpi, config.defaultDpi ?? DEFAULTS.dpi, MIN_DPI, MAX_DPI);
    const format = body.format === 'jpg' || body.format === 'jpeg' ? 'jpg' : 'png';
    const background = ['white', 'black', 'transparent'].includes(body.background) ? body.background : 'white';
    const outDir = typeof body.outDir === 'string' && body.outDir.trim() !== ''
        ? path.resolve(body.outDir.trim())
        : doc.dir;
    const params = {
        mode,
        pages,
        dpi,
        format,
        quality: clampNumber(body.quality, DEFAULTS.quality, 1, 100),
        background,
        outDir,
        overwrite: body.overwrite === true,
        nameTemplate: typeof body.nameTemplate === 'string' && body.nameTemplate.trim() !== ''
            ? body.nameTemplate.trim()
            : defaultTemplate(mode),
        target: typeof body.target === 'string' && body.target !== '' ? body.target : 'auto',
        orientation: ['auto', 'portrait', 'landscape'].includes(body.orientation) ? body.orientation : 'auto',
        marginMm: clampNumber(body.marginMm, DEFAULTS.marginMm, 0, 100),
        gutterMm: clampNumber(body.gutterMm, DEFAULTS.gutterMm, 0, 100),
        gapMm: clampNumber(body.gapMm, DEFAULTS.gapMm, 0, 100),
        cropMarks: body.cropMarks === true,
        cols: mode === 'sheet4' ? 2 : 2,
        rows: mode === 'sheet4' ? 2 : 1
    };
    if ((mode === 'long' || mode === 'sheet2' || mode === 'sheet4') && format === 'jpg') {
        throw badRequest('compose-jpg-unsupported', '长图与纸张拼接只输出 PNG（逐页导出才支持 JPG）。');
    }
    if (mode === 'pages' && background === 'transparent' && format === 'jpg') {
        throw badRequest('jpg-no-alpha', 'JPG 不支持透明背景，请改回 PNG。');
    }
    return params;
}

/** 造一个 400 错误。 */
function badRequest(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

/** 取整并夹进范围。 */
function clampNumber(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
}

/** 模式 → 默认文件名模板。 */
function defaultTemplate(mode) {
    if (mode === 'long') return '{name}-长图-{pages}页';
    if (mode === 'sheet2') return '{name}-{sheet}-2合1-{index}';
    if (mode === 'sheet4') return '{name}-{sheet}-4合1-{index}';
    return '{name}-p{page}';
}

/** 模式 → 人话标签。 */
function labelFor(params) {
    if (params.mode === 'long') return `合并长图（${params.pages.length} 页）`;
    if (params.mode === 'sheet2') return `纸张拼接 2 合 1（${params.pages.length} 页）`;
    if (params.mode === 'sheet4') return `纸张拼接 4 合 1（${params.pages.length} 页）`;
    return `逐页导出（${params.pages.length} 页）`;
}

/**
 * 规整页码数组。
 * @param value 页码数组或范围字符串。
 * @param total 总页数。
 * @returns {number[]} 升序去重页码。
 */
function normalizePages(value, total) {
    let list = [];
    if (typeof value === 'string') list = parsePageRange(value, total);
    else if (Array.isArray(value)) {
        list = value
            .map((item) => Math.round(Number(item)))
            .filter((item) => Number.isFinite(item) && item >= 1 && item <= total);
    }
    if (list.length === 0) throw badRequest('no-pages', '一页都没选。先在左边勾几页再导出。');
    if (list.length > MAX_PAGES) throw badRequest('too-many-pages', `一次最多导出 ${MAX_PAGES} 页（当前 ${list.length} 页）。`);
    return [...new Set(list)].sort((a, b) => a - b);
}

/**
 * 只算不渲染：算出会出几个文件、每个多大、纸是什么。
 *
 * @param options.doc 文档。
 * @param options.pages 页码。
 * @param options.mode 模式。
 * @param options.params 参数。
 * @returns {object} 计划。
 */
function planOutputs(options) {
    const { doc, pages, params } = options;
    const mode = options.mode;
    const dpi = params.dpi;
    const ext = params.format;
    const pageSizes = pages.map((page) => doc.sizes[page - 1] ?? doc.sizes[0]);
    const pad = Math.max(3, String(doc.pages).length);
    const stamp = timestampValues();
    const baseValues = {
        name: doc.stem,
        pages: doc.pages,
        dpi,
        ext,
        cols: params.cols,
        rows: params.rows,
        ...stamp
    };
    const files = [];
    let note = '';
    let paperInfo = null;

    if (mode === 'pages') {
        pages.forEach((page, index) => {
            const size = pageSizes[index];
            files.push({
                name: renderName(params.nameTemplate, { ...baseValues, page: String(page).padStart(pad, '0'), index: index + 1 }),
                width: Math.max(1, Math.round(paper.ptToPx(applyRotation(size).w, dpi))),
                height: Math.max(1, Math.round(paper.ptToPx(applyRotation(size).h, dpi))),
                pages: [page]
            });
        });
        note = `每页一张 PNG，共 ${files.length} 张`;
    } else if (mode === 'long') {
        const sizes = pageSizes.map((size) => applyRotation(size));
        const plan = paper.planLong({ pages: sizes, gapMm: params.gapMm, marginMm: params.marginMm });
        const width = Math.round(paper.ptToPx(plan.widthPt, dpi));
        const height = Math.round(paper.ptToPx(plan.heightPt, dpi));
        files.push({
            name: renderName(params.nameTemplate, { ...baseValues, index: 1 }),
            width,
            height,
            pages
        });
        note = `${pages.length} 页竖排成一张长图`;
    } else {
        const cells = params.mode === 'sheet4' ? 4 : 2;
        const groups = [];
        for (let index = 0; index < pages.length; index += cells) {
            groups.push({ pages: pages.slice(index, index + cells), indexes: pageSizes.slice(index, index + cells) });
        }
        groups.forEach((group, groupIndex) => {
            const sizes = group.indexes.map((size) => applyRotation(size));
            const plan = paper.planSheet({
                pages: sizes,
                cols: params.cols,
                rows: params.rows,
                target: params.target,
                orientation: params.orientation,
                marginMm: params.marginMm,
                gutterMm: params.gutterMm,
                shrinkToFit: true
            });
            const width = Math.round(paper.ptToPx(plan.sheet.wPt, dpi));
            const height = Math.round(paper.ptToPx(plan.sheet.hPt, dpi));
            files.push({
                name: renderName(params.nameTemplate, { ...baseValues, sheet: sheetToken(plan.sheet.name), index: groupIndex + 1 }),
                width,
                height,
                pages: group.pages,
                sheet: plan.sheet,
                scale: plan.scale
            });
            paperInfo = plan;
            note = plan.note;
        });
        if (groups.length > 1) note = `${note}，共 ${groups.length} 张纸`;
    }

    /** 预览尺寸：模式不同，取「最能说明问题」的那一眼。 */
    const first = files[0];
    let previewWidth = first.width;
    let previewHeight = first.height;
    let previewPages = files.length;
    if (mode === 'long') {
        const totalPt = pageSizes.reduce((sum, size) => sum + applyRotation(size).h, 0) + paper.mmToPt(params.gapMm) * Math.max(0, pages.length - 1) + paper.mmToPt(params.marginMm) * 2;
        const dpiPreview = previewDpi({ totalPt, maxPx: 6000, baseDpi: 30 });
        previewWidth = Math.round(paper.ptToPx(paper.planLong({ pages: pageSizes.map(applyRotation), gapMm: params.gapMm, marginMm: params.marginMm }).widthPt, dpiPreview));
        previewHeight = Math.round(paper.ptToPx(totalPt, dpiPreview));
        previewPages = 1;
    } else if (mode !== 'pages') {
        previewWidth = Math.max(1, Math.round(first.width * 0.5));
        previewHeight = Math.max(1, Math.round(first.height * 0.5));
        previewPages = 1;
    }

    return {
        mode,
        dpi,
        ext,
        files,
        note,
        paper: paperInfo === null ? null : {
            name: paperInfo.sheet.name,
            orientation: paperInfo.sheet.orientation,
            mm: [Math.round(paper.ptToMm(paperInfo.sheet.wPt)), Math.round(paper.ptToMm(paperInfo.sheet.hPt))],
            scale: paperInfo.scale,
            sourcePaper: paperInfo.sourcePaper
        },
        previewWidth,
        previewHeight,
        previewPages
    };
}

/** 页的 /Rotate 90/270 会让宽高对调（渲染出来就是这样）。 */
function applyRotation(size) {
    const rotated = size.rotate === 90 || size.rotate === 270 || size.rotate === -90 || size.rotate === -270;
    return rotated ? { w: size.h, h: size.w, rotate: size.rotate } : { w: size.w, h: size.h, rotate: size.rotate };
}

/** 纸名放进文件名时的样子。 */
function sheetToken(name) {
    return name === '自定义' ? '自定义尺寸' : name;
}

/** 时间戳占位符。 */
function timestampValues() {
    const now = new Date();
    const pad2 = (value) => String(value).padStart(2, '0');
    return {
        date: `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`,
        time: `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
    };
}

/** 计划 → 面板用的精简结构。 */
function publicPlan(plan, params) {
    const files = plan.files.slice(0, 200).map((file) => ({
        name: file.name,
        width: file.width,
        height: file.height,
        pages: file.pages,
        sheet: file.sheet === undefined ? null : { name: file.sheet.name, orientation: file.sheet.orientation },
        scale: file.scale ?? 1
    }));
    const maxWidth = Math.max(...plan.files.map((file) => file.width));
    const maxHeight = Math.max(...plan.files.map((file) => file.height));
    const totalPixels = plan.files.reduce((sum, file) => sum + file.width * file.height, 0);
    /** 提前说清楚「这一版会有多大」，别等导出 5 分钟才发现。 */
    const largestFilePixels = Math.max(...plan.files.map((file) => file.width * file.height));
    let warning = null;
    if (totalPixels > 200 * 1000 * 1000) {
        warning = `这一版总输出约 ${(totalPixels / 1e6).toFixed(0)} M 像素，会很大也会很慢；建议把 dpi 降到 150 左右，或者少选几页。`;
    } else if (largestFilePixels > 80 * 1000 * 1000) {
        warning = `单张图就有 ${(largestFilePixels / 1e6).toFixed(0)} M 像素（约 ${maxWidth}×${maxHeight}），超过这个量级很多看图软件会打不开；建议把 dpi 降到 150 左右。`;
    }
    return {
        mode: plan.mode,
        dpi: plan.dpi,
        format: plan.ext,
        outDir: params.outDir,
        count: plan.files.length,
        files,
        truncated: plan.files.length > files.length,
        maxWidth,
        maxHeight,
        totalPixels,
        paper: plan.paper,
        note: plan.note,
        warning,
        preview: { width: plan.previewWidth, height: plan.previewHeight, pages: plan.previewPages }
    };
}

/**
 * 渲染一张低 dpi 的导出预览。
 * @param options.store / engine / doc / params / plan / file / signal / task / config。
 * @returns {Promise<object>} 预览结果。
 */
async function renderPreview(options) {
    const { store, engine, doc, params, plan, dir, key, signal, task } = options;
    task.report(0, '渲染预览…');
    const workDir = store.makeWorkDir('preview');
    try {
        /** 逐页：每页都是独立文件，预览画选中的第一页（面板里写清楚了是哪一页）。 */
        if (params.mode === 'pages') {
            const page = params.pages[0];
            const size = applyRotation(doc.sizes[page - 1] ?? doc.sizes[0]);
            const dpi = previewDpi({ totalPt: Math.max(size.w, size.h), maxPx: PREVIEW_MAX_PX, baseDpi: params.dpi });
            const buffer = await engine.renderPageBuffer({
                pdfPath: doc.path,
                page,
                dpi,
                transparent: params.background === 'transparent',
                signal
            });
            const file = path.join(dir, `pv-${key}-1.png`);
            fs.writeFileSync(file, buffer);
            const dims = pngPixelSize(buffer.subarray(0, 33)) ?? { width: plan.previewWidth, height: plan.previewHeight };
            task.report(1, '预览好了');
            return {
                kind: 'page',
                sheets: null,
                pages: params.pages.length,
                previewPages: 1,
                partial: false,
                partialNote: null,
                files: [{
                    file: path.basename(file),
                    width: dims.width,
                    height: dims.height,
                    pages: [page],
                    index: 1,
                    bytes: buffer.length
                }]
            };
        }

        /** 长图：整张画（超出预算先压 dpi，压到看不清才截断并说明）。 */
        if (params.mode === 'long') {
            const longPlan = planLongPreview(plan, params);
            const rendered = await renderPagesToPpm({
                store, engine, doc,
                pages: longPlan.pages,
                dpi: longPlan.dpi,
                workDir,
                signal,
                task
            });
            const file = path.join(dir, `pv-${key}-1.png`);
            const result = await composeLong({
                files: rendered.files,
                dpi: longPlan.dpi,
                gapMm: params.gapMm,
                marginMm: params.marginMm,
                background: params.background,
                outPath: file,
                signal,
                onProgress: (ratio) => task.report(ratio, '拼长图…')
            });
            task.report(1, '预览好了');
            return {
                kind: 'long',
                sheets: null,
                pages: params.pages.length,
                previewPages: longPlan.pages.length,
                partial: longPlan.partial,
                partialNote: longPlan.partial
                    ? `整张太长，这里只画了前 ${longPlan.pages.length} / ${params.pages.length} 页（成品是全部页）`
                    : null,
                files: [{
                    file: path.basename(file),
                    width: result.width,
                    height: result.height,
                    pages: longPlan.pages,
                    index: 1,
                    bytes: fs.statSync(file).size
                }]
            };
        }

        /**
         * 纸张拼接：**每一张纸都画出来** —— 预览要回答的是「这 10 张纸各长什么样」，
         * 只给第 1 张等于没回答。张数与总像素有预算，超了会少画几张并在面板里说明。
         */
        const cells = params.mode === 'sheet4' ? 4 : 2;
        const previewDpiUsed = previewDpiForMode({ plan, params });
        const sheetPixels = previewSheetPixels(plan, previewDpiUsed);
        const sheetPlan = sheetPreviewGroups({
            pages: params.pages,
            cells,
            limit: PREVIEW_SHEET_LIMIT,
            pixelBudget: PREVIEW_TOTAL_SHEET_PIXEL_BUDGET,
            sheetPixels
        });
        /** 所有选中页一次渲染成 PPM，再分别拼每张纸 —— 不在循环里重复渲染。 */
        const rendered = await renderPagesToPpm({
            store, engine, doc,
            pages: params.pages,
            dpi: previewDpiUsed,
            workDir,
            signal,
            task
        });
        const files = [];
        for (let index = 0; index < sheetPlan.groups.length; index += 1) {
            throwIfAborted(signal);
            const group = sheetPlan.groups[index];
            const groupFiles = group.map((page) => rendered.files[params.pages.indexOf(page)]);
            const file = path.join(dir, `pv-${key}-${index + 1}.png`);
            const result = await composeSheet({
                files: groupFiles,
                dpi: previewDpiUsed,
                cols: params.cols,
                rows: params.rows,
                target: params.target,
                orientation: params.orientation,
                marginMm: params.marginMm,
                gutterMm: params.gutterMm,
                cropMarks: params.cropMarks,
                background: params.background,
                outPath: file,
                signal,
                onProgress: (ratio) => task.report(index + ratio, `拼第 ${index + 1} / ${sheetPlan.groups.length} 张纸…`)
            });
            files.push({
                file: path.basename(file),
                width: result.width,
                height: result.height,
                pages: group,
                index: index + 1,
                bytes: fs.statSync(file).size
            });
            task.report(index + 1, `已画好 ${index + 1} / ${sheetPlan.groups.length} 张纸`);
        }
        return {
            kind: 'sheet',
            sheets: sheetPlan.total,
            pages: params.pages.length,
            previewPages: files.length,
            partial: sheetPlan.truncated,
            partialNote: sheetPlan.truncated
                ? `一共 ${sheetPlan.total} 张纸，这里只画了前 ${files.length} 张（成品是全部 ${sheetPlan.total} 张）`
                : null,
            files
        };
    } finally {
        removeDirSafe(workDir);
    }
}

/**
 * 一张拼接预览图的像素数。
 *
 * 注意：`plan.files[].width/height` 是**全分辨率下的像素**，要先换回点，再按预览
 * dpi 换算 —— 直接拿它当点用会把预算算小一个数量级（10 张纸只画 4 张）。
 *
 * @param plan 导出计划。
 * @param previewDpiUsed 预览 dpi。
 * @returns {number} 单张预览的像素数（没有计划时返回 0）。
 */
function previewSheetPixels(plan, previewDpiUsed) {
    const first = plan.files[0];
    if (first === undefined) return 0;
    const widthPt = paper.pxToPt(first.width, plan.dpi);
    const heightPt = paper.pxToPt(first.height, plan.dpi);
    return Math.round(paper.ptToPx(widthPt, previewDpiUsed)) * Math.round(paper.ptToPx(heightPt, previewDpiUsed));
}

/**
 * 拼接预览要画哪几张纸。
 *
 * @param options.pages 选中页。
 * @param options.cells 每张纸几格（2 或 4）。
 * @param options.limit 张数上限。
 * @param options.pixelBudget 所有预览图的总像素预算。
 * @param options.sheetPixels 单张预览的像素数。
 * @returns {{groups: number[][], total: number, shown: number, truncated: boolean}} 分组结果。
 */
function sheetPreviewGroups(options) {
    const cells = Math.max(1, options.cells ?? 2);
    const pages = options.pages ?? [];
    const total = Math.ceil(pages.length / cells);
    let count = Math.max(1, Math.min(total, options.limit ?? total));
    if (Number.isFinite(options.pixelBudget) && Number.isFinite(options.sheetPixels) && options.sheetPixels > 0) {
        count = Math.max(1, Math.min(count, Math.floor(options.pixelBudget / options.sheetPixels)));
    }
    const groups = [];
    for (let index = 0; index < Math.min(count, total); index += 1) {
        groups.push(pages.slice(index * cells, (index + 1) * cells));
    }
    return { groups, total, shown: groups.length, truncated: groups.length < total };
}

/**
 * 读预览缓存清单（版本不对、图片丢了，都当没有）。
 * @param file 清单路径。
 * @returns {object|null} 清单。
 */
function readPreviewManifest(file) {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed?.version !== PREVIEW_MANIFEST_VERSION) return null;
        if (!Array.isArray(parsed.files) || parsed.files.length === 0) return null;
        const dir = path.dirname(file);
        for (const item of parsed.files) {
            if (typeof item.file !== 'string' || !fs.existsSync(path.join(dir, item.file))) return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

/**
 * 清单 → 面板用的结构（给每张图补上 URL 与绝对路径）。
 * @param manifest 清单。
 * @param doc 文档。
 * @param dir 缓存目录（绝对路径，供「用系统看图打开」用）。
 * @param plan 导出计划。
 * @param params 导出参数。
 * @returns {object} 面板用的预览结构。
 */
function publicPreview(manifest, doc, dir, plan, params) {
    const files = manifest.files.map((item) => ({
        url: `${PREFIX}/cached?doc=${encodeURIComponent(doc.id)}&file=${item.file}`,
        file: item.file,
        filePath: path.join(dir, item.file),
        width: item.width,
        height: item.height,
        pages: item.pages ?? [],
        index: item.index ?? 1
    }));
    const first = files[0];
    const totalBytes = manifest.files.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
    return {
        kind: manifest.kind,
        files,
        sheets: manifest.sheets ?? null,
        pages: manifest.pages ?? params.pages.length,
        previewPages: manifest.previewPages ?? 1,
        partial: manifest.partial === true,
        partialNote: manifest.partialNote ?? null,
        width: first?.width ?? plan.previewWidth,
        height: first?.height ?? plan.previewHeight,
        bytes: totalBytes,
        plan: publicPlan(plan, params)
    };
}

/**
 * 预览的元信息：这一张预览到底覆盖了成品的多少。
 *
 * 「预览只画了一部分」这件事必须能算出来、并且能告诉用户（缓存命中的那条路
 * 也要能算，不能只有刚渲染完才知道）。
 *
 * @param plan 导出计划。
 * @param params 导出参数。
 * @returns {{kind: string, sheets: number|null, pages: number, previewPages: number, partial: boolean}} 元信息。
 */
function previewMeta(plan, params) {
    if (params.mode === 'pages') {
        return { kind: 'page', sheets: null, pages: params.pages.length, previewPages: 1, partial: false };
    }
    if (params.mode === 'long') {
        const longPlan = planLongPreview(plan, params);
        return {
            kind: 'long',
            sheets: null,
            pages: params.pages.length,
            previewPages: longPlan.pages.length,
            partial: longPlan.partial
        };
    }
    const cells = params.mode === 'sheet4' ? 4 : 2;
    const sheetPlan = sheetPreviewGroups({ pages: params.pages, cells, limit: PREVIEW_SHEET_LIMIT });
    return {
        kind: 'sheet',
        sheets: sheetPlan.total,
        pages: params.pages.length,
        previewPages: sheetPlan.shown,
        partial: sheetPlan.truncated
    };
}

/**
 * 长图预览的 dpi 与页范围。
 *
 * 策略（顺序很重要）：
 *   1. 先按「可读宽度 ≈ 900 px」定 dpi —— 这个宽度下页面上的字是看得清的；
 *   2. 整张超出预算（总像素 / 总高度）就把 dpi 等比压下来：**形状永远和成品一致**，
 *      只是整体变小；
 *   3. 压到 dpi < 14 已经没意义了（几千页那种），才退化成「用可读 dpi 只渲染前
 *      几页」，并标 `partial` 让面板如实说出来。
 *
 * @param plan 全分辨率下的导出计划。
 * @param params 导出参数。
 * @returns {{dpi: number, pages: number[], partial: boolean}} 预览方案。
 */
function planLongPreview(plan, params) {
    const first = plan.files[0];
    if (first === undefined) return { dpi: 24, pages: params.pages, partial: false };
    const widthPt = (first.width * 72) / plan.dpi;
    const heightPt = (first.height * 72) / plan.dpi;
    const readableDpi = Math.max(10, Math.min(150, Math.round((PREVIEW_LONG_WIDTH_PX * 72) / Math.max(1, widthPt))));
    const pixelSize = (dpi) => [
        Math.max(1, Math.round(paper.ptToPx(widthPt, dpi))),
        Math.max(1, Math.round(paper.ptToPx(heightPt, dpi)))
    ];
    const [startW, startH] = pixelSize(readableDpi);
    let dpi = readableDpi;
    if (startW * startH > PREVIEW_TOTAL_PIXEL_BUDGET || startH > PREVIEW_LONG_MAX_PX) {
        const shrink = Math.min(
            1,
            Math.sqrt(PREVIEW_TOTAL_PIXEL_BUDGET / (startW * startH)),
            PREVIEW_LONG_MAX_PX / startH
        );
        dpi = Math.max(1, Math.floor(readableDpi * shrink));
    }
    if (dpi >= PREVIEW_MIN_WHOLE_DPI) return { dpi, pages: params.pages, partial: false };

    /** 整张实在太小：退回可读 dpi，只渲染前几页。 */
    const marginPt = paper.mmToPt(params.marginMm ?? 0);
    const gapPt = paper.mmToPt(params.gapMm ?? 0);
    const perPagePt = Math.max(1, (heightPt - marginPt * 2 - gapPt * (params.pages.length - 1)) / params.pages.length);
    const budgetPt = (PREVIEW_PARTIAL_MAX_PX * 72) / readableDpi;
    const keep = Math.max(1, Math.floor((budgetPt - marginPt * 2) / (perPagePt + gapPt)));
    const pages = params.pages.slice(0, Math.min(keep, params.pages.length));
    return { dpi: readableDpi, pages, partial: pages.length < params.pages.length };
}

/**
 * 预览用的 dpi（拼接模式）。
 *
 * 预览的目标不是「还原成品分辨率」（那是导出的活），而是「一眼看清排版」：
 * 整张纸的长边落在 ~1600 px，看清格子、留白、裁切标记。
 */
function previewDpiForMode(options) {
    const { plan } = options;
    const first = plan.files[0];
    if (first === undefined) return 24;
    const longSidePt = (Math.max(first.width, first.height) * 72) / plan.dpi;
    const dpi = previewDpi({ totalPt: longSidePt, maxPx: 1600, baseDpi: 96 });
    return Math.max(12, Math.min(96, dpi));
}

/**
 * 把选中的页渲染成 PPM（供合成用）。
 *
 * 连续页一次 gs 跑完；断开的页分成几段。返回的文件顺序 = 传入页码的顺序。
 *
 * @param options.store / engine / doc / pages / dpi / workDir / signal / task / total。
 * @returns {Promise<{files: string[], dpi: number}>} PPM 文件列表。
 */
async function renderPagesToPpm(options) {
    const { engine, doc, pages, dpi, workDir, signal, task } = options;
    const runs = groupRuns(pages);
    const outputs = new Map();
    let done = 0;
    for (const run of runs) {
        throwIfAborted(signal);
        const subdir = path.join(workDir, `run-${run.first}-${run.last}`);
        fs.mkdirSync(subdir, { recursive: true });
        const result = await engine.render({
            pdfPath: doc.path,
            first: run.first,
            last: run.last,
            dpi,
            device: 'ppmraw',
            outDir: subdir,
            outPattern: 'p-%05d.ppm',
            signal,
            onProgress: () => {
                done += 1;
                if (typeof task?.report === 'function') task.report(done, '渲染页面…');
            }
        });
        result.files.forEach((file, index) => {
            outputs.set(run.first + index, file);
        });
    }
    const files = pages.map((page) => outputs.get(page)).filter((file) => typeof file === 'string');
    if (files.length !== pages.length) {
        throw new Error(`只渲染出 ${files.length} / ${pages.length} 页，导出中止。`);
    }
    return { files, dpi };
}

/** 把页码按每张纸的格子数分组。 */
function groupPagesForSheets(pages, cells) {
    const groups = [];
    for (let index = 0; index < pages.length; index += cells) groups.push(pages.slice(index, index + cells));
    return groups;
}

/**
 * 真正跑一次导出。
 *
 * @param options.store / engine / doc / params / signal / task / config。
 * @returns {Promise<object>} 结果（文件清单 + 摘要）。
 */
async function runExport(options) {
    const { store, engine, doc, params, signal, task } = options;
    const started = Date.now();
    const outDir = params.outDir;
    ensureDirectory(outDir);

    const plan = planOutputs({ doc, pages: params.pages, mode: params.mode, params });
    const results = [];

    if (params.mode === 'pages') {
        await exportPages({ store, engine, doc, params, plan, outDir, signal, task, results });
    } else {
        await exportComposed({ store, engine, doc, params, plan, outDir, signal, task, results });
    }

    const totalBytes = results.reduce((sum, item) => sum + item.bytes, 0);
    return {
        mode: params.mode,
        dpi: params.dpi,
        format: params.format,
        outDir,
        files: results,
        summary: {
            count: results.length,
            totalBytes,
            ms: Date.now() - started,
            note: plan.note,
            paper: plan.paper,
            firstPath: results[0]?.path ?? null
        }
    };
}

/** 逐页导出：gs 直接出 PNG/JPG，临时名落盘后改名成模板名（同目录 rename，几乎零成本）。 */
async function exportPages(options) {
    const { store, engine, doc, params, plan, outDir, signal, task, results } = options;
    const runs = groupRuns(params.pages);
    const extension = params.format === 'jpg' ? 'jpg' : 'png';
    let done = 0;
    for (const run of runs) {
        throwIfAborted(signal);
        /**
         * 每次渲染都进自己的临时目录：gs 是按 `%d`（段内序号）命名的，如果直接
         * 输出到导出目录，`listOutputs` 会把目录里已有的文件一起数进来 —— 上次
         * 导出的结果会被当成本次的页。
         */
        const runDir = store.makeWorkDir(`pages-${run.first}-${run.last}`);
        try {
            const renderResult = await engine.render({
                pdfPath: doc.path,
                first: run.first,
                last: run.last,
                dpi: params.dpi,
                device: params.background === 'transparent' ? 'pngalpha' : (params.format === 'jpg' ? 'jpeg' : 'png16m'),
                outDir: runDir,
                outPattern: `%05d.${extension}`,
                extraArgs: params.format === 'jpg' ? [`-dJPEGQ=${params.quality}`] : [],
                signal,
                timeoutMs: 30 * 60 * 1000
            });
            for (let index = 0; index < renderResult.files.length; index += 1) {
                throwIfAborted(signal);
                const page = run.first + index;
                const templateFile = plan.files.find((file) => file.pages[0] === page);
                const target = uniquePath(outDir, templateFile?.name ?? `${doc.stem}-p${page}.${extension}`, params.overwrite);
                moveFile(renderResult.files[index], target);
                const stat = fs.statSync(target);
                const dims = params.format === 'png' ? pngPixelSize(fs.readFileSync(target).subarray(0, 33)) : null;
                results.push({
                    path: target,
                    name: path.basename(target),
                    page,
                    bytes: stat.size,
                    width: dims?.width ?? templateFile?.width ?? 0,
                    height: dims?.height ?? templateFile?.height ?? 0
                });
                done += 1;
                task.report(done, `已导出第 ${page} 页`);
            }
        } finally {
            removeDirSafe(runDir);
        }
    }
}

/**
 * 移动文件：优先 rename（同卷几乎零成本），跨卷时退化成复制 + 删除。
 * @param from 源。
 * @param to 目标。
 */
function moveFile(from, to) {
    try {
        fs.renameSync(from, to);
        return;
    } catch (error) {
        if (error?.code !== 'EXDEV') throw error;
    }
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
}

/** 长图 / 拼接：先出 PPM，再合成一张 PNG。 */
async function exportComposed(options) {
    const { store, engine, doc, params, plan, outDir, signal, task, results } = options;
    const workDir = store.makeWorkDir(`${params.mode}-${doc.id}`);
    try {
        /** 一次性把选中页渲染成 PPM（多张纸也只渲染一次，复用像素）。 */
        const rendered = await renderPagesToPpm({
            store, engine, doc,
            pages: params.pages,
            dpi: params.dpi,
            workDir,
            signal,
            task
        });
        if (params.mode === 'long') {
            const target = uniquePath(outDir, plan.files[0].name, params.overwrite);
            const result = await composeLong({
                files: rendered.files,
                dpi: params.dpi,
                gapMm: params.gapMm,
                marginMm: params.marginMm,
                background: params.background,
                outPath: target,
                signal,
                onProgress: (ratio) => task.report(Math.round(ratio * params.pages.length), '合并长图…')
            });
            results.push({
                path: target,
                name: path.basename(target),
                bytes: result.bytes,
                width: result.width,
                height: result.height,
                pages: params.pages
            });
            task.report(params.pages.length, '长图完成');
            return;
        }

        const cells = params.mode === 'sheet4' ? 4 : 2;
        const groups = groupPagesForSheets(params.pages, cells);
        for (let index = 0; index < groups.length; index += 1) {
            throwIfAborted(signal);
            const group = groups[index];
            const groupFiles = group.map((page) => rendered.files[params.pages.indexOf(page)]);
            const target = uniquePath(outDir, plan.files[index]?.name ?? `${doc.stem}-sheet-${index + 1}.png`, params.overwrite);
            const result = await composeSheet({
                files: groupFiles,
                dpi: params.dpi,
                cols: params.cols,
                rows: params.rows,
                target: params.target,
                orientation: params.orientation,
                marginMm: params.marginMm,
                gutterMm: params.gutterMm,
                cropMarks: params.cropMarks,
                background: params.background,
                outPath: target,
                signal,
                onProgress: (ratio) => task.report(Math.round((index + ratio) * cells), `拼第 ${index + 1} 张纸…`)
            });
            results.push({
                path: target,
                name: path.basename(target),
                bytes: result.bytes,
                width: result.width,
                height: result.height,
                pages: group,
                sheet: result.sheet
            });
        }
        task.report(params.pages.length, `拼好 ${groups.length} 张纸`);
    } finally {
        removeDirSafe(workDir);
    }
}

/** 确保目录存在且可写。 */
function ensureDirectory(dir) {
    try {
        const stat = fs.statSync(dir);
        if (!stat.isDirectory()) throw badRequest('bad-outdir', `${dir} 不是文件夹。`);
    } catch (error) {
        if (error?.code === 'bad-outdir') throw error;
        try {
            fs.mkdirSync(dir, { recursive: true });
        } catch (mkdirError) {
            throw badRequest('not-writable', `建不了导出目录 ${dir}：${mkdirError?.message ?? mkdirError}`);
        }
    }
    try {
        fs.accessSync(dir, fs.constants.W_OK);
    } catch {
        throw badRequest('not-writable', `没有写入权限：${dir}`);
    }
}

/** 安全删目录。 */
function removeDirSafe(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        /* 忽略 */
    }
}

/** 把页码切连续段。 */
function groupRuns(pages) {
    const sorted = [...new Set(pages)].sort((a, b) => a - b);
    const runs = [];
    for (const page of sorted) {
        const last = runs[runs.length - 1];
        if (last !== undefined && page === last.last + 1) last.last = page;
        else runs.push({ first: page, last: page });
    }
    return runs;
}

/** 预览缓存键：参数一变就是另一张。 */
function previewKey(docId, params) {
    return createHash('sha1')
        .update(JSON.stringify({
            docId,
            mode: params.mode,
            pages: params.pages,
            dpi: params.dpi,
            format: params.format,
            background: params.background,
            target: params.target,
            orientation: params.orientation,
            marginMm: params.marginMm,
            gutterMm: params.gutterMm,
            gapMm: params.gapMm,
            cropMarks: params.cropMarks
        }))
        .digest('hex')
        .slice(0, 12);
}

module.exports = {
    PREFIX,
    createRoutes,
    registerRoutes,
    normalizeExport,
    normalizePages,
    planOutputs,
    planLongPreview,
    previewMeta,
    publicPreview,
    previewSheetPixels,
    sheetPreviewGroups,
    previewKey,
    groupRuns,
    applyRotation,
    DEFAULTS,
    MODES,
    MIN_DPI,
    MAX_DPI,
    MAX_PAGES
};
