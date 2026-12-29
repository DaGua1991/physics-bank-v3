'use strict';

/**
 * 极简 LRU 缓存：Map 的插入序就是 LRU 序，命中时把自己挪到队尾。
 */

/** LRU 缓存。 */
class LruCache {
    /**
     * @param capacity 最多存几条（<=0 视为 1）。
     * @param options.maxBytes 最多占多少字节（估算值，0 = 不限）。
     *        按条数限制不够用：几张复杂图的 SVG 加起来能到几十 MB。
     * @param options.estimate 估算单条体积的函数。
     */
    constructor(capacity = 128, options = {}) {
        this.capacity = Math.max(1, Math.floor(capacity));
        this.maxBytes = Math.max(0, Number(options.maxBytes) || 0);
        this.estimate = typeof options.estimate === 'function' ? options.estimate : defaultEstimate;
        this.bytes = 0;
        this.map = new Map();
    }

    /** 取一条，命中则刷新 LRU 位置。 */
    get(key) {
        if (!this.map.has(key)) return undefined;
        const value = this.map.get(key);
        this.map.delete(key);
        this.map.set(key, value);
        return value;
    }

    /** 写一条，超容量或超字节上限时淘汰最旧的。 */
    set(key, value) {
        if (this.map.has(key)) {
            this.bytes -= this.estimate(this.map.get(key));
            this.map.delete(key);
        }
        const size = this.estimate(value);
        this.map.set(key, value);
        this.bytes += size;
        while (this.map.size > this.capacity || (this.maxBytes > 0 && this.bytes > this.maxBytes && this.map.size > 1)) {
            const oldest = this.map.keys().next().value;
            this.bytes -= this.estimate(this.map.get(oldest));
            this.map.delete(oldest);
        }
        return value;
    }

    has(key) {
        return this.map.has(key);
    }

    get size() {
        return this.map.size;
    }

    clear() {
        this.map.clear();
        this.bytes = 0;
    }

    /** 当前缓存键（按 LRU 顺序，最旧在前）。 */
    keys() {
        return [...this.map.keys()];
    }
}

/** 估算一条缓存的体积（字符串按 UTF-16 近似算 2 字节/字符）。 */
function defaultEstimate(value) {
    if (typeof value === 'string') return value.length * 2;
    if (Buffer.isBuffer(value)) return value.length;
    if (value !== null && typeof value === 'object') {
        let total = 0;
        if (typeof value.svg === 'string') total += value.svg.length * 2;
        if (typeof value.log === 'string') total += value.log.length * 2;
        if (Array.isArray(value.pages)) {
            for (const page of value.pages) total += (typeof page?.svg === 'string' ? page.svg.length * 2 : 0) + 200;
        }
        if (typeof value.pdfBase64 === 'string') total += value.pdfBase64.length * 1.5;
        return total + 200;
    }
    return 100;
}

module.exports = { LruCache, defaultEstimate };
