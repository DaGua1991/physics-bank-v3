'use strict';

/**
 * 像素拼装：把若干页的 PPM 合成一张 PNG。
 *
 * 两种模式：
 *
 *   - **长图合并**：竖着摞。行是顺序产生的，所以**流式**写：内存只跟「一页的几行」
 *     有关，100 页 A4 的长图（几万像素高）也不会把进程撑爆。
 *   - **纸张拼接**：n 合 1 拼到指定纸上。整张画布要留白、居中、可能的缩放，就
 *     老实开一块画布（有像素上限保护），拼完按批写 PNG。
 *
 * 缩放用可分离的两遍滤波：缩小走盒平均（抗锯齿），放大走双线性；缩放系数正好是 1
 * 的时候直接整行拷贝（A4 → A3、B5 → B4 就是这种情况，一格不用算）。
 */

const fs = require('node:fs');

const { openPnm } = require('./pnm.cjs');
const { PngWriter } = require('./png.cjs');
const paper = require('./paper.cjs');

/** 拆成一页一页写 PNG 时的批次（行数）。 */
const ROW_BATCH = 128;

/** 长图合并的像素上限（宽 × 高），超过就劝用户降 dpi。 */
const LONG_PIXEL_LIMIT = 400 * 1000 * 1000;

/** 纸张拼接的画布像素上限（约 300 MB RGB）。 */
const SHEET_PIXEL_LIMIT = 100 * 1000 * 1000;

/** 取消异常。 */
class CancelledError extends Error {
    constructor() {
        super('已取消');
        this.name = 'CancelledError';
        this.code = 'cancelled';
    }
}

/** 检查取消信号。 */
function throwIfAborted(signal) {
    if (signal && signal.aborted) throw new CancelledError();
}

/**
 * 背景色 → 每个像素的字节。
 * @param background 'white' | 'black' | 'transparent'。
 * @param channels 3 或 4。
 * @returns {number[]} 一个像素。
 */
function backgroundPixel(background, channels) {
    if (background === 'transparent') return channels === 4 ? [0, 0, 0, 0] : [255, 255, 255];
    if (background === 'black') return channels === 4 ? [0, 0, 0, 255] : [0, 0, 0];
    return channels === 4 ? [255, 255, 255, 255] : [255, 255, 255];
}

/**
 * 造一行背景。
 * @param width 宽（像素）。
 * @param background 背景。
 * @param channels 通道数。
 * @returns {Buffer} 行字节。
 */
function backgroundRow(width, background, channels) {
    const row = Buffer.alloc(width * channels);
    const pixel = backgroundPixel(background, channels);
    if (pixel.every((value) => value === pixel[0])) {
        row.fill(pixel[0]);
        return row;
    }
    for (let index = 0; index < width; index += 1) {
        for (let channel = 0; channel < channels; channel += 1) {
            row[index * channels + channel] = pixel[channel];
        }
    }
    return row;
}

/**
 * 读一页 PPM 的尺寸（像素）。
 * @param file PPM 路径。
 * @returns {{width: number, height: number}} 尺寸。
 */
function pnmPixelSize(file) {
    const reader = openPnm(file);
    try {
        return { width: reader.header.width, height: reader.header.height };
    } finally {
        reader.close();
    }
}

/**
 * 预计算重采样权重。
 *
 * 每个目标下标对应源上的**一段连续区间**加一组权重：
 *   - 缩小（scale < 1）：盒平均，区间 = 该目标像素覆盖的源像素；
 *   - 放大（scale ≥ 1）：双线性，区间 = 相邻两个源像素。
 *
 * @param srcLen 源长度。
 * @param dstLen 目标长度。
 * @returns {Array<{start: number, weights: number[]}>} 权重表。
 */
function buildWeights(srcLen, dstLen) {
    const scale = dstLen / srcLen;
    const table = new Array(dstLen);
    if (scale >= 1) {
        for (let index = 0; index < dstLen; index += 1) {
            const position = (index + 0.5) / scale - 0.5;
            const low = Math.floor(position);
            const fraction = position - low;
            const start = Math.max(0, Math.min(srcLen - 1, low));
            const next = Math.max(0, Math.min(srcLen - 1, low + 1));
            if (start === next) table[index] = { start, weights: [1] };
            else table[index] = { start, weights: [1 - fraction, fraction] };
        }
        return table;
    }
    for (let index = 0; index < dstLen; index += 1) {
        const from = Math.max(0, Math.floor(index / scale));
        const to = Math.min(srcLen, Math.max(from + 1, Math.ceil((index + 1) / scale)));
        const count = to - from;
        const weight = 1 / count;
        table[index] = { start: from, weights: new Array(count).fill(weight) };
    }
    return table;
}

/**
 * 把一张源图缩放并贴到目标画布上。
 *
 * @param options.source PPM 读取器（openPnm 的返回值）。
 * @param options.srcW / options.srcH 源像素尺寸。
 * @param options.dst 目标画布 Buffer。
 * @param options.dstW 目标画布宽。
 * @param options.dstX / options.dstY 贴放位置（像素，左上角）。
 * @param options.drawW / options.drawH 贴放尺寸（像素）。
 * @param options.channels 目标通道数（3 或 4）。
 */
function blitScaled(options) {
    const { source, srcW, srcH, dst, dstW, dstX, dstY, drawW, drawH, channels } = options;
    /** 尺寸完全一样：整行拷贝，不做任何滤波（最常见的情况）。 */
    if (drawW === srcW && drawH === srcH) {
        for (let row = 0; row < srcH; row += 1) {
            const line = source.readRow(row);
            const targetOffset = ((dstY + row) * dstW + dstX) * channels;
            if (channels === 3) {
                line.copy(dst, targetOffset);
            } else {
                for (let index = 0; index < srcW; index += 1) {
                    const from = index * 3;
                    const to = targetOffset + index * 4;
                    dst[to] = line[from];
                    dst[to + 1] = line[from + 1];
                    dst[to + 2] = line[from + 2];
                    dst[to + 3] = 255;
                }
            }
        }
        return;
    }

    const xWeights = buildWeights(srcW, drawW);
    const yWeights = buildWeights(srcH, drawH);
    /** 第一遍：横向重采样，得到 drawW × srcH 的中间图。 */
    const horizontal = Buffer.alloc(drawW * srcH * 3);
    for (let row = 0; row < srcH; row += 1) {
        const line = source.readRow(row);
        const base = row * drawW * 3;
        for (let index = 0; index < drawW; index += 1) {
            const { start, weights } = xWeights[index];
            let r = 0;
            let g = 0;
            let b = 0;
            for (let k = 0; k < weights.length; k += 1) {
                const weight = weights[k];
                const offset = (start + k) * 3;
                r += line[offset] * weight;
                g += line[offset + 1] * weight;
                b += line[offset + 2] * weight;
            }
            const target = base + index * 3;
            horizontal[target] = r + 0.5;
            horizontal[target + 1] = g + 0.5;
            horizontal[target + 2] = b + 0.5;
        }
    }

    /** 第二遍：纵向重采样，直接写进目标画布。 */
    const rowStride = drawW * 3;
    for (let index = 0; index < drawH; index += 1) {
        const { start, weights } = yWeights[index];
        const targetRow = ((dstY + index) * dstW + dstX) * channels;
        if (weights.length === 1) {
            const offset = (start * drawW) * 3;
            for (let column = 0; column < drawW; column += 1) {
                const from = offset + column * 3;
                const to = targetRow + column * channels;
                dst[to] = horizontal[from];
                dst[to + 1] = horizontal[from + 1];
                dst[to + 2] = horizontal[from + 2];
                if (channels === 4) dst[to + 3] = 255;
            }
            continue;
        }
        for (let column = 0; column < drawW; column += 1) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let k = 0; k < weights.length; k += 1) {
                const weight = weights[k];
                const from = (start + k) * rowStride + column * 3;
                r += horizontal[from] * weight;
                g += horizontal[from + 1] * weight;
                b += horizontal[from + 2] * weight;
            }
            const to = targetRow + column * channels;
            dst[to] = r + 0.5;
            dst[to + 1] = g + 0.5;
            dst[to + 2] = b + 0.5;
            if (channels === 4) dst[to + 3] = 255;
        }
    }
}

/**
 * 画裁切标记：每个格子的四角画一个小 L（0.5 pt 线宽，长度 10 pt）。
 * @param options.canvas / sheetW / sheetH / cells / dpi。
 */
function drawCropMarks(options) {
    const { canvas, sheetW, sheetH, cells, dpi } = options;
    const channels = options.channels ?? 3;
    const thickness = Math.max(1, Math.round((0.5 * dpi) / 72));
    const length = Math.round((10 * dpi) / 72);
    const setPixel = (x, y) => {
        if (x < 0 || y < 0 || x >= sheetW || y >= sheetH) return;
        const offset = (y * sheetW + x) * channels;
        canvas[offset] = 0;
        canvas[offset + 1] = 0;
        canvas[offset + 2] = 0;
        if (channels === 4) canvas[offset + 3] = 255;
    };
    const line = (x0, y0, x1, y1) => {
        const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
        for (let step = 0; step <= steps; step += 1) {
            const x = Math.round(x0 + ((x1 - x0) * step) / Math.max(1, steps));
            const y = Math.round(y0 + ((y1 - y0) * step) / Math.max(1, steps));
            for (let t = 0; t < thickness; t += 1) {
                setPixel(x + t, y);
                setPixel(x, y + t);
            }
        }
    };
    for (const cell of cells) {
        /** cell.* 是「点」，这里换成像素，别拿着 pt 当 px 画。 */
        const left = paper.ptToPx(cell.cellX, dpi);
        const top = paper.ptToPx(cell.cellY, dpi);
        const right = paper.ptToPx(cell.cellX + cell.cellW, dpi);
        const bottom = paper.ptToPx(cell.cellY + cell.cellH, dpi);
        const corners = [
            [left, top, 1, 1],
            [right, top, -1, 1],
            [left, bottom, 1, -1],
            [right, bottom, -1, -1]
        ];
        for (const [x, y, dx, dy] of corners) {
            line(x, y, x + dx * length, y);
            line(x, y, x, y + dy * length);
        }
    }
}

/**
 * 把一块像素缓冲按批写成 PNG。
 * @param canvas 像素。
 * @param width / height / channels。
 * @param outPath 输出。
 * @param options.level 压缩级别。
 * @param options.onProgress 进度回调（0–1）。
 * @param options.signal 取消信号。
 * @returns {Promise<number>} 写出的字节数。
 */
async function writeCanvasPng(canvas, width, height, channels, outPath, options = {}) {
    const colorType = channels === 4 ? 6 : 2;
    const writer = new PngWriter({ width, height, colorType, level: options.level ?? 6 }, outPath);
    await writer.start();
    for (let row = 0; row < height; row += ROW_BATCH) {
        throwIfAborted(options.signal);
        const count = Math.min(ROW_BATCH, height - row);
        await writer.writeRows(canvas.subarray(row * width * channels, (row + count) * width * channels), count);
        if (typeof options.onProgress === 'function' && row % (ROW_BATCH * 8) === 0) {
            options.onProgress(row / height);
        }
    }
    const bytes = await writer.end();
    if (typeof options.onProgress === 'function') options.onProgress(1);
    return bytes;
}

/**
 * 长图合并：所有页竖着摞成一张 PNG（流式写）。
 *
 * @param options.files PPM 文件路径（按页序）。
 * @param options.dpi 渲染分辨率。
 * @param options.gapMm 页间缝。
 * @param options.marginMm 四周留白。
 * @param options.background 背景。
 * @param options.outPath 输出 PNG。
 * @param options.onProgress 进度。
 * @param options.signal 取消信号。
 * @returns {Promise<object>} 结果摘要。
 */
async function composeLong(options) {
    const dpi = options.dpi;
    const background = options.background ?? 'white';
    const channels = background === 'transparent' ? 4 : 3;
    const sizes = options.files.map(pnmPixelSize);
    const pageSizes = sizes.map((size) => ({
        w: paper.pxToPt(size.width, dpi),
        h: paper.pxToPt(size.height, dpi)
    }));
    const plan = paper.planLong({
        pages: pageSizes,
        gapMm: options.gapMm ?? 0,
        marginMm: options.marginMm ?? 0
    });
    const sheetW = Math.max(1, Math.round(paper.ptToPx(plan.widthPt, dpi)));
    const sheetH = Math.max(1, Math.round(paper.ptToPx(plan.heightPt, dpi)));
    if (sheetW * sheetH > LONG_PIXEL_LIMIT) {
        const error = new Error(
            `长图太大（${sheetW} × ${sheetH} px ≈ ${Math.round((sheetW * sheetH) / 1e6)} M 像素）。`
            + '把 dpi 调低一点，或者分成两次导出。'
        );
        error.code = 'too-large';
        throw error;
    }

    const writer = new PngWriter({ width: sheetW, height: sheetH, colorType: channels === 4 ? 6 : 2, level: options.level ?? 6 }, options.outPath);
    await writer.start();
    const blank = backgroundRow(sheetW, background, channels);
    let currentRow = 0;
    let finished = 0;

    /** 写 n 行纯背景。 */
    const writeBlank = async (count) => {
        for (let done = 0; done < count; done += ROW_BATCH) {
            const batch = Math.min(ROW_BATCH, count - done);
            const buffer = Buffer.alloc(batch * sheetW * channels);
            for (let row = 0; row < batch; row += 1) blank.copy(buffer, row * sheetW * channels);
            await writer.writeRows(buffer, batch);
        }
        currentRow += count;
    };

    for (let index = 0; index < options.files.length; index += 1) {
        throwIfAborted(options.signal);
        const file = options.files[index];
        const size = sizes[index];
        const placement = plan.offsets[index];
        const targetY = Math.round(paper.ptToPx(placement.y, dpi));
        const targetX = Math.round(paper.ptToPx(placement.x, dpi));
        const drawW = Math.min(sheetW - targetX, Math.max(1, Math.round(paper.ptToPx(placement.w, dpi))));
        const drawH = Math.max(1, Math.round(paper.ptToPx(placement.h, dpi)));

        /** 页与页之间的缝 + 上边距。 */
        if (targetY > currentRow) await writeBlank(targetY - currentRow);

        const reader = openPnm(file);
        try {
            /** 一页可能比画布窄（混排），左右用背景补。 */
            for (let row = 0; row < drawH; row += ROW_BATCH) {
                throwIfAborted(options.signal);
                const count = Math.min(ROW_BATCH, drawH - row);
                const buffer = Buffer.alloc(count * sheetW * channels);
                for (let line = 0; line < count; line += 1) blank.copy(buffer, line * sheetW * channels);
                const sourceRows = reader.readRows(row, count);
                const copyW = Math.min(drawW, size.width);
                for (let line = 0; line < count; line += 1) {
                    const targetOffset = (line * sheetW + targetX) * channels;
                    const sourceOffset = line * size.width * 3;
                    if (channels === 3) {
                        sourceRows.copy(buffer, targetOffset, sourceOffset, sourceOffset + copyW * 3);
                    } else {
                        for (let column = 0; column < copyW; column += 1) {
                            const from = sourceOffset + column * 3;
                            const to = targetOffset + column * 4;
                            buffer[to] = sourceRows[from];
                            buffer[to + 1] = sourceRows[from + 1];
                            buffer[to + 2] = sourceRows[from + 2];
                            buffer[to + 3] = 255;
                        }
                    }
                }
                await writer.writeRows(buffer, count);
                currentRow += count;
            }
        } finally {
            reader.close();
        }

        finished += 1;
        if (typeof options.onProgress === 'function') options.onProgress(finished / options.files.length);
    }

    /** 底部留白。 */
    if (currentRow < sheetH) await writeBlank(sheetH - currentRow);
    const bytes = await writer.end();

    return {
        mode: 'long',
        outPath: options.outPath,
        width: sheetW,
        height: sheetH,
        bytes,
        pages: options.files.length,
        gapMm: options.gapMm ?? 0,
        marginMm: options.marginMm ?? 0,
        background
    };
}

/**
 * 纸张拼接：n 合 1 拼到一张纸上（可选裁切标记）。
 *
 * @param options.files PPM 文件路径（按页序）。
 * @param options.dpi 渲染分辨率。
 * @param options.cols / options.rows 格子行列。
 * @param options.target 'auto' 或纸名。
 * @param options.orientation 'auto'|'portrait'|'landscape'。
 * @param options.marginMm / options.gutterMm 留白与缝。
 * @param options.cropMarks 是否画裁切标记。
 * @param options.background 背景。
 * @param options.outPath 输出 PNG。
 * @param options.onProgress / options.signal。
 * @returns {Promise<object>} 结果摘要。
 */
async function composeSheet(options) {
    const dpi = options.dpi;
    const background = options.background ?? 'white';
    const channels = background === 'transparent' ? 4 : 3;
    const sizes = options.files.map(pnmPixelSize);
    const pageSizes = sizes.map((size) => ({
        w: paper.pxToPt(size.width, dpi),
        h: paper.pxToPt(size.height, dpi)
    }));
    const plan = paper.planSheet({
        pages: pageSizes,
        cols: options.cols,
        rows: options.rows,
        target: options.target ?? 'auto',
        orientation: options.orientation ?? 'auto',
        marginMm: options.marginMm ?? 0,
        gutterMm: options.gutterMm ?? 0,
        shrinkToFit: options.shrinkToFit !== false
    });
    const sheetW = Math.max(1, Math.round(paper.ptToPx(plan.sheet.wPt, dpi)));
    const sheetH = Math.max(1, Math.round(paper.ptToPx(plan.sheet.hPt, dpi)));
    if (sheetW * sheetH > SHEET_PIXEL_LIMIT) {
        const error = new Error(
            `这一版的画布太大了（${sheetW} × ${sheetH} px ≈ ${Math.round((sheetW * sheetH) / 1e6)} M 像素）。`
            + '把 dpi 降到 200 左右，或者把目标纸调小（4 合 1 → 2 合 1）。'
        );
        error.code = 'too-large';
        throw error;
    }

    const canvas = Buffer.alloc(sheetW * sheetH * channels);
    const pixel = backgroundPixel(background, channels);
    if (pixel.every((value) => value === pixel[0])) {
        canvas.fill(pixel[0]);
    } else {
        for (let offset = 0; offset < canvas.length; offset += channels) {
            for (let channel = 0; channel < channels; channel += 1) canvas[offset + channel] = pixel[channel];
        }
    }

    for (let index = 0; index < options.files.length; index += 1) {
        throwIfAborted(options.signal);
        const cell = plan.cells[index];
        if (cell === undefined) break;
        /**
         * 每页按**自己的长宽比**放进格子里居中，而不是硬塞进「最大页的那个框」：
         * 一份 PDF 里混着 A4、A5、16:9 幻灯片时，后者不会被拉变形。
         * 同一批页尺寸相同时，这个结果和 planSheet 算出来的 scale 完全一致
         * （A4 → A3 就是 1:1，一格不用算）。
         */
        const pageW = pageSizes[index].w;
        const pageH = pageSizes[index].h;
        const fit = Math.min(1, Math.min(cell.cellW / pageW, cell.cellH / pageH));
        const drawWpt = pageW * fit;
        const drawHpt = pageH * fit;
        const drawXpt = cell.cellX + (cell.cellW - drawWpt) / 2;
        const drawYpt = cell.cellY + (cell.cellH - drawHpt) / 2;
        const reader = openPnm(options.files[index]);
        try {
            blitScaled({
                source: reader,
                srcW: sizes[index].width,
                srcH: sizes[index].height,
                dst: canvas,
                dstW: sheetW,
                dstX: Math.max(0, Math.round(paper.ptToPx(drawXpt, dpi))),
                dstY: Math.max(0, Math.round(paper.ptToPx(drawYpt, dpi))),
                drawW: Math.max(1, Math.round(paper.ptToPx(drawWpt, dpi))),
                drawH: Math.max(1, Math.round(paper.ptToPx(drawHpt, dpi))),
                channels
            });
        } finally {
            reader.close();
        }
        if (typeof options.onProgress === 'function') options.onProgress(((index + 1) / options.files.length) * 0.9);
    }

    if (options.cropMarks === true) {
        drawCropMarks({ canvas, sheetW, sheetH, cells: plan.cells, dpi, channels });
    }

    const bytes = await writeCanvasPng(canvas, sheetW, sheetH, channels, options.outPath, {
        level: options.level,
        signal: options.signal,
        onProgress: (ratio) => {
            if (typeof options.onProgress === 'function') options.onProgress(0.9 + ratio * 0.1);
        }
    });

    return {
        mode: 'sheet',
        outPath: options.outPath,
        width: sheetW,
        height: sheetH,
        bytes,
        pages: options.files.length,
        sheet: plan.sheet,
        scale: plan.scale,
        note: plan.note,
        sourcePaper: plan.sourcePaper,
        cols: options.cols,
        rows: options.rows,
        background
    };
}

/**
 * 预览用：把一张已经生成的 PNG/像素缩到指定长边以内（读 PPM 更省事，所以预览直接
 * 由合成流程按低 dpi 再跑一遍，这里只保留一个「按比例算预览 dpi」的小工具）。
 *
 * @param options.totalPt 未缩放的长度（点）。
 * @param options.maxPx 预览允许的最大像素。
 * @param options.baseDpi 正常导出的 dpi。
 * @returns {number} 预览 dpi。
 */
function previewDpi(options) {
    const { totalPt, maxPx, baseDpi } = options;
    if (!(totalPt > 0)) return baseDpi;
    const dpi = (maxPx * 72) / totalPt;
    return Math.max(4, Math.min(baseDpi, Math.floor(dpi)));
}

module.exports = {
    CancelledError,
    throwIfAborted,
    backgroundRow,
    blitScaled,
    buildWeights,
    drawCropMarks,
    writeCanvasPng,
    composeLong,
    composeSheet,
    pnmPixelSize,
    previewDpi,
    ROW_BATCH,
    LONG_PIXEL_LIMIT,
    SHEET_PIXEL_LIMIT
};
