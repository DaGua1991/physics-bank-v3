'use strict';

/**
 * 删除已入库题目：移动到 trash/<时间戳>/<id>/，不直接 rm。
 * 题库索引随后重建；trash 不在 bank/ 下，不会被索引。
 */
const fs = require('node:fs');
const path = require('node:path');
const { applyIndexDelta } = require('./indexer.cjs');

function safeId(id) {
    const value = String(id ?? '');
    return value !== '' && value === path.basename(value) && value !== '.' && value !== '..' ? value : null;
}

function deleteItems(dirs, ids = []) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const trashRoot = path.join(dirs.root, 'trash', stamp);
    const removed = [];
    const failed = [];
    const seen = new Set();
    for (const input of Array.isArray(ids) ? ids : []) {
        const id = safeId(input);
        if (id === null) { failed.push({ id: String(input), message: '题目编号不合法' }); continue; }
        if (seen.has(id)) continue;
        seen.add(id);
        const source = path.join(dirs.bank, id);
        if (!fs.existsSync(source)) { failed.push({ id, message: '题目不存在' }); continue; }
        const target = path.join(trashRoot, id);
        try {
            fs.mkdirSync(trashRoot, { recursive: true });
            fs.renameSync(source, target);
            removed.push(id);
        } catch (error) {
            failed.push({ id, message: String(error?.message ?? error) });
        }
    }
    if (removed.length > 0) applyIndexDelta(dirs, { remove: removed });
    return { removed, failed, trash: trashRoot };
}

module.exports = { deleteItems };
