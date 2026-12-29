/**
 * 判重语料的**磁盘缓存**（给 `/similar` 用）。
 *
 * 为什么要有它：`/similar` 原来每次都把全库 `q.tex` 读一遍再归一化 ——
 * 1314 条时约 240ms（可接受），到 1 万条就是 1.8s+（每次选文件都要等）。
 *
 * 缓存什么：**归一化后的正文**（不是 3-gram 集合）。
 *  - 体积小：每条题 ~几百字节，1 万条也只有几 MB；
 *  - 3-gram 在内存里现算：几百字节的字符串切 shingle 是微秒级，比读盘便宜得多。
 *
 * 失效条件：`q.tex` 的 mtime 或体积变了（改题/重新导入），或版本号变了 → 只重算那一条。
 * 缓存文件放在题库根：`_similar-cache.json`（可随时删，会自动重建）。
 */
const fs = require('node:fs');
const path = require('node:path');
const similar = require('./similar.cjs');

const CACHE_FILE = '_similar-cache.json';
const VERSION = 2;

function cachePath(bankRoot) {
    return path.join(bankRoot, CACHE_FILE);
}

function readCache(bankRoot) {
    try {
        const parsed = JSON.parse(fs.readFileSync(cachePath(bankRoot), 'utf8'));
        if (parsed?.version === VERSION && parsed.entries !== null && typeof parsed.entries === 'object') return parsed.entries;
    } catch { /* 缓存坏/不存在 → 当作空 */ }
    return {};
}

function writeCache(bankRoot, entries) {
    try {
        const temp = `${cachePath(bankRoot)}.tmp-${process.pid}`;
        fs.writeFileSync(temp, `${JSON.stringify({ version: VERSION, entries })}\n`, 'utf8');
        fs.renameSync(temp, cachePath(bankRoot));
    } catch { /* 题库只读时写不进去：不影响本次判重，只是下次还得重算 */ }
}

/**
 * 取题库语料（带缓存）。
 *
 * @param bankRoot 题库根（缓存文件放这里）。
 * @param bankDir  `bank/` 目录。
 * @returns {{ corpus: object[], stats: { items: number, hits: number, misses: number, ms: number } }}
 *   `corpus[i] = { id, normalized, grams }`。
 */
function loadCorpus(bankRoot, bankDir) {
    const started = Date.now();
    const before = readCache(bankRoot);
    const after = {};
    const corpus = [];
    let hits = 0;
    let misses = 0;

    let ids = [];
    try { ids = fs.readdirSync(bankDir).filter((name) => !name.startsWith('.')); } catch { ids = []; }

    for (const id of ids) {
        const texFile = path.join(bankDir, id, 'q.tex');
        let stat = null;
        try { stat = fs.statSync(texFile); } catch { continue; }
        const stamp = { mtimeMs: stat.mtimeMs, size: stat.size };
        const cached = before[id];
        let normalized = null;
        if (cached !== undefined && cached.mtimeMs === stamp.mtimeMs && cached.size === stamp.size && typeof cached.normalized === 'string') {
            normalized = cached.normalized;
            hits += 1;
        } else {
            try { normalized = similar.normalizeForSimilarity(fs.readFileSync(texFile, 'utf8')); } catch { continue; }
            misses += 1;
        }
        after[id] = { ...stamp, normalized };
        corpus.push({ id, normalized, grams: similar.shingles(normalized) });
    }

    // 只在"有变化"时写盘（少了题、多了题、改了题都算）
    const changed = misses > 0 || Object.keys(after).length !== Object.keys(before).length;
    if (changed) writeCache(bankRoot, after);

    return { corpus, stats: { items: corpus.length, hits, misses, ms: Date.now() - started } };
}

module.exports = { loadCorpus, cachePath, CACHE_FILE, VERSION };
