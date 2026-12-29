'use strict';

/**
 * 本机 Ghostscript 引擎：探测、读页信息、把 PDF 页栅格化成 PNG / PPM。
 *
 * 这一层是插件的「肌肉」。所有像素都由本机 gs 生成，不联网、不上传。
 *
 * 几个刻意的选择：
 *   - `-dSAFER` 始终打开，用 `--permit-file-read/-write` 精确放行「这一个 PDF」
 *     与「这一个输出目录」，而不是关掉沙箱（`-dNOSAFER`）。gs < 9.50 没有
 *     这两个开关，才退化成 `-dNOSAFER`。
 *   - 子进程的 cwd 设成插件自己的临时目录，避免 SAFER 默认放行的「当前目录」
 *     变成 DSH 的工作目录。
 *   - `-dAutoRotatePages=/None`：页的朝向完全按 PDF 里写的来，这样「读到的页
 *     尺寸」和「渲染出来的像素尺寸」永远一致，拼版算纸张尺寸时不会错。
 */

const { spawn, spawnSync } = require('node:child_process');
const platformApi = require('../../../../../platform.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 一页的尺寸（PDF 点，1 pt = 1/72 in）。 */
const DEFAULT_DPI = 300;

/** 单次 gs 调用的默认超时（毫秒）。 */
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * 找可执行文件：先 PATH，再给几个常见位置兜底。
 * @param name 命令名。
 * @param candidates 绝对路径候选。
 * @returns {string|null} 绝对路径。
 */
function findBinary(name, candidates = []) {
    const found = platformApi.findBinary(name);
    if (found) return found;
    for (const candidate of candidates) {
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
        } catch {
            /* 继续 */
        }
    }
    return null;
}

/** gs 的常规安装位置（Homebrew Intel / Apple Silicon / MacTeX / MacPorts）。 */
const GS_CANDIDATES = [
    '/usr/local/bin/gs',
    '/opt/homebrew/bin/gs',
    '/Library/TeX/texbin/gs',
    '/opt/local/bin/gs',
    '/usr/bin/gs'
];

/** 插件用到的外部工具。 */
const TOOLS = {
    gs: findBinary('gs', GS_CANDIDATES) || findBinary('gswin64c') || findBinary('gswin32c'),
    osascript: fs.existsSync('/usr/bin/osascript') ? '/usr/bin/osascript' : findBinary('osascript'),
    open: fs.existsSync('/usr/bin/open') ? '/usr/bin/open' : null
};

/** 插件自己的临时根目录。 */
function workRoot() {
    return path.join(os.tmpdir(), 'dsh-pdf2image');
}

/** 解析 gs 版本号，例如 "10.04.0" → 1004。 */
function versionNumber(text) {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ''));
    if (match === null) return 0;
    return Number(match[1]) * 100 + Number(match[2]);
}

/**
 * 转义 PostScript 字符串字面量里的特殊字符。
 * @param value 原始文本。
 * @returns {string} 可安全放进 `( )` 的文本。
 */
function psEscape(value) {
    return String(value).replace(/[\\()]/g, (char) => `\\${char}`);
}

/** 读页信息用的 PostScript 程序。 */
const INFO_PS = [
    '/pdfbox { dup /CropBox known { /CropBox } { /MediaBox } ifelse get } bind def',
    'PDFName (r) file runpdfbegin',
    '(pages ) print pdfpagecount =only (\\n) print',
    '1 1 pdfpagecount {',
    '  pdfgetpage',
    '  dup pdfbox { =only ( ) print } forall',
    '  dup /Rotate known { /Rotate get } { 0 } ifelse =only (\\n) print',
    '} for',
    'quit'
].join('\n');

/** gs 说「要密码」时的特征串。 */
const PASSWORD_HINTS = ['password', 'encrypted', 'Encryption'];

/**
 * Ghostscript 引擎。
 */
class GsEngine {
    /**
     * @param options.gsPath 显式指定 gs 路径（默认自动探测）。
     * @param options.timeoutMs 单次调用超时。
     * @param options.log 日志函数。
     */
    constructor(options = {}) {
        this.gsPath = options.gsPath ?? TOOLS.gs;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.log = options.log ?? (() => {});
        this._version = null;
        this._runs = 0;
        this._totalMs = 0;
    }

    /** 工具链状态（面板顶部的自检）。 */
    status() {
        const version = this.version();
        return {
            gs: this.gsPath,
            gsVersion: version.text,
            found: this.gsPath !== null,
            saferPermits: version.number >= 950,
            osascript: TOOLS.osascript,
            runs: this._runs,
            totalMs: Math.round(this._totalMs)
        };
    }

    /**
     * gs 版本（只探测一次）。
     * @returns {{text: string, number: number}} 版本。
     */
    version() {
        if (this._version !== null) return this._version;
        if (this.gsPath === null) {
            this._version = { text: '', number: 0 };
            return this._version;
        }
        const result = spawnSync(this.gsPath, ['--version'], { encoding: 'utf8', timeout: 10000 });
        const text = String(result.stdout ?? '').trim().split('\n')[0];
        this._version = { text, number: versionNumber(text) };
        return this._version;
    }

    /**
     * 拼一条 gs 命令的公共参数。
     * @param options.readPaths 需要读取的文件/目录。
     * @param options.writeDirs 需要写入的目录。
     * @returns {string[]} 参数。
     */
    commonArgs(options = {}) {
        const args = ['-q', '-dBATCH', '-dNOPAUSE'];
        const newer = this.version().number >= 950;
        if (newer) {
            args.push('-dSAFER');
            for (const item of options.readPaths ?? []) args.push(`--permit-file-read=${item}`);
            for (const item of options.writeDirs ?? []) args.push(`--permit-file-write=${item}`);
        } else {
            args.push('-dNOSAFER');
        }
        return args;
    }

    /**
     * 跑一次 gs。
     * @param args 参数。
     * @param options.signal 取消信号。
     * @param options.timeoutMs 超时。
     * @param options.cwd 工作目录。
     * @returns {Promise<{code: number, stdout: string, stderr: string, ms: number, killed: boolean}>} 运行结果。
     */
    run(args, options = {}) {
        const started = Date.now();
        const timeoutMs = options.timeoutMs ?? this.timeoutMs;
        return new Promise((resolve) => {
            /** 没找到 gs 就没得跑：直接给一个可读的错误。 */
            if (this.gsPath === null) {
                resolve({
                    code: -1,
                    stdout: '',
                    stderr: '找不到 Ghostscript（gs）。请先安装：brew install ghostscript',
                    ms: 0,
                    killed: false
                });
                return;
            }
            const cwd = options.cwd ?? workRoot();
            fs.mkdirSync(cwd, { recursive: true });
            const child = spawn(this.gsPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
            let stdout = '';
            let stderr = '';
            let killed = false;
            let timer = null;

            const finish = (code) => {
                if (timer !== null) clearTimeout(timer);
                if (options.signal && onAbort) options.signal.removeEventListener('abort', onAbort);
                const ms = Date.now() - started;
                this._runs += 1;
                this._totalMs += ms;
                resolve({ code, stdout, stderr, ms, killed });
            };

            const onAbort = () => {
                killed = true;
                try {
                    child.kill('SIGKILL');
                } catch {
                    /* 已经退出 */
                }
            };

            if (options.signal) {
                if (options.signal.aborted) {
                    onAbort();
                } else {
                    options.signal.addEventListener('abort', onAbort, { once: true });
                }
            }

            timer = setTimeout(() => {
                killed = true;
                try {
                    child.kill('SIGKILL');
                } catch {
                    /* 已经退出 */
                }
            }, timeoutMs);

            child.stdout.on('data', (chunk) => {
                stdout += chunk.toString();
                if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
            });
            child.stderr.on('data', (chunk) => {
                stderr += chunk.toString();
                if (stderr.length > 256 * 1024) stderr = stderr.slice(-64 * 1024);
            });
            child.on('error', (error) => {
                stderr += `\n${error?.message ?? error}`;
                finish(-1);
            });
            child.on('close', (code) => finish(code ?? -1));
        });
    }

    /**
     * 读 PDF 的页数、每页尺寸与旋转角。
     *
     * @param pdfPath PDF 绝对路径。
     * @param options.signal 取消信号。
     * @returns {Promise<{pages: number, sizes: Array<{w: number, h: number, rotate: number}>, box: string}>} 页信息。
     */
    async info(pdfPath, options = {}) {
        const args = [
            '-dNODISPLAY',
            ...this.commonArgs({ readPaths: [pdfPath] }),
            `-sPDFName=${pdfPath}`,
            '-c', INFO_PS
        ];
        const result = await this.run(args, { signal: options.signal, timeoutMs: 60000 });
        if (result.code !== 0) {
            throw gsError(result, pdfPath);
        }
        const lines = result.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
        let pages = 0;
        const sizes = [];
        for (const line of lines) {
            if (line.startsWith('pages ')) {
                pages = Number(line.slice(6).trim()) || 0;
                continue;
            }
            const numbers = line.split(/\s+/).map(Number);
            if (numbers.length < 5 || numbers.some((value) => !Number.isFinite(value))) continue;
            const [x0, y0, x1, y1, rotate] = numbers;
            sizes.push({
                w: Math.abs(x1 - x0),
                h: Math.abs(y1 - y0),
                rotate: Number.isFinite(rotate) ? rotate : 0
            });
        }
        if (pages === 0) pages = sizes.length;
        if (pages === 0) throw gsError(result, pdfPath, '读不出页数：这个文件可能不是 PDF，或者已损坏。');

        /** 极端情况：页字典里没有可用尺寸（继承或畸形），直接靠渲染反推。 */
        if (sizes.length === 0) {
            const derived = await this.measureByRender(pdfPath, pages, options);
            if (derived !== null) return { pages, sizes: derived, box: 'render' };
            throw gsError(result, pdfPath, '读不出页面尺寸。');
        }
        /** 缺页尺寸时补上最后一页的值，保证 sizes.length === pages。 */
        while (sizes.length < pages) sizes.push({ ...sizes[sizes.length - 1] });
        const trimmed = sizes.slice(0, pages);

        /**
         * 交叉验证：PS 读到的是 CropBox/MediaBox，真正出像素的是 gs 的渲染器。
         * 两者在「CropBox 被继承」「/Rotate 90」这类 PDF 上有可能不一致，而
         * 拼版用的是像素，所以先渲染第 1 页比一下；不一致就整篇按渲染值重算。
         */
        if (options.verify !== false) {
            const probe = await this.probePageSize(pdfPath, 1, options);
            if (probe !== null && !samePageSize(probe, trimmed[0])) {
                this.log(`页尺寸自检不一致（元数据 ${round2(trimmed[0].w)}×${round2(trimmed[0].h)}，渲染 ${round2(probe.w)}×${round2(probe.h)}），改用渲染尺寸`);
                const derived = await this.measureByRender(pdfPath, pages, options);
                if (derived !== null) return { pages, sizes: derived, box: 'render' };
            }
        }
        return { pages, sizes: trimmed, box: 'CropBox/MediaBox' };
    }

    /**
     * 渲染一页、用像素尺寸反推点尺寸（用于自检与兜底）。
     * @param pdfPath PDF 路径。
     * @param page 页码（1 起）。
     * @param options.signal / dpi。
     * @returns {Promise<{w: number, h: number}|null>} 点尺寸。
     */
    async probePageSize(pdfPath, page, options = {}) {
        const dpi = options.dpi ?? 36;
        try {
            const buffer = await this.renderPageBuffer({ pdfPath, page, dpi, signal: options.signal });
            const dims = pngDimensions(buffer.subarray(0, 33));
            if (dims === null) return null;
            return { w: (dims.width * 72) / dpi, h: (dims.height * 72) / dpi };
        } catch (error) {
            this.log(`第 ${page} 页尺寸自检失败：${error?.message ?? error}`);
            return null;
        }
    }

    /**
     * 兜底：把每页按给定 dpi 渲染成 PNG，用像素尺寸反推页面点尺寸。
     * @param pdfPath PDF 路径。
     * @param pages 页数。
     * @param options.signal / dpi。
     * @returns {Promise<Array<{w,h,rotate}>|null>} 尺寸，失败返回 null。
     */
    async measureByRender(pdfPath, pages, options = {}) {
        const dpi = options.dpi ?? 36;
        const dir = fs.mkdtempSync(path.join(workRoot(), 'measure-'));
        try {
            const result = await this.render({
                pdfPath,
                first: 1,
                last: pages,
                dpi,
                device: 'png16m',
                outDir: dir,
                outPattern: 'm-%04d.png',
                signal: options.signal
            });
            if (result.files.length === 0) return null;
            const sizes = [];
            for (const file of result.files) {
                const dims = pngDimensions(fs.readFileSync(file).subarray(0, 33));
                if (dims === null) return null;
                sizes.push({ w: (dims.width * 72) / dpi, h: (dims.height * 72) / dpi, rotate: 0 });
            }
            while (sizes.length < pages) sizes.push({ ...sizes[sizes.length - 1] });
            return sizes.slice(0, pages);
        } finally {
            removeDir(dir);
        }
    }

    /**
     * 渲染一段连续页。
     *
     * @param options.pdfPath PDF 路径。
     * @param options.first 起始页（1 起）。
     * @param options.last 结束页（含）。
     * @param options.dpi 分辨率。
     * @param options.device gs 设备（png16m / pngalpha / jpeg / ppmraw）。
     * @param options.outDir 输出目录。
     * @param options.outPattern 输出文件名模板（含 %04d）。
     * @param options.signal 取消信号。
     * @param options.quality 传给 gs 的其它参数（数组）。
     * @param options.onProgress 每产出一个文件回调一次。
     * @returns {Promise<{files: string[], ms: number, stderr: string}>} 结果。
     */
    async render(options) {
        const dir = options.outDir;
        fs.mkdirSync(dir, { recursive: true });
        const pattern = path.join(dir, options.outPattern ?? 'p-%04d.png');
        const args = [
            ...this.commonArgs({ readPaths: [options.pdfPath], writeDirs: [dir] }),
            `-sDEVICE=${options.device ?? 'png16m'}`,
            `-r${Math.max(1, Math.round(options.dpi ?? DEFAULT_DPI))}`,
            '-dAutoRotatePages=/None',
            '-dUseCropBox',
            '-dTextAlphaBits=4',
            '-dGraphicsAlphaBits=4',
            ...(options.extraArgs ?? []),
            `-dFirstPage=${options.first}`,
            `-dLastPage=${options.last}`,
            `-sOutputFile=${pattern}`,
            options.pdfPath
        ];
        /** 进度靠「盯输出目录」——gs 自己不说话，但文件在一页页出现。 */
        let watch = null;
        const seen = new Set();
        if (typeof options.onProgress === 'function') {
            watch = setInterval(() => {
                let files = [];
                try {
                    files = fs.readdirSync(dir);
                } catch {
                    return;
                }
                for (const file of files) {
                    if (seen.has(file) || !/\.(png|jpg|jpeg|ppm|pgm)$/i.test(file)) continue;
                    seen.add(file);
                    options.onProgress(seen.size);
                }
            }, 120);
        }
        try {
            const result = await this.run(args, {
                signal: options.signal,
                timeoutMs: options.timeoutMs ?? this.timeoutMs
            });
            const files = listOutputs(dir);
            if (result.code !== 0 && files.length === 0) throw gsError(result, options.pdfPath);
            return { files, ms: result.ms, stderr: result.stderr, killed: result.killed };
        } finally {
            if (watch !== null) clearInterval(watch);
        }
    }

    /**
     * 渲染成单张 PNG 字节（缩略图用）。
     * @param options.pdfPath / page / dpi / device / signal / transparent。
     * @returns {Promise<Buffer>} PNG 字节。
     */
    async renderPageBuffer(options) {
        const dir = fs.mkdtempSync(path.join(workRoot(), 'page-'));
        try {
            const result = await this.render({
                pdfPath: options.pdfPath,
                first: options.page,
                last: options.page,
                dpi: options.dpi,
                device: options.transparent === true ? 'pngalpha' : 'png16m',
                outDir: dir,
                outPattern: 'page.png',
                signal: options.signal,
                extraArgs: options.extraArgs
            });
            if (result.files.length === 0) {
                throw new Error(`第 ${options.page} 页没渲染出来：${result.stderr.trim().split('\n').slice(-3).join(' ')}`);
            }
            return fs.readFileSync(result.files[0]);
        } finally {
            removeDir(dir);
        }
    }
}

/** 列出目录里的 gs 输出（按文件名排序）。 */
function listOutputs(dir) {
    try {
        return fs.readdirSync(dir)
            .filter((name) => /\.(png|jpg|jpeg|ppm|pgm)$/i.test(name))
            .sort()
            .map((name) => path.join(dir, name));
    } catch {
        return [];
    }
}

/** 安全删除目录。 */
function removeDir(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        /* 忽略 */
    }
}

/** 保留两位小数。 */
function round2(value) {
    return Math.round(value * 100) / 100;
}

/**
 * 两个页尺寸是不是同一张纸。
 *
 * `/Rotate 90/270` 的页在渲染后宽高会对调，所以两种朝向都要比。
 * @param a 渲染出来的尺寸。
 * @param b 元数据里的尺寸（含 rotate）。
 * @returns {boolean} 是否一致。
 */
function samePageSize(a, b) {
    if (!a || !b) return true;
    const tolerance = Math.max(1.5, Math.max(b.w, b.h) * 0.01);
    const near = (x, y) => Math.abs(x - y) <= tolerance;
    const direct = near(a.w, b.w) && near(a.h, b.h);
    const swapped = near(a.w, b.h) && near(a.h, b.w);
    return direct || swapped;
}

/**
 * 从 PNG 的 IHDR 里读宽高。
 * @param header 至少 24 字节的 PNG 头。
 * @returns {{width: number, height: number}|null} 尺寸。
 */
function pngDimensions(header) {
    if (header.length < 24) return null;
    if (header.readUInt32BE(0) !== 0x89504e47) return null;
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/**
 * 把 gs 的失败包装成给人看的错误。
 * @param result run() 的结果。
 * @param pdfPath PDF 路径。
 * @param fallbackMessage 兜底文案。
 * @returns {Error} 错误。
 */
function gsError(result, pdfPath, fallbackMessage) {
    const stderr = String(result.stderr ?? '');
    const name = path.basename(pdfPath ?? '');
    let message = fallbackMessage ?? `Ghostscript 处理「${name}」失败`;
    let code = 'gs-failed';
    if (PASSWORD_HINTS.some((hint) => stderr.includes(hint))) {
        message = `「${name}」有密码保护，请先用预览器导出成无密码的 PDF 再试。`;
        code = 'encrypted';
    } else if (result.killed) {
        message = `「${name}」处理超时被中止。`;
        code = 'timeout';
    } else {
        const tail = stderr.trim().split('\n').filter((line) => line.trim() !== '').slice(-2).join(' ');
        if (tail !== '') message = `${message}：${tail}`;
    }
    const error = new Error(message);
    error.code = code;
    error.stderr = stderr;
    return error;
}

module.exports = {
    GsEngine,
    TOOLS,
    GS_CANDIDATES,
    DEFAULT_DPI,
    DEFAULT_TIMEOUT_MS,
    workRoot,
    findBinary,
    psEscape,
    pngDimensions,
    versionNumber,
    samePageSize,
    listOutputs,
    removeDir
};
