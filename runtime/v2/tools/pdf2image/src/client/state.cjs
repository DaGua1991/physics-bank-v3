'use strict';

/**
 * 面板的纯逻辑：选页、参数、格式化、本地记住设置。
 *
 * 这里不出现 React、不碰 DOM —— 全是可单测的纯函数，顺便当「宿主参数的
 * 前端镜像」（构造请求体只有一个出口 `buildExportBody`，保证「预览」和
 * 「导出」用的参数一模一样）。
 */

/** 导出模式（与宿主 side MODES 对齐）。 */
const MODES = [
    { value: 'pages', label: '逐页导出', hint: '每一页一张图，文件名带页码', icon: 'pages' },
    { value: 'long', label: '长图合并', hint: '所有页竖排拼成一张超长底图', icon: 'long' },
    { value: 'sheet2', label: '纸张拼接 2 合 1', hint: '两张并排拼到更大的纸上（A4 → A3、B5 → B4）', icon: 'sheet2' },
    { value: 'sheet4', label: '纸张拼接 4 合 1', hint: '2×2 拼到更大的纸上（A4 → A2）', icon: 'sheet4' }
];

/** 分辨率预设。 */
const DPI_PRESETS = [96, 150, 200, 300, 600];

/** 可选纸张（和宿主 paper.cjs 的名字对齐）。 */
const PAPER_CHOICES = [
    { value: 'auto', label: '自动（A4→A3、B5→B4、16K→8K…）' },
    { value: 'A4', label: 'A4' }, { value: 'A3', label: 'A3' }, { value: 'A2', label: 'A2' }, { value: 'A1', label: 'A1' },
    { value: 'B5', label: 'B5' }, { value: 'B4', label: 'B4' }, { value: 'B3', label: 'B3' },
    { value: '16K', label: '16 开' }, { value: '8K', label: '8 开' }, { value: '4K', label: '4 开' },
    { value: '大16K', label: '大 16 开' }, { value: '32K', label: '32 开' },
    { value: 'Letter', label: 'Letter' }, { value: 'Legal', label: 'Legal' }, { value: 'Tabloid', label: 'Tabloid（11×17）' }
];

/** 默认设置。 */
const DEFAULT_SETTINGS = {
    mode: 'pages',
    dpi: 300,
    format: 'png',
    quality: 90,
    background: 'white',
    target: 'auto',
    orientation: 'auto',
    marginMm: 0,
    gutterMm: 0,
    gapMm: 0,
    cropMarks: false,
    nameTemplate: '',
    overwrite: false,
    outDir: '',
    autoPreview: true
};

/** localStorage 键。 */
const STORAGE_KEY = 'dsh-pdf2image.settings';

/** 逐页导出的页码补零位数。 */
function pagePad(total) {
    return Math.max(3, String(total ?? 0).length);
}

/** 模式 → 默认文件名模板（与宿主一致）。 */
function defaultTemplate(mode) {
    if (mode === 'long') return '{name}-长图-{pages}页';
    if (mode === 'sheet2') return '{name}-{sheet}-2合1-{index}';
    if (mode === 'sheet4') return '{name}-{sheet}-4合1-{index}';
    return '{name}-p{page}';
}

/** 模式 → 模板占位符提示。 */
function templateHint(mode) {
    if (mode === 'long') return '{name} 原文件名 · {pages} 总页数 · {dpi} · {date} {time}';
    if (mode === 'sheet2' || mode === 'sheet4') return '{name} · {sheet} 纸名 · {index} 第几张纸 · {cols}×{rows} · {dpi}';
    return '{name} · {page} 页码 · {pages} 总页数 · {dpi} · {date} {time}';
}

/**
 * 解析页码范围文本，例如 "1-3, 5, 8-"。
 * @param text 文本。
 * @param total 总页数。
 * @returns {number[]} 页码（升序去重）。
 */
function parseRange(text, total) {
    const pages = new Set();
    for (const piece of String(text ?? '').split(/[,，、;；\s]+/)) {
        if (piece === '') continue;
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

/**
 * 点一下某页之后的选中状态。
 *
 * @param selection 当前选中集合。
 * @param page 被点的页。
 * @param options.shift 是否按住 Shift（范围选）。
 * @param options.anchor 上一次点的页（范围选的起点）。
 * @returns {{selection: Set<number>, anchor: number}} 新状态。
 */
function togglePage(selection, page, options = {}) {
    const next = new Set(selection);
    const anchor = options.anchor ?? page;
    if (options.shift === true && anchor !== page) {
        const from = Math.min(anchor, page);
        const to = Math.max(anchor, page);
        for (let index = from; index <= to; index += 1) next.add(index);
        return { selection: next, anchor };
    }
    if (next.has(page)) next.delete(page);
    else next.add(page);
    return { selection: next, anchor: page };
}

/** 全选。 */
const selectAll = (total) => new Set(Array.from({ length: total }, (_, index) => index + 1));

/** 全不选。 */
const selectNone = () => new Set();

/** 反选。 */
function invert(total, selection) {
    const next = new Set();
    for (let page = 1; page <= total; page += 1) if (!selection.has(page)) next.add(page);
    return next;
}

/** 奇数页 / 偶数页。 */
function selectParity(total, parity) {
    const next = new Set();
    for (let page = parity === 'odd' ? 1 : 2; page <= total; page += 2) next.add(page);
    return next;
}

/** 升序数组（导出时用）。 */
const sortedSelection = (selection) => [...selection].sort((a, b) => a - b);

/**
 * 构造请求体（预览/计划/导出共用一个出口）。
 * @param options.doc 文档。
 * @param options.selection 选中集合。
 * @param options.settings 设置。
 * @returns {object} 请求体。
 */
function buildExportBody(options) {
    const { doc, selection, settings } = options;
    const pages = sortedSelection(selection);
    const body = {
        doc: doc.id,
        pages,
        mode: settings.mode,
        dpi: settings.dpi,
        format: settings.format,
        quality: settings.quality,
        background: settings.background,
        target: settings.target,
        orientation: settings.orientation,
        marginMm: settings.marginMm,
        gutterMm: settings.gutterMm,
        gapMm: settings.gapMm,
        cropMarks: settings.cropMarks,
        overwrite: settings.overwrite
    };
    if (typeof settings.nameTemplate === 'string' && settings.nameTemplate.trim() !== '') {
        body.nameTemplate = settings.nameTemplate.trim();
    }
    if (typeof settings.outDir === 'string' && settings.outDir.trim() !== '') {
        body.outDir = settings.outDir.trim();
    } else {
        body.outDir = doc.dir;
    }
    return body;
}

/** 读本地记住的设置。 */
function loadSettings(storage) {
    try {
        const raw = storage?.getItem(STORAGE_KEY);
        if (raw === null || raw === undefined || raw === '') return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw);
        return normalizeSettings(parsed);
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

/** 写本地设置。 */
function saveSettings(storage, settings) {
    try {
        storage?.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
        /* 隐私模式等场景忽略 */
    }
}

/**
 * 把任意对象规整成合法设置（本地存的东西可能是旧版本）。
 * @param patch 补丁。
 * @returns {object} 完整设置。
 */
function normalizeSettings(patch) {
    const merged = { ...DEFAULT_SETTINGS, ...(patch ?? {}) };
    const modes = new Set(MODES.map((mode) => mode.value));
    if (!modes.has(merged.mode)) merged.mode = DEFAULT_SETTINGS.mode;
    merged.dpi = clamp(Math.round(Number(merged.dpi) || DEFAULT_SETTINGS.dpi), 24, 1200);
    merged.format = merged.format === 'jpg' ? 'jpg' : 'png';
    merged.quality = clamp(Math.round(Number(merged.quality) || 90), 1, 100);
    if (!['white', 'black', 'transparent'].includes(merged.background)) merged.background = 'white';
    if (merged.format === 'jpg' && merged.background === 'transparent') merged.background = 'white';
    if (merged.mode !== 'pages' && merged.format === 'jpg') merged.format = 'png';
    if (!['auto', 'portrait', 'landscape'].includes(merged.orientation)) merged.orientation = 'auto';
    if (typeof merged.target !== 'string' || merged.target === '') merged.target = 'auto';
    merged.marginMm = clamp(Number(merged.marginMm) || 0, 0, 100);
    merged.gutterMm = clamp(Number(merged.gutterMm) || 0, 0, 100);
    merged.gapMm = clamp(Number(merged.gapMm) || 0, 0, 100);
    merged.cropMarks = merged.cropMarks === true;
    merged.overwrite = merged.overwrite === true;
    merged.autoPreview = merged.autoPreview !== false;
    merged.nameTemplate = typeof merged.nameTemplate === 'string' ? merged.nameTemplate : '';
    merged.outDir = typeof merged.outDir === 'string' ? merged.outDir : '';
    return merged;
}

/** 夹取数字。 */
function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/** 字节数 → 人话。 */
function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '—';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 像素尺寸 → 人话。 */
function formatDims(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height)) return '—';
    return `${width} × ${height} px`;
}

/** 毫秒 → 人话。 */
function formatDuration(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1000) return `${Math.round(value)} ms`;
    if (value < 60000) return `${(value / 1000).toFixed(1)} s`;
    return `${Math.floor(value / 60000)} 分 ${Math.round((value % 60000) / 1000)} 秒`;
}

/** 页尺寸（点）→ 毫米文本。 */
function formatMm(size) {
    if (size === null || size === undefined) return '';
    const toMm = (pt) => Math.round((pt * 25.4) / 72);
    return `${toMm(size.w)} × ${toMm(size.h)} mm`;
}

/** 页码集合 → 人话摘要。 */
function describeSelection(selection, total) {
    const pages = sortedSelection(selection);
    if (pages.length === 0) return '还没选页';
    if (pages.length === total) return `全部 ${total} 页`;
    const ranges = [];
    let start = pages[0];
    let previous = pages[0];
    for (const page of pages.slice(1)) {
        if (page === previous + 1) {
            previous = page;
            continue;
        }
        ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
        start = page;
        previous = page;
    }
    ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
    return `${pages.length} 页（${ranges.join('、')}）`;
}

/**
 * 粗略估计导出体积：有预览就拿预览的「字节/像素」当压缩比，没有就用经验值。
 * @param options.plan 计划。
 * @param options.previewBytes 预览图字节。
 * @param options.previewPixels 预览图像素。
 * @returns {{bytes: number, approximate: boolean}} 估计。
 */
function estimateBytes(options) {
    const plan = options.plan;
    if (plan === null || plan === undefined || !Number.isFinite(plan.totalPixels)) {
        return { bytes: 0, approximate: true };
    }
    let ratio = 0.08;
    let approximate = true;
    if (Number.isFinite(options.previewBytes) && Number.isFinite(options.previewPixels) && options.previewPixels > 0) {
        ratio = options.previewBytes / options.previewPixels;
        approximate = false;
    }
    return { bytes: Math.round(plan.totalPixels * ratio), approximate };
}

module.exports = {
    MODES,
    DPI_PRESETS,
    PAPER_CHOICES,
    DEFAULT_SETTINGS,
    STORAGE_KEY,
    pagePad,
    defaultTemplate,
    templateHint,
    parseRange,
    togglePage,
    selectAll,
    selectNone,
    invert,
    selectParity,
    sortedSelection,
    buildExportBody,
    loadSettings,
    saveSettings,
    normalizeSettings,
    clamp,
    formatBytes,
    formatDims,
    formatDuration,
    formatMm,
    describeSelection,
    estimateBytes
};
