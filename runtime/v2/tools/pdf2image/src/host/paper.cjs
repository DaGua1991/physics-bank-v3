'use strict';

/**
 * 纸张尺寸与拼版规划（纯函数，不碰文件系统，方便单测）。
 *
 * 「纸张拼接」要解决两件事：
 *   1. 认得出源页是什么纸（A4？B5？16 开？Letter？）—— 按尺寸就近匹配；
 *   2. 算出目标纸多大、每页摆在哪个格子里 —— 先试「小一号的下一档」
 *      （A4 → A3、B5 → B4），不行再在同一个系列里往上找，实在没有就不缩放、
 *      直接按需要的尺寸长出一张自定义纸。
 *
 * 所有几何都用 PDF 点（1 pt = 1/72 in），像素只在渲染时换算。
 */

const PT_PER_INCH = 72;
const MM_PER_INCH = 25.4;

/**
 * 毫米 → 点。
 * @param mm 毫米。
 * @returns {number} 点。
 */
function mmToPt(mm) {
    return (mm * PT_PER_INCH) / MM_PER_INCH;
}

/**
 * 点 → 毫米。
 * @param pt 点。
 * @returns {number} 毫米。
 */
function ptToMm(pt) {
    return (pt * MM_PER_INCH) / PT_PER_INCH;
}

/** 点 → 像素。 */
function ptToPx(pt, dpi) {
    return (pt * dpi) / PT_PER_INCH;
}

/** 像素 → 点。 */
function pxToPt(px, dpi) {
    return (px * PT_PER_INCH) / dpi;
}

/**
 * 纸质表。
 *
 * 每个「系列」内部是一个**翻倍阶梯**：同系列里 index 小一档的纸，面积正好是
 * 下一档的两倍（A4 → A3、B5 → B4、16K → 8K、Letter → Tabloid）。这样
 * 「2 合 1 上 1 档、4 合 1 上 2 档」就能 1:1 不缩放拼满。
 *
 * 不在阶梯上的变体（Legal、大 16 开…）单独放一个系列，只参与「认纸」，
 * 拼版时走「同系列找最小装得下的纸」或「按实际尺寸长一张自定义纸」。
 */
const PAPERS = [
    // ISO 216 A 系列（mm，短边×长边）
    ['A0', 'A', 0, 841, 1189], ['A1', 'A', 1, 594, 841], ['A2', 'A', 2, 420, 594],
    ['A3', 'A', 3, 297, 420], ['A4', 'A', 4, 210, 297], ['A5', 'A', 5, 148, 210],
    ['A6', 'A', 6, 105, 148], ['A7', 'A', 7, 74, 105], ['A8', 'A', 8, 52, 74],
    ['A9', 'A', 9, 37, 52], ['A10', 'A', 10, 26, 37],
    // ISO 216 B 系列
    ['B0', 'B', 0, 1000, 1414], ['B1', 'B', 1, 707, 1000], ['B2', 'B', 2, 500, 707],
    ['B3', 'B', 3, 353, 500], ['B4', 'B', 4, 250, 353], ['B5', 'B', 5, 176, 250],
    ['B6', 'B', 6, 125, 176], ['B7', 'B', 7, 88, 125], ['B8', 'B', 8, 62, 88],
    ['B9', 'B', 9, 44, 62], ['B10', 'B', 10, 31, 44],
    // 中文开本阶梯：4 开 ← 8 开 ← 16 开 ← 32 开（每档翻倍）
    ['4K', 'CN', 0, 370, 520], ['8K', 'CN', 1, 260, 370], ['16K', 'CN', 2, 185, 260], ['32K', 'CN', 3, 130, 185],
    // 中文开本变体（不在阶梯上）
    ['大16K', 'CNX', 0, 210, 285], ['大32K', 'CNX', 0, 140, 203],
    // 美式阶梯：Letter → Tabloid → ANSI C → ANSI D → ANSI E（英寸换算）
    ['ANSI E', 'US', 0, 863.6, 1117.6], ['ANSI D', 'US', 1, 558.8, 863.6], ['ANSI C', 'US', 2, 431.8, 558.8],
    ['Tabloid', 'US', 3, 279.4, 431.8], ['Letter', 'US', 4, 215.9, 279.4],
    // 变体
    ['Legal', 'USX', 0, 215.9, 355.6]
].map(([name, family, index, w, h]) => ({
    name,
    family,
    index,
    wPt: mmToPt(w),
    hPt: mmToPt(h),
    mm: [w, h]
}));

/** 名称 → 纸。 */
const BY_NAME = new Map(PAPERS.map((paper) => [paper.name, paper]));

/**
 * 按尺寸就近匹配纸张。
 *
 * @param wPt 宽（点，任意朝向）。
 * @param hPt 高（点）。
 * @param tolerancePt 容差（默认 4 pt ≈ 1.4 mm）。
 * @returns {{name: string, orientation: 'portrait'|'landscape', paper: object}|null} 匹配结果。
 */
function matchPaper(wPt, hPt, tolerancePt = 4) {
    const shortSide = Math.min(wPt, hPt);
    const longSide = Math.max(wPt, hPt);
    let best = null;
    for (const paper of PAPERS) {
        const delta = Math.max(Math.abs(paper.wPt - shortSide), Math.abs(paper.hPt - longSide));
        if (delta > tolerancePt) continue;
        if (best === null || delta < best.delta) best = { paper, delta };
    }
    if (best === null) return null;
    return {
        name: best.paper.name,
        orientation: wPt <= hPt ? 'portrait' : 'landscape',
        paper: best.paper,
        delta: best.delta
    };
}

/**
 * 同一系列里往上一档（纸更大）：A4 → A3，B5 → B4，16K → 8K，Letter → Tabloid。
 * @param name 纸名。
 * @param steps 上几档（默认 1）。
 * @returns {object|null} 纸；到顶或未知返回 null。
 */
function upsize(name, steps = 1) {
    const paper = BY_NAME.get(name);
    if (paper === undefined) return null;
    return PAPERS.find((item) => item.family === paper.family && item.index === paper.index - steps) ?? null;
}

/**
 * 同一系列里往下一档（纸更小）。
 * @param name 纸名。
 * @param steps 下几档（默认 1）。
 * @returns {object|null} 纸。
 */
function downsize(name, steps = 1) {
    const paper = BY_NAME.get(name);
    if (paper === undefined) return null;
    return PAPERS.find((item) => item.family === paper.family && item.index === paper.index + steps) ?? null;
}

/** 一档是「两张」，所以 2 合 1 上 1 档、4 合 1 上 2 档。 */
function stepsForCells(cells) {
    if (cells <= 1) return 0;
    return Math.ceil(Math.log2(cells));
}

/**
 * 这张纸在哪个朝向下装得下需要的尺寸。
 * @param paperItem 纸。
 * @param requiredW / requiredH 需要的宽高（点）。
 * @returns {'portrait'|'landscape'|null} 朝向。
 */
function fitOrientation(paperItem, requiredW, requiredH) {
    const portrait = paperItem.wPt + 0.5 >= requiredW && paperItem.hPt + 0.5 >= requiredH;
    const landscape = paperItem.hPt + 0.5 >= requiredW && paperItem.wPt + 0.5 >= requiredH;
    if (portrait && landscape) return requiredW > requiredH ? 'landscape' : 'portrait';
    if (portrait) return 'portrait';
    if (landscape) return 'landscape';
    return null;
}

/**
 * 给定一块需要的尺寸，找出能装下它的纸（面积最小优先，同系列加权）。
 * @param options.requiredW / requiredH 需要的尺寸（点）。
 * @param options.familyHint 优先系列。
 * @param options.exclude 排除的纸名集合。
 * @returns {{paper: object, orientation: string}|null} 纸与朝向。
 */
/**
 * 挑一个缩放损失最小的朝向（装不下时也给出「缩得最少」的那个）。
 * @param paperItem 纸。
 * @param requiredW / requiredH 需要的尺寸。
 * @returns {'portrait'|'landscape'} 朝向。
 */
function bestOrientation(paperItem, requiredW, requiredH) {
    const fits = fitOrientation(paperItem, requiredW, requiredH);
    if (fits !== null) return fits;
    const portraitScale = Math.min(paperItem.wPt / requiredW, paperItem.hPt / requiredH);
    const landscapeScale = Math.min(paperItem.hPt / requiredW, paperItem.wPt / requiredH);
    return landscapeScale > portraitScale ? 'landscape' : 'portrait';
}

function smallestPaperFitting(options) {
    const { requiredW, requiredH } = options;
    const exclude = options.exclude ?? new Set();
    const fitting = [];
    for (const paperItem of PAPERS) {
        if (exclude.has(paperItem.name)) continue;
        const orientation = fitOrientation(paperItem, requiredW, requiredH);
        if (orientation === null) continue;
        fitting.push({ paper: paperItem, orientation });
    }
    if (fitting.length === 0) return null;
    const rank = (item) => {
        const familyScore = item.paper.family === options.familyHint ? 0 : 1;
        return familyScore * 1e9 + item.paper.wPt * item.paper.hPt;
    };
    fitting.sort((a, b) => rank(a) - rank(b));
    return fitting[0];
}

/**
 * 规划一次「纸张拼接」。
 *
 * @param options.pages 参与拼接的页尺寸数组 [{w,h}]（点）。
 * @param options.cols / options.rows 格子的行列（2 合 1 = 2×1，4 合 1 = 2×2）。
 * @param options.target 'auto' 或纸名（'A3'…）。
 * @param options.orientation 'auto' | 'portrait' | 'landscape'。
 * @param options.marginMm 纸张外边距（毫米）。
 * @param options.gutterMm 格与格之间的缝（毫米）。
 * @param options.shrinkToFit 是否允许缩小页面以放进纸里（默认 true）。
 * @returns {{sheet: object, cells: Array<{x:number,y:number,w:number,h:number}>, scale: number,
 *            sourceW: number, sourceH: number, sourcePaper: object|null, note: string}} 规划结果。
 */
function planSheet(options) {
    const cols = Math.max(1, Math.round(options.cols ?? 2));
    const rows = Math.max(1, Math.round(options.rows ?? 1));
    const cells = cols * rows;
    const marginPt = mmToPt(options.marginMm ?? 0);
    const gutterPt = mmToPt(options.gutterMm ?? 0);
    const pages = (options.pages ?? []).filter((page) => page && page.w > 0 && page.h > 0);
    if (pages.length === 0) throw new Error('没有可拼接的页');

    /** 源尺寸取组内「最大宽 × 最大高」，保证混排时谁都不会被切。 */
    const sourceW = Math.max(...pages.map((page) => page.w));
    const sourceH = Math.max(...pages.map((page) => page.h));
    const uniform = pages.every((page) => Math.abs(page.w - sourceW) < 1 && Math.abs(page.h - sourceH) < 1);
    const sourceMatch = uniform ? matchPaper(sourceW, sourceH) : null;

    const requiredW = marginPt * 2 + cols * sourceW + (cols - 1) * gutterPt;
    const requiredH = marginPt * 2 + rows * sourceH + (rows - 1) * gutterPt;

    let paperItem = null;
    let orientation = 'auto';
    let note = '';
    let custom = false;
    const explicitOrientation = options.orientation === 'portrait' || options.orientation === 'landscape'
        ? options.orientation
        : null;

    if (options.target && options.target !== 'auto') {
        /** 指定纸张：从表里找，找不到但给了尺寸就当自定义。 */
        paperItem = BY_NAME.get(options.target) ?? null;
        if (paperItem === null && typeof options.target === 'object') {
            paperItem = { name: '自定义', family: 'custom', wPt: options.target.wPt, hPt: options.target.hPt };
        }
        if (paperItem === null) throw new Error(`不认识的纸张：${options.target}`);
        custom = paperItem.family === 'custom';
        orientation = explicitOrientation ?? (requiredW > requiredH ? 'landscape' : 'portrait');
        note = `指定纸张 ${paperItem.name}`;
    } else {
        /** 先试「小一号的下一档」：源纸 A4 → A3、B5 → B4、16K → 8K、Letter → Tabloid。 */
        const steps = stepsForCells(cells);
        const natural = sourceMatch === null ? null : upsize(sourceMatch.name, steps);
        if (natural !== null) {
            /**
             * 「A4 拼 A3」这话是用户说的：这一档存在就用它，留白或缝让它装不下时
             * 宁可缩小一点点，也不擅自换成大一号的纸（想换请直接指定纸张）。
             */
            const fits = fitOrientation(natural, requiredW, requiredH);
            paperItem = natural;
            orientation = explicitOrientation ?? bestOrientation(natural, requiredW, requiredH);
            note = `${sourceMatch.name} 拼成 ${paperItem.name}`;
            if (fits === null) note += '（有留白/缝，略缩到放得下）';
        }
        if (paperItem === null && sourceMatch === null) {
            /**
             * 源页不是标准纸张（幻灯片、海报、长截图、扫描件…）：不要硬套一张
             * 标准纸 —— 「16:9 的页面 2 合 1 挑出 B0」这种答案对用户毫无意义。
             * 直接按实际需要的尺寸长一张，1:1 拼上，不缩放。
             */
            paperItem = { name: '自定义', family: 'custom', wPt: requiredW, hPt: requiredH };
            custom = true;
            orientation = 'portrait';
            note = '源页不是标准纸张，按实际尺寸 1:1 拼版';
        }
        if (paperItem === null) {
            const found = smallestPaperFitting({
                requiredW,
                requiredH,
                familyHint: sourceMatch?.paper?.family,
                exclude: new Set(sourceMatch === null ? [] : [sourceMatch.name])
            });
            if (found !== null) {
                paperItem = found.paper;
                orientation = explicitOrientation ?? found.orientation;
                note = sourceMatch === null ? `自动选纸 ${paperItem.name}` : `${sourceMatch.name} 拼成 ${paperItem.name}`;
            } else {
                /** 没有纸装得下：不缩放，按需要的尺寸长一张自定义纸。 */
                paperItem = { name: '自定义', family: 'custom', wPt: requiredW, hPt: requiredH };
                custom = true;
                orientation = 'portrait';
                note = '超出所有标准纸，按实际尺寸输出';
            }
        }
    }

    /** 定下纸的宽高（自定义纸直接按需要的尺寸，不做朝向对调）。 */
    let sheetW = paperItem.wPt;
    let sheetH = paperItem.hPt;
    if (!custom) {
        if (orientation === 'landscape' && sheetH > sheetW) [sheetW, sheetH] = [sheetH, sheetW];
        else if (orientation === 'portrait' && sheetW > sheetH) [sheetW, sheetH] = [sheetH, sheetW];
    }

    /** 不缩放的话，纸不够大就把纸放大到刚好装下（宁可纸变大，不切内容）。 */
    let scale = 1;
    if (options.shrinkToFit === false && (requiredW > sheetW + 0.5 || requiredH > sheetH + 0.5)) {
        sheetW = Math.max(sheetW, requiredW);
        sheetH = Math.max(sheetH, requiredH);
        note = `${note}（不缩放：纸放大到 ${Math.round(ptToMm(sheetW))}×${Math.round(ptToMm(sheetH))} mm）`;
    }

    /** 可用区域 → 格子尺寸 → 缩放系数。 */
    const usableW = sheetW - marginPt * 2 - gutterPt * (cols - 1);
    const usableH = sheetH - marginPt * 2 - gutterPt * (rows - 1);
    const cellW = usableW / cols;
    const cellH = usableH / rows;
    if (custom || scale === 1) scale = Math.min(1, Math.min(cellW / sourceW, cellH / sourceH));
    /** 差之毫厘的「缩小」只是像素取整带来的噪声：直接当成 1:1，省掉一次重采样。 */
    if (scale > 0.998 && scale < 1) scale = 1;

    /** 每页在格子里居中，保持长宽比。 */
    const drawW = sourceW * scale;
    const drawH = sourceH * scale;
    const cellList = [];
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < cols; column += 1) {
            const cellX = marginPt + column * (cellW + gutterPt);
            const cellY = marginPt + row * (cellH + gutterPt);
            cellList.push({
                x: cellX + (cellW - drawW) / 2,
                y: cellY + (cellH - drawH) / 2,
                w: drawW,
                h: drawH,
                cellX,
                cellY,
                cellW,
                cellH
            });
        }
    }

    return {
        sheet: { wPt: sheetW, hPt: sheetH, name: paperItem.name, family: paperItem.family, orientation: sheetW > sheetH ? 'landscape' : 'portrait' },
        cells: cellList,
        scale,
        sourceW,
        sourceH,
        sourcePaper: sourceMatch === null ? null : { name: sourceMatch.name, orientation: sourceMatch.orientation },
        note
    };
}

/**
 * 规划一次「长图合并」：所有页竖着摞起来。
 *
 * @param options.pages 页尺寸（点）。
 * @param options.gapMm 页与页之间的缝（毫米）。
 * @param options.marginMm 四周留白（毫米）。
 * @param options.maxWidthPt 可选：把窄页居中到最宽页的宽度上。
 * @returns {{widthPt: number, heightPt: number, offsets: Array<{x:number,y:number,w:number,h:number}>}} 规划结果。
 */
function planLong(options) {
    const gapPt = mmToPt(options.gapMm ?? 0);
    const marginPt = mmToPt(options.marginMm ?? 0);
    const pages = (options.pages ?? []).filter((page) => page && page.w > 0 && page.h > 0);
    if (pages.length === 0) throw new Error('没有可合并的页');
    const maxW = Math.max(...pages.map((page) => page.w));
    let y = marginPt;
    const offsets = pages.map((page) => {
        const item = {
            x: marginPt + (maxW - page.w) / 2,
            y,
            w: page.w,
            h: page.h
        };
        y += page.h + gapPt;
        return item;
    });
    const height = y - gapPt + marginPt;
    return {
        widthPt: maxW + marginPt * 2,
        heightPt: height,
        offsets
    };
}

module.exports = {
    PT_PER_INCH,
    MM_PER_INCH,
    PAPERS,
    BY_NAME,
    mmToPt,
    ptToMm,
    ptToPx,
    pxToPt,
    matchPaper,
    upsize,
    downsize,
    stepsForCells,
    smallestPaperFitting,
    planSheet,
    planLong
};
