/**
 * 索引快照读写（M1 · CR-01）。
 * 快照三件套：
 *   - <dirs.indexJson>  v3 兼容格式（version+shape+seq+items+broken），v3 回退逻辑能直接读
 *   - <dirs.indexCsv>   v3 CSV（列表工具/人工查看用）
 *   - <stateDir>/index-state.json  v4 自己的校验与统计信息（count/checksum/bankRoot/stats）
 * 约束：任何写失败只记录、不抛出；空列表绝不覆盖非空快照（防"内存空 → 落盘清空"）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const INDEX_VERSION = 1;
export const STATE_VERSION = 1;

export function stateFileOf(stateDir) {
    return path.join(stateDir, 'index-state.json');
}

/** 条目指纹：只对 id+updated 做 sha256，5 万题约几毫秒，用来判断快照与 state 是否对得上。 */
export function checksumOfItems(items) {
    const hash = crypto.createHash('sha256');
    hash.update(`count:${items.length}\n`);
    for (const item of items) hash.update(`${item.id}@${item.updated ?? ''}\n`);
    return hash.digest('hex');
}

export function writeAtomicSync(file, text) {
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
}

/** v3 兼容索引对象 → JSON 文本（紧凑，避免 5 万题 pretty 出 120MB+）。 */
export function serializeIndex(index) {
    return JSON.stringify({
        version: index.version ?? INDEX_VERSION,
        shape: index.shape ?? '',
        generatedAt: index.generatedAt ?? new Date().toISOString(),
        seq: index.seq ?? 0,
        items: index.items,
        broken: index.broken ?? []
    });
}

/**
 * 分块流式写 index.json：避免一次性 JSON.stringify 5 万题（约 80 MB 字符串）抬高堆峰值。
 * 输出与 serializeIndex() 等价（同一字段顺序）。
 */
export function writeIndexJsonAtomic(file, index) {
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    const fd = fs.openSync(temp, 'w');
    let bytes = 0;
    const write = (text) => {
        fs.writeSync(fd, text);
        bytes += Buffer.byteLength(text);
    };
    try {
        write(`{"version":${JSON.stringify(index.version)},"shape":${JSON.stringify(index.shape)},"generatedAt":${JSON.stringify(index.generatedAt)},"seq":${JSON.stringify(index.seq)},"items":[`);
        const items = index.items;
        for (let i = 0; i < items.length; i += 500) {
            const chunk = items.slice(i, i + 500).map((item) => JSON.stringify(item)).join(',');
            write(i === 0 ? chunk : `,${chunk}`);
        }
        write(`],"broken":${JSON.stringify(index.broken ?? [])}}`);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
    return bytes;
}

export function readState(stateDir) {
    try {
        const raw = JSON.parse(fs.readFileSync(stateFileOf(stateDir), 'utf8'));
        return raw && raw.version === STATE_VERSION ? raw : null;
    } catch {
        return null;
    }
}

export function readIndexJson(dirs) {
    try {
        const parsed = JSON.parse(fs.readFileSync(dirs.indexJson, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null;
        if ((parsed.version ?? 0) !== INDEX_VERSION) return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * 写快照。payload 由调用方给全（items 已按 v3 顺序排好）。
 * @returns {{ok: boolean, bytes?: number, error?: string, skipped?: string}}
 */
export function writeSnapshot({ dirs, stateDir, items, broken, seq, shape, toCsv, state }) {
    if (!Array.isArray(items)) return { ok: false, error: 'items 不是数组' };
    try { fs.mkdirSync(stateDir, { recursive: true }); } catch { /* 目录建不了的话下面写文件会报错并被捕获 */ }
    try {
        // 防呆：内存为空但磁盘上有非空快照 → 拒绝覆盖
        if (items.length === 0) {
            try {
                const prev = readIndexJson(dirs);
                if (prev && prev.items.length > 0) return { ok: false, skipped: 'empty-overwrite-guard' };
            } catch { /* 读不到旧快照按可写处理 */ }
        }
        const bytes = writeIndexJsonAtomic(dirs.indexJson, { version: INDEX_VERSION, shape, generatedAt: new Date().toISOString(), seq, items, broken });
        try {
            if (typeof toCsv === 'function') writeAtomicSync(dirs.indexCsv, toCsv(items));
        } catch { /* CSV 失败不影响索引 */ }
        const stateText = `${JSON.stringify({ ...state, version: STATE_VERSION, count: items.length, checksum: checksumOfItems(items), stats: state.stats ?? {} })}\n`;
        writeAtomicSync(stateFileOf(stateDir), stateText);
        return { ok: true, bytes };
    } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
    }
}
