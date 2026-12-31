/**
 * TeX 导入：把一个"格式化过的 tex 文件"切成一道一道的片段，并把它引用的图片对上。
 *
 * 场景：用户手上有很多 tex 文件，题目写在 `djyproblem` / `djyexample` / `djyquestion` 环境里，
 * 图片放在 tex 同目录的 `fig/` 下（引用时常常只写裸文件名）。
 *
 * 设计要点：
 *   - **只解析、不落地**：`parseTex()` 是纯函数，扫描路由用它做"先看看会导入什么"；
 *   - 片段保持**单个环境**（与 `fragment.cjs` 的入库校验一致），题面里的
 *     `\includegraphics` 会被换成插件规范的题图块（带标记注释 + 原宽度），
 *     这样"入库卡"里的题图流水线还能继续接管（重新摆放/替换）；
 *   - 图片**不去新的地方**：写进每题自己的草稿 `fig/`，入库后进 `bank/<编号>/fig/`；
 *   - 找不到的图**如实报出来**（`missing`），绝不静默丢掉。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const proc = require('./proc.cjs');
const metaRules = require('./meta-rules.cjs');

/** 认这些环境（顺序即展示顺序）。 */
const ENV_KINDS = ['djyproblem', 'djyexample', 'djyquestion'];

/** 环境 → 这是"题目"还是"例题"（与 type 正交，所以单独一个字段）。 */
const FORM_OF_ENV = {
    djyproblem: '题目',
    djyexample: '例题',
    djyquestion: '题目'
};

/** 题图块的首尾标记（与 client/figures.cjs 保持一致）。 */
const FIG_BEGIN = '% >>> physics-bank figs:end';
const FIG_END = '% <<< physics-bank figs:end';

/** 从 section 标题猜题型（用户的文件里题型/分值就写在 section 上）。 */
function typeFromHeading(heading) {
    const text = String(heading ?? '');
    if (/实验/.test(text)) return '实验题';
    if (/填空/.test(text)) return '填空题';
    if (/选择|单项|多项/.test(text)) return '选择题';
    if (/计算|解答|证明|论述|综合/.test(text)) return '计算题';
    return '';
}

/** 从 section 标题里捡分值（只作为界面提示，不入库——分值属于组卷阶段的事）。 */
function pointsFromHeading(heading) {
    const text = String(heading ?? '');
    const per = /每(?:小)?题\s*(\d+(?:\.\d+)?)\s*分/.exec(text);
    if (per !== null) return Number(per[1]);
    const total = /共\s*(\d+(?:\.\d+)?)\s*分/.exec(text);
    if (total !== null) return Number(total[1]);
    const any = /(\d+(?:\.\d+)?)\s*分/.exec(text);
    return any === null ? null : Number(any[1]);
}

/**
 * 切出所有题目环境。
 *
 * 支持同名环境嵌套（用深度计数），并且按**出现顺序**返回。
 *
 * @param text 整个 tex 文件内容。
 * @param options.envs 认哪些环境（缺省 `ENV_KINDS`）。
 * @returns {Array<{env: string, form: string, body: string, start: number, end: number,
 *                  heading: string, type: string, points: number|null}>}
 */
/** 顶层 `\switchcolumn`（可带 `*` 与 `[n]`）。 */
const SWITCHCOLUMN_RE = /^\\switchcolumn\*?(?:\s*\[[^\]]*\])?\*?/;

/** `\begin{paracol}` 开头（允许可选参数与 `{栏数}`）。 */
const PARACOL_OPEN_RE = /\\begin\{paracol\}(?:\s*\[[^\]]*\])?\s*\{(\d+)\}/;
/** paracol 控件：`\columnratio{...}`（可多值）与 `\switchcolumn`。 */
const PARACOL_CONTROL_RE = /\\columnratio\s*\{[^}]*\}|\\switchcolumn\*?(?:\s*\[[^\]]*\])?\*?/g;
/** `\begin{multicols}{N}` / `\begin{multicols*}{N}`。 */
const MULTICOL_OPEN_RE = /\\begin\{multicols\*?\}\s*\{(\d+)\}/;
/** multicols 控件：`\raggedcolumns`、`\columnbreak`、`\setlength{\columnsep}{…}`。 */
const MULTICOL_CONTROL_RE = /\\raggedcolumns\b\s*|\\columnbreak\b\s*|\\setlength\s*\{\\columnsep\}\s*\{[^{}]*\}/g;

/** 记录一条兼容性告警（结构统一，供扫描结果透出）。 */
function pushWarning(warnings, kind, message) {
    if (!Array.isArray(warnings)) return;
    warnings.push({ kind, message });
}

/**
 * 把 paracol 双栏包装改成两个 minipage。
 *
 * 源讲义里常见：
 *   \columnratio{0.65}
 *   \begin{paracol}{2}
 *     题干
 *     \switchcolumn
 *     题图
 *   \end{paracol}
 *
 * paracol 是排版壳，不应进入题干/相似度判断；转成 minipage 后仍保留双栏视觉，
 * 同时让题库片段不再依赖 paracol 宏包。
 *
 * 兼容性：`\columnratio{0.3,0.7}` 取第一栏比例；`\switchcolumn*` / `[n]` 与单栏
 * 实际一致；非 2 栏、缺 `\switchcolumn` 时**不硬转**（原样保留并记告警）。
 *
 * @param tex 输入文本。
 * @param warnings 可选告警数组（传给 `parseTex()` 透出）。
 * @returns {string} 转换后的文本。
 */
function normalizeParacolToMinipage(tex, warnings = []) {
    let text = String(tex ?? '');
    let out = '';
    let cursor = 0;
    const openRe = new RegExp(PARACOL_OPEN_RE.source, 'g');
    let match;
    while ((match = openRe.exec(text)) !== null) {
        const begin = match.index;
        const columns = Number(match[1]) || 2;
        const bodyStart = begin + match[0].length;
        const scanRe = /\\begin\{paracol\}|\\end\{paracol\}/g;
        scanRe.lastIndex = bodyStart;
        let depth = 1;
        let end = -1;
        let inner;
        while ((inner = scanRe.exec(text)) !== null) {
            if (inner[0].startsWith('\\begin')) depth += 1;
            else {
                depth -= 1;
                if (depth === 0) { end = inner.index; break; }
            }
        }
        if (end < 0) continue;
        const afterEnd = end + '\\end{paracol}'.length;
        // 只处理 2 栏；更多栏原样保留，避免猜错宽度。
        if (columns !== 2) {
            pushWarning(warnings, 'paracol-kept', `paracol 为 ${columns} 栏，暂不转换（原样保留）`);
            openRe.lastIndex = afterEnd;
            continue;
        }
        const content = text.slice(bodyStart, end);
        // 找顶层 \switchcolumn（跳过嵌套环境里的同名命令）
        let split = -1;
        let depth2 = 0;
        for (let i = 0; i < content.length; i += 1) {
            if (content.startsWith('\\begin{', i)) {
                const m = /^\\begin\{([^}]+)\}/.exec(content.slice(i));
                if (m) { depth2 += 1; i += m[0].length - 1; continue; }
            }
            if (content.startsWith('\\end{', i)) {
                const m = /^\\end\{([^}]+)\}/.exec(content.slice(i));
                if (m) { depth2 = Math.max(0, depth2 - 1); i += m[0].length - 1; continue; }
            }
            if (depth2 === 0 && content.startsWith('\\switchcolumn', i)) {
                const m = SWITCHCOLUMN_RE.exec(content.slice(i));
                if (m) { split = i; break; }
            }
        }
        if (split < 0) {
            pushWarning(warnings, 'paracol-kept', 'paracol 缺少 \\switchcolumn，无法安全拆分（原样保留）');
            openRe.lastIndex = afterEnd;
            continue;
        }
        const before = text.slice(cursor, begin);
        const ratioMatch = /\\columnratio\s*\{([^}]*)\}\s*$/.exec(before);
        let firstRatio = 0.5;
        let emitBefore = before;
        if (ratioMatch) {
            // 多值写法 `\columnratio{0.3,0.7}`：取第一栏比例
            const firstValue = String(ratioMatch[1]).split(',')[0].trim();
            const parsed = Number(firstValue);
            if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) firstRatio = parsed;
            emitBefore = before.slice(0, ratioMatch.index);
        }
        out += emitBefore;
        const first = content.slice(0, split).trim();
        const second = content.slice(split).replace(SWITCHCOLUMN_RE, '').trim();
        const secondRatio = Math.max(0.1, 1 - firstRatio);
        const width = (value) => String(Math.round(value * 1000) / 1000) + '\\linewidth';
        out += `\\begin{minipage}[t]{${width(firstRatio)}}\n${first}\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{${width(secondRatio)}}\n${second}\n\\end{minipage}`;
        cursor = afterEnd;
        openRe.lastIndex = cursor;
    }
    if (cursor === 0) return text;
    return out + text.slice(cursor);
}

/** 去掉嵌套环境后找顶层的 `\columnbreak` 位置（没有返回 -1）。 */
function findTopLevelColumnBreak(content) {
    let depth = 0;
    for (let i = 0; i < content.length; i += 1) {
        if (content.startsWith('\\begin{', i)) {
            const m = /^\\begin\{([^}]+)\}/.exec(content.slice(i));
            if (m) { depth += 1; i += m[0].length - 1; continue; }
        }
        if (content.startsWith('\\end{', i)) {
            const m = /^\\end\{([^}]+)\}/.exec(content.slice(i));
            if (m) { depth = Math.max(0, depth - 1); i += m[0].length - 1; continue; }
        }
        if (depth === 0 && /^\\columnbreak(?![a-zA-Z])/.test(content.slice(i))) return i;
    }
    return -1;
}

/**
 * 把 `multicols` 环境线性化（或按 `\columnbreak` 拆成两个等宽 minipage）。
 *
 * multicols 是自动平衡流式分栏、没有稳定的列边界；硬保留会把不支持的环境塞进题库
 * 片段。因此：**有顶层 `\columnbreak` 且为 2 栏** → 两个各 0.5\linewidth 的
 * minipage；否则去掉环境壳与控制命令，内容按原顺序线性排成单栏，并记告警。
 *
 * @param tex 输入文本。
 * @param warnings 可选告警数组。
 * @returns {string} 转换后的文本。
 */
function normalizeMulticolsToFlow(tex, warnings = []) {
    const text = String(tex ?? '');
    let out = '';
    let cursor = 0;
    const openRe = new RegExp(MULTICOL_OPEN_RE.source, 'g');
    let match;
    while ((match = openRe.exec(text)) !== null) {
        const begin = match.index;
        const columns = Number(match[1]) || 1;
        const bodyStart = begin + match[0].length;
        const scanRe = /\\begin\{multicols\*?\}|\\end\{multicols\*?\}/g;
        scanRe.lastIndex = bodyStart;
        let depth = 1;
        let end = -1;
        let inner;
        while ((inner = scanRe.exec(text)) !== null) {
            if (inner[0].startsWith('\\begin')) depth += 1;
            else {
                depth -= 1;
                if (depth === 0) { end = inner.index; break; }
            }
        }
        if (end < 0) continue;
        const close = /^\\end\{multicols\*?\}/.exec(text.slice(end));
        const afterEnd = end + (close === null ? '\\end{multicols}'.length : close[0].length);
        // 先递归处理嵌套的 multicols
        const content = normalizeMulticolsToFlow(text.slice(bodyStart, end), warnings);
        out += text.slice(cursor, begin);
        const split = columns === 2 ? findTopLevelColumnBreak(content) : -1;
        if (split >= 0) {
            const first = content.slice(0, split).replace(MULTICOL_CONTROL_RE, '').trim();
            const second = content.slice(split).replace(/^\\columnbreak(?![a-zA-Z])\s*/, '').replace(MULTICOL_CONTROL_RE, '').trim();
            const width = (value) => String(Math.round(value * 1000) / 1000) + '\\linewidth';
            out += `\\begin{minipage}[t]{${width(0.5)}}\n${first}\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{${width(0.5)}}\n${second}\n\\end{minipage}`;
            pushWarning(warnings, 'multicols-columnbreak', `multicols（${columns} 栏）已按 \\columnbreak 拆分为两个 minipage`);
        } else {
            out += content.replace(MULTICOL_CONTROL_RE, '').trim();
            pushWarning(warnings, 'multicols-linearized', `multicols（${columns} 栏）已线性化为单栏顺序流`);
        }
        cursor = afterEnd;
        openRe.lastIndex = cursor;
    }
    if (cursor === 0) return text;
    return out + text.slice(cursor);
}

/** 先 paracol 后 multicols 统一处理分栏壳（两者可互相嵌套）。 */
function normalizeColumnLayout(text, warnings = []) {
    const afterParacol = normalizeParacolToMinipage(text, warnings);
    return normalizeMulticolsToFlow(afterParacol, warnings);
}

function splitSegments(text, options = {}) {
    const envs = Array.isArray(options.envs) && options.envs.length > 0 ? options.envs : ENV_KINDS;
    const warnings = Array.isArray(options.warnings) ? options.warnings : [];
    const source = normalizeColumnLayout(String(text ?? ''), warnings);
    const segments = [];

    // 先记下所有 section 标题的位置，供"这个片段属于哪一节"使用
    const headings = [];
    for (const match of source.matchAll(/\\section\*?\{([^}]*)\}/g)) {
        headings.push({ at: match.index, text: match[1] });
    }
    const headingFor = (at) => {
        let found = '';
        for (const heading of headings) {
            if (heading.at < at) found = heading.text;
            else break;
        }
        return found;
    };

    const beginPattern = envs.map((name) => `\\\\begin\\{${name}\\}`).join('|');
    const beginRe = new RegExp(beginPattern, 'g');
    let match;
    while ((match = beginRe.exec(source)) !== null) {
        const env = /\\begin\{([^}]+)\}/.exec(match[0])[1];
        const bodyStart = match.index + match[0].length;
        // 深度计数：同名环境嵌套也能正确配对
        const scanRe = new RegExp(`\\\\begin\\{${env}\\}|\\\\end\\{${env}\\}`, 'g');
        scanRe.lastIndex = bodyStart;
        let depth = 1;
        let inner;
        let endAt = -1;
        while ((inner = scanRe.exec(source)) !== null) {
            if (inner[0].startsWith('\\begin')) depth += 1;
            else {
                depth -= 1;
                if (depth === 0) {
                    endAt = inner.index;
                    break;
                }
            }
        }
        // 没配对的 \begin：跳过它（不猜、不吞掉后面的内容）
        if (endAt === -1) continue;

        const heading = headingFor(match.index);
        segments.push({
            env,
            form: FORM_OF_ENV[env] ?? '题目',
            body: source.slice(bodyStart, endAt),
            start: match.index,
            end: endAt + `\\end{${env}}`.length,
            heading,
            type: typeFromHeading(heading),
            points: pointsFromHeading(heading)
        });
        beginRe.lastIndex = endAt;
    }
    return segments;
}

/**
 * 规范化 `\includegraphics{…}` 里的文件名。
 *
 * 讲义/试卷导出工具常给路径套一层引号（`{"fig/卷七 (2)"}`），带引号时
 * `path.basename()` 会连尾引号一起保留，导致按裸文件名怎么都找不到图。
 * 这里去掉外层成对引号与首尾空白，并把 `\` 统一成 `/`（文件名内的空格保留）。
 */
function normalizeGraphicName(value) {
    let name = String(value ?? '').trim();
    for (let pass = 0; pass < 2; pass += 1) {
        const first = name[0];
        const last = name[name.length - 1];
        if (name.length >= 2 && ((first === '"' && last === '"') || (first === "'" && last === "'"))) {
            name = name.slice(1, -1).trim();
            continue;
        }
        break;
    }
    return name.replace(/\\/g, '/');
}

/** 取 `scale=…` 的数值（没有或非法返回 null）。 */
function scaleOf(options) {
    const hit = /(?:^|[, ])\s*scale\s*=\s*([\d.]+)/.exec(String(options ?? ''));
    if (hit === null) return null;
    const value = Number(hit[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 抽出片段里所有 `\includegraphics`。
 *
 * 认 `\includegraphics[width=4.45cm]{a.png}` 与 `\includegraphics{a.png}` 两种写法，
 * 并**保留原始选项**（宽度必须留住，否则题图会被按默认宽度重排）。
 * 文件名会先规范化（去外层引号、统一斜杠）；`scale` 一并解析出来供后续换算。
 *
 * @param body 片段正文。
 * @returns {Array<{raw: string, name: string, options: string, widthCm: number|null, scale: number|null}>}
 */
function extractGraphics(body, context = null) {
    const found = [];
    const options = djyxxOptionRanges(body);
    const optionAt = (at) => options.find((range) => at >= range.from && at < range.to) ?? null;
    const re = /\\includegraphics\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
    let match;
    while ((match = re.exec(String(body ?? ''))) !== null) {
        const options = match[1] === undefined ? '' : match[1].slice(1, -1);
        const name = normalizeGraphicName(match[2]);
        const widthCm = widthFromOptions(options, context);
        const optionRange = optionAt(match.index);
        found.push({
            raw: match[0],
            name,
            options,
            widthCm,
            widthRaw: rawWidthOf(options),
            scale: scaleOf(options),
            index: match.index,
            /** 在 `\djyxx` 的某个选项里：不是题图，**不能**换成规范题图块。 */
            inOption: optionRange !== null,
            /** 选项字母（A-D）；不在选项里为空串。 */
            optionSlot: optionRange?.slot ?? ''
        });
    }
    return found;
}

/**
 * 读图片的自然尺寸与 DPI（PNG pHYs / JPEG JFIF / GIF / BMP）。
 *
 * TeX 里 `\includegraphics[scale=α]` 的物理宽度 = 自然宽度 × α；
 * PNG 的 pHYs 以「像素/米」记录，JPEG 的 JFIF 记录 dpi 或 dpcm。
 * 元数据缺失时按 TeX 默认 72dpi 处理（pdfTeX `\pdfimageresolution` 默认值）。
 *
 * @param buffer 图片文件字节。
 * @returns {{width: number, dpi: number}|null} 像素宽与 DPI；无法识别返回 null。
 */
function imageMetrics(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
    // PNG：IHDR 宽高 + pHYs
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
        const width = buffer.readUInt32BE(16);
        if (!(width > 0)) return null;
        let dpi = 72;
        let offset = 8;
        while (offset + 8 <= buffer.length) {
            const length = buffer.readUInt32BE(offset);
            const type = buffer.toString('latin1', offset + 4, offset + 8);
            if (type === 'pHYs' && length >= 9 && offset + 8 + length <= buffer.length) {
                const pixelsPerMeter = buffer.readUInt32BE(offset + 8);
                const unit = buffer[offset + 16];
                if (unit === 1 && pixelsPerMeter > 0) dpi = pixelsPerMeter * 0.0254;
            }
            if (type === 'IDAT' || type === 'IEND') break;
            offset += 12 + length;
        }
        return { width, dpi };
    }
    // JPEG：SOF 宽高 + APP0 JFIF 密度
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
        let width = null;
        let dpi = null;
        let offset = 2;
        while (offset + 4 <= buffer.length) {
            if (buffer[offset] !== 0xff) { offset += 1; continue; }
            const marker = buffer[offset + 1];
            if (marker === 0xff) { offset += 1; continue; }
            if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
            if (marker === 0xd9 || marker === 0xda) break;
            const length = buffer.readUInt16BE(offset + 2);
            if (length < 2) break;
            const dataStart = offset + 4;
            if (marker === 0xe0 && length >= 16 && buffer.toString('latin1', dataStart, dataStart + 5) === 'JFIF\0') {
                const units = buffer[dataStart + 7];
                const xDensity = buffer.readUInt16BE(dataStart + 8);
                if (units === 1 && xDensity > 0) dpi = xDensity;
                else if (units === 2 && xDensity > 0) dpi = xDensity * 2.54;
            }
            const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
            if (isSof && length >= 7) width = buffer.readUInt16BE(dataStart + 3);
            offset += 2 + length;
        }
        if (!(width > 0)) return null;
        return { width, dpi: dpi === null ? 72 : dpi };
    }
    // GIF
    const magic = buffer.toString('latin1', 0, 3);
    if (magic === 'GIF') {
        const width = buffer.readUInt16LE(6);
        return width > 0 ? { width, dpi: 72 } : null;
    }
    // BMP
    if (magic === 'BM' && buffer.length >= 46) {
        const width = Math.abs(buffer.readInt32LE(18));
        if (!(width > 0)) return null;
        const pixelsPerMeter = buffer.readInt32LE(38);
        const dpi = pixelsPerMeter > 0 ? pixelsPerMeter * 0.0254 : 72;
        return { width, dpi: Number.isFinite(dpi) && dpi > 0 ? dpi : 72 };
    }
    return null;
}

/** 读文件并取图片度量（带可选缓存；读不到/不认识返回 null）。 */
function imageMetricsOfFile(file, cache = null) {
    const key = String(file ?? '');
    if (cache !== null && cache.has(key)) return cache.get(key);
    let metrics = null;
    try {
        metrics = imageMetrics(fs.readFileSync(key));
    } catch {
        metrics = null;
    }
    if (cache !== null) cache.set(key, metrics);
    return metrics;
}

/**
 * 把 `scale=α` 换算成厘米宽度：`widthCm = px / dpi × 2.54 × α`。
 *
 * @param scale 缩放系数。
 * @param metrics `imageMetrics()` 的结果。
 * @returns {number|null} 两位小数的厘米宽度；无法换算返回 null（由调用方保留原始 `scale`）。
 */
function widthCmFromScale(scale, metrics) {
    const value = Number(scale);
    if (!Number.isFinite(value) || value <= 0) return null;
    if (metrics === null || metrics === undefined) return null;
    const width = Number(metrics.width);
    const dpi = Number(metrics.dpi);
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(dpi) || dpi <= 0) return null;
    const cm = (width / dpi) * 2.54 * value;
    return Number.isFinite(cm) && cm > 0 ? Math.round(cm * 100) / 100 : null;
}

/** 取出 `width=…` 的原始文本（原样保留，便于界面/诊断显示）。 */
function rawWidthOf(options) {
    const hit = /(?:^|[, ])\s*width\s*=\s*([^,]+)/.exec(String(options ?? ''));
    return hit === null ? '' : hit[1].trim();
}

/**
 * 把 `width=…` 解析成**厘米**。
 *
 * 支持三种写法：
 *   1. 绝对长度：`4.45cm` / `30mm` / `2in` / `100pt`；
 *   2. **相对长度**：`0.66\linewidth`、`1.1\paperwidth` —— 用正文宽/纸宽换算成 cm
 *      （不换算的话，`0.66\linewidth` 会被当成 `0.66cm`：题卡里图变得极小、排版也乱）；
 *   3. 认不出来（`Xcm`、`...` 这种模板占位）→ 返回 null，表示"没给宽度"，
 *      交给题图流水线按图片实际像素去定（**绝不能当数字**）。
 *
 * @param options `[...]` 里的选项文本（不含方括号）。
 * @returns {number|null} 厘米宽度（两位小数）或 null。
 */
function widthFromOptions(options, context = null) {
    const text = String(options ?? '');
    // 绝对长度
    const absolute = /(?:^|[, ])\s*width\s*=\s*([\d.]+)\s*(cm|mm|in|pt)\b/.exec(text);
    if (absolute !== null) {
        const value = Number(absolute[1]);
        if (!Number.isFinite(value)) return null;
        const unit = absolute[2];
        const cm = unit === 'mm' ? value / 10 : unit === 'in' ? value * 2.54 : unit === 'pt' ? (value / 72.27) * 2.54 : value;
        return Math.round(cm * 100) / 100;
    }
    // 相对长度：`0.66\linewidth` / `\linewidth`（系数缺省为 1）
    const relative = /(?:^|[, ])\s*width\s*=\s*([\d.]*)\s*\\([a-zA-Z]+)/.exec(text);
    if (relative !== null) {
        const kind = RELATIVE_UNITS.get(relative[2]);
        if (kind === undefined) return null;
        const factor = relative[1] === '' ? 1 : Number(relative[1]);
        if (!Number.isFinite(factor) || factor <= 0) return null;
        return Math.round(factor * relativeBase(kind, context) * 100) / 100;
    }
    return null;
}

/** 把 `\begin{flushright}…\end{flushright}` 里只剩图片时留下的空壳收掉。 */
function tidyEmptyWrappers(text) {
    let out = String(text ?? '');
    // 只包着图（或已经空了）的居中/右对齐环境：壳去掉，别留着空环境
    for (const env of ['center', 'flushright', 'flushleft']) {
        const empty = new RegExp(`\\\\begin\\{${env}\\}\\s*\\\\end\\{${env}\\}`, 'g');
        out = out.replace(empty, '');
        // 里面只剩标记注释或空白壳的，也一并收掉
        const withOnlyMarkers = new RegExp(
            `\\\\begin\\{${env}\\}\\s*(?:%[^\\n]*\\n\\s*)*\\\\end\\{${env}\\}`,
            'g'
        );
        out = out.replace(withOnlyMarkers, '');
    }
    return out.replace(/\n{3,}/g, '\n\n');
}

/**
 * 这段内容是否"只有图"（去掉图、标记注释与空白后什么都不剩）。
 *
 * 两种形态都认：源码里的裸 `\includegraphics`；以及**已经导入过的规范块**
 * （`% >>> physics-bank figs:end` … `% <<< physics-bank figs:end`）——
 * 修复"历史条目里 center 包着规范块"时必须认后者，否则剥不掉壳。
 *
 * @param inner 环境内部文本。
 * @returns {boolean}
 */
function isFigureOnly(inner) {
    const stripped = String(inner ?? '')
        .replace(/% >>> physics-bank figs:end[\s\S]*?% <<< physics-bank figs:end/g, '')
        .replace(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g, '')
        .replace(/\\(begin|end)\{flushright\}/g, '')
        .replace(/%[^\n]*/g, '')
        .replace(/\s+/g, '');
    return stripped === '';
}

/**
 * 把"只裹着一张图"的 `center`/`flushright` 环境整段去掉。
 *
 * 用户的 tex 里图常常写成
 *   \begin{center}\includegraphics[width=4cm]{a.png}\end{center}
 * 而导入时我们会写入插件规范的题图块（它自己带 `flushright` + 标记注释）。
 * 不先吃掉外层壳，片段就变成 `center` 里又套 `flushright`（用户实测到的双包裹），
 * 排版会走样、入库卡的题图流水线也不好接管。
 *
 * @param body 片段正文。
 * @returns {{body: string, removed: number}} 去壳后的正文与被去掉的壳数量。
 */
function unwrapFigureEnvironments(body) {
    let out = String(body ?? '');
    let removed = 0;
    // 多层嵌套（center 套 flushright、再套一层）要**迭代到不再变**，一遍剥不干净
    for (let pass = 0; pass < 6; pass += 1) {
        const before = out;
        const one = unwrapFigureEnvironmentsOnce(out);
        out = one.body;
        removed += one.removed;
        if (one.removed === 0 || out === before) break;
    }
    return { body: out, removed };
}

/**
 * 记录每张图**原本**所在的对齐环境（剥壳前的现场）。
 *
 * ⭐ 为什么需要：`buildFragment()` 会先 `unwrapFigureEnvironments()` 剥掉只裹图的
 * center/flushright 壳，剥完原环境就丢了；而识别不出题型时要沿用源图环境（见
 * `figureEnvForType()`），所以必须在剥壳**之前**把"第 i 张图原本在什么环境里"记下来。
 *
 * 与 `extractGraphics()` 用同一个扫描口径（都在 `source` 上跑、都跳过 `\djyxx` 选项里的图），
 * 保证返回的数组与 `extractGraphics()` 的 graphics **按下标一一对应**。
 *
 * @param body 片段正文（剥壳前）。
 * @returns {string[]} 每张图的原环境：'center' / 'flushright' / 'flushleft' / ''（裸图或选项图）。
 */
function figureOriginalEnvs(body) {
    const text = String(body ?? '');
    const envs = [];
    const re = /\\(begin|end)\{(center|flushright|flushleft)\}|\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g;
    /** 环境栈：只记对齐类环境，按出现顺序进出。 */
    const stack = [];
    let match;
    while ((match = re.exec(text)) !== null) {
        if (match[1] === 'begin') {
            stack.push(match[2]);
        } else if (match[1] === 'end') {
            // 从栈顶向下找同名环境弹出（容忍交叉/缺失，不猜）
            for (let i = stack.length - 1; i >= 0; i -= 1) {
                if (stack[i] === match[2]) { stack.splice(i, 1); break; }
            }
        } else {
            // 每张图都占位（含 `\djyxx` 选项里的图），保证与 extractGraphics() 的
            // graphics 按下标一一对应；栈底→栈顶，取栈顶即最内层的壳。
            envs.push(stack.length > 0 ? stack[stack.length - 1] : '');
        }
    }
    return envs;
}

/** 剥一遍（内部用；多层嵌套由 unwrapFigureEnvironments 迭代调用）。 */
function unwrapFigureEnvironmentsOnce(body) {
    let out = String(body ?? '');
    let removed = 0;
    /**
     * 规范题图块（两行标记之间）是**插件自己的格式**，内部一律不动。
     *
     * 踩过的坑：把整块当成"一张图"之后，块**内部**的 `\begin{flushright}` 也被当成壳剥掉了 →
     * 标记块失去结构（历史条目里 11 条被误剥，已还原）。所以先算出受保护区间，块内直接跳过。
     */
    const protectedRanges = [];
    const markRe = /% >>> physics-bank figs:end[\s\S]*?% <<< physics-bank figs:end/g;
    let mark;
    while ((mark = markRe.exec(out)) !== null) protectedRanges.push([mark.index, mark.index + mark[0].length]);
    const insideProtected = (at) => protectedRanges.some(([from, to]) => at >= from && at < to);

    for (const env of ['center', 'flushright', 'flushleft']) {
        const re = new RegExp(
            `\\\\begin\\{${env}\\}([\\s\\S]*?)\\\\end\\{${env}\\}`,
            'g'
        );
        out = out.replace(re, (whole, inner, offset) => {
            if (insideProtected(offset)) return whole;   // 标记块内部：不动
            if (!isFigureOnly(inner)) return whole;
            removed += 1;
            return inner.replace(/^\n+/, '').replace(/\n+$/, '\n');
        });
    }
    return { body: out, removed };
}

/**
 * 把片段拼成**插件规范的片段文本**：单个环境 + 题图块。
 *
 * 题图块用 `% >>> physics-bank figs:end` 标记包起来（与入库卡里的题图流水线同一套约定），
 * 这样导入之后用户在入库卡里改题图/换摆放，插件还能正确替换这一段。
 * **宽度原样保留**（用户的文件带明确 cm，重排会走样）。
 *
 * @param segment `splitSegments()` 的一项。
 * @param options.figPaths 已就位（写进草稿 fig/）的路径，顺序与 `graphics` 一致；null 表示缺图。
 * @param options.widths 每张图解析好的宽度（cm，来自 width= 或 scale= 换算），与 `graphics` 按下标对应。
 * @returns {{tex: string, keptGraphics: number, missing: string[]}}
 */
function buildFragment(segment, options = {}) {
    const figPaths = Array.isArray(options.figPaths) ? options.figPaths : [];
    /** 每张图解析好的宽度（cm；来自 `width=` 或 `scale=` 换算），与 graphics 按下标对应。 */
    const widths = Array.isArray(options.widths) ? options.widths : [];
    const missing = [];
    // ⭐ 必须在剥壳**之前**记录每张图原本的对齐环境：剥壳会把 center/flushright 壳吃掉，
    //    之后就无从知道源图是右对齐还是居中了（识别不出题型时要靠它决定新环境）。
    const originalEnvs = figureOriginalEnvs(segment.body);
    // 再去掉"只裹着一张图"的 center/flushright 壳（否则会变成 center 里套 flushright）
    const source = unwrapFigureEnvironments(segment.body).body;
    // ⚠️ 必须在这**同一份文本**上抽图：早先在原始 body 上抽、在剥壳后的 body 上重建，
    //    下标错位把图片命令切花了（实测出现 udegraphics[width=2.84\includegraphics…）
    const graphics = extractGraphics(source, { textWidthCm: segment.textWidthCm, paperWidthCm: segment.paperWidthCm });

    /**
     * **一次正向重建**（不要"改字符串再按下标替换"）。
     *
     * 踩过的坑：早先在变动的字符串上按 `graphic.index` 切片替换，位置一旦漂移，
     * 图片命令就被改花（实测出现过 `udegraphics[width=2.84\includegraphics[…]` 这种）。
     * 现在只往一个累加器里拼，原文本只读、位置永远准。
     */
    let body = '';
    let cursor = 0;
    for (let index = 0; index < graphics.length; index += 1) {
        const graphic = graphics[index];
        body += source.slice(cursor, graphic.index);
        cursor = graphic.index + graphic.raw.length;
        const placed = figPaths[index];
        if (placed === null || placed === undefined) {
            missing.push(graphic.name);
            body += graphic.raw;
            continue;
        }
        // 宽度优先级：`width=`（含相对宽度换算）> `scale=` 换算；都没有则原样保留命令
        const widthCm = Number.isFinite(widths[index]) ? widths[index] : graphic.widthCm;
        const command = widthCm === null || widthCm === undefined
            ? graphic.raw.replace(/\{[^{}]*\}\s*$/, `{${placed}}`)
            : `\\includegraphics[width=${widthCm}cm]{${placed}}`;
        if (graphic.inOption === true) {
            // 选项里的图：不套题图块、不加标记，只换路径/宽度（比例或换算后的 cm）
            body += command;
            continue;
        }
        // 识别得出题型 → 按题型约定；识别不出 → 沿用源图原环境（flushright 不再被改成 center）
        const env = figureEnvForType(segment.type, originalEnvs[index]);
        body += `\n${FIG_BEGIN}\n\\begin{${env}}\n${command}\n\\end{${env}}\n${FIG_END}\n`;
    }
    body += source.slice(cursor);

    /**
     * 一律写 `djyproblem`：**扫描到的 djyexample / djyquestion 也入库成题目**（用户要求）。
     * 来源环境的信息不丢——导入卡上仍按 `segment.env` / `segment.form` 标注，
     * 但片段本身是标准 `djyproblem`，题库与后续流水线只认这一种环境。
     */
    const tex = `\\begin{djyproblem}${body.replace(/\s+$/, '')}\n\\end{djyproblem}\n`;
    return { tex: tidyEmptyWrappers(tex), keptGraphics: graphics.length - missing.length, missing };
}

/**
 * 正文宽度 / b5 纸宽（**厘米**）。
 *
 * ⚠️ 必须与 `client/figures.cjs` 里的 `TEXT_WIDTH_CM` / `PAGE_WIDTH_CM` 保持一致——
 * 相对宽度（`0.66\linewidth`、`1.1\paperwidth`）要靠它们换算成 cm，
 * 而片段最终是按 cm 写的（与题图流水线同一套约定）。`test/tex-import.test.mjs` 会比对两处。
 */
const TEXT_WIDTH_CM = 15.6;
const PAGE_WIDTH_CM = 17.6;

/** 常见纸张宽度（厘米，纵向）。 */
const PAPER_WIDTH_CM = new Map([
    ['a3paper', 29.7], ['a4paper', 21.0], ['a5paper', 14.8], ['a6paper', 10.5],
    ['b4paper', 25.0], ['b5paper', 17.6], ['b6paper', 12.5],
    ['letterpaper', 21.59], ['legalpaper', 21.59], ['executivepaper', 18.42]
]);

/** 读一个可能不存在的文本文件（读不到返回空串）。 */
function readIfExists(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return '';
    }
}

/** 取出 `\命令{...}` 里的内容（允许中间有 `[...]` 选项）。 */
function bracedArgument(text, command) {
    const at = text.indexOf(command);
    if (at < 0) return '';
    let cursor = at + command.length;
    while (cursor < text.length && text[cursor] !== '{') {
        if (text[cursor] === '[') {
            const close = text.indexOf(']', cursor);
            if (close < 0) return '';
            cursor = close + 1;
            continue;
        }
        cursor += 1;
    }
    if (text[cursor] !== '{') return '';
    let depth = 0;
    for (let index = cursor; index < text.length; index += 1) {
        if (text[index] === '{') depth += 1;
        else if (text[index] === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(cursor + 1, index);
        }
    }
    return '';
}

/** 解析 LaTeX 长度（`1.0cm`/`10mm`/`2in`）→ 厘米。 */
function lengthCm(value) {
    const hit = /([\d.]+)\s*(cm|mm|in|pt|truecm)?/.exec(String(value ?? ''));
    if (hit === null) return null;
    const number = Number(hit[1]);
    if (!Number.isFinite(number)) return null;
    const unit = hit[2] ?? 'cm';
    if (unit === 'mm') return number / 10;
    if (unit === 'in') return number * 2.54;
    if (unit === 'pt') return (number / 72.27) * 2.54;
    return number;
}

/**
 * 从一段 LaTeX（tex 或 cls/sty）里读出版心宽度。
 *
 * 认这些：
 *   - `\LoadClass[b5paper,10pt]{ctexart}` → 纸张（b5paper → 17.6cm）；
 *   - `geometry{outer=1.0cm,inner=1.0cm,...}` / `\usepackage[textwidth=15cm]{geometry}`；
 *   - 直接写 `textwidth=15cm`。
 * 版心 = 纸宽 − 左右边距（`outer/inner`、`left/right`、`margin` 都认）。
 *
 * @param text LaTeX 源码。
 * @param options.paperWidthCm 上一层已知的纸宽。
 * @returns {{textWidthCm: number|null, paperWidthCm: number|null, how: string|null}}
 */
function textWidthFromLatex(text, options = {}) {
    const source = String(text ?? '');
    let paperWidthCm = options.paperWidthCm === undefined ? null : options.paperWidthCm;
    let how = null;

    const loadOptions = (/\[[^\]]*\]/.exec(source.slice(Math.max(0, source.indexOf('\\LoadClass')))) ?? [''])[0];
    const paper = /(a3paper|a4paper|a5paper|a6paper|b4paper|b5paper|b6paper|letterpaper|legalpaper|executivepaper)/.exec(loadOptions);
    if (paper !== null && PAPER_WIDTH_CM.has(paper[1])) {
        paperWidthCm = PAPER_WIDTH_CM.get(paper[1]);
        how = `纸张 ${paper[1]}`;
    }

    /**
     * 按**出现顺序**逐个 geometry 块求版心，取**最后一个**能算出来的。
     *
     * ⚠️ 一个 cls 里常有多个 geometry（不同纸张分支、或先给个默认再覆盖）。
     * LaTeX 的语义是**后写的覆盖前面的**；早先我把所有块拼成一个字符串取第一个匹配，
     * 结果 `guaLearningPlan.cls` 算成 16.6cm（0.5+0.5），而真实版心是 15.6cm（1.0+1.0）。
     */
    const blocks = [];
    let match;
    const block = /geometry\s*\{([^}]*)\}/g;
    while ((match = block.exec(source)) !== null) blocks.push(match[1]);
    const viaPackage = /\\usepackage\s*\[([^\]]*)\]\s*\{geometry\}/g;
    while ((match = viaPackage.exec(source)) !== null) blocks.push(match[1]);

    let latest = null;
    for (const optionsText of blocks) {
        const direct = /(?:^|,)\s*textwidth\s*=\s*([\d.]+\s*(?:cm|mm|in|pt)?)/.exec(optionsText);
        if (direct !== null) {
            const cm = lengthCm(direct[1]);
            if (cm !== null && cm > 3) {
                latest = { textWidthCm: Math.round(cm * 100) / 100, how: 'geometry textwidth' };
                continue;
            }
        }
        const margin = /(?:^|,)\s*margin\s*=\s*([\d.]+\s*(?:cm|mm|in|pt)?)/.exec(optionsText);
        const left = /(?:^|,)\s*(?:left|inner)\s*=\s*([\d.]+\s*(?:cm|mm|in|pt)?)/.exec(optionsText);
        const right = /(?:^|,)\s*(?:right|outer)\s*=\s*([\d.]+\s*(?:cm|mm|in|pt)?)/.exec(optionsText);
        const leftCm = left === null ? (margin === null ? null : lengthCm(margin[1])) : lengthCm(left[1]);
        const rightCm = right === null ? (margin === null ? null : lengthCm(margin[1])) : lengthCm(right[1]);
        if (paperWidthCm !== null && leftCm !== null && rightCm !== null) {
            const width = Math.round((paperWidthCm - leftCm - rightCm) * 100) / 100;
            if (width > 3) latest = { textWidthCm: width, how: `${how === null ? '' : how + ' '}− 左右边距 ${leftCm}+${rightCm}` };
        }
    }
    if (latest !== null) return { textWidthCm: latest.textWidthCm, paperWidthCm, how: latest.how };
    return { textWidthCm: null, paperWidthCm, how };
}

/**
 * 从一个 tex 出发，按 `\documentclass{...}` 找到模板、算出**版心宽度**。
 *
 * 用户点的正是这条：模板名写在 documentclass 里，cls 就在 tex 同级
 * （实测 `周周测/guaLearningPlan.cls` 里 `\LoadClass[b5paper,10pt]{ctexart}` +
 * `geometry{outer=1.0cm,inner=1.0cm}` → 17.6 − 2 = **15.6cm**）。
 *
 * 查找顺序：tex 同级 → 上一级 → 扫描根 → 题库 templates/ → 插件自带 templates/。
 *
 * @param texText tex 内容。
 * @param options.texDir tex 所在目录。
 * @param options.extraDirs 额外查找目录。
 * @returns {{textWidthCm: number, paperWidthCm: number, source: string, how: string}}
 */
function resolveTextWidth(texText, options = {}) {
    const fallback = { textWidthCm: TEXT_WIDTH_CM, paperWidthCm: PAGE_WIDTH_CM, source: 'default', how: '插件默认版心' };
    const dirs = [options.texDir, path.dirname(options.texDir ?? ''), ...(options.extraDirs ?? [])]
        .filter((dir) => typeof dir === 'string' && dir !== '');
    const className = bracedArgument(String(texText ?? ''), '\\documentclass').trim();
    if (className === '') return fallback;

    const own = textWidthFromLatex(texText, { paperWidthCm: null });
    if (own.textWidthCm !== null) {
        return { textWidthCm: own.textWidthCm, paperWidthCm: own.paperWidthCm ?? PAGE_WIDTH_CM, source: `${className}（tex 自带）`, how: `tex 自己的 ${own.how}` };
    }
    let paperWidthCm = own.paperWidthCm;

    for (const dir of dirs) {
        const text = readIfExists(path.join(dir, `${className}.cls`));
        if (text === '') continue;
        const resolved = textWidthFromLatex(text, { paperWidthCm });
        if (resolved.paperWidthCm !== null) paperWidthCm = resolved.paperWidthCm;
        if (resolved.textWidthCm !== null) {
            return {
                textWidthCm: resolved.textWidthCm,
                paperWidthCm: paperWidthCm ?? PAGE_WIDTH_CM,
                source: `${className}.cls`,
                how: `${resolved.how}（来自 ${className}.cls）`
            };
        }
        // 模板自己可能再 \LoadClass{guabook}
        const parent = bracedArgument(text, '\\LoadClass').trim();
        if (parent !== '' && /^[A-Za-z]+$/.test(parent)) {
            const grand = readIfExists(path.join(dir, `${parent}.cls`));
            if (grand !== '') {
                const deep = textWidthFromLatex(grand, { paperWidthCm });
                if (deep.paperWidthCm !== null) paperWidthCm = deep.paperWidthCm;
                if (deep.textWidthCm !== null) {
                    return {
                        textWidthCm: deep.textWidthCm,
                        paperWidthCm: paperWidthCm ?? PAGE_WIDTH_CM,
                        source: `${parent}.cls`,
                        how: `${deep.how}（${className}.cls → ${parent}.cls）`
                    };
                }
            }
        }
    }
    if (paperWidthCm !== null && Math.abs(paperWidthCm - PAGE_WIDTH_CM) > 0.01) {
        const estimated = Math.round((paperWidthCm - 4) * 100) / 100;
        if (estimated > 3) {
            return { textWidthCm: estimated, paperWidthCm, source: className, how: `只读到纸张 ${paperWidthCm}cm，按左右各 2cm 估` };
        }
    }
    return fallback;
}

/** 相对宽度用到的 LaTeX 长度 → 换算成 cm 的基数。 */
const RELATIVE_UNITS = new Map([
    ['linewidth', 'text'],
    ['textwidth', 'text'],
    ['columnwidth', 'text'],
    ['paperwidth', 'paper']
]);

/** 按"当前文件的版心"取基数（没解析到就用插件默认）。 */
function relativeBase(kind, context) {
    if (kind === 'paper') {
        const paper = context?.paperWidthCm;
        return Number.isFinite(paper) && paper > 3 ? paper : PAGE_WIDTH_CM;
    }
    const text = context?.textWidthCm;
    return Number.isFinite(text) && text > 3 ? text : TEXT_WIDTH_CM;
}

/**
 * 题型 → 题图的包裹环境（必须与 `client/figures.js` 的 `PLACEMENTS`/`placementForType` 一致）：
 *   计算题 / 解答题 → `flushright`（题末右对齐）；其余（选择题、填空题、实验题）→ `center`。
 * 用户实测反馈：选择题的图应该是 `center`，早先一律写 `flushright` 是错的。
 *
 * ⭐ 识别不出题型（`type` 为空，例如源 tex 没写 `\section{计算题}`）时：
 *    沿用**源图原来的对齐环境**（`sourceEnv`），不再一律 center ——
 *    大瓜老师实测：计算题的图写在 `flushright` 里，一键导入后却变成 `center`。
 *    只有源图也没有对齐环境（裸图）时，才退回 `center` 兜底。
 *
 * @param type 题型（可能为空）。
 * @param sourceEnv 源图原本的对齐环境（由 `figureEnvsInBody()` 记录）。
 */
function figureEnvForType(type, sourceEnv = '') {
    if (type === '计算题' || type === '解答题') return 'flushright';
    if (type === '选择题' || type === '填空题' || type === '实验题') return 'center';
    if (sourceEnv === 'flushright' || sourceEnv === 'flushleft' || sourceEnv === 'center') return sourceEnv;
    return 'center';
}

/**
 * 找出 `\djyxx{…}{…}{…}{…}` 每个选项参数的**区间**。
 *
 * 为什么需要：选项里可以**直接放图**（`\djyxx{\includegraphics{a}}{…}`）。
 * 那些图不是"题图"，**不能**被换成插件规范的题图块（会破坏选项结构），
 * 只能把路径换成草稿 fig/ 下的那份、其余原样保留。
 *
 * @param body 片段正文。
 * @returns {Array<[number, number]>} `[起, 止)` 区间列表。
 */
function djyxxOptionRanges(body) {
    const text = String(body ?? '');
    const ranges = [];
    let cursor = 0;
    while (cursor < text.length) {
        const at = text.indexOf('\\djyxx', cursor);
        if (at < 0) break;
        let brace = at + '\\djyxx'.length;
        // 可选 [n]
        while (brace < text.length && (text[brace] === ' ' || text[brace] === '\t')) brace += 1;
        if (text[brace] === '[') {
            const close = text.indexOf(']', brace);
            brace = close < 0 ? brace : close + 1;
        }
        let slotIndex = 0;
        while (true) {
            while (brace < text.length && /\s/.test(text[brace])) brace += 1;
            if (text[brace] !== '{') break;
            let depth = 0;
            let end = brace;
            for (; end < text.length; end += 1) {
                if (text[end] === '{') depth += 1;
                else if (text[end] === '}') {
                    depth -= 1;
                    if (depth === 0) break;
                }
            }
            ranges.push({ from: brace, to: end + 1, slot: 'ABCDEFGH'[slotIndex] ?? String(slotIndex + 1) });
            slotIndex += 1;
            brace = end + 1;
        }
        cursor = brace;
    }
    return ranges;
}

function djyxxRanges(body) {
    return djyxxOptionRanges(body).map((range) => [range.from, range.to]);
}

/** 图片扩展名白名单（与题图流水线一致）。 */
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.bmp', '.tif', '.tiff'];
/** 非 PNG 的题图要先转成 PNG（入库的题图流水线只收 PNG）：
 *  jpg/jpeg/webp/gif 走 Pillow，pdf 走 Ghostscript 栅格化第一页。 */
const CONVERTIBLE_EXT = ['.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.bmp', '.tif', '.tiff'];

/**
 * 递归列出目录下的 `.tex`。
 *
 * 为什么必须递归：真实的竞赛教学目录长这样——
 *   `2027级竞赛教学/{27级竞赛作业, 周周测/{,原始文件备份/…}}` 里散着 125 个 tex。
 * 只扫当层等于"一个都找不到"。
 *
 * 跳过隐藏目录（`.workbuddy` 之类）与符号链接（避免绕圈）；有数量与深度上限，
 * 超了如实回报 `truncated`，不假装扫全了。
 *
 * @param dir 起始目录。
 * @param options.recursive 是否递归（默认 true）。
 * @param options.maxFiles 上限。
 * @param options.maxDepth 深度上限。
 * @returns {{files: object[], truncated: boolean}}
 */
function listTexFiles(dir, options = {}) {
    const recursive = options.recursive !== false;
    const skipBackups = options.skipBackups !== false;
    const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : 500;
    const maxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : 6;
    const files = [];
    /** 被跳过的备份目录（如实回报，不静默忽略）。 */
    const skipped = [];
    let truncated = false;

    const walk = (current, depth) => {
        if (files.length >= maxFiles) {
            truncated = true;
            return;
        }
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        const dirs = [];
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                // 默认跳过"备份/旧版本"目录（用户要求）：那里面往往是旧稿，导入会出重复题
                if (skipBackups && /(备份|backup|bak|旧|old|archive|历史)/i.test(entry.name)) {
                    skipped.push(path.relative(dir, full));
                    continue;
                }
                dirs.push(full);
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tex')) {
                if (files.length >= maxFiles) {
                    truncated = true;
                    continue;
                }
                files.push({ name: entry.name, path: full, rel: path.relative(dir, full) });
            }
        }
        if (!recursive || depth >= maxDepth) return;
        for (const sub of dirs.sort()) walk(sub, depth + 1);
    };
    walk(dir, 0);
    files.sort((a, b) => a.rel.localeCompare(b.rel));
    return { files, truncated, skipped };
}

/**
 * 给一棵目录树里的图片建"裸文件名 → 路径"索引。
 *
 * 真实数据里 tex 与图**不一定同目录**（tex 在 `原始文件备份/…`，图在 `周卖测/fig/`），
 * 所以按裸文件名在整棵树里找。只索引图片扩展名，隐藏目录跳过。
 *
 * @param dir 树根。
 * @param options.maxFiles 上限（真实数据上万张，给个闸）。
 * @returns {{map: Map<string, string>, truncated: boolean}}
 */
function indexImages(dir, options = {}) {
    const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : 20000;
    const map = new Map();
    let truncated = false;
    const walk = (current, depth) => {
        if (map.size >= maxFiles || depth > 6) {
            if (map.size >= maxFiles) truncated = true;
            return;
        }
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                walk(full, depth + 1);
                continue;
            }
            if (!entry.isFile()) continue;
            const ext = path.extname(entry.name).toLowerCase();
            if (!IMAGE_EXT.includes(ext)) continue;
            // 同名多份时**就近优先**：先遇到的（浅层）留下
            if (!map.has(entry.name)) map.set(entry.name, full);
            if (map.size >= maxFiles) {
                truncated = true;
                return;
            }
        }
    };
    walk(dir, 0);
    return { map, truncated };
}

/** 图片文件夹的常见叫法（大小写不敏感地试一遍）。 */
const FIG_DIR_NAMES = ['fig', 'figs', 'image', 'images', 'figure', 'figures', 'pic', 'pics'];

/**
 * 一张 tex 应该去哪些目录找图。
 *
 * 用户的实际组织方式是"tex 同级或上一级的 fig/figs/image/images"，
 * 所以两层都试，并把常见叫法都列上（磁盘大小写敏感，这里对每种叫法都生成候选）。
 *
 * @param texDir tex 所在目录。
 * @param root 扫描的根（再兜一层，防止图集中在根下的 media/ 之类）。
 * @returns {string[]} 目录列表（就近优先）。
 */
function imageSearchDirs(texDir, root) {
    const dirs = [];
    const roots = [texDir, path.dirname(texDir), root];
    for (const base of roots) {
        if (typeof base !== 'string' || base === '') continue;
        dirs.push(base);
        for (const name of FIG_DIR_NAMES) {
            dirs.push(path.join(base, name));
            dirs.push(path.join(base, name.toUpperCase()));
            dirs.push(path.join(base, name[0].toUpperCase() + name.slice(1)));
        }
    }
    return [...new Set(dirs)];
}

/** 在候选目录里按"裸文件名"找图（tex 常只写文件名，靠 \graphicspath 指到 fig/）。 */
function findImage(name, dirs, index = null) {
    const base = path.basename(normalizeGraphicName(name));
    // 先查全树索引（真实数据里 tex 与图常常不同目录）
    if (index !== null && index.has(base)) {
        const hit = index.get(base);
        try {
            if (fs.statSync(hit).isFile()) return hit;
        } catch {
            /* 索引过期（文件刚被挪走）→ 继续按目录找 */
        }
    }
    if (base === '') return null;
    /**
     * LaTeX 的写法里**可以不写扩展名**（`\includegraphics{fig/a}`，graphicx 自己补 .png），
     * 真实讲义里这种写法很常见。这里就按同样的语义：没扩展名时逐个补上试一遍。
     * （踩过：某份强基讲义 187 段全部 assets 为空，就因为这一条把不带扩展名的图全丢了。）
     */
    const hasExt = IMAGE_EXT.includes(path.extname(base).toLowerCase());
    const names = hasExt ? [base] : IMAGE_EXT.map((ext) => base + ext);
    for (const name of names) {
        if (index !== null && index.has(name)) {
            const hit = index.get(name);
            try {
                if (fs.statSync(hit).isFile()) return hit;
            } catch {
                /* 索引过期 → 继续按目录找 */
            }
        }
    }
    for (const name of names) {
        for (const dir of dirs) {
            if (typeof dir !== 'string' || dir === '') continue;
            const candidate = path.join(dir, name);
            try {
                if (fs.statSync(candidate).isFile()) return candidate;
            } catch {
                /* 接着找下一个目录 */
            }
        }
    }
    // macOS 通常大小写不敏感，但跨盘/压缩包解压后可能不同；最后做一次
    // 大小写不敏感的文件名回退，避免图明明在 fig/ 里却报“缺图”。
    if (index !== null) {
        const wanted = new Set(names.map((name) => name.toLowerCase()));
        for (const [name, hit] of index.entries()) {
            if (!wanted.has(name.toLowerCase())) continue;
            try { if (fs.statSync(hit).isFile()) return hit; } catch { /* ignore */ }
        }
    }
    return null;
}

/** 解析 `\title{...}`（用来预填"出处"）。 */
/**
 * 把一张题图**转成 PNG**。
 *
 * 为什么必须转：入库的题图流水线（`saveFigures`）只接受 PNG（它要读尺寸、算摆放）。
 * 做法：
 *   - 已经是 PNG → 原样返回（不重编码，避免掉质量）；
 *   - `.jpg/.jpeg/.webp/.gif` → 用**带 Pillow 的那个 Python**（DSH 自带运行时里就有，
 *     与版面分析用的是同一个发现逻辑）转，输出直接走 stdout；
 *   - `.pdf` → 用 Ghostscript 栅格化第一页（与预览用的是同一个 gs）。
 * 任何一步不可用都**如实报错**，不静默跳过。
 *
 * @param sourcePath 源文件。
 * @param options.pythonConfigured 配置里指定的 Python（可选）。
 * @returns {{ok: boolean, buffer: Buffer|null, how: string|null, error: string|null}}
 */
function convertToPng(sourcePath, options = {}) {
    let buffer;
    try {
        buffer = fs.readFileSync(sourcePath);
    } catch (error) {
        return { ok: false, buffer: null, how: null, error: `读不到图片：${error?.message ?? error}` };
    }
    const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    if (isPng) return { ok: true, buffer, how: null, error: null };

    const ext = path.extname(sourcePath).toLowerCase();
    const looksPdf = ext === '.pdf' || (buffer.length > 4 && buffer.slice(0, 4).toString('latin1') === '%PDF');
    if (looksPdf) {
        const gs = proc.findBinary('gs', ['/usr/local/bin/gs', '/opt/homebrew/bin/gs'])
            || proc.findBinary('gswin64c')
            || proc.findBinary('gswin32c');
        if (gs === null) return { ok: false, buffer: null, how: null, error: '机器上没有 Ghostscript（gs），无法把 PDF 题图转成 PNG' };
        const temp = path.join(os.tmpdir(), `pb-tex-${process.pid}-${Date.now()}.png`);
        const run = spawnSync(gs, [
            '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m', '-r200',
            '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${temp}`, sourcePath
        ], { timeout: 60000, encoding: 'utf8' });
        try {
            if (run.status === 0 && fs.existsSync(temp)) {
                return { ok: true, buffer: fs.readFileSync(temp), how: 'pdf', error: null };
            }
            const tail = String(run.stderr ?? '').trim().split('\n').filter((line) => line !== '').slice(-1)[0];
            return { ok: false, buffer: null, how: null, error: `PDF 转 PNG 失败${tail === undefined ? '' : `：${tail}`}` };
        } finally {
            try { fs.rmSync(temp, { force: true }); } catch { /* 清不掉不影响结果 */ }
        }
    }

    /**
     * 不能只看扩展名：真实讲义里大量文件叫 `.png`，内容却是 JPEG/WebP/PNG
     * 被 WPS/Word 导出后换了后缀。交给 Pillow 按**实际内容**打开，
     * 只要 Pillow 能读就统一转 PNG。
     */
    const probe = require('./layout.cjs').findPython({ configured: options.pythonConfigured });
    if (probe.available !== true) {
        return { ok: false, buffer: null, how: null, error: `需要带 Pillow 的 Python 来转换 ${ext}：${probe.error === null || probe.error === undefined ? '找不到' : probe.error}` };
    }
    const script = [
        'from PIL import Image',
        'import sys',
        'im = Image.open(sys.argv[1])',
        'if im.mode not in ("1", "L", "LA", "P", "RGB", "RGBA", "I", "I;16"): im = im.convert("RGB")',
        'im.save(sys.stdout.buffer, "PNG")'
    ].join('\n');
    const run = spawnSync(probe.python, ['-c', script, sourcePath], { timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    if (run.status !== 0 || run.stdout === null || run.stdout.length === 0) {
        const tail = String(run.stderr ?? '').trim().split('\n').filter((line) => line !== '').slice(-1)[0];
        return { ok: false, buffer: null, how: null, error: `转换成 PNG 失败${tail === undefined ? '' : `：${tail}`}` };
    }
    return { ok: true, buffer: run.stdout, how: ext.replace('.', ''), error: null };
}

/** 解析 `\title{...}`（用来预填"出处"）。 */
function titleOf(text) {
    const match = /\\title\s*\{([^}]*)\}/.exec(String(text ?? ''));
    return match === null ? '' : match[1].trim();
}

/**
 * 扫描一个 tex 文件：只解析，不写任何东西。
 *
 * @param options.text tex 内容。
 * @param options.file 文件名（展示用）。
 * @param options.figDirs 找图的目录（一般 `[<tex 同目录>/fig, <tex 同目录>]`）。
 * @param options.uploads 上传上来的图片：`[{ name, path }]`（浏览器上传时用）。
 * @returns {{file: string, title: string, segments: object[], missing: object[], warnings: object[]}}
 */
function parseTex(options = {}) {
    const text = String(options.text ?? '');
    const figDirs = Array.isArray(options.figDirs) ? options.figDirs : [];
    const uploads = Array.isArray(options.uploads) ? options.uploads : [];
    const uploadDirs = [options.uploadDir, ...uploads.map((item) => path.dirname(item.path ?? ''))].filter(
        (dir) => typeof dir === 'string' && dir !== ''
    );
    const allDirs = [...figDirs, ...uploadDirs];

    const imageIndex = options.imageIndex instanceof Map ? options.imageIndex : null;
    const title = titleOf(text) || String(options.file ?? '').replace(/\.tex$/i, '');
    const missing = [];
    const warnings = [];
    const metricsCache = new Map();
    const context = {
        textWidthCm: Number.isFinite(options.textWidthCm) ? options.textWidthCm : null,
        paperWidthCm: Number.isFinite(options.paperWidthCm) ? options.paperWidthCm : null
    };
    const segments = splitSegments(text, { warnings }).map((segment, index) => {
        const graphics = extractGraphics(segment.body, context);
        const resolved = graphics.map((graphic) => {
            let resolvedPath = null;
            let via = null;
            const byName = findImage(graphic.name, allDirs, imageIndex);
            if (byName !== null) {
                resolvedPath = byName;
                via = path.dirname(byName);
            } else {
                // 上传上来的文件里按 basename 再找一遍（浏览器不给路径）
                const base = path.basename(graphic.name);
                const hit = uploads.find((item) => path.basename(String(item.name ?? '')) === base);
                if (hit !== undefined) {
                    resolvedPath = hit.path ?? null;
                    via = '上传';
                } else {
                    missing.push({ file: title, index, name: graphic.name });
                }
            }
            /**
             * 宽度优先级：`width=` > `scale=` 换算（需要真实图片路径才能读像素/DPI）。
             * 换算不出来就保持 null —— buildFragment 会原样保留 `[scale=…]` 兜底。
             */
            let widthCm = graphic.widthCm;
            let widthSource = widthCm === null ? null : 'width';
            if (widthCm === null && graphic.scale !== null && resolvedPath !== null) {
                const fromScale = widthCmFromScale(graphic.scale, imageMetricsOfFile(resolvedPath, metricsCache));
                if (fromScale !== null) {
                    widthCm = fromScale;
                    widthSource = 'scale';
                }
            }
            return { ...graphic, path: resolvedPath, via, widthCm, widthSource };
        });
        // 已就位的题图路径（写进草稿 fig/ 之后的形式）；缺图给 null，buildFragment 会跳过并记下来
        const figPaths = resolved.map((graphic) => (graphic.path === null ? null : `fig/${path.basename(graphic.path)}`));
        const built = buildFragment(segment, { figPaths, widths: resolved.map((graphic) => graphic.widthCm) });
        return {
            index,
            env: segment.env,
            form: segment.form,
            heading: segment.heading,
            type: segment.type,
            points: segment.points,
            /** 这个文件解析出来的版心（相对宽度换算用；界面也显示出来）。 */
            textWidthCm: context.textWidthCm,
            paperWidthCm: context.paperWidthCm,
            /** 原始正文（预览、以及"入库时再生成一次"都用得上）。 */
            body: segment.body,
            /** 规范片段：单个环境 + 带标记的题图块（宽度保留或由 scale 换算）。 */
            preview: built.tex,
            figPaths,
            builtMissing: built.missing,
            graphics: resolved.map((graphic) => ({
                name: graphic.name,
                widthCm: graphic.widthCm,
                /** 宽度来源：`width` / `scale` / null（界面与诊断用）。 */
                widthSource: graphic.widthSource,
                /** 原命令的缩放系数（没有就是 null）。 */
                scale: graphic.scale,
                options: graphic.options,
                path: graphic.path,
                found: graphic.path !== null,
                /** 在 `\djyxx` 的选项里：不是题图（**必须带过来**，否则导入时会被当成题图包起来）。 */
                inOption: graphic.inOption === true,
                /** 选项字母 A-D（供草稿按 optionA… 记录摆放）；不在选项里为空串。 */
                optionSlot: graphic.optionSlot ?? ''
            }))
        };
    });

    return { file: String(options.file ?? ''), title, segments, missing, warnings };
}

/**
 * 把扫描结果**落成草稿**：一段一份草稿，图写进这份草稿自己的 `fig/`。
 *
 * 为什么图片去这儿：**不引入新的存储概念**。草稿本来就是"还没入库的题"，
 * 它的 `fig/` 就是该题题图的落脚点；入库时整份搬进 `bank/<编号>/fig/`，
 * 与截图采集那条路的产物完全一致——所以后面的元数据、预览、入库、导出全都复用。
 *
 * @param dirs `layout()` 的结果。
 * @param options.scan `parseTex()` 的结果。
 * @param options.indices 要导入哪几段（缺省全导）。
 * @param options.meta 统一预填的元数据（例如批量设的轨道）。
 * @param options.draftsModule 宿主 drafts 模块（注入以便测试）。
 * @returns {{created: object[], failed: object[]}}
 */
function importTexToDrafts(dirs, options = {}) {
    const scan = options.scan ?? { segments: [], title: '' };
    const wanted = Array.isArray(options.indices) && options.indices.length > 0 ? new Set(options.indices) : null;
    const patch = options.meta !== null && typeof options.meta === 'object' ? options.meta : {};
    /** 单题覆盖：`{ [段号]: { 字段: 值 } }`（导入卡里逐题改的那些）。 */
    const overrides = options.overrides !== null && typeof options.overrides === 'object' ? options.overrides : {};
    const draftsMod = options.draftsModule;
    if (draftsMod === undefined || typeof draftsMod.createDraft !== 'function') {
        throw new Error('缺少草稿模块（内部错误）');
    }

    const created = [];
    const failed = [];
    for (const segment of scan.segments) {
        if (wanted !== null && !wanted.has(segment.index)) continue;
        try {
            const draft = draftsMod.createDraft(dirs, { tex: '', source: { kind: 'tex', name: scan.title } });

            /**
             * 题图走**现有的 saveFigures**（不是自己拷文件）：它负责校验 PNG、
             * 统一命名成 `fig/qN.png`、把宽度与摆放记进 meta；入库时这些记录整份搬进
             * `bank/<编号>/fig/`。所以这里只把源图读成 base64，并把 tex 里的原宽度一起交过去。
             */
            const figures = [];
            const skipped = [];
            /** 哪些图是从别的格式转过来的（界面上要说清楚）。 */
            const convertedFrom = [];
            /** 选项里的图（`\djyxx{…}` 里放的图）：随题图一起交给 saveFigures 落盘，
             *  以 role=option / slot=A-D 记入草稿的 optionFigs。不能只写文件不入记录——
             *  TeX 自动导入会经 canonical 草稿转写，那里只读 figs/optionFigs，会整批丢选项图。 */
            const optionFigures = [];
            /** 顺序与 segment.graphics 一致：每一项是 figures 队列下标，null 表示缺图。 */
            const ordered = [];
            /** 每张图解析好的宽度（cm），与 segment.graphics 按下标对应。 */
            const widths = [];
            const widthCache = new Map();
            for (const graphic of segment.graphics) {
                /**
                 * scan 里可能已算好（parseTex）；没算过的（旧 scan / 直接构造）在这里补算：
                 * `width=` 优先，其次 `scale=` 换算，都算不出来就 null（buildFragment 保留原命令）。
                 */
                let widthCm = Number.isFinite(graphic.widthCm) ? graphic.widthCm : null;
                if (widthCm === null && graphic.scale !== null && graphic.scale !== undefined && typeof graphic.path === 'string') {
                    widthCm = widthCmFromScale(Number(graphic.scale), imageMetricsOfFile(graphic.path, widthCache));
                }
                widths.push(widthCm);
                if (graphic.found !== true || typeof graphic.path !== 'string') {
                    skipped.push({ name: graphic.name, reason: '缺图' });
                    ordered.push(null);
                    continue;
                }
                // 非 PNG 先转成 PNG（jpg/gif/webp 用 Pillow，pdf 用 Ghostscript），转不了就如实报
                const converted = convertToPng(graphic.path, { pythonConfigured: options.python });
                if (converted.ok !== true) {
                    skipped.push({ name: graphic.name, reason: converted.error === null || converted.error === undefined ? '转换失败' : converted.error });
                    ordered.push(null);
                    continue;
                }
                if (converted.how !== null) convertedFrom.push({ name: graphic.name, from: converted.how });
                if (graphic.inOption === true) {
                    const slot = 'ABCDEFGH'.includes(graphic.optionSlot) ? graphic.optionSlot : '';
                    figures.push({
                        data: converted.buffer.toString('base64'),
                        widthCm,
                        placement: slot === '' ? 'stemCenter' : `option${slot}`,
                        role: 'option',
                        slot
                    });
                    ordered.push(figures.length - 1);
                    continue;
                }
                figures.push({ data: converted.buffer.toString('base64'), widthCm, placement: 'stemCenter' });
                ordered.push(figures.length - 1);
            }

            const withFigures = figures.length > 0 ? draftsMod.saveFigures(dirs, draft.id, figures) : draft;
            // 题图与选项图在草稿里分两列保存，按 slot（= 入队顺序 + 1）合并还原原顺序
            const savedPaths = [...(withFigures.figs ?? []), ...(withFigures.optionFigs ?? [])]
                .sort((a, b) => Number(a.slot) - Number(b.slot))
                .map((figure) => figure.file);
            // 把排队编号换成真实路径（顺序不变）
            const figPaths = ordered.map((entry) => (entry === null ? null : (savedPaths[entry] ?? null)));
            segment.graphics.forEach((graphic, at) => {
                if (graphic.inOption === true) optionFigures.push({ name: graphic.name, file: figPaths[at] ?? null });
            });
            const built = buildFragment(segment, { figPaths, widths });

            // 优先级：单题覆盖 > tex 自动识别 > 批量设置
            const own = overrides[segment.index] !== null && typeof overrides[segment.index] === 'object' ? overrides[segment.index] : {};
            const merged = { ...patch, ...own };
            /**
             * 题型：用户手选 > section 标题 > 内容判定。
             * ⚠️ 不能把空串交给草稿：drafts.normalizeMeta 会把非白名单的 type 回填成默认「选择题」，
             *    导致"无 section + 无 djykh 的计算题"被误存成选择题（2026-12-13 实测 12 条）。
             */
            const inferredType = typeof merged.type === 'string' && merged.type !== ''
                ? merged.type
                : (segment.type || metaRules.detectType(built.tex, { heading: segment.heading }).type || '');
            const saved = draftsMod.saveDraft(dirs, draft.id, {
                title: `${scan.title} 第 ${segment.index + 1} 题`,
                // 用 buildFragment 的结果：图路径已换成 fig/qN.png，宽度也写进了 tex
                tex: built.tex,
                meta: {
                    ...merged,
                    type: inferredType,
                    source: typeof merged.source === 'string' && merged.source !== '' ? merged.source : scan.title
                }
            });
            created.push({
                id: draft.id,
                index: segment.index,
                env: segment.env,
                form: segment.form,
                heading: segment.heading,
                points: segment.points,
                figures: figPaths,
                missing: segment.graphics.filter((graphic) => graphic.found !== true).map((graphic) => graphic.name),
                converted: convertedFrom,
                optionFigures,
                skipped,
                title: typeof saved?.title === 'string' ? saved.title : ''
            });
        } catch (error) {
            failed.push({ index: segment.index, message: String(error?.message ?? error) });
        }
    }
    return { created, failed };
}

/**
 * 处理一次"扫描"请求：本机目录 **或** 上传的一批文件。
 *
 * 两种来源：
 *   - `dir`：本机路径（插件就在这台机器上，不用上传）。只读该目录**当层**的 `.tex`，
 *     并到 `dir` 与 `dir/fig` 里找图——正是用户文件的组织方式；
 *   - `uploads`：`[{ name, data }]`（base64）。落到 `<题库根>/_tex-upload/<stamp>/`，
 *     之后导入直接读这个临时目录（所以界面只需把 `uploadId` 带回来）。
 *
 * @param dirs `layout()` 的结果。
 * @param parsed 请求体。
 * @returns {{uploadId: string|null, dir: string|null, files: object[], missing: object[]}}
 */
function scanRequest(dirs, parsed = {}) {
    const uploads = Array.isArray(parsed.uploads) ? parsed.uploads : [];
    const source = { uploadId: null, dir: null };
    let texFiles = [];

    if (uploads.length > 0) {
        const uploadDir = path.join(dirs.root, '_tex-upload', `u-${Date.now().toString(36)}`);
        fs.mkdirSync(uploadDir, { recursive: true });
        const saved = [];
        for (const item of uploads) {
            // 拖**文件夹**时浏览器会给出 webkitRelativePath（如 `试卷/fig/a.png`）——
            // 保留它，图的目录结构才不会丢（否则全平铺到一层，同级 fig/ 信息就没了）
            const rel = String(item?.rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
            const safeRel = rel === '' ? path.basename(String(item?.name ?? '')) : rel;
            if (safeRel === '' || safeRel.split('/').includes('..')) continue;
            const data = String(item?.data ?? '').replace(/^data:[^,]+,/, '');
            if (data === '') continue;
            const target = path.join(uploadDir, safeRel);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, Buffer.from(data, 'base64'));
            saved.push({ name: path.basename(safeRel), path: target, rel: safeRel });
        }
        source.uploadId = path.basename(uploadDir);
        texFiles = saved.filter((item) => item.name.toLowerCase().endsWith('.tex'));
        source.dir = uploadDir;
        source.uploads = saved;
        // 上传的图也建一次全树索引（拖进来的图可能散在 fig/、images/ 里）
        const uploaded = indexImages(uploadDir, { maxFiles: 4000 });
        source.imageIndex = uploaded.map;
        source.imagesTruncated = uploaded.truncated;
    } else {
        const dir = typeof parsed.dir === 'string' ? parsed.dir.trim() : '';
        if (dir === '') throw Object.assign(new Error('请填一个目录，或拖入 tex 文件'), { code: 'tex-no-source' });
        let info;
        try {
            info = fs.statSync(dir);
        } catch {
            throw Object.assign(new Error(`目录不存在或读不到：${dir}`), { code: 'tex-dir-missing' });
        }
        /**
         * 填的是**文件**（例如直接把 `…/周周测/01周直线运动1.tex` 粘进来）：
         * 就按"这个文件 + 它所在目录"处理——用户的心智模型正是"这个 tex 的图在它同级 fig/ 里"。
         * 早先这里直接报"这不是一个目录"，白绕一圈。
         */
        const isTexFile = info.isFile() && dir.toLowerCase().endsWith('.tex');
        if (!info.isDirectory() && !isTexFile) {
            throw Object.assign(new Error(`既不是目录也不是 .tex 文件：${dir}`), { code: 'tex-not-dir' });
        }
        const searchRoot = isTexFile ? path.dirname(dir) : dir;
        source.dir = searchRoot;
        if (isTexFile) {
            source.single = path.basename(dir);
            texFiles = [{ name: path.basename(dir), path: dir, rel: path.basename(dir) }];
        } else {
            const listed = listTexFiles(dir, {
                recursive: parsed.recursive !== false,
                skipBackups: parsed.excludeBackups !== false
            });
            texFiles = listed.files;
            source.truncated = listed.truncated;
            source.skippedDirs = listed.skipped;
        }
        // 全树图片索引：tex 与图不一定同目录（真实数据里 tex 常在"原始文件备份/"下面）
        // 单文件重扫（/tex/file-bodies）时由调用方传回原始扫描根 imageRoot，避免只索引 tex 所在目录
        // 而漏掉兄弟目录里的图（文件夹上传的原始文件备份目录常没有 fig/）。
        let imageRoot = searchRoot;
        if (isTexFile && typeof parsed.imageRoot === 'string' && parsed.imageRoot.trim() !== '') {
            try {
                const candidate = path.resolve(parsed.imageRoot.trim());
                if (fs.statSync(candidate).isDirectory()) imageRoot = candidate;
            } catch { /* 无效 imageRoot → 退回 tex 所在目录 */ }
        }
        source.imageRoot = imageRoot;
        const indexed = indexImages(imageRoot);
        source.imageIndex = indexed.map;
        source.imagesTruncated = indexed.truncated;
    }

    if (texFiles.length === 0) {
        throw Object.assign(new Error('这个来源里没有 .tex 文件'), { code: 'tex-not-found' });
    }

    const missing = [];
    const files = [];
    const warnings = [];
    /** 缺图时回报"去哪儿找过了"（界面据此告诉用户图该放哪儿）。 */
    const searched = [];
    for (const item of texFiles) {
        let text;
        try {
            text = fs.readFileSync(item.path, 'utf8');
        } catch (error) {
            files.push({ file: item.name, title: item.name, error: `读不到：${error?.message ?? error}`, segments: [] });
            continue;
        }
        const figDirs = imageSearchDirs(path.dirname(item.path), source.imageRoot ?? source.dir);
        const texDir = path.dirname(item.path);
        const width = resolveTextWidth(text, {
            texDir,
            extraDirs: [source.dir, dirs.templates ?? '']
        });
        const full = parseTex({
            text, file: item.name, figDirs, uploads: source.uploads ?? [],
            imageIndex: source.imageIndex ?? null,
            textWidthCm: width.textWidthCm, paperWidthCm: width.paperWidthCm
        });
        missing.push(...full.missing.map((entry) => ({ ...entry, file: item.name })));
        const fileWarnings = (full.warnings ?? []).map((warning) => ({ ...warning, file: item.name }));
        warnings.push(...fileWarnings);
        if (full.missing.length > 0 && searched.length === 0) searched.push(...figDirs.slice(0, 6));
        files.push({
            file: item.name,
            /** 绝对路径：判重（/tex/file-bodies、/similar）要用它读原文。`file` 只是文件名。 */
            path: item.path,
            // 同名文件可能存在于多个子目录 → 界面上用相对路径区分
            rel: item.rel ?? item.name,
            title: full.title,
            /** 这个文件的版心是从哪来的（界面上标出来，便于核对）。 */
            textWidthCm: width.textWidthCm,
            paperWidthCm: width.paperWidthCm,
            widthSource: width.source,
            widthHow: width.how,
            /** 分栏/图片写法兼容告警（如 multicols 已线性化、paracol 原样保留）。 */
            warnings: fileWarnings,
            /** 内部用：导入时不必再解析一遍（不发往浏览器）。 */
            full,
            segments: full.segments.map((segment) => ({
                index: segment.index,
                env: segment.env,
                form: segment.form,
                heading: segment.heading,
                type: segment.type,
                points: segment.points,
                figures: segment.graphics.map((graphic) => ({
                    name: graphic.name,
                    widthCm: graphic.widthCm,
                    widthSource: graphic.widthSource ?? null,
                    scale: graphic.scale ?? null,
                    found: graphic.found,
                    // 格式：界面据此提示"会转成 PNG"（jpg/gif/webp 走 Pillow，pdf 走 gs）
                    format: graphic.found === true && typeof graphic.path === 'string'
                        ? path.extname(graphic.path).replace('.', '').toLowerCase()
                        : path.extname(graphic.name).replace('.', '').toLowerCase()
                })),
                /** 给卡片看的文字预览：图换成占位符，读起来是干净题面。 */
                teaser: teaserOf(segment)
            }))
        });
    }

    return {
        uploadId: source.uploadId,
        dir: source.dir,
        single: source.single === undefined ? null : source.single,
        files,
        missing,
        warnings,
        searched,
        truncated: source.truncated === true,
        skippedDirs: source.skippedDirs ?? [],
        imagesTruncated: source.imagesTruncated === true
    };
}

/** 卡片上的文字预览：把 `\includegraphics` 换成 `⟦图：名字⟧`，并压掉多余空行。 */
function teaserOf(segment) {
    let text = String(segment.body ?? '');
    for (const graphic of extractGraphics(text)) {
        text = text.replace(graphic.raw, `⟦图：${graphic.name}⟧`);
    }
    return text.replace(/\\begin\{flushright\}/g, '').replace(/\\end\{flushright\}/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = {
    ENV_KINDS,
    FORM_OF_ENV,
    FIG_BEGIN,
    FIG_END,
    IMAGE_EXT,
    splitSegments,
    normalizeParacolToMinipage,
    normalizeMulticolsToFlow,
    normalizeColumnLayout,
    normalizeGraphicName,
    scaleOf,
    imageMetrics,
    imageMetricsOfFile,
    widthCmFromScale,
    extractGraphics,
    buildFragment,
    findImage,
    titleOf,
    typeFromHeading,
    pointsFromHeading,
    parseTex,
    unwrapFigureEnvironments,
    figureOriginalEnvs,
    figureEnvForType,
    djyxxRanges,
    isFigureOnly,
    TEXT_WIDTH_CM,
    PAGE_WIDTH_CM,
    PAPER_WIDTH_CM,
    widthFromOptions,
    textWidthFromLatex,
    resolveTextWidth,
    convertToPng,
    CONVERTIBLE_EXT,
    importTexToDrafts,
    scanRequest,
    teaserOf
};
