'use strict';

/**
 * 极简 PNM（PPM / PGM）读写：Ghostscript 的 `ppmraw` / `pgmraw` 设备输出的就是它。
 *
 * 为什么用 PNM 而不是直接用 gs 的 PNG：拼版和长图要把**多页像素**拼到一张画布上，
 * 必须能逐行访问原始像素；PNG 要先解压再反滤波，多一道工序。PNM 的头只有几个
 * 数字，之后就是裸 RGB，按行读、按行写，内存只跟「一行」和「一页」有关。
 *
 * 支持：P6（RGB）/ P5（灰度）、maxval ≤ 65535（16 bit 自动降到 8 bit）、
 * 头里带 `#` 注释（Ghostscript 就会写一行注释）。
 */

const fs = require('node:fs');

/** 读头部时最多看这么多字节（头里可能有注释）。 */
const HEADER_SCAN_BYTES = 4096;

/**
 * 解析 PNM 头。
 * @param buffer 文件开头的字节。
 * @returns {{magic: string, width: number, height: number, maxval: number, channels: number, headerLength: number}} 头信息。
 */
function parseHeader(buffer) {
    let index = 0;
    const length = buffer.length;

    /** 跳过空白与注释。 */
    const skip = () => {
        for (;;) {
            while (index < length && /\s/.test(String.fromCharCode(buffer[index]))) index += 1;
            if (index < length && buffer[index] === 0x23) {
                while (index < length && buffer[index] !== 0x0a) index += 1;
                continue;
            }
            return;
        }
    };

    /** 读一个十进制整数 token。 */
    const token = () => {
        skip();
        const start = index;
        while (index < length && buffer[index] >= 0x30 && buffer[index] <= 0x39) index += 1;
        if (index === start) throw new Error('PNM 头损坏：期望一个数字');
        return Number(buffer.slice(start, index).toString('latin1'));
    };

    skip();
    if (length < 2 || buffer[0] !== 0x50) throw new Error('不是 PNM 文件');
    const magic = String.fromCharCode(buffer[0], buffer[1]);
    index = 2;
    if (magic !== 'P6' && magic !== 'P5') throw new Error(`不支持的 PNM 类型 ${magic}（只支持 P6/P5）`);
    const width = token();
    const height = token();
    const maxval = token();
    /** 头后面必须恰好跟一个空白字符。 */
    if (index >= length || !/\s/.test(String.fromCharCode(buffer[index]))) {
        throw new Error('PNM 头损坏：maxval 后缺少空白');
    }
    index += 1;
    return {
        magic,
        width,
        height,
        maxval,
        channels: magic === 'P6' ? 3 : 1,
        headerLength: index
    };
}

/**
 * 打开一个 PNM 文件，拿到逐行读取能力。
 * @param filePath 文件路径。
 * @returns {{path: string, fd: number, header: object, dataOffset: number, bytesPerRow: number, bytesPerSample: number, readRows: Function, readRow: Function, close: Function}} 读取器。
 */
function openPnm(filePath) {
    const fd = fs.openSync(filePath, 'r');
    const probe = Buffer.alloc(HEADER_SCAN_BYTES);
    const read = fs.readSync(fd, probe, 0, HEADER_SCAN_BYTES, 0);
    const header = parseHeader(probe.subarray(0, read));
    const bytesPerSample = header.maxval > 255 ? 2 : 1;
    const bytesPerRow = header.width * header.channels * bytesPerSample;
    const dataOffset = header.headerLength;

    /**
     * 读若干行原始样本。
     * @param startRow 起始行（0 起）。
     * @param rowCount 行数。
     * @returns {Buffer} 原始样本（未降位）。
     */
    const readRawRows = (startRow, rowCount) => {
        const count = Math.max(0, Math.min(rowCount, header.height - startRow));
        if (count === 0) return Buffer.alloc(0);
        const buffer = Buffer.alloc(count * bytesPerRow);
        let filled = 0;
        while (filled < buffer.length) {
            const got = fs.readSync(fd, buffer, filled, buffer.length - filled, dataOffset + startRow * bytesPerRow + filled);
            if (got <= 0) break;
            filled += got;
        }
        return filled === buffer.length ? buffer : buffer.subarray(0, filled);
    };

    /**
     * 读若干行，统一转成 8 bit RGB（灰度会复制成三通道）。
     * @param startRow 起始行（0 起）。
     * @param rowCount 行数。
     * @returns {Buffer} RGB 字节。
     */
    const readRows = (startRow, rowCount) => {
        const raw = readRawRows(startRow, rowCount);
        const rows = Math.floor(raw.length / bytesPerRow);
        const out = Buffer.alloc(rows * header.width * 3);
        if (bytesPerSample === 1 && header.channels === 3) {
            raw.copy(out, 0, 0, rows * bytesPerRow);
            return out;
        }
        const scale = bytesPerSample === 2 ? 1 / 257 : 1;
        for (let row = 0; row < rows; row += 1) {
            for (let column = 0; column < header.width; column += 1) {
                const source = row * bytesPerRow + column * header.channels * bytesPerSample;
                const target = (row * header.width + column) * 3;
                if (header.channels === 3) {
                    out[target] = raw[source] * scale;
                    out[target + 1] = (bytesPerSample === 2 ? raw[source + 2] : raw[source + 1]) * scale;
                    out[target + 2] = (bytesPerSample === 2 ? raw[source + 4] : raw[source + 2]) * scale;
                } else {
                    const value = raw[source] * scale;
                    out[target] = value;
                    out[target + 1] = value;
                    out[target + 2] = value;
                }
            }
        }
        return out;
    };

    /**
     * 读一行 RGB。
     * @param row 行号（0 起）。
     * @returns {Buffer} 该行 RGB 字节。
     */
    const readRow = (row) => readRows(row, 1);

    return {
        path: filePath,
        fd,
        header,
        dataOffset,
        bytesPerRow,
        bytesPerSample,
        readRows,
        readRow,
        readRawRows,
        close: () => {
            try {
                fs.closeSync(fd);
            } catch {
                /* 忽略 */
            }
        }
    };
}

/** 从 Buffer/文件路径猜 PNM 尺寸（测试与自检用）。 */
function pnmSize(filePath) {
    const reader = openPnm(filePath);
    try {
        return { width: reader.header.width, height: reader.header.height };
    } finally {
        reader.close();
    }
}

module.exports = {
    parseHeader,
    openPnm,
    pnmSize
};
