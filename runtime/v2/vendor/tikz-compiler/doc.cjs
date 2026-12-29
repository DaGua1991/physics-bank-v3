'use strict';

/**
 * 把用户写的 TikZ 片段补成一份可编译的 standalone 文档，并记录「生成文档的行号
 * → 用户代码行号」的映射，供错误定位使用。
 *
 * 支持三种输入形态：
 *   1. 裸片段          \draw (A)--(B);
 *   2. 带 picture 环境 \begin{tikzpicture} … \end{tikzpicture}
 *   3. 完整文档        \documentclass … \begin{document} … \end{document}
 *      （第三种只做「抽取 body」处理：用户自己写了 \documentclass 就说明他想要
 *       自己的导言区，我们不再塞默认导言区与自定义宏，避免重复定义。）
 */

/**
 * 默认导言区：tikz 常用库 + 物理作图常用的几条便捷宏。
 *
 * 第一行的 `\def\pgfsysdriver` 是本机实测出来的必需品：dvisvgm 3.4.3（TeX Live 2025
 * 官方版）没有编译 Ghostscript/MuPDF 支持，如果 pgf 走默认的 dvips 驱动，图形会变成
 * 46 个 PostScript special，dvisvgm 全部忽略 → 预览是一张 0pt × 0pt 的空图。
 * 换用 pgf 自带的 dvisvgm 驱动后，图形直接生成原生 SVG 指令（实测同一张图
 * 2720 字节 DVI → 3272 字节 SVG，尺寸正确）。
 */
const vocabulary = require('./vocabulary.cjs');

const DEFAULT_PREAMBLE = [
    '\\usetikzlibrary{calc,intersections,patterns,arrows.meta,angles,quotes,decorations.markings,decorations.pathmorphing,shapes.geometric,through,backgrounds,fit,positioning,3d}',
    '\\usetikzlibrary{patterns.meta}',
    '\\tikzset{>=Stealth}',
    '\\newcommand{\\footof}[3]{($(#1)!(#3)!(#2)$)}',
    '\\newcommand{\\midof}[2]{($(#1)!0.5!(#2)$)}',
    '\\newcommand{\\vecof}[4]{\\coordinate (#1) at ($(#2)+(#3)-(#4)$);}',
    '\\newcommand{\\vecat}[4]{($(#1)+(#2)-(#3)$)}'
].join('\n');

/**
 * 模型爱用、但默认导言区里没有的包 —— 按代码里出现的记号自动补上。
 *
 * 实测（很关键）：直接拿模型输出编译时，最常见的失败就是这三类：
 *   `\usepackage{...}`        → "Can be used only in preamble"（片段里根本不能出现）
 *   `\begin{axis}`           → "Environment axis undefined"（pgfplots）
 *   `\begin{circuitikz}`     → "Environment circuitikz undefined"
 * 中文标注、calc、arrows.meta、嵌套 tikzpicture 都是能直接编译的。
 *
 * 这三类包本机都有（TeX Live 2025），所以正确做法是**自动补包**，
 * 而不是告诉模型"别用" —— 它照样会写出电路图最自然的 `circuitikz` 写法。
 */
const PACKAGE_HINTS = [
    { package: 'circuitikz', pattern: /\\begin\{circuitikz\}|\\begin\{tikz\}\s*\[.*circuitikz|\\ctikzset|\\draw\s*\([^)]*\)\s*to\s*\[/ },
    { package: 'pgfplots', pattern: /\\begin\{axis\}|\\begin\{semilogyaxis\}|\\begin\{loglogaxis\}|\\addplot|\\pgfplotsset/ },
    { package: 'tikz-3dplot', pattern: /\\tdplotsetmaincoords|\\tdplotsetrotatedcoords|\\tdplotsetthetaplanecoords/ },
    { package: 'chemfig', pattern: /\\chemfig\{|\\setchemfig\{/ },
    { package: 'tikz-cd', pattern: /\\begin\{tikzcd\}/ },
    { package: 'pgfplotstable', pattern: /\\pgfplotstableread/ }
];

/**
 * 找出代码里需要额外补充的包（纯函数，好单测）。
 * @param code 源码（已被转义的正文）。
 * @returns {string[]} 需要补的包名。
 */
function detectPackages(code) {
    const text = typeof code === 'string' ? code : '';
    const found = [];
    for (const item of PACKAGE_HINTS) {
        if (item.pattern.test(text)) found.push(item.package);
    }
    return found;
}

/**
 * 把片段里误带的 `\usepackage{...}` 抽出来（片段里不能有它，会直接编译失败）。
 *
 * 返回抽走的包名与去掉这些行之后的正文。只在**没有自带 documentclass** 时使用：
 * 用户自己写了完整文档，就尊重他写的导言区。
 *
 * @param body 正文。
 * @returns {{body: string, packages: string[]}}
 */
function hoistUsepackages(body) {
    const packages = [];
    const kept = [];
    for (const line of String(body ?? '').split('\n')) {
        const match = /^\s*\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}\s*$/.exec(line);
        if (match === null) {
            kept.push(line);
            continue;
        }
        for (const name of match[1].split(',')) {
            const trimmed = name.trim();
            if (trimmed !== '') packages.push(trimmed);
        }
    }
    return { body: kept.join('\n'), packages };
}

/** 检测中日韩字符（决定是否必须走 xelatex/ctex）。 */
const CJK_PATTERN = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/**
 * 是否含中日韩文字。
 * @param text 待检测文本（注释与字符串也算，宁可多切一次引擎）。
 * @returns {boolean} 含 CJK 返回 true。
 */
function hasCJK(text) {
    return typeof text === 'string' && CJK_PATTERN.test(text);
}

/** 至少出现一次的 picture 环境（行首锚定，避免把 `\draw … {tikzpicture}` 之类误判）。 */
const TIKZPICTURE_PATTERN = /^[ \t]*\\begin\{tikzpicture\}/m;
/** 是否已经自带 documentclass。 */
const DOCUMENTCLASS_PATTERN = /\\documentclass/;

/**
 * 抽出用户自己的 documentbody（含 document 环境）。
 * @param code 完整文档源码。
 * @returns {{body: string, offset: number}} body 及其在原文件中的起始行号（0 基）。
 */
function extractDocumentBody(code) {
    const begin = /\\begin\{document\}/.exec(code);
    const end = /\\end\{document\}/.exec(code);
    const bodyStart = begin === null ? 0 : begin.index + begin[0].length;
    const bodyEnd = end === null ? code.length : end.index;
    const before = code.slice(0, bodyStart);
    // before 以 `\begin{document}` 结尾（同一行），body 的换行还在它后面，
    // 所以 body 第一行在原文件里的行号 = before 里的换行数 + 1。
    const lineOffset = before.split('\n').length;
    return { body: code.slice(bodyStart, bodyEnd).trim(), offset: lineOffset };
}

/**
 * 组装完整文档与行号映射。
 *
 * @param code 用户代码。
 * @param options.engine 引擎（'latex' | 'pdflatex' | 'xelatex'），决定是否注入 ctex。
 * @param options.autoCJK 是否在检测到中文时自动注入 ctex（默认 true）。
 * @param options.preamble 追加的宏包/库（可空）。
 * @param options.border 独立文档的裁边宽度，默认 3pt（留一点余量给粗线）。
 * @param options.vocabulary 是否在代码用到用户的 djy* 颜色 / mline·rline·axis 别名 /
 *        qiang·jiedi·tanhuang 等 pic 时，自动把用户那套定义追加到导言区。
 *        默认 true —— 不加的话用户手写的图会报 "tikz 不认识的选项 /tikz/axis"。
 * @param options.driver 'dvisvgm'（默认，给 dvisvgm 转 SVG 用）或 'default'
 *        （给 pdflatex 出 PDF/PNG 用）。两者不能混：pgfsys-dvisvgm 的图形指令
 *        pdflatex 不认，PDF 会只剩文字。
 * @returns {{document: string, bodyStartLine: number, usedPreamble: boolean, injectedCtex: boolean}}
 *          bodyStartLine 为 1 基：第一行用户 body 在生成文档中的行号。
 */
function buildDocument(code, options = {}) {
    const raw = typeof code === 'string' ? code.replace(/\r\n?/g, '\n') : '';
    const extraPreamble = typeof options.preamble === 'string' ? options.preamble.trim() : '';
    const wantVocabulary = options.vocabulary !== false;
    const border = options.border ?? '3pt';
    const autoCJK = options.autoCJK !== false;

    let body = raw;
    let lineOffset = 0;
    let usedPreamble = true;
    /** 从片段里提升上来的包（模型爱在片段里写 \usepackage）。 */
    let hoistedPackages = [];
    /** 是否因为用到用户词汇而注入了那一套定义（供诊断/测试看）。 */
    let usedVocabulary = false;
    /** 我们自己补的包装行数（只有裸片段才 > 0）。 */
    let wrapperLines = 0;

    if (DOCUMENTCLASS_PATTERN.test(raw)) {
        const extracted = extractDocumentBody(raw);
        body = extracted.body;
        lineOffset = extracted.offset;
        usedPreamble = false;
    } else {
        // 片段（或裸代码）：先把它误带的 `\usepackage` 提出来 —— 留在正文里会直接编译失败。
        const hoisted = hoistUsepackages(body);
        body = hoisted.body;
        hoistedPackages = hoisted.packages;
        if (!TIKZPICTURE_PATTERN.test(body)) {
            body = `\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`;
            wrapperLines = 1;
        }
    }

    const wantsCJK = autoCJK && hasCJK(raw);
    const alreadyCtex = /\\usepackage(\[[^\]]*\])?\{ctex\}/.test(raw);

    const lines = [];
    // pgf 的驱动选择必须在 \documentclass 之前生效：standalone 是在类文件里载入 pgf 的。
    // 默认用 dvisvgm 驱动（本机 dvisvgm 没有 MuPDF 支持，必须它才出得了图）；
    // 导出 PDF/PNG 时换成默认驱动，否则 pdflatex 不认那些图形指令，PDF 只剩文字。
    const driver = options.driver === 'default' ? null : 'dvisvgm';
    const needsDriver = driver !== null && usedPreamble && !/\\pgfsysdriver/.test(raw);
    if (needsDriver) {
        lines.push('\\def\\pgfsysdriver{pgfsys-dvisvgm.def}');
    }
    lines.push(`\\documentclass[tikz,border=${border}]{standalone}`);
    if (wantsCJK && !alreadyCtex && !DOCUMENTCLASS_PATTERN.test(raw)) {
        lines.push('\\usepackage{ctex}');
    }
    if (usedPreamble) {
        // 自动补包：模型爱写 circuitikz/pgfplots 这类结构，默认导言区里没有，
        // 不补就会报 "Environment ... undefined"。本机 TeX Live 都有这些包。
        // 注意：要针对**提升之后的正文**检测，不能拿 raw ——
        // raw 里还留着那行 `\usepackage{circuitikz}`（它马上要被删掉），
        // 拿它检测会既漏掉补包、又被"已经有这个包了"的判断骗过去。踩过。
        const needed = [...new Set([...detectPackages(body), ...hoistedPackages])];
        const missing = needed.filter((name) => !new RegExp(`\\usepackage(\\[[^\\]]*\\])?\\{[^}]*\\b${name}\\b`).test(body));
        for (const name of missing) {
            lines.push(`\\usepackage{${name}}`);
        }
        // 注意：DEFAULT_PREAMBLE 是多行字符串，必须按行展开再 push，
        // 否则它在 lines 数组里只算「一个元素」，bodyStartLine 会少算好几行，
        // 报错行号就会整体偏移。
        lines.push(...DEFAULT_PREAMBLE.split('\n'));
    }
    // 用户自定义词汇（djy* 颜色、mline/rline/axis 别名、8 个 pic 元件）：
    // **只在代码真的用到时才注入** —— 这些定义里含 `>=stealth` 等设置，
    // 无条件注入会影响普通图的默认外观。
    if (wantVocabulary && usedPreamble && vocabulary.needsVocabulary(raw)) {
        lines.push(...vocabulary.buildVocabulary().split('\n'));
        usedVocabulary = true;
    }
    if (extraPreamble !== '') {
        lines.push(...extraPreamble.split('\n'));
    }
    lines.push('\\begin{document}');
    const bodyStartLine = lines.length + 1; // body 第一行在生成文档里的行号（1 基）
    lines.push(body);
    lines.push('\\end{document}');

    const document = `${lines.join('\n')}\n`;
    // 自己补出来的包装行不算用户代码：bodyStartLine 下移到用户真正的第一行。
    return {
        document,
        pictures: Math.max(1, countPictures(body)),
        bodyStartLine: bodyStartLine + wrapperLines,
        bodyLineOffset: lineOffset,
        usedPreamble,
        injectedCtex: wantsCJK && !alreadyCtex && !DOCUMENTCLASS_PATTERN.test(raw),
        injectedVocabulary: usedVocabulary
    };
}

/**
 * 数一段源码里有几张图（`\begin{tikzpicture}` / `\begin{pgfpicture}`）。
 * 注释里的整行不算。
 * @param source 源码。
 * @returns {number} 图片张数。
 */
function countPictures(source) {
    const text = String(source ?? '');
    let count = 0;
    for (const line of text.split('\n')) {
        if (/^\s*%/.test(line)) continue;
        const withoutComment = line.replace(/(?<!\\)%.*$/, '');
        count += (withoutComment.match(/\\begin\{(?:tikz|pgf)picture\}/g) ?? []).length;
    }
    return count;
}

/**
 * 生成文件里的行号 → 用户代码行号（1 基）。
 *
 * @param generatedLine 生成文档中的行号（1 基）。
 * @param bodyStartLine buildDocument 返回的 bodyStartLine。
 * @param bodyLineOffset buildDocument 返回的 bodyLineOffset。
 * @returns {number|null} 落不到用户代码上的行返回 null。
 */
function mapLineToSource(generatedLine, bodyStartLine, bodyLineOffset) {
    if (!Number.isFinite(generatedLine)) return null;
    const inBody = generatedLine - bodyStartLine + 1; // 1 基的 body 行号
    const source = inBody + (bodyLineOffset ?? 0);
    return source >= 1 ? source : null;
}

module.exports = {
    DEFAULT_PREAMBLE,
    PACKAGE_HINTS,
    hasCJK,
    countPictures,
    detectPackages,
    hoistUsepackages,
    buildDocument,
    extractDocumentBody,
    mapLineToSource
};
