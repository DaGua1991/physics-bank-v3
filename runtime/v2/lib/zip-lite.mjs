/**
 * 轻量 ZIP 读写：只用 Node 内置模块，不调用系统 zip / unzip 命令。
 *
 * 为什么需要：快照备份原先靠 `spawn('zip'/'unzip')`，Windows 没有这两个命令，
 * 导致 Windows 电脑上的自动备份/恢复必然失败。本模块让三平台行为一致。
 *
 * 设计：
 *   - 写：store 模式（method 0，不压缩）。题库快照大头是已压缩的 PNG/JPG，
 *     deflate 收益极小；store 最快、最稳、所有解压工具都认。
 *   - 读：同时支持 store(0) 与 deflate(8)——deflate 用于兼容历史 zip 命令生成的快照。
 *   - 中文路径：文件名按 UTF-8 写入并置 bit 11 标志。
 *   - 安全：解压前校验目标路径必须落在目标目录内（防 zip-slip）。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(date) {
    const d = date instanceof Date ? date : new Date();
    const time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() >> 1) & 0x1F);
    const year = Math.max(1980, d.getFullYear());
    const dateVal = (((year - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
    return { time, date: dateVal };
}

/** 递归收集 names 指定路径下的所有普通文件（跳过符号链接）。 */
async function collectFiles(baseDir, names) {
    const entries = [];
    for (const name of names) {
        const full = path.join(baseDir, name);
        let stat;
        try { stat = await fs.promises.lstat(full); } catch { continue; }
        if (stat.isSymbolicLink()) continue;
        const rel = String(name).split(path.sep).join('/');
        if (stat.isFile()) {
            entries.push({ rel, full, mtime: stat.mtime });
        } else if (stat.isDirectory()) {
            const stack = [{ dir: full, rel }];
            while (stack.length > 0) {
                const current = stack.pop();
                let list = [];
                try { list = await fs.promises.readdir(current.dir, { withFileTypes: true }); } catch { continue; }
                for (const e of list) {
                    if (e.isSymbolicLink()) continue;
                    const childFull = path.join(current.dir, e.name);
                    const childRel = `${current.rel}/${e.name}`;
                    if (e.isDirectory()) stack.push({ dir: childFull, rel: childRel });
                    else if (e.isFile()) entries.push({ rel: childRel, full: childFull, mtime: e.mtime ?? stat.mtime });
                }
            }
        }
    }
    entries.sort((a, b) => a.rel.localeCompare(b.rel));
    return entries;
}

/**
 * 写 ZIP（store 模式）。
 * @param {string} dest 目标 zip 路径
 * @param {string} baseDir 源根目录
 * @param {string[]} names 要打包的相对路径（文件或目录）
 * @returns {Promise<{fileCount:number, bytes:number}>}
 */
export async function createZip(dest, baseDir, names) {
    const entries = await collectFiles(baseDir, names);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    const out = await fs.promises.open(dest, 'w');
    const central = [];
    let offset = 0;
    try {
        for (const entry of entries) {
            const data = await fs.promises.readFile(entry.full);
            const nameBuf = Buffer.from(entry.rel, 'utf8');
            const crc = crc32(data);
            const { time, date } = dosDateTime(entry.mtime);
            const local = Buffer.alloc(30);
            local.writeUInt32LE(0x04034B50, 0);
            local.writeUInt16LE(20, 4);       // version needed
            local.writeUInt16LE(0x0800, 6);   // UTF-8 filename
            local.writeUInt16LE(0, 8);        // store
            local.writeUInt16LE(time, 10);
            local.writeUInt16LE(date, 12);
            local.writeUInt32LE(crc, 14);
            local.writeUInt32LE(data.length, 18);
            local.writeUInt32LE(data.length, 22);
            local.writeUInt16LE(nameBuf.length, 26);
            local.writeUInt16LE(0, 28);
            await out.write(local);
            await out.write(nameBuf);
            await out.write(data);
            central.push({ nameBuf, crc, size: data.length, time, date, offset });
            offset += 30 + nameBuf.length + data.length;
        }
        const cdStart = offset;
        for (const c of central) {
            const hdr = Buffer.alloc(46);
            hdr.writeUInt32LE(0x02014B50, 0);
            hdr.writeUInt16LE(20, 4);         // version made by
            hdr.writeUInt16LE(20, 6);         // version needed
            hdr.writeUInt16LE(0x0800, 8);     // UTF-8
            hdr.writeUInt16LE(0, 10);         // store
            hdr.writeUInt16LE(c.time, 12);
            hdr.writeUInt16LE(c.date, 14);
            hdr.writeUInt32LE(c.crc, 16);
            hdr.writeUInt32LE(c.size, 20);
            hdr.writeUInt32LE(c.size, 24);
            hdr.writeUInt16LE(c.nameBuf.length, 28);
            hdr.writeUInt16LE(0, 30);         // extra
            hdr.writeUInt16LE(0, 32);         // comment
            hdr.writeUInt16LE(0, 34);         // disk start
            hdr.writeUInt16LE(0, 36);         // internal attrs
            hdr.writeUInt32LE(0, 38);         // external attrs
            hdr.writeUInt32LE(c.offset, 42);  // local header offset
            await out.write(hdr);
            await out.write(c.nameBuf);
            offset += 46 + c.nameBuf.length;
        }
        const cdSize = offset - cdStart;
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054B50, 0);
        eocd.writeUInt16LE(0, 4);
        eocd.writeUInt16LE(0, 6);
        eocd.writeUInt16LE(central.length, 8);
        eocd.writeUInt16LE(central.length, 10);
        eocd.writeUInt32LE(cdSize, 12);
        eocd.writeUInt32LE(cdStart, 16);
        eocd.writeUInt16LE(0, 20);
        await out.write(eocd);
    } finally {
        await out.close();
    }
    return { fileCount: entries.length, bytes: offset };
}

/**
 * 读 ZIP 并解压到目标目录。支持 store(0) 与 deflate(8)。
 * @param {string} zipPath
 * @param {string} destDir
 * @returns {Promise<{count:number, bytes:number}>}
 */
export async function extractZip(zipPath, destDir) {
    const buf = await fs.promises.readFile(zipPath);
    let eocd = -1;
    const floor = Math.max(0, buf.length - 65557);
    for (let i = buf.length - 22; i >= floor; i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054B50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到结束记录）');
    const total = buf.readUInt16LE(eocd + 10);
    let pos = buf.readUInt32LE(eocd + 16);
    const base = path.resolve(destDir);
    await fs.promises.mkdir(base, { recursive: true });
    let count = 0;
    let bytes = 0;
    for (let i = 0; i < total; i += 1) {
        if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014B50) throw new Error('ZIP 中央目录损坏');
        const method = buf.readUInt16LE(pos + 10);
        const crc = buf.readUInt32LE(pos + 16);
        const compSize = buf.readUInt32LE(pos + 20);
        const uncompSize = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localOffset = buf.readUInt32LE(pos + 42);
        const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
        pos += 46 + nameLen + extraLen + commentLen;
        // 防 zip-slip：路径必须落在 destDir 内
        const target = path.resolve(base, name);
        if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`ZIP 路径越界：${name}`);
        if (name.endsWith('/')) continue;
        if (buf.readUInt32LE(localOffset) !== 0x04034B50) throw new Error(`ZIP 本地头损坏：${name}`);
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const comp = buf.slice(dataStart, dataStart + compSize);
        let data;
        if (method === 0) data = comp;
        else if (method === 8) data = zlib.inflateRawSync(comp);
        else throw new Error(`不支持的 ZIP 压缩方式：${method}`);
        if (data.length !== uncompSize || crc32(data) !== crc) throw new Error(`ZIP 校验失败：${name}`);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, data);
        count += 1;
        bytes += data.length;
    }
    return { count, bytes };
}
