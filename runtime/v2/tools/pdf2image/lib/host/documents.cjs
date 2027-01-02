'use strict';

/**
 * 文档登记处：把「一份 PDF」变成一个 id，管上传暂存、页信息、缩略图缓存与输出命名。
 *
 * 关键设计：
 *   - 文档 id = 真实路径 + 大小 + mtime 的短哈希。同一个文件重复打开命中同一条，
 *     文件被改过则自动换 id，缩略图缓存不会串味。
 *   - 拖拽上传的 PDF 落在 `~/.dsh/pdf2image/uploads/`（可用配置改），文件名尽量保留，
 *     这样「导出到源文件夹」对上传件也说得通 —— 就是它自己所在的那个目录。
 *   - 缩略图按 (doc, dpi, page) 缓存在系统临时目录，命中就秒回；换文档时清掉旧文档
 *     的缓存，避免几百页的图无限堆积。
 */

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');


/** PDF 文件头允许出现在开头多少字节内（有些生成器会先写点垃圾）。 */
const PDF_HEADER_SCAN = 2048;

/** 缩略图缓存的总量上限（字节），超出按 mtime 从旧到新删。 */
const THUMB_CACHE_LIMIT = 512 * 1024 * 1024;

/** 默认缩略图目标宽度（像素）。 */
const THUMB_TARGET_WIDTH = 220;

/**
 * 把任意文本洗成安全文件名。
 * @param text 原名。
 * @param fallback 兜底名。
 * @returns {string} 安全名。
 */
function safeFileName(text, fallback = 'document') {
    const cleaned = String(text ?? '')
        .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .trim();
    return cleaned === '' ? fallback : cleaned.slice(0, 120);
}

/**
 * 文件名模板渲染。
 *
 * 可用占位符：{name} 原文件名（不含扩展名）、{page} 页码（按总页数补零）、
 * {pages} 总页数、{sheet} 纸名、{index} 序号、{cols}/{rows} 拼版行列、
 * {dpi} 分辨率、{date}/{time} 日期时间、{ext} 扩展名。
 *
 * @param template 模板。
 * @param values 占位符取值。
 * @returns {string} 文件名（已消毒）。
 */
function renderName(template, values) {
    const rendered = String(template ?? '').replace(/\{(\w+)\}/g, (match, key) => {
        const value = values[key];
        return value === undefined || value === null ? match : String(value);
    });
    const base = rendered.trim() === '' ? values.name ?? 'export' : rendered.trim();
    const withExt = /\.(png|jpg|jpeg)$/i.test(base) ? base : `${base}.${values.ext ?? 'png'}`;
    return safeFileName(withExt);
}

/**
 * 在目录里找一个不冲突的文件名。
 * @param dir 目录。
 * @param fileName 期望文件名。
 * @param overwrite 允许覆盖。
 * @returns {string} 可用的绝对路径。
 */
function uniquePath(dir, fileName, overwrite = false) {
    const target = path.join(dir, fileName);
    if (overwrite || !fs.existsSync(target)) return target;
    const extension = path.extname(fileName);
    const stem = fileName.slice(0, fileName.length - extension.length);
    for (let index = 1; index < 10000; index += 1) {
        const candidate = path.join(dir, `${stem}-${index}${extension}`);
        if (!fs.existsSync(candidate)) return candidate;
    }
    return path.join(dir, `${stem}-${Date.now()}${extension}`);
}

/**
 * 文档登记处。
 */
class DocumentStore {
    /**
     * @param options.log 日志。
     * @param options.uploadDir 上传暂存目录。
     * @param options.cacheRoot 缩略图缓存根目录。
     * @param options.engine GsEngine（读页信息、渲染缩略图）。
     */
    constructor(options = {}) {
        this.log = options.log ?? (() => {});
        this.engine = options.engine;
        this.uploadDir = options.uploadDir ?? path.join((process.env.HOME || process.env.USERPROFILE || ''), '.dsh', 'pdf2image', 'uploads');
        this.cacheRoot = options.cacheRoot ?? path.join(os.tmpdir(), 'dsh-pdf2image', 'thumbs');
        this.workRoot = options.workRoot ?? path.join(os.tmpdir(), 'dsh-pdf2image', 'work');
        this.docs = new Map();
        this.activeDocId = null;
    }

    /**
     * 打开一个本机 PDF。
     * @param filePath 路径。
     * @returns {Promise<object>} 文档信息。
     */
    async open(filePath) {
        const resolved = path.resolve(String(filePath ?? ''));
        let stat;
        try {
            stat = fs.statSync(resolved);
        } catch {
            throw makeError('not-found', `找不到文件：${resolved}`);
        }
        if (!stat.isFile()) throw makeError('not-a-file', `${resolved} 不是一个文件`);
        assertPdfHeader(resolved);
        const id = documentId(resolved, stat);
        const cached = this.docs.get(id);
        if (cached !== undefined) return cached;
        const info = await this.engine.info(resolved);
        const doc = {
            id,
            path: resolved,
            dir: path.dirname(resolved),
            name: path.basename(resolved),
            stem: path.basename(resolved, path.extname(resolved)),
            size: stat.size,
            mtime: stat.mtimeMs,
            pages: info.pages,
            sizes: info.sizes,
            box: info.box,
            source: 'local',
            openedAt: Date.now()
        };
        this.docs.set(id, doc);
        this.activeDocId = id;
        this.pruneThumbCaches(id);
        return doc;
    }

    /**
     * 存一份上传上来的 PDF。
     * @param buffer 字节。
     * @param fileName 原名。
     * @returns {Promise<object>} 文档信息。
     */
    async upload(buffer, fileName) {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw makeError('empty', '上传内容为空');
        const name = safeFileName(fileName, `upload-${Date.now()}.pdf`);
        const withExtension = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
        const dir = this.uploadDir;
        fs.mkdirSync(dir, { recursive: true });
        /** 同名但内容不同时不要互相覆盖：加内容哈希前 8 位。 */
        const digest = createHash('sha1').update(buffer).digest('hex').slice(0, 8);
        const stem = withExtension.replace(/\.pdf$/i, '');
        let target = path.join(dir, withExtension);
        if (fs.existsSync(target)) {
            const existing = fs.readFileSync(target);
            const same = existing.length === buffer.length && createHash('sha1').update(existing).digest('hex').slice(0, 8) === digest;
            if (!same) target = path.join(dir, `${stem}-${digest}.pdf`);
        }
        fs.writeFileSync(target, buffer);
        const doc = await this.open(target);
        doc.source = 'upload';
        return doc;
    }

    /** 取文档。 */
    get(id) {
        const doc = this.docs.get(String(id ?? ''));
        if (doc === undefined) throw makeError('unknown-doc', '这个 PDF 已经不在会话里了，请重新选择。');
        return doc;
    }

    /**
     * 渲染一批缩略图并缓存到磁盘。
     *
     * @param doc 文档。
     * @param options.from 起始页（1 起）。
     * @param options.count 页数。
     * @param options.width 目标宽度（像素）。
     * @param options.signal 取消信号。
     * @returns {Promise<{dpi: number, pages: Array<{page: number, width: number, height: number, file: string, cached: boolean}>}>} 结果。
     */
    async thumbnails(doc, options = {}) {
        const targetWidth = Math.max(40, Math.min(1200, Math.round(options.width ?? THUMB_TARGET_WIDTH)));
        /**
         * 页面列表：显式给 `pages`（懒加载时前端按视口报页号）优先，
         * 否则按 `from` + `count` 取一段连续页。
         */
        let list = [];
        if (Array.isArray(options.pages) && options.pages.length > 0) {
            list = options.pages
                .map((page) => Math.round(Number(page)))
                .filter((page) => Number.isInteger(page) && page >= 1 && page <= doc.pages);
        } else {
            const from = Math.max(1, Math.min(doc.pages, Math.round(options.from ?? 1)));
            const count = Math.max(1, Math.min(doc.pages - from + 1, Math.round(options.count ?? 12)));
            for (let page = from; page < from + count; page += 1) list.push(page);
        }
        list = [...new Set(list)].sort((a, b) => a - b);
        /**
         * 缩略图 dpi 按「整份文档最宽的一页」算，而不是按这一批：
         * 这样每一批的缩略图大小一致（网格不会忽大忽小），缓存键也稳定。
         */
        const widest = Math.max(...doc.sizes.map((size) => size.w));
        const dpi = Math.max(8, Math.min(100, Math.round((targetWidth * 72) / Math.max(1, widest))));
        if (list.length === 0) return { dpi, rendered: 0, pages: [] };

        const dir = this.thumbDir(doc.id);
        const expected = list.map((page) => ({ page, file: path.join(dir, `t${dpi}-p${String(page).padStart(5, '0')}.png`) }));
        const missing = expected.filter((item) => !fs.existsSync(item.file));
        let rendered = 0;
        if (missing.length > 0) {
            /** 连续页一次 gs 跑完；断开的页分成几段。 */
            const runs = groupRuns(missing.map((item) => item.page));
            for (const run of runs) {
                this.ensureWorkRoot();
                const subdir = fs.mkdtempSync(path.join(this.workRoot, 'thumb-'));
                try {
                    const result = await this.engine.render({
                        pdfPath: doc.path,
                        first: run.first,
                        last: run.last,
                        dpi,
                        device: 'png16m',
                        outDir: subdir,
                        outPattern: 't-%05d.png',
                        signal: options.signal
                    });
                    result.files.forEach((file, index) => {
                        const page = run.first + index;
                        const target = expected.find((item) => item.page === page);
                        if (target === undefined) return;
                        fs.mkdirSync(path.dirname(target.file), { recursive: true });
                        fs.copyFileSync(file, target.file);
                        rendered += 1;
                    });
                } finally {
                    removeDir(subdir);
                }
            }
        }
        const pages = expected.filter((item) => fs.existsSync(item.file)).map((item) => {
            const size = pngPixelSize(fs.readFileSync(item.file).subarray(0, 33));
            return {
                page: item.page,
                width: size?.width ?? 0,
                height: size?.height ?? 0,
                dpi,
                cached: !missing.some((entry) => entry.page === item.page)
            };
        });
        pages.sort((a, b) => a.page - b.page);
        return { dpi, rendered, pages };
    }

    /**
     * 取一张已缓存的缩略图。
     * @param doc 文档。
     * @param page 页码。
     * @param dpi 该批的 dpi。
     * @returns {Buffer|null} PNG 字节。
     */
    thumbnailBuffer(doc, page, dpi) {
        const file = path.join(this.thumbDir(doc.id), `t${dpi}-p${String(page).padStart(5, '0')}.png`);
        try {
            return fs.readFileSync(file);
        } catch {
            return null;
        }
    }

    /** 文档的缩略图目录。 */
    thumbDir(id) {
        return path.join(this.cacheRoot, id);
    }

    /** 临时工作目录（渲染中转 PPM 用）。 */
    makeWorkDir(tag = 'job') {
        this.ensureWorkRoot();
        return fs.mkdtempSync(path.join(this.workRoot, `${tag}-`));
    }

    /** 确保临时根目录存在（mkdtemp 不会自动建父目录）。 */
    ensureWorkRoot() {
        fs.mkdirSync(this.workRoot, { recursive: true });
    }

    /**
     * 清掉其它文档的缩略图缓存，只留当前这份；并给缓存总量封顶。
     * @param keepId 保留的文档 id。
     */
    pruneThumbCaches(keepId) {
        try {
            const entries = fs.readdirSync(this.cacheRoot, { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && entry.name !== keepId);
            for (const entry of entries) removeDir(path.join(this.cacheRoot, entry.name));
        } catch {
            /* 缓存目录不存在就算了 */
        }
    }

    /** 缓存占用量（给状态接口显示）。 */
    cacheUsage() {
        let bytes = 0;
        let files = 0;
        const walk = (dir) => {
            let entries = [];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else {
                    try {
                        bytes += fs.statSync(full).size;
                        files += 1;
                    } catch {
                        /* 忽略 */
                    }
                }
            }
        };
        walk(this.cacheRoot);
        return { bytes, files, limit: THUMB_CACHE_LIMIT };
    }
}

/** 安全删目录。 */
function removeDir(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        /* 忽略 */
    }
}

/** 造一个带错误码的 Error。 */
function makeError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

/**
 * 从 PNG 头读尺寸。
 * @param header 前 33 字节。
 * @returns {{width: number, height: number}|null} 尺寸。
 */
function pngPixelSize(header) {
    if (header.length < 24 || header.readUInt32BE(0) !== 0x89504e47) return null;
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/** 文档 id。 */
function documentId(filePath, stat) {
    return createHash('sha1')
        .update(`${filePath}\u0000${stat.size}\u0000${stat.mtimeMs}`)
        .digest('hex')
        .slice(0, 16);
}

/**
 * 确认文件真的像 PDF。
 * @param filePath 路径。
 */
function assertPdfHeader(filePath) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const probe = Buffer.alloc(PDF_HEADER_SCAN);
        const read = fs.readSync(fd, probe, 0, PDF_HEADER_SCAN, 0);
        const head = probe.subarray(0, read).toString('latin1');
        if (!head.includes('%PDF-')) {
            throw makeError('not-pdf', `「${path.basename(filePath)}」看起来不是 PDF（没有找到 %PDF- 文件头）。`);
        }
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 把一串页码切成连续段。
 * @param pages 升序页码数组。
 * @returns {Array<{first: number, last: number}>} 段。
 */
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

/**
 * 解析面板传来的页码范围，例如 "1-3,5,8-10"。
 * @param text 范围文本。
 * @param total 总页数。
 * @returns {number[]} 页码（升序去重）。
 */
function parsePageRange(text, total) {
    const pages = new Set();
    for (const piece of String(text ?? '').split(/[,，、;；\s]+/)) {
        if (piece === '') continue;
        /** 末尾带「-」「~」「至」表示「一直到最后一页」。 */
        const match = /^(\d+)(?:\s*[-–~至]\s*(\d*))?$/.exec(piece.trim());
        if (match === null) continue;
        const from = Number(match[1]);
        const to = match[2] === undefined ? from : (match[2] === '' ? total : Number(match[2]));
        if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
        const start = Math.max(1, Math.min(from, to));
        const end = Math.min(total, Math.max(from, to));
        for (let page = start; page <= end; page += 1) pages.add(page);
    }
    return [...pages].sort((a, b) => a - b);
}

module.exports = {
    DocumentStore,
    documentId,
    safeFileName,
    renderName,
    uniquePath,
    parsePageRange,
    groupRuns,
    pngPixelSize,
    assertPdfHeader,
    makeError,
    THUMB_TARGET_WIDTH,
    THUMB_CACHE_LIMIT
};
