/**
 * 原子写文本（`meta.yml` 这类小文件）。
 *
 * 为什么需要：直接 `writeFileSync` 写到一半崩溃/断电，会留下**半截 YAML**，
 * 那道题的 `meta.yml` 就坏了（索引重建时会读它）。做法与 `commit` 的"暂存目录 + rename"同源：
 * 先写同目录临时文件 → `fsync` → rename（rename 在同一文件系统上是原子的）。
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * @param file 目标文件绝对路径。
 * @param text 要写入的完整文本。
 */
function writeTextAtomic(file, text) {
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const handle = fs.openSync(temp, 'w');
    try {
        fs.writeFileSync(handle, text, 'utf8');
        // 落盘再 rename，避免"rename 成功但内容还在缓存里"
        try { fs.fsyncSync(handle); } catch { /* 某些文件系统不支持，忽略 */ }
    } finally {
        fs.closeSync(handle);
    }
    fs.renameSync(temp, file);
}

/**
 * 原子写某个题目目录下的 `meta.yml`。
 * @param dir 题目目录（`bank/<id>`）。
 * @param text `dumpMeta()` 的结果。
 */
function writeMetaAtomic(dir, text) {
    writeTextAtomic(path.join(dir, 'meta.yml'), text);
}

module.exports = { writeTextAtomic, writeMetaAtomic };
