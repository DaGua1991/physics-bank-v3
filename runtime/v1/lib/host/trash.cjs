'use strict';

/**
 * 题目回收站：trash/<删除时间>/<题目编号>/。
 * 恢复 = 移回 bank/<编号>/；彻底删除 = 删除回收站目录。
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseMeta } = require('./yaml.cjs');
const { applyIndexDelta } = require('./indexer.cjs');

function safePart(value) {
    const text = String(value ?? '');
    return text !== '' && text === path.basename(text) && text !== '.' && text !== '..' ? text : null;
}

function readDeleted(entryDir, stamp, id) {
    let meta = {};
    try { meta = parseMeta(fs.readFileSync(path.join(entryDir, 'meta.yml'), 'utf8')); } catch { /* ignore */ }
    let mtime = new Date();
    try { mtime = fs.statSync(entryDir).mtime; } catch { /* ignore */ }
    return {
        trashId: `${stamp}/${id}`,
        stamp,
        id,
        title: meta.title || meta.source || id,
        type: meta.type || '',
        source: meta.source || '',
        answer: meta.answer || '',
        analysis: meta.analysis || '',
        deletedAt: mtime.toISOString(),
        hasFigures: fs.existsSync(path.join(entryDir, 'fig'))
    };
}

function listTrash(dirs) {
    const root = path.join(dirs.root, 'trash');
    const items = [];
    let stamps = [];
    try { stamps = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()); } catch { return { ok: true, items: [] }; }
    for (const stampEntry of stamps) {
        const stamp = safePart(stampEntry.name);
        if (stamp === null) continue;
        const stampDir = path.join(root, stamp);
        let entries = [];
        try { entries = fs.readdirSync(stampDir, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const id = safePart(entry.name);
            if (id === null) continue;
            const dir = path.join(stampDir, id);
            items.push(readDeleted(dir, stamp, id));
        }
    }
    items.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
    return { ok: true, items };
}

function resolveTrash(dirs, trashId) {
    const text = String(trashId ?? '');
    const parts = text.split('/');
    if (parts.length !== 2) return null;
    const stamp = safePart(parts[0]);
    const id = safePart(parts[1]);
    if (stamp === null || id === null) return null;
    const dir = path.join(dirs.root, 'trash', stamp, id);
    if (!dir.startsWith(path.join(dirs.root, 'trash') + path.sep)) return null;
    return { stamp, id, dir };
}

function restoreTrash(dirs, trashIds = []) {
    const restored = [];
    const failed = [];
    const seen = new Set();
    for (const raw of Array.isArray(trashIds) ? trashIds : []) {
        if (seen.has(String(raw))) continue;
        seen.add(String(raw));
        const entry = resolveTrash(dirs, raw);
        if (entry === null || !fs.existsSync(entry.dir)) { failed.push({ trashId: String(raw), message: '回收站条目不存在' }); continue; }
        const target = path.join(dirs.bank, entry.id);
        if (fs.existsSync(target)) { failed.push({ trashId: String(raw), message: `题库已有同编号题目：${entry.id}` }); continue; }
        try {
            fs.mkdirSync(dirs.bank, { recursive: true });
            fs.renameSync(entry.dir, target);
            restored.push({ trashId: String(raw), id: entry.id });
        } catch (error) {
            failed.push({ trashId: String(raw), message: String(error?.message ?? error) });
        }
    }
    if (restored.length > 0) applyIndexDelta(dirs, { upsert: restored.map((entry) => entry.id) });
    return { restored, failed };
}

function purgeTrash(dirs, trashIds = []) {
    const purged = [];
    const failed = [];
    const seen = new Set();
    for (const raw of Array.isArray(trashIds) ? trashIds : []) {
        if (seen.has(String(raw))) continue;
        seen.add(String(raw));
        const entry = resolveTrash(dirs, raw);
        if (entry === null || !fs.existsSync(entry.dir)) { failed.push({ trashId: String(raw), message: '回收站条目不存在' }); continue; }
        try {
            fs.rmSync(entry.dir, { recursive: true, force: true });
            purged.push(String(raw));
            try { fs.rmdirSync(path.dirname(entry.dir)); } catch { /* 非空/已删均可 */ }
        } catch (error) {
            failed.push({ trashId: String(raw), message: String(error?.message ?? error) });
        }
    }
    return { purged, failed };
}

module.exports = { listTrash, restoreTrash, purgeTrash };
