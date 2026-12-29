'use strict';

/**
 * 编译层：把 TikZ 源码编成 SVG（预览）/ PDF（导出）。
 *
 * 设计要点：
 *   - 引擎按内容自动选：含中文走 xelatex（XDV）+ dvisvgm，纯 ASCII 走最快的
 *     latex（DVI）+ dvisvgm；面板里可以手动锁定。lualatex 一律不用 —— 本机实测
 *     首次运行会触发字体缓存，卡一分钟以上。
 *   - 单次编译有硬超时，超时把整个进程组一起杀掉，绝不留下孤儿 latex 进程。
 *   - 相同代码并发去重（边打字边编译时不会排队堆进程），结果进 LRU 缓存。
 *   - 工作目录固定在系统临时区下一个纯 ASCII 路径，避免 TeX 处理非 ASCII 路径。
 */

const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// P0-02 修复：复用项目统一的多平台命令探测（Windows 用 where，Unix 用 which）。
// 原先写死 `/usr/bin/env which`，Windows 上无此路径导致整套工具链恒为 null。
// compile.cjs 位于 runtime/v2/vendor/tikz-compiler/，platform.cjs 在 runtime/ 根。
const { findBinary: platformFindBinary } = require('../../../platform.cjs');

const { buildDocument, hasCJK } = require('./doc.cjs');
const { parseLog } = require('./logparse.cjs');
const { LruCache } = require('./cache.cjs');

/** 默认超时。 */
const DEFAULT_TIMEOUT_MS = 15000;

/** 默认结果缓存条数。 */
const DEFAULT_CACHE_SIZE = 256;

/** 版本号进缓存 key：改了导言区/编译参数就不会命中旧图。 */
const CACHE_VERSION = 'v1';

/**
 * 找可执行文件：先看 TeX Live 的固定位置，再退回 PATH。
 * @param name 可执行文件名。
 * @param candidates 额外的候选绝对路径。
 * @returns {string|null} 找到的路径。
 */
function findBinary(name, candidates = []) {
    for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) return candidate;
    }
    // 跨平台 PATH 探测：内部按平台选 where / which，不再写死 /usr/bin/env。
    return platformFindBinary(name);
}

/** 本机工具链位置。 */
const TOOLS = {
    latex: findBinary('latex', ['/Library/TeX/texbin/latex']),
    pdflatex: findBinary('pdflatex', ['/Library/TeX/texbin/pdflatex']),
    xelatex: findBinary('xelatex', ['/Library/TeX/texbin/xelatex']),
    dvisvgm: findBinary('dvisvgm', ['/Library/TeX/texbin/dvisvgm']),
    gs: findBinary('gs', ['/usr/local/bin/gs', '/opt/homebrew/bin/gs'])
};

/**
 * 跑一个子进程，带硬超时与「杀整个进程组」。
 * @param command 可执行文件路径。
 * @param args 参数数组。
 * @param options.cwd 工作目录。
 * @param options.timeoutMs 超时毫秒。
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, timedOut: boolean}>}
 */
function run(command, args, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, {
                cwd: options.cwd,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: true // 自成进程组，超时时可以整组杀掉
            });
        } catch (error) {
            resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error), timedOut: false });
            return;
        }

        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;

        const killGroup = (signal) => {
            try {
                process.kill(-child.pid, signal);
            } catch {
                try {
                    child.kill(signal);
                } catch {
                    /* 已经退出 */
                }
            }
        };

        const timer = setTimeout(() => {
            timedOut = true;
            killGroup('SIGKILL');
        }, timeoutMs);

        child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

        const finish = (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr, timedOut });
        };

        child.on('error', (error) => {
            stderr += String(error?.message ?? error);
            finish(-1);
        });
        child.on('close', (code) => finish(code));
    });
}

/**
 * 判断 SVG 是否「完全没有墨迹」。
 *
 * 判据放得很宽（某一边 < 0.05pt）：0.05~4pt 那种「薄片图」另有 isSliverSvg 来
 * 告警，而不是直接当失败 —— 内容确实是用户写的，只是被压扁了。
 *
 * @param size summarizeSvg 的结果。
 * @returns {boolean} 空图返回 true。
 */
function isEmptySvg(size) {
    const parts = String(size.viewBox ?? '').trim().split(/\s+/).map(Number);
    if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) return true;
    return parts[2] < 0.05 || parts[3] < 0.05;
}

/**
 * 判断是不是「薄片图」：有墨迹，但某个方向被压得几乎为零（0.05pt ~ 4pt）。
 * 典型成因：矩形/椭圆的两个角点共线。这种图不该当失败（内容确实是用户写的），
 * 但要提醒一句，否则用户看到"成功了"却只有一条线。
 * @param size summarizeSvg 的结果。
 * @returns {boolean} 是薄片返回 true。
 */
function isSliverSvg(size) {
    const parts = String(size.viewBox ?? '').trim().split(/\s+/).map(Number);
    if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) return false;
    const flat = Math.min(parts[2], parts[3]);
    return flat >= 0.05 && flat < 4;
}

/** 从 dvisvgm 的 SVG 文本里去掉 XML 声明，顺手取 viewBox 与尺寸。 */
function summarizeSvg(svg) {
    // dvisvgm 的属性用单引号，别的工具可能用双引号 —— 两种都要认。
    const clean = svg.replace(/^<\?xml[^>]*\?>\s*/i, '');
    const attr = (name) => new RegExp(`${name}=["']([^"']+)["']`).exec(clean)?.[1] ?? '';
    const viewBox = attr('viewBox');
    const width = attr('width');
    const height = attr('height');
    return { svg: clean, viewBox, width, height, bytes: Buffer.byteLength(clean, 'utf8') };
}

/** 临时工作目录：系统临时区下的纯 ASCII 路径。 */
function workDirRoot() {
    return path.join(os.tmpdir(), 'dsh-tikz-editor');
}

/** 每次编译独占一个子目录，编译完删掉（缓存命中时不建目录）。 */
function makeJobDir() {
    const base = workDirRoot();
    fs.mkdirSync(base, { recursive: true });
    return fs.mkdtempSync(path.join(base, 'job-'));
}

/** 安全删除目录。 */
function removeDir(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        /* 删不掉就留给系统临时区清理 */
    }
}

/** 引擎 → 可执行文件。 */
function engineCommand(engine) {
    if (engine === 'xelatex') return { bin: TOOLS.xelatex, name: 'xelatex' };
    if (engine === 'pdflatex') return { bin: TOOLS.pdflatex, name: 'pdflatex' };
    return { bin: TOOLS.latex, name: 'latex' };
}

/**
 * 某引擎的中间产物。
 * latex → main.dvi；xelatex → main.xdv（都能直接交给 dvisvgm）；
 * pdflatex → main.pdf，但本机 dvisvgm 没有编译 MuPDF 支持（实测 TeX Live 2025
 * 官方版），它的 PDF 转不了 SVG，所以 `svgDirectly: false` 让上层回退到 latex+DVI。
 *
 * @param engine 引擎名。
 * @param dir 工作目录。
 * @returns {{ext: string, intermediate: string, svgDirectly: boolean}}
 */
function engineArtifact(engine, dir) {
    if (engine === 'xelatex') {
        return { ext: 'xdv', intermediate: path.join(dir, 'main.xdv'), svgDirectly: true };
    }
    if (engine === 'pdflatex') {
        return { ext: 'pdf', intermediate: path.join(dir, 'main.pdf'), svgDirectly: false };
    }
    return { ext: 'dvi', intermediate: path.join(dir, 'main.dvi'), svgDirectly: true };
}

/**
 * 把源码规范化，用于缓存键：去掉行尾空白与整行注释。
 *
 * 这样「加一行注释」「调一下缩进」不会触发重新编译 —— 边看边注释是很常见的动作，
 * 图没变就不该重跑一遍 TeX。
 * @param code 源码。
 * @returns {string} 规范化后的源码。
 */
function normalizeForCache(code) {
    return String(code ?? '')
        .split('\n')
        // 去掉行尾注释（`\%` 转义的不算）与行尾空白
        .map((line) => line.replace(/(?<!\\)%.*$/, '').replace(/\s+$/, ''))
        .filter((line) => line !== '')
        .join('\n')
        .trim();
}

/** 缓存键：预览 / PDF / 带字体 SVG 各自的产物类型进 key，改导言区或参数就会自动失效。 */
const previewKey = (document, engine) => createHash('sha256')
    .update([CACHE_VERSION, 'svg', engine, document].join('\u0000')).digest('hex');

/** 只算预览缓存键（不含 PDF/SVG 字体那些产物）。 */
function previewCacheKey(code, engine, options = {}) {
    return previewKey(`${normalizeForCache(code)}\u0000${engine}\u0000${options.border ?? ''}\u0000${options.preamble ?? ''}`, engine);
}
const pdfKey = (document, engine) => createHash('sha256')
    .update([CACHE_VERSION, 'pdf', engine, document].join('\u0000')).digest('hex');
const svgFontsKey = (document, engine) => createHash('sha256')
    .update([CACHE_VERSION, 'svg-fonts', engine, document].join('\u0000')).digest('hex');

/**
 * 选引擎。
 * @param code 用户代码。
 * @param requested 'auto' | 'latex' | 'pdflatex' | 'xelatex'。
 * @returns {{engine: string, reason: string}} 引擎与选择理由（给面板显示）。
 */
function chooseEngine(code, requested = 'auto') {
    if (requested === 'latex' || requested === 'pdflatex' || requested === 'xelatex') {
        return { engine: requested, reason: '手动指定' };
    }
    if (hasCJK(code)) return { engine: 'xelatex', reason: '检测到中文，自动切换' };
    return { engine: 'latex', reason: '纯 ASCII，走最快通路' };
}

/**
 * 编译主体。
 */
class TikzCompiler {
    /**
     * @param options.timeoutMs 单次编译硬超时。
     * @param options.cacheSize 结果缓存条数。
     * @param options.log 日志函数。
     */
    constructor(options = {}) {
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        // 内存上限：按条数 + 字节双限。预览 SVG 动辄几十 KB，几张复杂图就能吃掉几十 MB。
        this.cache = new LruCache(options.cacheSize ?? DEFAULT_CACHE_SIZE, { maxBytes: options.cacheBytes ?? 64 * 1024 * 1024 });
        this.pdfCache = new LruCache(32, { maxBytes: 48 * 1024 * 1024 });
        this.svgFontsCache = new LruCache(16, { maxBytes: 32 * 1024 * 1024 });
        this.logCache = new LruCache(64, { maxBytes: 8 * 1024 * 1024 });
        /** key → Promise，相同请求合并成一次编译。 */
        this.inflight = new Map();
        this.log = options.log ?? (() => {});
        this.stats = { compiles: 0, cacheHits: 0, dedupes: 0, failures: 0, timeouts: 0 };
        /** 当前正在跑的编译数，用于把并发限制在 4 路。 */
        this.running = 0;
        this.queue = [];
    }

    /** 工具链体检（面板启动时显示）。 */
    toolchain() {
        return Object.fromEntries(Object.entries(TOOLS).map(([name, bin]) => [name, bin ?? null]));
    }

    /** 清空缓存。 */
    clearCache() {
        this.cache.clear();
        this.pdfCache.clear();
        this.svgFontsCache.clear();
        this.logCache.clear();
    }

    /** 缓存当前占用（字节，估算）。 */
    cacheBytes() {
        return {
            preview: this.cache.bytes,
            pdf: this.pdfCache.bytes,
            svgFonts: this.svgFontsCache.bytes,
            log: this.logCache.bytes
        };
    }

    /** 以 4 路并发闸门跑任务。 */
    async #gated(task) {
        if (this.running >= 4) {
            await new Promise((resolve) => this.queue.push(resolve));
        }
        this.running += 1;
        try {
            return await task();
        } finally {
            this.running -= 1;
            const next = this.queue.shift();
            if (typeof next === 'function') next();
        }
    }

    /**
     * 编译一份代码，只产出「实时预览」需要的 SVG（最快通路）。
     * PDF 与带字体 SVG 属于导出，按需生成，不拖慢打字时的每一帧。
     *
     * @param code 用户代码。
     * @param options.engine 'auto' 或具体引擎。
     * @param options.border 裁边。
     * @param options.preamble 追加导言。
     * @param options.autoCJK 中文自动切 xelatex（默认开）。
     * @param options.force 跳过缓存。
     * @returns {Promise<object>} 结果对象。
     */
    compile(code, options = {}) {
        const chosen = chooseEngine(code, options.engine ?? 'auto');
        const built = buildDocument(code, {
            engine: chosen.engine,
            border: options.border,
            preamble: options.preamble,
            autoCJK: options.autoCJK,
            driver: 'dvisvgm'
        });
        // 缓存键用「去掉注释与行尾空白」后的源码：只加注释不该重编。
        const key = previewCacheKey(code, chosen.engine, options);

        if (options.force !== true) {
            const hit = this.cache.get(key);
            if (hit !== undefined) {
                this.stats.cacheHits += 1;
                return Promise.resolve({ ...hit, cached: true });
            }
            const pending = this.inflight.get(key);
            if (pending !== undefined) {
                this.stats.dedupes += 1;
                return pending.then((result) => ({ ...result, cached: true, deduped: true }));
            }
        }

        const promise = this.#gated(async () => {
            const dir = makeJobDir();
            try {
                return await this.#preview({ built, chosen, key, dir, options });
            } finally {
                removeDir(dir);
            }
        }).finally(() => this.inflight.delete(key));
        this.inflight.set(key, promise);
        return promise;
    }

    /**
     * 预览：在工作目录里编一次并转成 SVG。
     */
    async #preview({ built, chosen, key, dir, options = {} }) {
        const sources = { 'main.tex': built.document };
        const status = await this.#ensure({ built, engine: chosen.engine, dir, key });
        const failure = this.#previewFailure({ built, chosen, status, key, sources });
        if (failure !== null) return failure;

        // 中间产物 → SVG（路径化文字，浏览器零依赖）。多图时逐页转。
        const rendered = await this.#toSvg({ dir, engine: chosen.engine, ext: status.ext, pictures: built.pictures ?? 1 });
        if (rendered.pages.length === 0) {
            // lenient（模板库自测）：`\coordinate (A) at (0,0);` 这类只定义不画图的代码
            // 本来就该没有页面，语法能编过就算通过。
            if (options.lenient !== true) {
                this.stats.failures += 1;
                return this.#failure({
                    chosen, log: rendered.log || status.log, started: status.started,
                    message: rendered.error === '' ? 'dvisvgm 没有产出可显示的页面' : `dvisvgm 转换失败：${rendered.error}`,
                    hint: '多半是图里用了 dvisvgm 不支持的特殊字体/宏包；换引擎（latex/pdflatex/xelatex）再试一次。'
                });
            }
            const lenientResult = {
                ok: true, engine: chosen.engine, engineReason: chosen.reason,
                ms: Date.now() - status.started, cached: false, errors: [], log: (rendered.log || status.log).slice(-8000),
                svg: null, width: 0, height: 0, viewBox: '', bytes: 0,
                pages: [], pageCount: 0, pictures: built.pictures ?? 1,
                ctexInjected: built.injectedCtex === true, usedPreamble: built.usedPreamble === true
            };
            this.cache.set(key, lenientResult);
            return lenientResult;
        }

        const first = rendered.pages[0];
        const logText = status.log;
        const parsed = parseLog(logText, built, { sources });

        // 页面被跳过的原因要说清楚，否则「图怎么没了/少了一张」很难查。
        const warnings = [];
        if (rendered.emptyPages.length > 0 && options.lenient !== true) {
            warnings.push({
                line: null,
                file: null,
                message: `有 ${rendered.emptyPages.length} 页没有画出内容（第 ${rendered.emptyPages.join('、')} 页）`,
                hint: '常见原因：多张图之间用 \\hspace 隔开会让 TeX 分页；改用一个 picture 里的 scope 平移，或把图分开写。',
                excerpt: '',
                raw: ''
            });
        }
        for (const page of rendered.slivers ?? []) {
            warnings.push({
                line: null,
                file: null,
                message: `第 ${page} 页几乎是扁的（某个方向不足 4pt）`,
                hint: '多半是坐标共线：矩形/椭圆的角点 y（或 x）相同，图就退化成一条线。检查一下取的那两个点。',
                excerpt: '',
                raw: ''
            });
        }

        const result = {
            ok: true,
            engine: chosen.engine,
            engineReason: chosen.reason,
            ms: Date.now() - status.started,
            cached: false,
            errors: parsed.errors.concat(status.errors ?? [], warnings),
            log: logText.slice(-8000),
            // svg / viewBox 仍是「第一页」（兼容旧调用方），多页信息看 pages
            svg: first.svg,
            width: first.width,
            height: first.height,
            viewBox: first.viewBox,
            bytes: first.bytes,
            pages: rendered.pages,
            pageCount: rendered.pages.length,
            pictures: built.pictures ?? 1,
            droppedPages: rendered.emptyPages,
            ctexInjected: built.injectedCtex === true,
            usedPreamble: built.usedPreamble === true
        };
        this.cache.set(key, result);
        this.logCache.set(key, logText);
        return result;
    }

    /**
     * 在工作目录里确保中间产物存在（不算缓存）。
     *
     * 两种可能：首选引擎自己就能产出可转 SVG 的中间产物；或者它不能
     * （pdflatex 的 PDF 本机 dvisvgm 读不了），就用 latex 再编一遍拿 DVI。
     *
     * @returns {Promise<object>} { ok, ext, log, errors, started, ms }
     */
    async #ensure({ built, engine, dir, key }) {
        const started = Date.now();
        this.stats.compiles += 1;
        const command = engineCommand(engine);
        const sources = { 'main.tex': built.document };

        if (command.bin === null) {
            this.stats.failures += 1;
            return {
                ok: false, ext: 'tex', started, log: '', errors: [],
                error: { message: `找不到 ${command.name}（未在系统 PATH 中找到）`, hint: 'macOS 装 MacTeX、Windows 装 MiKTeX/TeX Live 并确保在 PATH 中；装好后面板里点「工具链」复核。' }
            };
        }
        if (TOOLS.dvisvgm === null) {
            this.stats.failures += 1;
            return {
                ok: false, ext: 'tex', started, log: '', errors: [],
                error: { message: '找不到 dvisvgm，无法生成 SVG 预览', hint: 'dvisvgm 随 TeX Live/MiKTeX 一起安装；确认其所在目录已加入系统 PATH。' }
            };
        }

        fs.writeFileSync(path.join(dir, 'main.tex'), built.document, 'utf8');
        const compiled = await this.#runLatex({ dir, bin: command.bin, engine });
        const artifact = engineArtifact(engine, dir);

        if (compiled.timedOut) {
            this.stats.timeouts += 1;
            this.stats.failures += 1;
            this.logCache.set(key, compiled.log);
            return {
                ok: false, ext: artifact.ext, started, log: compiled.log, errors: [],
                error: {
                    message: `编译超时（>${(this.timeoutMs / 1000).toFixed(0)} s），已强制中断`,
                    hint: '常见原因：pgfplots 画了超大采样、\\foreach 循环次数爆炸、或坐标数值大到 pgf 算不动。'
                }
            };
        }

        if (artifact.svgDirectly && fs.existsSync(artifact.intermediate)) {
            return { ok: true, ext: artifact.ext, started, log: compiled.log, errors: [] };
        }

        // 首选引擎编不动 SVG（典型是 pdflatex：PDF 出来了但 dvisvgm 读不了它的页数），
        // 用 latex 再编一遍拿 DVI。此时日志换成这一遍的，报错行号才对得上。
        fs.rmSync(path.join(dir, 'main.dvi'), { force: true });
        const fallback = await run(TOOLS.latex, latexArgs('latex'), { cwd: dir, timeoutMs: this.timeoutMs });
        const fallbackLog = readLog(dir) || fallback.stderr || compiled.log;
        if (fs.existsSync(path.join(dir, 'main.dvi'))) {
            return { ok: true, ext: 'dvi', started, log: fallbackLog, errors: [] };
        }

        const parsed = parseLog(fallbackLog, built, { sources });
        this.stats.failures += 1;
        this.logCache.set(key, fallbackLog);
        return { ok: false, ext: artifact.ext, started, log: fallbackLog, errors: parsed.errors, error: null };
    }

    /**
     * 生成预览 SVG（路径化文字版），支持多页。
     *
     * 一张 `standalone` 图正常只占一页；如果源码里有**多张图**（做讲义时常常要并排
     * 摆几张示意图），TeX 会排出多页，而 dvisvgm 默认只转第一页 —— 那样会得到一张
     * 空图（实测：两张图时输出 57pt × 0.4pt 的一条线）。所以这里按图片张数逐页转。
     *
     * @param options.dir 工作目录。
     * @param options.engine 引擎名。
     * @param options.pictures 源码里的图片张数（1 表示单图）。
     * @returns {Promise<{pages: Array<object>, emptyPages: number[], log: string, error: string}>}
     */
    async #toSvg({ dir, engine, pictures = 1 }) {
        const artifact = engineArtifact(engine, dir);
        const maxPages = 24;
        const convert = async (page) => {
            const output = page === 1 ? 'main.svg' : `main-p${page}.svg`;
            // pdflatex 的 PDF 本机 dvisvgm 读不了（没有 MuPDF 支持），
            // 所以那条路在 #ensure 里已经被回退成 DVI 了；这里只需处理 dvi/xdv。
            const args = [];
            if (artifact.ext === 'pdf') args.push('--pdf');
            args.push('--no-fonts', '--no-merge');
            if (page > 1) args.push(`--page=${page}`);
            args.push('-o', output, path.basename(artifact.intermediate));
            const result = await run(TOOLS.dvisvgm, args, { cwd: dir, timeoutMs: Math.min(this.timeoutMs, 8000) });
            return { path: path.join(dir, output), result };
        };

        const log = readLog(dir);
        const pages = [];
        const emptyPages = [];
        const slivers = [];
        let lastError = '';

        // 两种情况都往后扫：
        //   - pictures <= 1：作者可能在图前面写了 \hspace / \newpage，第一页是空的
        //     （实测两张图并排时第 1 页就是空的），所以必须继续找有内容的页；
        //   - pictures > 1：按张数逐页取。
        // dvisvgm 的 --page=N 超过总页数时会重复最后一页，所以上限要用日志里的真实页数。
        const realPages = pageCountFromLog(log);
        const requested = pictures > 1 ? pictures : maxPages;
        const wanted = Math.max(1, Math.min(requested, realPages ?? maxPages, maxPages));
        for (let page = 1; page <= wanted; page += 1) {
            const attempt = await convert(page);
            if (!fs.existsSync(attempt.path)) {
                lastError = attempt.result.stderr.trim().split('\n').slice(-2).join(' ');
                break;
            }
            const raw = summarizeSvg(fs.readFileSync(attempt.path, 'utf8'));
            if (isEmptySvg(raw)) {
                emptyPages.push(page);
                continue;   // 没内容就继续看下一页
            }
            if (isSliverSvg(raw)) slivers.push(page);
            pages.push({
                page,
                svg: raw.svg,
                viewBox: raw.viewBox,
                width: raw.width,
                height: raw.height,
                bytes: raw.bytes,
                sliver: isSliverSvg(raw)
            });
            // 单图时拿到一页就够了 —— 除非后面还有作者自己排的图
            if (pictures <= 1 && pages.length >= 1) break;
        }

        return { pages, emptyPages, slivers, log, error: pages.length === 0 ? (lastError || '没有可显示的页面') : '' };
    }

    /** 跑引擎本身（需要定稿时再补一遍：remember picture / 交叉引用）。 */
    async #runLatex({ dir, bin, engine }) {
        const args = ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error'];
        if (engine === 'xelatex') args.push('-no-pdf');
        args.push('main.tex');

        const first = await run(bin, args, { cwd: dir, timeoutMs: this.timeoutMs });
        let log = readLog(dir);
        const needsSecond = /Rerun to get|Label\(s\) may have changed|Rerun LaTeX/i.test(log);
        if (needsSecond && first.code === 0 && first.timedOut !== true) {
            await run(bin, args, { cwd: dir, timeoutMs: this.timeoutMs });
            log = readLog(dir);
        }
        if (log === '' && first.stderr !== '') log = first.stderr;
        return { code: first.code, log, timedOut: first.timedOut };
    }

    /**
     * 把 #ensure 的失败状态翻译成失败结果；成功返回 null。
     * @param status #ensure 的返回。
     * @returns {object|null} 失败结果或 null。
     */
    #previewFailure({ built, chosen, status, key, sources }) {
        if (status.ok) return null;
        if (status.errors !== undefined && status.errors.length > 0) {
            this.logCache.set(key, status.log);
            return this.#failure({
                chosen, log: status.log, started: status.started, errors: status.errors,
                message: status.errors[0]?.message ?? '编译失败',
                hint: status.errors[0]?.hint ?? '点「完整日志」看 LaTeX 原始输出。'
            });
        }
        if (status.error !== null) {
            return this.#failure({
                chosen, log: status.log, started: status.started,
                message: status.error.message, hint: status.error.hint
            });
        }
        // 走到这里说明源文件本身没错，只是中间产物没生成（极少见）。
        this.logCache.set(key, status.log);
        const parsed = parseLog(status.log, built, { sources });
        return this.#failure({
            chosen, log: status.log, started: status.started, errors: parsed.errors,
            message: parsed.errors[0]?.message ?? `编译没有产出 main.${status.ext}`,
            hint: parsed.errors[0]?.hint ?? '点「完整日志」看 LaTeX 原始输出。'
        });
    }

    /** 构造失败结果（把编译层自己的报错也塞成一条 error）。 */
    #failure({ chosen, log, message, hint, started, errors }) {
        return {
            ok: false,
            engine: chosen.engine,
            engineReason: chosen.reason,
            ms: Date.now() - started,
            cached: false,
            errors: errors ?? [{ line: null, file: null, message, hint, excerpt: '', raw: String(log ?? '').slice(-2000) }],
            log: String(log ?? '').slice(-8000),
            svg: null,
            width: 0,
            height: 0,
            message: errors?.[0]?.message ?? message
        };
    }

    /**
     * 导出 PDF：优先复用缓存里的字节，缓存里没有就真编一遍。
     * @param code 用户代码。
     * @param options 同 compile。
     * @returns {Promise<object>} 带 pdf(Buffer) 的结果。
     */
    async exportPdf(code, options = {}) {
        // 关键：导出 PDF/PNG 必须用默认 pgf 驱动重新组装文档。
        // pgfsys-dvisvgm 的图形指令 pdflatex 不认，用它出的 PDF 只剩文字与公式。
        const built = buildDocument(code, { ...options, driver: 'default' });
        const chosen = chooseEngine(code, options.engine ?? 'auto');
        const key = pdfKey(built.document, chosen.engine);
        // 缓存里存的是 base64（省内存、可进 JSON），对外一律给 Buffer，调用方不用关心来自哪条路径。
        const hit = this.pdfCache.get(key);
        if (hit !== undefined && options.force !== true) {
            this.stats.cacheHits += 1;
            return { ok: true, engine: chosen.engine, pdf: Buffer.from(hit, 'base64'), cached: true, errors: [] };
        }

        const dir = makeJobDir();
        try {
            const sources = { 'main.tex': built.document };
            const status = await this.#ensure({ built, engine: chosen.engine, dir, key });
            const failure = this.#previewFailure({ built, chosen, status, key, sources });
            if (failure !== null) return { ...failure, pdf: null };

            const errors = [];
            const encoded = await this.#pdfIn(dir, errors, chosen.engine);
            if (encoded === null) {
                return { ok: false, engine: chosen.engine, pdf: null, cached: false, errors, message: errors[0]?.message ?? 'PDF 生成失败' };
            }
            this.pdfCache.set(key, encoded);
            return { ok: true, engine: chosen.engine, pdf: Buffer.from(encoded, 'base64'), cached: false, errors };
        } finally {
            removeDir(dir);
        }
    }

    /**
     * 导出带字体的 SVG（文字是 <text> + 内嵌字体，方便再编辑）。
     * @param code 用户代码。
     * @param options 同 compile。
     * @returns {Promise<object>} 带 svg 的结果（带字体版）。
     */
    async exportEditableSvg(code, options = {}) {
        // 这份产物是 dvisvgm 转出来的，所以仍用 dvisvgm 驱动。
        const built = buildDocument(code, { ...options, driver: 'dvisvgm' });
        const chosen = chooseEngine(code, options.engine ?? 'auto');
        const key = svgFontsKey(built.document, chosen.engine);
        const hit = this.svgFontsCache.get(key);
        if (hit !== undefined && options.force !== true) {
            this.stats.cacheHits += 1;
            return { ok: true, engine: chosen.engine, svg: hit, cached: true, errors: [] };
        }

        const dir = makeJobDir();
        try {
            const sources = { 'main.tex': built.document };
            const status = await this.#ensure({ built, engine: chosen.engine, dir, key });
            const failure = this.#previewFailure({ built, chosen, status, key, sources });
            if (failure !== null) return { ...failure, svg: null };

            // 带字体版必须从 DVI/XDV 转（PDF 这条本机走不通）。
            await run(TOOLS.dvisvgm, ['--no-merge', '-o', 'editable.svg', `main.${status.ext}`], {
                cwd: dir,
                timeoutMs: Math.min(this.timeoutMs, 8000)
            });
            const svgPath = path.join(dir, 'editable.svg');
            if (!fs.existsSync(svgPath)) {
                return { ok: false, engine: chosen.engine, svg: null, cached: false, errors: status.errors, message: '带字体 SVG 生成失败' };
            }
            const svg = summarizeSvg(fs.readFileSync(svgPath, 'utf8')).svg;
            this.svgFontsCache.set(key, svg);
            return { ok: true, engine: chosen.engine, svg, cached: false, errors: status.errors };
        } finally {
            removeDir(dir);
        }
    }

    /**
     * 在已有工作目录里生成 PDF 的 base64。
     * latex 走 dvi、xelatex 走 xdv，都需要再用 pdflatex 补一遍；pdflatex 直接就有。
     * @returns {Promise<string|null>} base64 或 null。
     */
    async #pdfIn(dir, errors, engine = 'pdflatex') {
        const pdfPath = path.join(dir, 'main.pdf');
        if (!fs.existsSync(pdfPath)) {
            // 含中文时补的这一遍必须还是 xelatex，否则 PDF 里的中文会掉。
            const pdfEngine = engine === 'xelatex' ? TOOLS.xelatex : TOOLS.pdflatex;
            // .aux 里可能留着「只出 XDV」的标记（xelatex -no-pdf 那一遍写的），
            // 不删掉的话这一遍不会生成 PDF。单张 TikZ 图不需要上一遍的交叉引用。
            fs.rmSync(path.join(dir, 'main.aux'), { force: true });
            const retry = await run(pdfEngine, latexArgs(engine === 'xelatex' ? 'xelatex' : 'pdflatex', { noPdf: false }), {
                cwd: dir,
                timeoutMs: this.timeoutMs
            });
            if (!fs.existsSync(pdfPath)) {
                const parsed = parseLog(readLog(dir) || retry.stderr, {}, {});
                if (parsed.errors.length > 0) errors.splice(0, errors.length, ...parsed.errors);
                return null;
            }
        }
        const bytes = fs.statSync(pdfPath).size;
        if (bytes === 0 || bytes > 24 * 1024 * 1024) return null;
        return fs.readFileSync(pdfPath).toString('base64');
    }

    /** 取某次编译的完整日志（面板里「查看完整日志」）。 */
    logFor(code, options = {}) {
        const chosen = chooseEngine(code, options.engine ?? 'auto');
        // 与 compile() 用同一把键（都基于规范化后的源码）
        return this.logCache.get(previewCacheKey(code, chosen.engine, options)) ?? null;
    }
}

/**
 * LaTeX 命令行参数。
 *
 * 注意 xelatex 的 `noPdf` 开关：预览那一遍用 `-no-pdf`（直接拿 XDV 转 SVG，最快），
 * 但它会在 .aux 里留下「只出 XDV」的标记，之后再跑一遍即使不加 `-no-pdf` 也不会
 * 生成 PDF —— 所以导出 PDF 的那一遍必须先删掉 .aux（见 #ensurePdf）。
 *
 * @param engine 引擎名。
 * @param options.noPdf 是否传 -no-pdf（默认 true）。
 */
function latexArgs(engine, options = {}) {
    const args = ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error'];
    if (engine === 'xelatex' && options.noPdf !== false) args.push('-no-pdf');
    args.push('main.tex');
    return args;
}

/**
 * 从日志里读真实页数。
 * `--page=N` 超过总页数时 dvisvgm 会**重复最后一页**（实测），所以扫描必须用
 * 日志里的真实页数封顶，否则会把同一张图重复显示。
 * @param log LaTeX 日志。
 * @returns {number|null} 页数；读不到返回 null。
 */
function pageCountFromLog(log) {
    const match = /\((\d+) pages?[,)]/.exec(String(log ?? ''));
    if (match !== null) return Number(match[1]);
    return null;
}

/** 读回 LaTeX 日志。 */
function readLog(dir) {
    try {
        return fs.readFileSync(path.join(dir, 'main.log'), 'utf8');
    } catch {
        return '';
    }
}

module.exports = {
    TikzCompiler,
    TOOLS,
    chooseEngine,
    run,
    findBinary,
    summarizeSvg,
    normalizeForCache,
    previewCacheKey,
    isEmptySvg,
    isSliverSvg,
    pageCountFromLog,
    workDirRoot,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_CACHE_SIZE
};
