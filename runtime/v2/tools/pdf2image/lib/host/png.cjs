'use strict';

/**
 * 自己写 PNG 编码器（流式）。
 *
 * 为什么要自己写：逐页导出可以直接让 gs 出 PNG，但「长图合并」和「纸张拼接」
 * 必须把多页像素拼到一张画布上再出图 —— 而 gs 走的是 PDF 页面（有 200 英寸
 * 边长上限），几百页的长图根本放不下。Node 自带 zlib，写 PNG 只差 CRC32 和
 * 滤波两件小事，于是这里自己实现：
 *
 *   - 流式：按行写、按批压缩，内存只跟「一批行」有关，20000 px 高的长图也不炸；
 *   - 自适应滤波：每行在 None / Sub / Up / Average / Paeth 里挑「绝对值和最小」
 *     的那个（PNG 规范推荐的经验法则），白底文档页普遍选 Up，压缩率能差好几倍；
 *   - 只做 RGB / RGBA / 灰度，8 bit。
 */

const zlib = require('node:zlib');
const fs = require('node:fs');

/** CRC32 查表（PNG 每个 chunk 都要）。 */
const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

/**
 * 算一段字节的 CRC32。
 * @param buffer 字节。
 * @param start 起点。
 * @param end 终点（不含）。
 * @returns {number} CRC（无符号 32 位）。
 */
function crc32(buffer, start = 0, end = buffer.length) {
    let crc = -1;
    for (let index = start; index < end; index += 1) {
        crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ -1) >>> 0;
}

/** 每个颜色类型对应的通道数。 */
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/**
 * 拼一个 PNG chunk。
 * @param type 4 字节类型（如 'IDAT'）。
 * @param data 数据。
 * @returns {Buffer} 完整 chunk。
 */
function chunk(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crcInput = Buffer.concat([head.subarray(4, 8), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([head, data, tail]);
}

/**
 * 给一行挑滤波方式并写入输出缓冲。
 *
 * 启发式：对每种候选滤波求滤波后字节的「绝对值之和」（字节按有符号看），取最小。
 *
 * @param out 输出缓冲（已含滤波字节位）。
 * @param offset 该行在 out 里的起点（offset 处写滤波类型，offset+1 起写数据）。
 * @param row 原始行。
 * @param previous 上一行（无则 null）。
 * @param bytesPerPixel 每像素字节数。
 * @param candidates 候选滤波类型。
 * @returns {number} 选中的滤波类型。
 */
function filterRow(out, offset, row, previous, bytesPerPixel, candidates) {
    const length = row.length;
    let best = 0;
    let bestScore = Infinity;
    const scratch = Buffer.alloc(length);
    for (const type of candidates) {
        let score = 0;
        for (let index = 0; index < length; index += 1) {
            const raw = row[index];
            const left = index >= bytesPerPixel ? row[index - bytesPerPixel] : 0;
            const up = previous === null ? 0 : previous[index];
            const upLeft = previous === null || index < bytesPerPixel ? 0 : previous[index - bytesPerPixel];
            let value;
            switch (type) {
                case 0: value = raw; break;
                case 1: value = raw - left; break;
                case 2: value = raw - up; break;
                case 3: value = raw - ((left + up) >> 1); break;
                default: {
                    /** Paeth 预测器。 */
                    const p = left + up - upLeft;
                    const pa = Math.abs(p - left);
                    const pb = Math.abs(p - up);
                    const pc = Math.abs(p - upLeft);
                    const predictor = pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft);
                    value = raw - predictor;
                    break;
                }
            }
            value &= 0xff;
            scratch[index] = value;
            score += value < 128 ? value : 256 - value;
        }
        if (score < bestScore) {
            bestScore = score;
            best = type;
            out[offset] = type;
            scratch.copy(out, offset + 1);
        }
    }
    return best;
}

/** 默认的滤波候选（0=None 1=Sub 2=Up 3=Average 4=Paeth）。 */
const DEFAULT_FILTERS = [0, 1, 2, 3, 4];

/**
 * 把一整块像素按行滤波，产出「每行前面带滤波字节」的字节流。
 * @param rgb 像素数据。
 * @param width 宽。
 * @param height 高。
 * @param colorType 颜色类型。
 * @param candidates 候选滤波。
 * @returns {Buffer} 滤波后的字节流。
 */
function filterImage(rgb, width, height, colorType, candidates = DEFAULT_FILTERS) {
    const channels = CHANNELS[colorType];
    const stride = width * channels;
    const out = Buffer.alloc(height * (stride + 1));
    for (let row = 0; row < height; row += 1) {
        const source = rgb.subarray(row * stride, (row + 1) * stride);
        const previous = row === 0 ? null : rgb.subarray((row - 1) * stride, row * stride);
        filterRow(out, row * (stride + 1), source, previous, channels, candidates);
    }
    return out;
}

/**
 * 一次性编码一张小图（导出预览、测试用）。
 * @param options.width / height / rgb 像素 / colorType / level / filters。
 * @returns {Buffer} PNG 字节。
 */
function encodePngBuffer(options) {
    const { width, height, rgb } = options;
    const colorType = options.colorType ?? 2;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
        throw new Error(`PNG 尺寸非法：${width}×${height}`);
    }
    if (rgb.length !== width * height * CHANNELS[colorType]) {
        throw new Error(`PNG 像素长度不匹配：期望 ${width * height * CHANNELS[colorType]}，实际 ${rgb.length}`);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType;
    const filtered = filterImage(rgb, width, height, colorType, options.filters);
    const idat = zlib.deflateSync(filtered, { level: options.level ?? 6 });
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0))
    ]);
}

/**
 * 流式 PNG 写入器：按行喂像素，边压边写。
 */
class PngWriter {
    /**
     * @param options.width / height / colorType / level / filters。
     * @param target 目标：文件路径或可写流。
     */
    constructor(options, target) {
        this.width = options.width;
        this.height = options.height;
        this.colorType = options.colorType ?? 2;
        this.channels = CHANNELS[this.colorType];
        this.stride = this.width * this.channels;
        this.filters = options.filters ?? DEFAULT_FILTERS;
        this.level = options.level ?? 6;
        this.written = 0;
        this.bytesWritten = 0;
        this.stream = typeof target === 'string' ? fs.createWriteStream(target) : target;
        this.deflate = zlib.createDeflate({ level: this.level });
        this.pending = [];
        this.failure = null;
        this.ended = false;
        /** deflate 吐出来的每一块直接变成一个 IDAT（PNG 允许多个 IDAT 串联）。 */
        this.deflate.on('data', (data) => {
            this.pending.push(chunk('IDAT', data));
        });
        this.deflate.on('error', (error) => {
            this.failure = error;
        });
    }

    /** 写入签名与 IHDR。 */
    async start() {
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(this.width, 0);
        ihdr.writeUInt32BE(this.height, 4);
        ihdr[8] = 8;
        ihdr[9] = this.colorType;
        await this.write(Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            chunk('IHDR', ihdr)
        ]));
        return this;
    }

    /**
     * 写一块字节到目标流（处理背压）。
     * @param buffer 字节。
     */
    async write(buffer) {
        if (this.failure !== null) throw this.failure;
        this.bytesWritten += buffer.length;
        if (!this.stream.write(buffer)) {
            await new Promise((resolve, reject) => {
                const onDrain = () => {
                    this.stream.off('error', onError);
                    resolve();
                };
                const onError = (error) => {
                    this.stream.off('drain', onDrain);
                    reject(error);
                };
                this.stream.once('drain', onDrain);
                this.stream.once('error', onError);
            });
        }
    }

    /** 把已经产生的 IDAT 刷到目标流。 */
    async flushPending() {
        if (this.pending.length === 0) return;
        const batch = this.pending;
        this.pending = [];
        for (const item of batch) await this.write(item);
    }

    /**
     * 写若干行像素。
     * @param rgb RGB 字节（长度 = 行数 × 宽 × 通道）。
     * @param rowCount 行数（默认按 buffer 长度推）。
     */
    async writeRows(rgb, rowCount = Math.floor(rgb.length / this.stride)) {
        if (this.ended) throw new Error('PNG 已经写完了');
        if (this.written + rowCount > this.height) throw new Error('写入的行数超过了 PNG 高度');
        const filtered = filterImage(rgb, this.width, rowCount, this.colorType, this.filters);
        this.written += rowCount;
        await new Promise((resolve, reject) => {
            const onError = (error) => reject(error);
            this.deflate.once('error', onError);
            const ok = this.deflate.write(filtered, () => {
                this.deflate.off('error', onError);
                resolve();
            });
            if (!ok) {
                /** 背压由 deflate 的缓冲承担，等它的回调即可。 */
            }
        });
        await this.flushPending();
    }

    /** 收尾：flush、写 IEND、关闭流。 */
    async end() {
        if (this.ended) return this.bytesWritten;
        this.ended = true;
        if (this.written !== this.height) {
            throw new Error(`PNG 行数不足：写了 ${this.written} / ${this.height}`);
        }
        await new Promise((resolve, reject) => {
            this.deflate.once('end', resolve);
            this.deflate.once('error', reject);
            this.deflate.end();
        });
        await this.flushPending();
        if (this.failure !== null) throw this.failure;
        await this.write(chunk('IEND', Buffer.alloc(0)));
        await new Promise((resolve, reject) => {
            this.stream.once('error', reject);
            this.stream.end(resolve);
        });
        return this.bytesWritten;
    }
}

module.exports = {
    PngWriter,
    encodePngBuffer,
    filterImage,
    filterRow,
    crc32,
    chunk,
    CHANNELS,
    DEFAULT_FILTERS
};
