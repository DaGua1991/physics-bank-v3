/**
 * 检索文本与 2-gram 倒排（M1 · CR-01）。
 * 语义约定：haystack 与 v3 build.cjs::matchItem 中的 q 分支逐字段一致（含 answer），
 * 命中判定始终由 `haystack.includes(q)` 决定；2-gram 倒排只用于缩小候选集（exact recall）。
 */

/** 与 v3 matchItem 的 q 分支完全一致的拼接（顺序也一致）。publicOnly=true 时去掉 answer 字段并改用 excerptPublic（M2/M4 学生检索用）。 */
export function buildHaystack(item, { publicOnly = false } = {}) {
    // M4：学生（publicOnly）用去答案摘要 excerptPublic（CR-17），避免搜到答案文字
    const excerpt = publicOnly ? (item.excerptPublic ?? '') : (item.excerpt ?? '');
    return [
        item.id,
        item.source,
        item.board,
        item.type,
        excerpt,
        item.track ?? '',
        item.stage ?? '',
        item.kind ?? '',
        publicOnly ? '' : item.answer ?? '',
        item.difficulty === null || item.difficulty === undefined ? '' : `难度${item.difficulty}`,
        ...Object.values(item.origin ?? {}).map((value) => String(value)),
        ...(item.tags ?? []),
        ...(item.knowledge ?? []).map((kp) => kp.name ?? ''),
        ...(item.catalog ?? []).flatMap((cp) => [cp.name ?? '', ...(cp.path ?? [])])
    ]
        .join(' ')
        .toLowerCase();
}

/** 2-gram 数值键：两个 UTF-16 码元拼成一个安全整数（无碰撞、免字符串分配）。 */
export function gramKeyAt(text, i) {
    return text.charCodeAt(i) * 65536 + text.charCodeAt(i + 1);
}

function gramKeys(text) {
    const len = text.length;
    if (len < 2) return [];
    const seen = new Set();
    for (let i = 0; i < len - 1; i += 1) {
        let a = text.charCodeAt(i);
        let b = text.charCodeAt(i + 1);
        if (a === 32 && b === 32) continue;
        // 空白相关的 gram 无意义：`不参与候选，只在全字符 gram 里保留实际文本 gram`（保留即可，不做特判）
        if (a === 10 || b === 10 || a === 13 || b === 13 || a === 9 || b === 9) continue;
        seen.add(a * 65536 + b);
    }
    return seen;
}

function binarySearch(arr, value) {
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const cur = arr[mid];
        if (cur === value) return mid;
        if (cur < value) lo = mid + 1;
        else hi = mid - 1;
    }
    return -1;
}

/** 2-gram 倒排：Map<number(gramKey), Uint32Array(严格升序的内部 id)>。 */
export class GramIndex {
    constructor() {
        this.map = new Map();
    }

    /** 一次建索引：两遍计数 + 精确分配，避免 Map<gram, number[]> 的中间数组内存。 */
    buildFrom(haystacks) {
        this.map = new Map();
        const counts = new Map();
        let totalDocs = 0;
        for (let idx = 0; idx < haystacks.length; idx += 1) {
            const text = haystacks[idx];
            if (!text) continue;
            totalDocs += 1;
            const keys = gramKeys(text);
            for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const cursors = new Map();
        for (const [key, count] of counts) {
            this.map.set(key, new Uint32Array(count));
            cursors.set(key, 0);
        }
        for (let idx = 0; idx < haystacks.length; idx += 1) {
            const text = haystacks[idx];
            if (!text) continue;
            const keys = gramKeys(text);
            for (const key of keys) {
                const bucket = this.map.get(key);
                if (bucket === undefined) continue;
                const pos = cursors.get(key);
                bucket[pos] = idx;
                cursors.set(key, pos + 1);
            }
        }
        this.docs = totalDocs;
        return this;
    }

    /**
     * 分片异步建索引（启动时后台跑，不长时间占住事件循环）。chunkSize 篇让出一次。
     */
    async buildFromAsync(haystacks, { chunkSize = 1500 } = {}) {
        this.map = new Map();
        const counts = new Map();
        let totalDocs = 0;
        const yieldNow = () => new Promise((resolve) => setImmediate(resolve));
        for (let idx = 0; idx < haystacks.length; idx += 1) {
            const text = haystacks[idx];
            if (!text) continue;
            totalDocs += 1;
            const keys = gramKeys(text);
            for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
            if (idx > 0 && idx % chunkSize === 0) await yieldNow();
        }
        const cursors = new Map();
        for (const [key, count] of counts) {
            this.map.set(key, new Uint32Array(count));
            cursors.set(key, 0);
        }
        await yieldNow();
        for (let idx = 0; idx < haystacks.length; idx += 1) {
            const text = haystacks[idx];
            if (!text) continue;
            const keys = gramKeys(text);
            for (const key of keys) {
                const bucket = this.map.get(key);
                if (bucket === undefined) continue;
                const pos = cursors.get(key);
                bucket[pos] = idx;
                cursors.set(key, pos + 1);
            }
            if (idx > 0 && idx % chunkSize === 0) await yieldNow();
        }
        this.docs = totalDocs;
        return this;
    }

    /** 单文档加入（内部 id 必须大于该 gram 现有最大值时 O(1) 追加，否则有序插入）。 */
    addDoc(idx, haystack) {
        const text = haystack ?? '';
        if (!text) return;
        for (const key of gramKeys(text)) {
            const bucket = this.map.get(key);
            if (bucket === undefined) {
                this.map.set(key, Uint32Array.of(idx));
                continue;
            }
            if (bucket[bucket.length - 1] < idx) {
                const next = new Uint32Array(bucket.length + 1);
                next.set(bucket);
                next[bucket.length] = idx;
                this.map.set(key, next);
                continue;
            }
            const pos = binarySearch(bucket, idx);
            if (pos >= 0) continue;
            let insertAt = binarySearchNearest(bucket, idx);
            const next = new Uint32Array(bucket.length + 1);
            next.set(bucket.subarray(0, insertAt), 0);
            next[insertAt] = idx;
            next.set(bucket.subarray(insertAt), insertAt + 1);
            this.map.set(key, next);
        }
    }

    removeDoc(idx, haystack) {
        const text = haystack ?? '';
        if (!text) return;
        for (const key of gramKeys(text)) {
            const bucket = this.map.get(key);
            if (bucket === undefined) continue;
            const pos = binarySearch(bucket, idx);
            if (pos < 0) continue;
            if (bucket.length === 1) {
                this.map.delete(key);
                continue;
            }
            const next = new Uint32Array(bucket.length - 1);
            next.set(bucket.subarray(0, pos), 0);
            next.set(bucket.subarray(pos + 1), pos);
            this.map.set(key, next);
        }
    }

    /**
     * 候选集：返回按内部 id 升序的数组；无候选返回空数组；无法用倒排（q 太短或索引未就绪）返回 null。
     * q 必须是已 lower-case 的查询串。
     */
    candidates(query) {
        if (query.length < 2) return null;
        const keys = [...gramKeys(query)];
        if (keys.length === 0) return null;
        let smallest = null;
        let smallestKey = 0;
        for (const key of keys) {
            const bucket = this.map.get(key);
            if (bucket === undefined) return [];
            if (smallest === null || bucket.length < smallest.length) {
                smallest = bucket;
                smallestKey = key;
            }
        }
        const others = keys.filter((key) => key !== smallestKey).map((key) => this.map.get(key));
        const out = [];
        for (let i = 0; i < smallest.length; i += 1) {
            const id = smallest[i];
            let ok = true;
            for (const bucket of others) {
                if (binarySearch(bucket, id) < 0) {
                    ok = false;
                    break;
                }
            }
            if (ok) out.push(id);
        }
        return out;
    }
}

function binarySearchNearest(arr, value) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] < value) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}
