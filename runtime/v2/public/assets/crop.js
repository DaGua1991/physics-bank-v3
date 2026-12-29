'use strict';

/**
 * 浏览器侧裁切：把原图上的一块裁成 PNG（data URL）。
 *
 * **为什么裁切必须在浏览器做**：宿主半边是 Node，没有任何图像库（我们刻意没装 sharp，
 * 需求文档原本要装的 PIL 也不在插件这一侧）。而用户在图上画的框本来就在浏览器里，
 * 顺手用 canvas 裁掉，宿主只负责"收字节、落盘、读 PNG 头拿真实尺寸"。
 *
 * 同源图片不会污染 canvas，所以 toDataURL 能正常工作。
 */

/** 同一张原图反复裁时复用解码结果（每次换图只解码一次）。 */
const decoded = new Map();

/**
 * 取一张已解码的图（按 src 缓存）。
 * @param src 图片地址。
 * @returns {Promise<HTMLImageElement>}
 */
function loadImage(src, { cache = true } = {}) {
    if (cache && decoded.has(src)) return decoded.get(src);

    const promise = new Promise((resolve, reject) => {
        if (typeof Image === 'undefined') {
            reject(new Error('当前环境没有 Image'));
            return;
        }
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('原图加载失败'));
        image.src = src;
    });

    if (cache) {
        decoded.set(src, promise);
        promise.catch(() => decoded.delete(src)); // 失败就别把坏结果缓存住
    }
    return promise;
}

/**
 * 裁一块并转成 PNG data URL。
 * @param src 原图地址。
 * @param box 原图像素矩形 `{x, y, width, height}`。
 * @returns {Promise<string>} `data:image/png;base64,…`
 */
async function cropToDataUrl(src, box) {
    const image = await loadImage(src);

    const width = Math.max(1, Math.round(Number(box?.width) || 0));
    const height = Math.max(1, Math.round(Number(box?.height) || 0));
    const x = Math.max(0, Math.round(Number(box?.x) || 0));
    const y = Math.max(0, Math.round(Number(box?.y) || 0));

    if (typeof document === 'undefined') throw new Error('当前环境没有 document');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (context === null || context === undefined) throw new Error('拿不到 2D 上下文');

    // 白底：截图多为不透明，但万一有透明通道，白底比黑底更接近纸面观感。
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, x, y, width, height, 0, 0, width, height);

    return canvas.toDataURL('image/png');
}

/**
 * 把整张图放大若干倍（增强识别用）。
 *
 * 小图直接送模型时，小字与上下标容易识别错；放大之后模型看到的笔画更多。
 * 与裁切同理，这一步也必须在浏览器做（宿主没有图像库）。
 *
 * @param src 原图地址。
 * @param factor 放大倍数（默认 2）。
 * @param maxEdge 长边上限，避免把巨图放大到爆内存（默认 2600）。
 * @returns {Promise<{dataUrl: string, width: number, height: number}>}
 */
async function upscaleToDataUrl(src, factor = 2, maxEdge = 2600) {
    const image = await loadImage(src);
    const scale = Math.max(1, Number(factor) || 1);
    const naturalWidth = image.naturalWidth || image.width || 1;
    const naturalHeight = image.naturalHeight || image.height || 1;

    // 长边封顶：放大是为了看清笔画，不是为了把内存撑爆
    const limited = Math.min(scale, maxEdge / Math.max(naturalWidth, naturalHeight));
    const applied = Math.max(1, limited);
    const width = Math.max(1, Math.round(naturalWidth * applied));
    const height = Math.max(1, Math.round(naturalHeight * applied));

    if (typeof document === 'undefined') throw new Error('当前环境没有 document');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (context === null || context === undefined) throw new Error('拿不到 2D 上下文');

    context.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in context) context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

/**
 * 求"去掉空白边"后的包围盒——**纯函数**，只吃 RGBA 数据，所以能在单测里用合成缓冲跑。
 *
 * 算法继承自 `word2LaTex.html` 的 `cropImage()`（用户指定只用它的裁剪算法）：
 *
 *   1. **估背景色**：采样四边（`borderWidth = min(10, 短边 × 10%)`，横向步长 10px），
 *      只取非透明像素求均值；一个样本都没有时按白色处理；
 *   2. **找内容包围盒**：全图扫描，`alpha > 0 且 三通道差之和 > threshold` 记为内容；
 *   3. 一个内容像素都没有 → 返回 `null`（调用方保持原图）；
 *   4. 包围盒与原图一样大 → 也返回 `null`（没什么可修的，免得白跑一遍 canvas）。
 *
 * @param data RGBA 数据（`Uint8ClampedArray` 或普通数组）。
 * @param width 宽。
 * @param height 高。
 * @param options.threshold 颜色差异阈值（三通道差之和，原算法 30）。
 * @param options.padding 修完再向外留几像素（默认 0 = 与算法一致；留一点可避免削掉抗锯齿边）。
 * @param options.sampleStep 背景采样步长（原算法 10）。
 * @returns {{x: number, y: number, width: number, height: number}|null}
 */
function trimBoxFromRgba(data, width, height, options = {}) {
    const w = Math.max(0, Math.floor(Number(width) || 0));
    const h = Math.max(0, Math.floor(Number(height) || 0));
    if (w === 0 || h === 0 || data === null || data === undefined) return null;

    const threshold = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 30;
    const padding = Math.max(0, Math.floor(Number(options.padding) || 0));
    const sampleStep = Math.max(1, Math.floor(Number(options.sampleStep) || 10));
    const borderWidth = Math.min(
        Number.isFinite(Number(options.borderMax)) ? Number(options.borderMax) : 10,
        Math.floor(Math.min(w, h) * (Number.isFinite(Number(options.borderRatio)) ? Number(options.borderRatio) : 0.1))
    );

    // —— 1. 估背景色 ——
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let samples = 0;
    const take = (x, y) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const index = (y * w + x) * 4;
        if (data[index + 3] === 0) return;
        sumR += data[index];
        sumG += data[index + 1];
        sumB += data[index + 2];
        samples += 1;
    };
    for (let x = 0; x < w; x += sampleStep) {
        for (let y = 0; y < borderWidth; y += 1) take(x, y);
        for (let y = Math.max(0, h - borderWidth); y < h; y += 1) take(x, y);
    }
    for (let y = 0; y < h; y += sampleStep) {
        for (let x = 0; x < borderWidth; x += 1) take(x, y);
        for (let x = Math.max(0, w - borderWidth); x < w; x += 1) take(x, y);
    }
    const background = samples === 0
        ? { r: 255, g: 255, b: 255 }
        : { r: Math.round(sumR / samples), g: Math.round(sumG / samples), b: Math.round(sumB / samples) };

    // —— 2. 找内容包围盒 ——
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
            const index = (y * w + x) * 4;
            if (data[index + 3] === 0) continue;
            const diff = Math.abs(data[index] - background.r)
                + Math.abs(data[index + 1] - background.g)
                + Math.abs(data[index + 2] - background.b);
            if (diff <= threshold) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    if (maxX < minX || maxY < minY) return null;

    // —— 3. 外扩 padding 并夹取 ——
    const x = Math.max(0, minX - padding);
    const y = Math.max(0, minY - padding);
    const right = Math.min(w - 1, maxX + padding);
    const bottom = Math.min(h - 1, maxY + padding);
    const box = { x, y, width: right - x + 1, height: bottom - y + 1 };

    // 4. 本来就贴满 → 没什么可修的
    if (box.x === 0 && box.y === 0 && box.width === w && box.height === h) return null;
    return box;
}

/**
 * 对一张图（data URL）做"修剪空白边"。
 *
 * @param src 图片地址（通常是刚裁好的 data URL）。
 * @param options 透传给 `trimBoxFromRgba`（threshold / padding / sampleStep）。
 * @returns {Promise<{trimmed: boolean, dataUrl: string, box: object|null, width: number, height: number}>}
 *   `trimmed: false` 表示没有可修的白边（返回原图数据）。
 */
async function trimToDataUrl(src, options = {}) {
    const image = await loadImage(src, { cache: false });
    const width = image.naturalWidth || image.width || 0;
    const height = image.naturalHeight || image.height || 0;
    if (width === 0 || height === 0) return { trimmed: false, dataUrl: src, box: null, width, height };
    if (typeof document === 'undefined') throw new Error('当前环境没有 document');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (context === null || context === undefined) throw new Error('拿不到 2D 上下文');
    context.drawImage(image, 0, 0);

    const imageData = context.getImageData(0, 0, width, height);
    const box = trimBoxFromRgba(imageData.data, width, height, options);
    if (box === null) return { trimmed: false, dataUrl: src, box: null, width, height };

    const out = document.createElement('canvas');
    out.width = box.width;
    out.height = box.height;
    const outContext = out.getContext('2d');
    if (outContext === null || outContext === undefined) throw new Error('拿不到 2D 上下文');
    outContext.fillStyle = '#ffffff';
    outContext.fillRect(0, 0, box.width, box.height);
    outContext.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);

    return { trimmed: true, dataUrl: out.toDataURL('image/png'), box, width: box.width, height: box.height };
}

/** 丢掉解码缓存（换了原图之后调用）。 */
function forget(src) {
    if (src === undefined) decoded.clear();
    else decoded.delete(src);
}

window.PhysicsCrop = { cropToDataUrl, upscaleToDataUrl, trimBoxFromRgba, trimToDataUrl, loadImage, forget };
