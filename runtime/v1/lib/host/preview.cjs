'use strict';

/**
 * 预览 = 校验（本题库的核心机制）。
 *
 * 每次预览在 `<题库根>/_preview/<hash>/` 里重建一个最小 gua 工程：
 *
 *   preview.tex              \documentclass{guaLearningPlan} + \title + \maketitle + 当前片段
 *   guaLearningPlan.cls      ← templates/
 *   guaStyles.sty            ← templates/
 *   images/<logo>.png        ← templates/images/（cls 里写死的文件名）
 *   fig/                     ← 软链到草稿或题目的题图目录
 *
 * 然后 `xelatex` 编译、`gs` 栅格化首页。编译报错**不是**异常路径：它是这个面板
 * 最有价值的输出，所以按结构化 errors 返回给前端。
 *
 * 两处与需求文档不同，都是本机实测后的选择：
 *   - 栅格化用 gs 而不是 pdftoppm（本机没有 poppler）；
 *   - 解析错误用 `-file-line-error` 给出的 `preview.tex:12: message`，
 *     行号直接可用，不必从 `^!` 反推。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { layout, ensureLayout, resolveBankRoot } = require('./paths.cjs');
const { ensureTemplates, templatesHash, LOGO_FILE } = require('./templates.cjs');
const drafts = require('./drafts.cjs');
const proc = require('./proc.cjs');

const TEX_FILE = 'preview.tex';
const PDF_FILE = 'preview.pdf';
const PNG_FILE = 'preview.png';

/** `./preview.tex:12: Missing $ inserted.` */
const ERROR_LINE = /^(?:\.\/)?preview\.tex:(\d+):\s*(.*)$/gm;

/** 缓存目录前缀，方便一眼看出这是什么。 */
const CACHE_PREFIX = 'v1-';

/**
 * 从 xelatex 日志里抽出结构化错误。
 * @param log 编译输出（stdout + stderr）。
 * @returns {{line: number|null, message: string}[]}
 */
function parseErrors(log) {
    const errors = [];
    ERROR_LINE.lastIndex = 0;
    let match;
    while ((match = ERROR_LINE.exec(log)) !== null) {
        const message = match[2].trim();
        if (message === '') continue;
        errors.push({ line: Number(match[1]), message });
    }
    // 日志里还有裸的 `! message`（-file-line-error 覆盖不到的情形，例如缺文件）。
    if (errors.length === 0) {
        const bare = /^!\s*(.+)$/gm;
        let hit;
        while ((hit = bare.exec(log)) !== null) {
            errors.push({ line: null, message: hit[1].trim() });
        }
    }
    return errors.slice(0, 20);
}

/** 取日志尾部若干行（面板上折叠展示，用来判断"到底哪一步炸了"）。 */
function tail(log, lines = 40) {
    const all = String(log).split('\n');
    return all.slice(Math.max(0, all.length - lines)).join('\n').trim();
}

/**
 * LaTeX 的交叉引用必须编译两遍才稳定：第一遍写 `.aux`，第二遍读它。
 *
 * 实测 guaLearningPlan 的第一遍**必然**出现：
 *   `LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.`
 *   `Package lastpage Warning: Rerun to get the references right`
 * 也就是页眉里"共 N 页"在第一遍是错的——只编一遍就出图，用户看到的就是这个错。
 *
 * 判定不靠猜：既看日志有没有喊重跑，也看 `.aux` 有没有真的变（后者是 latexmk 的判据，
 * 不依赖日志文案，也不会被本地化/宏包改名骗到）。
 */
const RERUN_PATTERNS = [
    /Rerun to get cross-references right/i,
    /Rerun to get the references right/i,
    /Rerun to get outlines right/i,
    /Label\(s\) may have changed/i,
    /There were undefined references/i,
    /Please rerun/i
];

/** 日志里是否出现了"请重跑"。 */
function needsRerun(log) {
    return RERUN_PATTERNS.some((pattern) => pattern.test(log));
}

/** 会被后续遍数读取的中间文件（`.out`/`.toc` 视模板而定，有就一起带）。 */
const AUX_FILES = ['preview.aux', 'preview.toc', 'preview.out'];

/** 最多编几遍（正常 1~2 遍；3 遍只是兜底，防止某些包互相追引用停不下来）。 */
const MAX_PASSES = 3;

/** 存放"每份草稿上一轮中间文件"的目录名（不参与 LRU，它按草稿组织）。 */
const AUX_DIR = '_aux';

/**
 * 题图目录的指纹（文件名 + 大小 + mtime）。
 *
 * 必须进缓存键：否则重切一张图之后，tex 没变 → 哈希没变 → 直接命中旧 PNG，
 * 用户会看到"切了但预览没变"，还会以为是自己没保存。
 */
function figuresSignature(figsDir) {
    if (typeof figsDir !== 'string' || figsDir === '') return 'no-figs';
    let entries;
    try {
        entries = fs.readdirSync(figsDir, { withFileTypes: true });
    } catch {
        return 'no-figs';
    }
    const parts = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/\.(png|jpe?g|pdf)$/i.test(entry.name)) continue;
        try {
            const stat = fs.statSync(path.join(figsDir, entry.name));
            parts.push(`${entry.name}:${stat.size}:${Math.round(stat.mtimeMs)}`);
        } catch {
            parts.push(`${entry.name}:?`);
        }
    }
    return parts.sort().join('|') || 'empty';
}

/** 把中间文件拼成指纹，用来判断"这一遍有没有改到引用"。 */
function auxSignature(dir) {
    const hash = crypto.createHash('sha256');
    for (const name of AUX_FILES) {
        hash.update(`${name}:`);
        try {
            hash.update(fs.readFileSync(path.join(dir, name)));
        } catch {
            hash.update('absent');
        }
        hash.update('\n');
    }
    return hash.digest('hex');
}

/** 把上一轮的中间文件带进这一轮的编译目录（内容没长大时省掉一遍编译）。 */
function seedAux(fromDir, toDir) {
    for (const name of AUX_FILES) {
        try {
            fs.copyFileSync(path.join(fromDir, name), path.join(toDir, name));
        } catch {
            /* 没有就没有 */
        }
    }
}

/** 把这一轮的中间文件留下，供这份草稿下一次编译当种子。 */
function persistAux(fromDir, toDir) {
    try {
        fs.mkdirSync(toDir, { recursive: true });
        seedAux(fromDir, toDir);
    } catch {
        /* 种子存不下来只是慢一点，不是错误 */
    }
}

/**
 * 编译成功后的中间产物：留着 `.pdf`（成品）与 `.aux`（种子），其余删掉。
 * `.log` 一个就能有 90 KB，128 份缓存全留着就是十几 MB 的纯垃圾。
 * 注意：**失败时不清理**，日志留在盘上便于排查。
 */
const BYPRODUCT_FILES = [
    'preview.log', 'preview.xdv', 'preview.synctex.gz', 'preview.fls',
    'preview.fdb_latexmk', 'preview.nav', 'preview.snm', 'preview.vrb'
];

/** 删掉编译成功后的无用中间产物。 */
function cleanByproducts(dir) {
    let removed = 0;
    for (const name of BYPRODUCT_FILES) {
        try {
            fs.unlinkSync(path.join(dir, name));
            removed += 1;
        } catch {
            /* 不存在就算了 */
        }
    }
    return removed;
}

/** LaTeX 标题里的特殊字符转义（标题是用户输入的短字符串，不是片段）。 */
function escapeTitle(text) {
    return String(text).replace(/[\\{}$&#^_%~]/g, (char) => {
        if (char === '\\') return '\\textbackslash{}';
        if (char === '~') return '\\textasciitilde{}';
        if (char === '^') return '\\textasciicircum{}';
        return `\\${char}`;
    });
}

/**
 * 片段之前的那几行。
 *
 * xelatex 报的行号是 preview.tex 里的行号，而面板上编辑的是**片段**，
 * 两者差这么几行。所以解析完还要减掉它，错误行号才能直接点回编辑区。
 * 改这里必须同步 `PREAMBLE_LINES`。
 */
function preamble(title) {
    const heading = title === '' ? '物理题库 · 预览' : title;
    return [
        '\\documentclass{guaLearningPlan}',
        `\\title{${escapeTitle(heading)}}`,
        '\\begin{document}',
        '\\maketitle',
        ''
    ];
}

/** 片段第一行在 preview.tex 里的行号减一。 */
const PREAMBLE_LINES = preamble('').length;

/** 生成最小预览工程的主文件。 */
function buildDocument(tex, title) {
    return [
        ...preamble(title),
        String(tex).replace(/\s+$/, ''),
        '',
        '\\end{document}',
        ''
    ].join('\n');
}

/**
 * 把 preview.tex 的行号换算成片段的行号。
 * @param errors parseErrors 的结果。
 * @returns {{line: number|null, previewLine: number|null, message: string}[]}
 */
function toFragmentLines(errors) {
    return errors.map((error) => ({
        line: error.line === null ? null : Math.max(1, error.line - PREAMBLE_LINES),
        previewLine: error.line,
        message: error.message
    }));
}

/**
 * 预览服务。
 */
class PreviewService {
    /**
     * @param options.config 归一后的配置。
     * @param options.log 日志函数。
     */
    constructor({ config, log }) {
        this.config = config;
        this.log = typeof log === 'function' ? log : () => {};
        this.queue = new proc.SerialQueue();
        this.lastHash = null;
    }

    /**
     * 编译一段片段并栅格化首页。
     *
     * @param options.tex gua 片段（不含 \documentclass）。
     * @param options.sessionCwd 当前会话工作目录（决定题库根）。
     * @param options.title 预览页标题。
     * @param options.figsDir 题图目录（会软链成工程里的 fig/）。
     * @param options.force 忽略缓存强制重编。
     * @returns {Promise<object>} `{ok:true, …}` 或 `{ok:false, code, …}`。
     */
    async preview({ tex, sessionCwd = null, title = '', figsDir = null, force = false, draftId = null } = {}) {
        const started = Date.now();
        const text = typeof tex === 'string' ? tex.trim() : '';
        if (text === '') {
            return { ok: false, code: 'empty-tex', message: '预览内容为空' };
        }

        const tools = proc.toolchain();
        if (!tools.ok) {
            return {
                ok: false,
                code: 'toolchain-missing',
                message: `缺少编译工具：${tools.missing.join('、')}`,
                missing: tools.missing
            };
        }

        const root = resolveBankRoot(this.config, sessionCwd);
        const dirs = ensureLayout(root);

        const templates = ensureTemplates(root, this.config);
        if (!templates.ok) {
            return {
                ok: false,
                code: 'templates-missing',
                message: `模板资产缺失：${templates.missing.join('、')}`,
                missing: templates.missing,
                sources: templates.sources
            };
        }

        const dpi = Number(this.config.preview.dpi) || 300;
        const hash = crypto
            .createHash('sha256')
            .update([text, templatesHash(templates.files), figuresSignature(figsDir), String(dpi), String(title)].join('\u0000'))
            .digest('hex')
            .slice(0, 32);

        const workDir = path.join(dirs.preview, `${CACHE_PREFIX}${hash}`);
        const pngPath = path.join(workDir, PNG_FILE);
        const pngUrl = `/physics-bank/asset?scope=preview&path=${CACHE_PREFIX}${hash}/${PNG_FILE}&v=${hash}`;

        if (!force && fs.existsSync(pngPath)) {
            this.lastHash = hash;
            // 命中也要"用一下"，否则 LRU 会把常看的预览当最旧清掉。
            const now = new Date();
            try {
                fs.utimesSync(pngPath, now, now);
            } catch {
                /* 时间戳失败不影响结果 */
            }
            return {
                ok: true,
                cached: true,
                hash,
                pngUrl,
                dpi,
                ms: Date.now() - started,
                compileMs: 0,
                rasterMs: 0
            };
        }

        // —— 队列内：同一时刻只有一个 xelatex 在跑 ——
        return this.queue.run(async () => {
            if (!force && fs.existsSync(pngPath)) {
                return { ok: true, cached: true, hash, pngUrl, dpi, ms: Date.now() - started, compileMs: 0, rasterMs: 0 };
            }

            fs.mkdirSync(workDir, { recursive: true });
            fs.writeFileSync(path.join(workDir, TEX_FILE), buildDocument(text, title), 'utf8');
            fs.copyFileSync(templates.files.cls, path.join(workDir, 'guaLearningPlan.cls'));
            fs.copyFileSync(templates.files.sty, path.join(workDir, 'guaStyles.sty'));
            fs.mkdirSync(path.join(workDir, 'images'), { recursive: true });
            fs.copyFileSync(templates.files.logo, path.join(workDir, 'images', LOGO_FILE));

            // 题图目录：软链成工程里的 fig/（\graphicspath 认得它）。
            const figLink = path.join(workDir, 'fig');
            this.linkFigs(figLink, figsDir);

            // 上一次的产物先删掉：编译失败时不能把旧图当新图回给前端。
            for (const stale of [PDF_FILE, PNG_FILE]) {
                try {
                    fs.unlinkSync(path.join(workDir, stale));
                } catch {
                    /* 不存在就算了 */
                }
            }

            // —— 交叉引用种子：把这份草稿上一轮的 .aux 带进来 ——
            // 页数没变时第一遍就是对的，省掉一次编译；页数变了才会多跑一遍。
            const auxSeedDir = typeof draftId === 'string' && drafts.isDraftId(draftId)
                ? path.join(dirs.preview, AUX_DIR, draftId)
                : null;
            if (auxSeedDir !== null) seedAux(auxSeedDir, workDir);

            // —— 编译到引用稳定为止（实测正常 1~2 遍）——
            const compileStart = Date.now();
            const timeoutMs = Number(this.config.preview.timeoutMs) || 20000;
            let passes = 0;
            let lastLog = '';
            let allLog = '';
            let lastCode = 0;
            let timedOut = false;

            for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
                const before = auxSignature(workDir);
                const run = await proc.run(
                    tools.xelatex,
                    ['-interaction=nonstopmode', '-file-line-error', TEX_FILE],
                    { cwd: workDir, timeoutMs }
                );
                passes = pass;
                lastLog = `${run.stdout}\n${run.stderr}`;
                allLog += `${pass === 1 ? '' : `\n===== 第 ${pass} 遍 =====\n`}${lastLog}`;
                lastCode = run.code;
                timedOut = run.timedOut;

                if (timedOut) break;
                // 有错就别再跑了：第二遍只会把同样的错再说一次，白白等一倍时间。
                if (parseErrors(lastLog).length > 0 || run.code !== 0) break;

                const after = auxSignature(workDir);
                if (after === before && !needsRerun(lastLog)) break;
                if (pass === MAX_PASSES) {
                    this.log(`预览编译 ${MAX_PASSES} 遍后引用仍未稳定：${hash}`);
                }
            }

            const compileMs = Date.now() - compileStart;
            const compileLog = allLog;
            const errors = parseErrors(lastLog);

            if (timedOut) {
                this.log(`预览超时（${compileMs} ms，${passes} 遍）：${hash}`);
                return {
                    ok: false,
                    code: 'compile-timeout',
                    message: `编译超时（${Math.round(compileMs / 1000)} s，${passes} 遍）`,
                    hash,
                    passes,
                    compileMs,
                    ms: Date.now() - started,
                    logTail: tail(compileLog)
                };
            }

            if (errors.length > 0 || lastCode !== 0) {
                const fallback = lastCode !== 0 && errors.length === 0
                    ? [{ line: null, message: `xelatex 退出码 ${lastCode}，但日志里没有错误行` }]
                    : errors;
                return {
                    ok: false,
                    code: 'compile-failed',
                    message: '编译未通过',
                    hash,
                    passes,
                    errors: toFragmentLines(fallback),
                    compileMs,
                    ms: Date.now() - started,
                    logTail: tail(compileLog)
                };
            }

            const pdfPath = path.join(workDir, PDF_FILE);
            if (!fs.existsSync(pdfPath)) {
                return {
                    ok: false,
                    code: 'no-pdf',
                    message: '编译没有报错，但没有产出 PDF',
                    hash,
                    passes,
                    compileMs,
                    ms: Date.now() - started,
                    logTail: tail(compileLog)
                };
            }

            const rasterStart = Date.now();
            const rastered = await proc.run(
                tools.gs,
                [
                    '-dSAFER', '-dBATCH', '-dNOPAUSE',
                    '-sDEVICE=png16m',
                    `-r${dpi}`,
                    '-dFirstPage=1', '-dLastPage=1',
                    `-sOutputFile=${PNG_FILE}`,
                    PDF_FILE
                ],
                { cwd: workDir, timeoutMs: Number(this.config.preview.gsTimeoutMs) || 20000 }
            );
            const rasterMs = Date.now() - rasterStart;

            /**
             * ⚠️ 光看"文件存在"不够：gs 被超时 SIGKILL 时可能已经写出**半截 png**，
             * 那样会被当成成功、按 hash 进缓存，之后一直命中坏图。
             * 所以先看退出码与超时；确认失败就把半截文件删掉。
             */
            const gsFailed = rastered.code !== 0 || rastered.timedOut === true;
            if (gsFailed && fs.existsSync(pngPath)) {
                try {
                    fs.rmSync(pngPath, { force: true });
                } catch {
                    /* 删不掉也照样按失败返回 */
                }
            }
            if (gsFailed || !fs.existsSync(pngPath)) {
                return {
                    ok: false,
                    code: 'raster-failed',
                    message: rastered.timedOut === true
                        ? `PDF 转 PNG 超时（${Math.round(rasterMs)}ms）`
                        : `PDF 转 PNG 失败（gs 退出码 ${rastered.code ?? '未知'}）`,
                    hash,
                    passes,
                    compileMs,
                    rasterMs,
                    ms: Date.now() - started,
                    logTail: tail(`${rastered.stdout}\n${rastered.stderr}`)
                };
            }

            // —— 成功：留种子、清中间产物（失败路径刻意不清，日志要留着排查）——
            if (auxSeedDir !== null) persistAux(workDir, auxSeedDir);
            const cleaned = cleanByproducts(workDir);

            this.lastHash = hash;
            this.pruneCache(dirs.preview, Number(this.config.preview.cacheSize) || 128, Number(this.config.preview.maxAgeDays) || 7);

            return {
                ok: true,
                cached: false,
                hash,
                pngUrl,
                dpi,
                passes,
                cleaned,
                compileMs,
                rasterMs,
                ms: Date.now() - started
            };
        });
    }

    /**
     * 把题图目录软链成工程里的 `fig/`。
     * @param linkPath 工程内的 fig/ 路径。
     * @param figsDir 题图目录（可为空）。
     */
    linkFigs(linkPath, figsDir) {
        try {
            fs.rmSync(linkPath, { recursive: true, force: true });
        } catch {
            /* 不存在就算了 */
        }
        if (typeof figsDir !== 'string' || figsDir === '' || !fs.existsSync(figsDir)) return;
        try {
            fs.symlinkSync(figsDir, linkPath, 'dir');
        } catch (error) {
            this.log(`题图目录软链失败，改为跳过：${error?.message ?? error}`);
        }
    }

    /**
     * 缓存目录过多时按 mtime 删最旧的（保留当前这一份）。
     * @param previewRoot `_preview/` 根。
     * @param keep 保留份数。
     * @param maxAgeDays 超过这个天数的目录直接删（即使份数没超）。
     */
    pruneCache(previewRoot, keep, maxAgeDays = 7) {
        const stats = this.listCacheDirs(previewRoot);
        const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

        for (const [index, entry] of stats.entries()) {
            const tooMany = index >= keep;
            const tooOld = maxAgeDays > 0 && entry.mtime < cutoff;
            if (!tooMany && !tooOld) continue;
            try {
                fs.rmSync(entry.full, { recursive: true, force: true });
            } catch {
                /* 清理失败不影响预览 */
            }
        }
    }

    /**
     * 列出预览缓存目录（按 mtime 倒序）。
     * @param previewRoot `_preview/` 根。
     * @returns {{full: string, mtime: number, bytes: number}[]}
     */
    listCacheDirs(previewRoot) {
        let entries;
        try {
            entries = fs.readdirSync(previewRoot, { withFileTypes: true });
        } catch {
            return [];
        }

        return entries
            .filter((entry) => entry.isDirectory() && entry.name.startsWith(CACHE_PREFIX))
            .map((entry) => {
                const full = path.join(previewRoot, entry.name);
                let mtime = 0;
                try {
                    mtime = fs.statSync(full).mtimeMs;
                } catch {
                    /* 读不到就当最旧 */
                }
                return { full, mtime, bytes: PreviewService.dirBytes(full) };
            })
            .sort((a, b) => b.mtime - a.mtime);
    }

    /** 递归算一个目录占多少字节（出错就按 0 算，只为显示）。 */
    static dirBytes(dir) {
        let total = 0;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return 0;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                total += PreviewService.dirBytes(full);
            } else if (entry.isFile()) {
                try {
                    total += fs.statSync(full).size;
                } catch {
                    /* 读不到就算了 */
                }
            }
            // 软链（fig/）不计：它指向题图本体，不该重复算。
        }
        return total;
    }

    /**
     * 预览缓存占用情况。让"临时文件"这件事在面板上可见，而不是靠信任。
     * @param sessionCwd 会话工作目录（决定题库根）。
     * @returns {{dirs: number, bytes: number, newest: string|null}}
     */
    cacheStats(sessionCwd = null) {
        const dirs = layout(resolveBankRoot(this.config, sessionCwd));
        const cached = this.listCacheDirs(dirs.preview);
        return {
            dirs: cached.length,
            bytes: cached.reduce((sum, entry) => sum + entry.bytes, 0),
            newest: cached.length === 0 ? null : new Date(cached[0].mtime).toISOString()
        };
    }

    /**
     * 清掉预览缓存。
     * @param sessionCwd 会话工作目录（决定题库根）。
     * @param options.keep 保留最近 N 份（默认 0 = 全清）。
     * @returns {{removed: number, bytes: number, kept: number}}
     */
    clean(sessionCwd = null, { keep = 0 } = {}) {
        const dirs = layout(resolveBankRoot(this.config, sessionCwd));
        const cached = this.listCacheDirs(dirs.preview);
        const keepCount = Math.max(0, Number(keep) || 0);

        let removed = 0;
        let bytes = 0;
        for (const entry of cached.slice(keepCount)) {
            try {
                fs.rmSync(entry.full, { recursive: true, force: true });
                removed += 1;
                bytes += entry.bytes;
            } catch {
                /* 删不掉就留着，下次再说 */
            }
        }

        // 中间文件种子目录也一起清：它只是编译加速用的，不是用户资产。
        try {
            fs.rmSync(path.join(dirs.preview, AUX_DIR), { recursive: true, force: true });
        } catch {
            /* 不存在就算了 */
        }

        this.log(`清理预览缓存：删除 ${removed} 份（${Math.round(bytes / 1024)} KB），保留 ${Math.min(keepCount, cached.length)} 份`);
        return { removed, bytes, kept: Math.min(keepCount, cached.length) };
    }

    /** 卸载：杀掉还在跑的编译进程组。 */
    dispose() {
        proc.killAllSync('SIGKILL');
    }
}

module.exports = {
    PreviewService,
    parseErrors,
    toFragmentLines,
    buildDocument,
    preamble,
    escapeTitle,
    tail,
    needsRerun,
    auxSignature,
    cleanByproducts,
    figuresSignature,
    BYPRODUCT_FILES,
    AUX_FILES,
    AUX_DIR,
    MAX_PASSES,
    PREAMBLE_LINES,
    TEX_FILE,
    PDF_FILE,
    PNG_FILE,
    CACHE_PREFIX
};
