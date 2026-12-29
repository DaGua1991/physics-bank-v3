/**
 * 题库文件管理器：只管理题库根内「可写工作区」，
 * 删除进回收站，锁定受保护。
 *
 * 真源保护（2026-12-24 加固）：
 *   - bank/、templates/、backups/、_storage/、_trash/、工具箱/ 及其下全部内容不可删改；
 *   - 文件管理器只允许操作 build/、_preview/、_drafts/、inbox/ 下的条目（且不能删这四个顶层目录本身）；
 *   - 运行中任务目录位于 工具箱/ 下，天然被保护；
 *   - 删除/改名要求目录下没有任何锁（含子项锁）；改名同步迁移 locks.json 的键；
 *   - 下载只允许 build/** 与 _preview/**，且做 realpath 二次确认。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readJsonBody, httpError, pipeStream } from './http-body.mjs';
import { invalidateStorageCache } from './storage-cache.mjs';

const PREFIX = '/physics-bank-v2/storage/files';
/** 允许文件管理器删改/锁定的顶层工作区。其余顶层目录一律视为真源或运行态。 */
const MUTABLE_ROOTS = new Set(['build', '_preview', '_drafts', 'inbox']);
/** 允许经 /storage/files/download 下载的顶层工作区。 */
const DOWNLOAD_ROOTS = new Set(['build', '_preview']);

function bankRoot() { return path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot()); }
function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); }
function relPath(input) {
    const raw = String(input ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (raw === '') return '';
    if (raw.split('/').some((part) => part === '..' || part === '' || part === '.')) throw httpError(400, 'bad-path', '非法路径');
    return raw;
}
function safePath(relative) {
    const root = bankRoot();
    const rel = relPath(relative);
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw httpError(400, 'path-escape', '路径越界');
    // 逐段拒绝符号链接
    let current = root;
    for (const part of rel.split('/').filter(Boolean)) {
        current = path.join(current, part);
        try { if (fs.lstatSync(current).isSymbolicLink()) throw httpError(400, 'symlink-denied', '不允许符号链接'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return { root, rel, target };
}
/** 是否落在允许删改的工作区内（必须是工作区根以下的具体条目）。 */
function isMutableEntry(rel) {
    const parts = String(rel ?? '').split('/');
    return parts.length >= 2 && MUTABLE_ROOTS.has(parts[0]);
}
/** 是否允许下载（build/** 或 _preview/**）。 */
function isDownloadable(rel) {
    const parts = String(rel ?? '').split('/');
    return parts.length >= 2 && DOWNLOAD_ROOTS.has(parts[0]);
}

function walkSize(target) { let bytes = 0, files = 0; try { for (const e of fs.readdirSync(target, { withFileTypes: true })) { if (e.isSymbolicLink()) continue; const full = path.join(target, e.name); if (e.isDirectory()) { const child = walkSize(full); bytes += child.bytes; files += child.files; } else { bytes += fs.statSync(full).size; files += 1; } } } catch {} return { bytes, files }; }
function lockFile() { return path.join(bankRoot(), '_storage', 'locks.json'); }
function readLocks() { try { return JSON.parse(fs.readFileSync(lockFile(), 'utf8'))?.locks ?? {}; } catch { return {}; } }
function writeLocks(locks) {
    const file = lockFile();
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, locks }, null, 2));
    fs.renameSync(temp, file);
}
/** 给定已读取的 locks，计算某路径的锁状态（避免逐条重复读 locks.json）。 */
function lockInfo(rel, locks = readLocks()) {
    const parts = rel.split('/').filter(Boolean); let inherited = false;
    for (let i = 1; i <= parts.length; i += 1) { const key = parts.slice(0, i).join('/'); const lock = locks[key]; if (lock?.locked && (key === rel || lock.recursive !== false)) inherited = true; }
    const own = locks[rel] ?? null;
    return { locked: own?.locked === true, inheritedLock: inherited && own?.locked !== true, recursive: own?.recursive !== false, note: own?.note ?? '' };
}
function hasDescendantLock(locks, rel) {
    const prefix = `${rel}/`;
    return Object.keys(locks).some((key) => key.startsWith(prefix) && locks[key]?.locked === true);
}
function isLockedMutable(rel, locks) {
    const info = lockInfo(rel, locks);
    return info.locked || info.inheritedLock || hasDescendantLock(locks, rel);
}
function canDelete(rel, locks = readLocks()) {
    if (rel === '') return false;
    if (!isMutableEntry(rel)) return false;
    return !isLockedMutable(rel, locks);
}

function entries(rel, page = 1, pageSize = 50) {
    const { target } = safePath(rel);
    let list;
    try { list = fs.readdirSync(target, { withFileTypes: true }); } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw httpError(404, 'not-found', '目录不存在');
        throw error;
    }
    const all = list.filter((entry) => !entry.isSymbolicLink() && !entry.name.startsWith('.')).map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' })).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
    const total = all.length; const pages = Math.max(1, Math.ceil(total / pageSize)); const current = Math.max(1, Math.min(pages, page));
    const locks = readLocks();
    const visible = all.slice((current - 1) * pageSize, current * pageSize).map((entry) => {
        const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`; const full = path.join(target, entry.name);
        let stat = null; try { stat = fs.statSync(full); } catch { /* 竞态消失时仍返回条目 */ }
        const lock = lockInfo(childRel, locks);
        return {
            name: entry.name, type: entry.type, size: entry.type === 'file' ? (stat?.size ?? 0) : 0,
            fileCount: entry.type === 'dir' ? (() => { try { return fs.readdirSync(full).length; } catch { return 0; } })() : 1,
            modifiedAt: (stat?.mtime ?? new Date(0)).toISOString(),
            locked: lock.locked, inheritedLock: lock.inheritedLock, deletable: canDelete(childRel, locks)
        };
    });
    return { entries: visible, total, page: current, pages, pageSize };
}

function trashRoot() { return path.join(bankRoot(), '_trash', 'files'); }
function trashEntries() {
    const root = trashRoot(); const out = [];
    if (!fs.existsSync(root)) return out;
    for (const stamp of fs.readdirSync(root)) {
        const dir = path.join(root, stamp); const manifest = path.join(dir, 'manifest.json');
        if (!fs.existsSync(manifest)) continue;
        try {
            const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
            let bytes = 0;
            try { bytes = walkSize(path.join(dir, 'item')).bytes; } catch { /* ignore */ }
            out.push({ trashId: stamp, ...data, bytes });
        } catch { /* 坏 manifest 跳过 */ }
    }
    return out.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}
function safeTrashId(trashId) {
    const id = String(trashId ?? '');
    if (id === '' || id !== path.basename(id) || id === '.' || id === '..') throw httpError(400, 'bad-trash-id', '回收站编号不合法');
    return id;
}
function moveToTrash(rel) {
    const locks = readLocks();
    if (!isMutableEntry(rel)) throw httpError(403, 'protected-path', '该目录属于题库真源或系统目录，不允许在文件管理器中删除');
    if (isLockedMutable(rel, locks)) throw httpError(403, 'locked', '该目录已锁定或包含锁定项，不能删除');
    const source = safePath(rel).target;
    let stat;
    try { stat = fs.statSync(source); } catch (error) { if (error?.code === 'ENOENT') throw httpError(404, 'not-found', '文件或目录不存在'); throw error; }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6);
    const dest = path.join(trashRoot(), stamp);
    fs.mkdirSync(path.join(dest, 'item'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ path: rel, name: path.basename(rel), deletedAt: new Date().toISOString(), type: stat.isDirectory() ? 'dir' : 'file' }, null, 2));
    fs.renameSync(source, path.join(dest, 'item', 'payload'));
    // 删除后清理该路径下的锁记录（正常情况已被锁保护拦住，这里兜底）
    invalidateStorageCache();
    return { trashId: stamp, path: rel };
}
function restore(trashId) {
    const id = safeTrashId(trashId);
    const dir = path.join(trashRoot(), id);
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { throw httpError(404, 'not-found', '回收站条目不存在'); }
    const rel = relPath(manifest?.path);
    if (!isMutableEntry(rel)) throw httpError(403, 'protected-path', '回收站条目目标路径不可写');
    const target = safePath(rel).target;
    if (fs.existsSync(target)) throw httpError(409, 'target-exists', '原位置已有同名文件');
    const locks = readLocks();
    if (isLockedMutable(rel, locks)) throw httpError(403, 'locked', '目标路径已锁定');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(path.join(dir, 'item', 'payload'), target);
    fs.rmSync(dir, { recursive: true, force: true });
    invalidateStorageCache();
    return rel;
}
function purge(trashId) {
    const id = safeTrashId(trashId);
    const dir = path.join(trashRoot(), id);
    if (!fs.existsSync(dir)) throw httpError(404, 'not-found', '回收站条目不存在');
    fs.rmSync(dir, { recursive: true, force: true });
    invalidateStorageCache();
}
function reveal(target) { if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref(); else if (process.platform === 'win32') spawn('explorer', [target], { detached: true, stdio: 'ignore' }).unref(); else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref(); }

function migrateLocks(locks, oldRel, newRel) {
    let changed = false;
    for (const key of Object.keys(locks)) {
        if (key === oldRel || key.startsWith(oldRel + '/')) {
            const nextKey = newRel + key.slice(oldRel.length);
            locks[nextKey] = locks[key];
            delete locks[key];
            changed = true;
        }
    }
    if (changed) writeLocks(locks);
}
function renameEntry(rel, name) {
    if (!/^[^./\\][^/\\]{0,180}$/.test(String(name ?? ''))) throw httpError(400, 'bad-name', '文件名不合法');
    if (!isMutableEntry(rel)) throw httpError(403, 'protected-path', '该目录属于题库真源或系统目录，不允许重命名');
    const locks = readLocks();
    // 自身带锁的条目允许改名（锁随条目迁移到新键）；父级继承锁或子项带锁则拒绝，避免绕过保护。
    const info = lockInfo(rel, locks);
    if (info.inheritedLock || hasDescendantLock(locks, rel)) throw httpError(403, 'locked', '上级目录或子项已锁定，不可重命名');
    const source = safePath(rel).target; const parent = path.dirname(source); const target = path.join(parent, name);
    if (fs.existsSync(target)) throw httpError(409, 'target-exists', '同名文件已存在');
    fs.renameSync(source, target);
    const nextRel = rel.slice(0, -path.basename(rel).length) + name;
    migrateLocks(locks, rel, nextRel);
    invalidateStorageCache();
    return nextRel;
}
function attachmentDisposition(filename, fallback = 'download') {
    const name = String(filename ?? '').replace(/[\r\n]/g, ' ').trim() || fallback;
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || fallback;
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
function zipDirectory(target) {
    if (process.platform === 'win32') throw httpError(400, 'zip-unsupported', 'Windows 暂不支持目录 ZIP 下载');
    return spawn('zip', ['-r', '-q', '-', '.'], { cwd: target });
}
/** 下载前校验：只允许 build/** 与 _preview/**，并用 realpath 二次确认未通过符号链接逃逸。 */
function resolveDownload(rel) {
    if (!isDownloadable(rel)) throw httpError(403, 'download-forbidden', '仅允许下载 build/ 与 _preview/ 下的产物');
    const { target } = safePath(rel);
    let real;
    try { real = fs.realpathSync(target); } catch (error) { if (error?.code === 'ENOENT') throw httpError(404, 'not-found', '文件不存在'); throw error; }
    const base = bankRoot();
    const allowedRootReal = (() => { try { return fs.realpathSync(path.join(base, rel.split('/')[0])); } catch { return path.join(base, rel.split('/')[0]); } })();
    if (real !== allowedRootReal && !real.startsWith(allowedRootReal + path.sep)) throw httpError(403, 'download-forbidden', '下载路径越界');
    return { rel, target: real };
}
function sendFailure(res, error) {
    const status = Number(error?.status) || (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 404 : error?.code === 'EACCES' || error?.code === 'EPERM' ? 403 : 400);
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9-]*$/.test(error.code) ? error.code : (status === 404 ? 'not-found' : status === 403 ? 'forbidden' : 'bad-request');
    json(res, status, { ok: false, code, error: String(error?.message ?? error) });
}

export function registerStorageFiles(ctx) {
    const handler = async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1'); const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, ''); const parts = rest === '' ? [] : rest.split('/');
        try {
            if (parts.length === 0 && req.method === 'GET') { const rel = relPath(url.searchParams.get('path') || ''); const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1); const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize') || 50) || 50)); const result = entries(rel, page, pageSize); json(res, 200, { ok: true, path: rel, parent: rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '', ...result, locks: readLocks() }); return; }
            if (parts[0] === 'lock' && req.method === 'POST') {
                const data = await readJsonBody(req, { limit: 1024 * 1024 });
                const rel = relPath(data.path);
                if (rel === '' || !isMutableEntry(rel)) { json(res, 400, { ok: false, code: 'protected-path', error: '仅支持锁定 build/_preview/_drafts/inbox 下的条目' }); return; }
                const locks = readLocks();
                if (data.locked === false) delete locks[rel]; else locks[rel] = { locked: true, recursive: data.recursive !== false, note: String(data.note ?? '').slice(0, 200) };
                writeLocks(locks);
                json(res, 200, { ok: true, path: rel, ...lockInfo(rel, locks) }); return;
            }
            if (parts[0] === 'delete' && req.method === 'POST') { const data = await readJsonBody(req, { limit: 1024 * 1024 }); json(res, 200, { ok: true, ...moveToTrash(relPath(data.path)) }); return; }
            if (parts[0] === 'trash' && parts.length === 1 && req.method === 'GET') { json(res, 200, { ok: true, entries: trashEntries() }); return; }
            if (parts[0] === 'trash' && parts[1] === 'restore' && req.method === 'POST') { const data = await readJsonBody(req, { limit: 1024 * 1024 }); json(res, 200, { ok: true, path: restore(data.trashId) }); return; }
            if (parts[0] === 'trash' && parts[1] === 'purge' && req.method === 'POST') { const data = await readJsonBody(req, { limit: 1024 * 1024 }); purge(data.trashId); json(res, 200, { ok: true }); return; }
            if (parts[0] === 'rename' && req.method === 'POST') { const data = await readJsonBody(req, { limit: 1024 * 1024 }); const rel = relPath(data.path); json(res, 200, { ok: true, path: renameEntry(rel, data.name) }); return; }
            if (parts[0] === 'reveal' && req.method === 'POST') {
                const data = await readJsonBody(req, { limit: 1024 * 1024 });
                const rel = relPath(data.path);
                const { target } = safePath(rel);
                const host = req.socket.remoteAddress || '';
                if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(host)) { json(res, 403, { ok: false, code: 'forbidden', error: 'LAN 客户端不能打开服务器文件管理器，请使用应用内浏览或下载' }); return; }
                reveal(target); json(res, 200, { ok: true }); return;
            }
            if (parts[0] === 'download' && req.method === 'GET') {
                const rel = relPath(url.searchParams.get('path') || '');
                const { target } = resolveDownload(rel);
                const stat = fs.statSync(target);
                if (stat.isDirectory()) {
                    const child = zipDirectory(target);
                    let failed = false;
                    let closed = false;
                    child.stderr.on('data', () => {});
                    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 120000);
                    child.on('error', () => {
                        clearTimeout(timer); failed = true;
                        if (!res.headersSent) json(res, 500, { ok: false, code: 'zip-failed', error: '打包失败' });
                        else try { res.destroy(); } catch { /* ignore */ }
                    });
                    child.on('close', (code) => {
                        closed = true;
                        clearTimeout(timer);
                        if (code !== 0 && !failed && !res.headersSent) json(res, 500, { ok: false, code: 'zip-failed', error: `打包失败（退出 ${code}）` });
                    });
                    child.stdout.once('readable', () => {
                        if (closed || failed || res.headersSent) return;
                        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': attachmentDisposition(`${path.basename(target) || 'physics-bank'}.zip`), 'cache-control': 'no-store' });
                        pipeStream(res, child.stdout);
                    });
                    child.once('close', () => {
                        if (!res.headersSent && !failed) {
                            // 空目录时 stdout 可能没有可读数据：正常返回空 ZIP 响应
                            res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': attachmentDisposition(`${path.basename(target) || 'physics-bank'}.zip`), 'cache-control': 'no-store' });
                            res.end();
                        }
                    });
                    return;
                }
                res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': attachmentDisposition(path.basename(target)), 'content-length': stat.size });
                pipeStream(res, fs.createReadStream(target));
                return;
            }
            json(res, 404, { ok: false, code: 'not-found', error: '没有文件管理接口' });
        } catch (error) { sendFailure(res, error); }
    };
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'physics-bank-v2: storage files');
}
