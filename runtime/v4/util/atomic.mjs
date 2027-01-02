/**
 * v4 文件落盘小工具（M3）：原子写（tmp → fsync → rename）、旧文件留 .bak、0600 权限。
 * 只给 v4 自己的状态数据用（收藏、纠错、投稿记录、投稿素材）；v3 题目文件仍走 v3 的写路径。
 */
import fs from 'node:fs';
import path from 'node:path';

export function writeAtomicText(file, text, { mode = 0o600, backup = true } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    try {
        const fd = fs.openSync(temp, 'w', mode);
        try {
            fs.writeSync(fd, text);
            try { fs.fsyncSync(fd); } catch { /* 某些文件系统不支持 fsync，忽略 */ }
        } finally {
            fs.closeSync(fd);
        }
        try { fs.chmodSync(temp, mode); } catch { /* ignore */ }
        if (backup && fs.existsSync(file)) {
            try { fs.copyFileSync(file, `${file}.bak`); } catch { /* .bak 失败不影响主写 */ }
        }
        fs.renameSync(temp, file);
    } catch (error) {
        try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
        throw error;
    }
}

export function writeAtomicJson(file, data, options = {}) {
    return writeAtomicText(file, `${JSON.stringify(data, null, 2)}\n`, options);
}

export function readJsonFile(file, fallback = null) {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}
