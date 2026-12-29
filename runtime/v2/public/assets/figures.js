'use strict';

/**
 * 切题图与回填的**纯逻辑**（不碰 DOM、不碰 React，所以能单独测）。
 *
 * 三件事：
 *   1. 把用户在缩放/平移后的图上画出的框，换算并夹取成原图像素矩形；
 *   2. 按"截图里的正文宽度 ↔ 15.60 cm"折算题图该给多宽（口径见 PLAN §3.1 与
 *      gua-learningplan-organizer/references/template_conventions.md §17/§214）；
 *   3. 把题图回填进 gua 片段，**位置按题型定**（同上一份 reference §4），
 *      并且可重复执行——重排/改宽之后再来一次不会叠出第二份。
 *
 * 回填用标记块把插入内容括起来：
 *
 *     % >>> physics-bank figs:end
 *     \begin{flushright}
 *     \includegraphics[width=5.07cm]{fig/q1.png}
 *     \end{flushright}
 *     % <<< physics-bank figs:end
 *
 * 标记是 `%` 注释，编译时不可见，所以我们能可靠地"先撤后插"，
 * 而不用去猜哪一行是自己写的。
 */

/** 正文宽：b5 正文宽实测 15.60 cm（template_conventions.md §214）。 */
const TEXT_WIDTH_CM = 15.6;

/** b5 纸宽（用于"没标定时按整页截图估"）。 */
const PAGE_WIDTH_CM = 17.6;

/** 没标定时用的比例：正文占纸宽。 */
const FALLBACK_TEXT_RATIO = TEXT_WIDTH_CM / PAGE_WIDTH_CM;

/** 一个框最小多少像素才算有效（防误点出一个 0×0 的框）。 */
const MIN_BOX_PX = 6;

/**
 * 三种落位。
 *   - `stem`：题干之后（选择题、填空题的题干配图）
 *   - `end` ：题目末尾（计算题右对齐；实验题默认也放这里——实验题按规范应"就源文自然位置"，
 *             那属于人的判断，界面里可以按图单独改，这里只给默认）
 */
const PLACEMENTS = [
    { id: 'stemCenter', label: '题干后居中', anchor: 'stem', env: 'center' },
    { id: 'endCenter', label: '题末居中', anchor: 'end', env: 'center' },
    { id: 'endFlushRight', label: '题末右对齐', anchor: 'end', env: 'flushright' },
    { id: 'optionA', label: '选项图-A', anchor: 'optionA' },
    { id: 'optionB', label: '选项图-B', anchor: 'optionB' },
    { id: 'optionC', label: '选项图-C', anchor: 'optionC' },
    { id: 'optionD', label: '选项图-D', anchor: 'optionD' },
    { id: 'answer', label: '答案图', anchor: 'answer' },
    { id: 'analysis', label: '解析图', anchor: 'analysis' }
];

/** 按题型给默认落位（口径见 template_conventions.md §4）。 */
function placementForType(type) {
    if (type === '计算题' || type === '解答题') return 'endFlushRight';
    // 实验/测量题规范上是"center + 就源文自然位置"；自然位置机器判不出来，
    // 所以默认放题末居中，允许一图一改。
    if (type === '实验题') return 'endCenter';
    return 'stemCenter';
}

/** 取落位定义（未知 id 退回第一项）。 */
function placementOf(id) {
    return PLACEMENTS.find((entry) => entry.id === id) ?? PLACEMENTS[0];
}

/**
 * 标定出来的正文宽度（原图像素）。
 * @param calibration 草稿上的 `{ textWidthPx }`（可能没有）。
 * @param natural 原图自然尺寸。
 * @returns {number} 像素；都拿不到时 0。
 */
function effectiveTextWidthPx(calibration, natural) {
    const calibrated = Number(calibration?.textWidthPx);
    if (Number.isFinite(calibrated) && calibrated > 20) return calibrated;
    const width = Number(natural?.width) || 0;
    return width > 0 ? width * FALLBACK_TEXT_RATIO : 0;
}

/** 定标来源，面板上要如实说明这个宽度是怎么来的。 */
function calibrationSource(calibration, natural) {
    const calibrated = Number(calibration?.textWidthPx);
    if (Number.isFinite(calibrated) && calibrated > 20) return 'calibrated';
    return Number(natural?.width) > 0 ? 'assumed-page' : 'unknown';
}

/**
 * 裁切框（原图像素）→ 实际厘米宽。
 * @param box 原图像素矩形。
 * @param textWidthPx 标定出来的正文宽度像素。
 * @returns {number} 厘米（两位小数）；超出正文宽时夹到正文宽。
 */
function figureWidthCm(box, textWidthPx) {
    const width = Number(box?.width) || 0;
    const reference = Number(textWidthPx) || 0;
    if (width <= 0 || reference <= 0) return 0;
    const cm = (width * TEXT_WIDTH_CM) / reference;
    return Math.round(Math.min(Math.max(cm, 0.5), TEXT_WIDTH_CM) * 100) / 100;
}

/**
 * 把画出来的框夹进图片范围并取整。
 * 允许任意方向拉框（宽高可能为负），这里统一成左上角 + 正宽高。
 * @param box 画出来的框（原图像素，可能越界）。
 * @param natural 原图自然尺寸。
 * @returns {{x,y,width,height}|null} 合法矩形；太小或无效返回 null。
 */
function normalizeBox(box, natural) {
    const imageWidth = Number(natural?.width) || 0;
    const imageHeight = Number(natural?.height) || 0;
    if (imageWidth <= 0 || imageHeight <= 0) return null;

    const rawX = Number(box?.x) || 0;
    const rawY = Number(box?.y) || 0;
    const rawWidth = Number(box?.width) || 0;
    const rawHeight = Number(box?.height) || 0;

    const x1 = Math.max(0, Math.min(rawX, rawX + rawWidth));
    const y1 = Math.max(0, Math.min(rawY, rawY + rawHeight));
    const x2 = Math.min(imageWidth, Math.max(rawX, rawX + rawWidth));
    const y2 = Math.min(imageHeight, Math.max(rawY, rawY + rawHeight));

    const width = Math.round(x2 - x1);
    const height = Math.round(y2 - y1);
    if (width < MIN_BOX_PX || height < MIN_BOX_PX) return null;

    return { x: Math.round(x1), y: Math.round(y1), width, height };
}

/** 夹取。 */
function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

/**
 * 移动一个框（原图像素增量），并保证它整体留在图内。
 *
 * 框比图还大时没有可移动的余地（上限为 0），此时横向/纵向只能贴在 0 上——
 * 这比"允许拖出图外"更好，因为拖出图外的部分裁出来是空白。
 */
function moveBox(box, dx, dy, natural) {
    const width = Number(box?.width) || 0;
    const height = Number(box?.height) || 0;
    const imageWidth = Number(natural?.width) || 0;
    const imageHeight = Number(natural?.height) || 0;

    const left = clamp((Number(box?.x) || 0) + (Number(dx) || 0), 0, Math.max(0, imageWidth - width));
    const top = clamp((Number(box?.y) || 0) + (Number(dy) || 0), 0, Math.max(0, imageHeight - height));

    return { x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

/**
 * 拖手柄改大小：**对边固定**，并且不许把框拖翻过来（小于最小边长就停住）。
 *
 * @param box 当前框。
 * @param handle `'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'`。
 * @param point 指针位置（原图像素）。
 * @param natural 原图尺寸。
 * @returns {object|null} 新框；退化成无效矩形时返回 null（调用方保留原框）。
 */
function resizeBox(box, handle, point, natural, minPx = MIN_BOX_PX) {
    const imageWidth = Number(natural?.width) || 0;
    const imageHeight = Number(natural?.height) || 0;
    const name = String(handle ?? '');

    let left = Number(box?.x) || 0;
    let top = Number(box?.y) || 0;
    let right = left + (Number(box?.width) || 0);
    let bottom = top + (Number(box?.height) || 0);

    const px = clamp(Number(point?.x) || 0, 0, imageWidth);
    const py = clamp(Number(point?.y) || 0, 0, imageHeight);

    if (name.includes('w')) left = Math.min(px, right - minPx);
    if (name.includes('e')) right = Math.max(px, left + minPx);
    if (name.includes('n')) top = Math.min(py, bottom - minPx);
    if (name.includes('s')) bottom = Math.max(py, top + minPx);

    return normalizeBox({ x: left, y: top, width: right - left, height: bottom - top }, natural);
}

/** 给图元按当前顺序编上号（编号 = 文件名里的 qN，也是回填顺序）。 */
function withSlots(figures) {
    return figures.map((figure, index) => ({ ...figure, slot: index + 1 }));
}

/**
 * 一行 `\includegraphics`。
 *
 * 宽度算不出来时**不写 width**（按原图尺寸插入），而不是写 `width=0.00cm`——
 * 后者会让 graphics 包抛 "Division by 0"，一个看不出所以然的错。
 */
function snippetFor(figure) {
    const slot = Number(figure?.slot) || 1;
    const cm = Number(figure?.widthCm);
    const options = Number.isFinite(cm) && cm > 0 ? `[width=${cm.toFixed(2)}cm]` : '';
    return `\\includegraphics${options}{fig/q${slot}.png}`;
}

/** 标记块的起止行。 */
function markers(anchor) {
    return {
        open: `% >>> physics-bank figs:${anchor}`,
        close: `% <<< physics-bank figs:${anchor}`
    };
}

/** 撤掉所有标记块（连同块内内容）；也顺手清掉落单的标记行。 */
function stripBlocks(tex) {
    const text = String(tex ?? '');
    const pattern = /^[ \t]*% >>> physics-bank figs:(?:stem|end)[ \t]*\r?\n[\s\S]*?^[ \t]*% <<< physics-bank figs:(?:stem|end)[ \t]*\r?\n?/gm;
    return text
        .replace(pattern, '')
        .replace(/^[ \t]*% >>> physics-bank figs:(?:stem|end)[ \t]*\r?\n?/gm, '')
        .replace(/^[ \t]*% <<< physics-bank figs:(?:stem|end)[ \t]*\r?\n?/gm, '');
}

/** 组装一个标记块。 */
function buildBlock(anchor, figures) {
    const { open, close } = markers(anchor);
    const env = placementOf(figures[0]?.placement).env;
    return [
        open,
        `\\begin{${env}}`,
        ...figures.map((figure) => snippetFor(figure)),
        `\\end{${env}}`,
        close
    ].join('\n');
}

/** 找到"题干结束"的位置：选项/作答命令之前；都没有就退回 `\end{djyproblem}` 之前。 */
function findStemEnd(text) {
    const candidates = [text.search(/\\djyxx\b/), text.search(/\\djyxuanxiang\b/), text.search(/\\djytk\b/)]
        .filter((index) => index >= 0);
    if (candidates.length > 0) return Math.min(...candidates);

    const end = text.lastIndexOf('\\end{djyproblem}');
    return end >= 0 ? end : -1;
}

/** 找到题目末尾（最后一个 `\end{djyproblem}` 的行首）；没有则 -1（调用方追加到文末）。 */
function findQuestionEnd(text) {
    const index = text.lastIndexOf('\\end{djyproblem}');
    if (index < 0) return -1;
    return text.lastIndexOf('\n', index - 1) + 1;
}

/** 在指定字符位置插入一段（把两侧空行收拾干净）。 */
function insertAt(text, index, block) {
    if (index <= 0) return `${text.replace(/\s+$/, '')}\n\n${block}\n`;
    const before = text.slice(0, index).replace(/\s+$/, '');
    const after = text.slice(index).replace(/^\s+/, '');
    return `${before}\n\n${block}\n\n${after}`;
}

/** 解析花括号参数（跳过空白，返回每个参数内容）。 */
function bracedArgs(text, start) {
    const args = [];
    let cursor = start;
    for (let n = 0; n < 4; n += 1) {
        while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
        if (text[cursor] !== '{') break;
        let depth = 0, pos = cursor, value = '';
        for (; pos < text.length; pos += 1) {
            const ch = text[pos];
            if (ch === '{') depth += 1;
            else if (ch === '}') { depth -= 1; if (depth === 0) break; }
            if (depth >= 1 && !(depth === 1 && ch === '{')) value += ch;
        }
        args.push(value);
        cursor = pos + 1;
    }
    return { args, end: cursor };
}

/** 选项图：写进 \djyxx 的第 A/B/C/D 个参数。 */
function putOptionFigure(tex, label, snippet) {
    const at = String(tex).search(/\\djyxx\b/);
    if (at < 0) {
        return String(tex).replace(/\\end\{djyproblem\}\s*$/, `\\djyxx{}{}{}{}\\n\\end{djyproblem}`)
            .replace(new RegExp(`(\\\\djyxx[^\\n]*?)\\{([^{}]*)\\}`, 'g'), (m, head, body) => head + '{' + body + '}');
    }
    const start = at + '\\djyxx'.length;
    const { args, end } = bracedArgs(tex, start);
    const index = 'ABCD'.indexOf(label);
    while (args.length < 4) args.push('');
    if (index >= 0) args[index] = snippet;
    return tex.slice(0, at) + '\\djyxx' + args.map((arg) => `{${arg}}`).join('') + tex.slice(end);
}

/** 答案/解析图：追加到对应命令。 */
function putTailFigure(tex, kind, snippet) {
    if (kind === 'answer') {
        if (/\\djyda\s*\{/.test(tex)) return tex.replace(/\\djyda\s*\{([\s\S]*?)\}/, (m, body) => `\\djyda{${body}\n${snippet}}`);
        return tex.replace(/\\end\{djyproblem\}\s*$/, `\\djyda{${snippet}}\n\\end{djyproblem}`);
    }
    if (/\\begin\{djyjiexi\}/.test(tex)) return tex.replace(/\\end\{djyjiexi\}/, `${snippet}\n\\end{djyjiexi}`);
    return tex.replace(/\\end\{djyproblem\}\s*$/, `\\begin{djyjiexi}\n${snippet}\n\\end{djyjiexi}\n\\end{djyproblem}`);
}

/**
 * 把题图回填进片段。
 *
 * 可重复执行：先撤掉自己上次插的块，再按当前图元重插，所以调换顺序、改宽度之后再点一次
 * 不会叠出第二份。
 *
 * @param tex 当前片段。
 * @param options.figures 图元数组（**顺序即编号**）。
 * @returns {string} 新片段。
 */
function insertFigures(tex, { figures = [] } = {}) {
    const base = stripBlocks(tex).replace(/\s+$/, '');
    if (figures.length === 0) return base === '' ? '' : `${base}\n`;

    const numbered = withSlots(figures);
    const byAnchor = new Map();
    let result = base;
    for (const figure of numbered) {
        const anchor = placementOf(figure.placement).anchor;
        if (anchor.startsWith('option') || anchor === 'answer' || anchor === 'analysis') {
            result = anchor === 'answer' || anchor === 'analysis'
                ? putTailFigure(result, anchor, snippetFor(figure))
                : putOptionFigure(result, anchor.slice(-1), snippetFor(figure));
            continue;
        }
        if (!byAnchor.has(anchor)) byAnchor.set(anchor, []);
        byAnchor.get(anchor).push(figure);
    }
    // 先插题末、再插题干后：后者位置更靠前，两次插入互不影响。
    if (byAnchor.has('end')) {
        result = insertAt(result, findQuestionEnd(result), buildBlock('end', byAnchor.get('end')));
    }
    if (byAnchor.has('stem')) {
        result = insertAt(result, findStemEnd(result), buildBlock('stem', byAnchor.get('stem')));
    }

    return result;
}

/** 片段里当前有几张题图（给界面显示用）。 */
function countInserted(tex) {
    const matches = String(tex ?? '').match(/\\includegraphics\[[^\]]*\]\{fig\/q\d+\.png\}/g);
    return matches === null ? 0 : matches.length;
}

window.PhysicsFigures = {
    MIN_BOX_PX,
    TEXT_WIDTH_CM,
    PAGE_WIDTH_CM,
    FALLBACK_TEXT_RATIO,
    PLACEMENTS,
    placementForType,
    placementOf,
    effectiveTextWidthPx,
    calibrationSource,
    figureWidthCm,
    normalizeBox,
    moveBox,
    resizeBox,
    withSlots,
    snippetFor,
    markers,
    stripBlocks,
    buildBlock,
    findStemEnd,
    findQuestionEnd,
    insertFigures,
    countInserted
};
