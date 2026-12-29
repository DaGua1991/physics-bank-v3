#!/usr/bin/env node
/**
 * 指纹体检与修复（一次性/按需工具）。
 *
 * 做两件事：
 *   1) 去重：按「实际内容指纹」（meta 派生字段 + q.tex + 题图字节，与入库同口径）分组，
 *      组内保留 1 条（优先非空占位、人工字段更完整、created 更早），其余移入回收站；
 *      保留条缺的字段会从被回收条合并过来。空占位题组保留最早 1 条，其余回收。
 *   2) 刷新：把 meta.fingerprint 重算为与入库同口径（修复历史批量写入/覆盖导入留下的陈旧指纹）。
 *
 * 默认 dry-run，不写任何文件；仅 `--apply` 才备份并写入，随后重建索引。
 *
 * 用法：
 *   node scripts/repair-fingerprints.mjs [--root <bankRoot>] [--json]
 *   node scripts/repair-fingerprints.mjs --apply [--root <bankRoot>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { itemContentFingerprint } = require('../runtime/v1/lib/host/commit.cjs');
const { parseMeta, dumpMeta } = require('../runtime/v1/lib/host/yaml.cjs');
const { layout } = require('../runtime/v1/lib/host/paths.cjs');
const { deleteItems } = require('../runtime/v1/lib/host/delete-items.cjs');
const { rebuildIndex } = require('../runtime/v1/lib/host/indexer.cjs');
const configStore = require('../runtime/config-store.cjs');

const args = process.argv.slice(2);
function flag(name, fallback = '') {
    const at = args.indexOf(name);
    if (at < 0) return fallback;
    return args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : fallback;
}
const apply = args.includes('--apply');
const asJson = args.includes('--json');
const bankRoot = path.resolve(flag('--root', '') || configStore.resolveBankRoot() || '');
if (bankRoot === '' || !fs.existsSync(path.join(bankRoot, 'bank'))) {
    console.error('找不到题库根（用 --root 指定，或确认 PHYSICS_BANK_ROOT / 配置已就绪）');
    process.exit(2);
}
const dirs = layout(bankRoot);

/** 空占位题：去掉 djyproblem 环境与单独一行的可选参数（分值）后没有内容。 */
function isPlaceholder(tex) {
    return String(tex ?? '')
        .replace(/\\begin\{djyproblem\}(?:\[[^\]]*\])?/g, '')
        .replace(/\\end\{djyproblem\}/g, '')
        .replace(/^[ \t]*\[[^\]]*\][ \t]*$/gm, '')
        .replace(/[%\s]/g, '') === '';
}

/** 人工字段完整度（越大越优先保留）。 */
function completeness(meta) {
    let n = 0;
    for (const key of ['answer', 'analysis', 'review', 'reviewNote', 'source', 'difficulty']) {
        if (meta[key] !== null && meta[key] !== undefined && String(meta[key]).trim() !== '') n += 1;
    }
    n += Array.isArray(meta.tags) ? meta.tags.length : 0;
    n += Array.isArray(meta.knowledge) ? meta.knowledge.length : 0;
    n += Array.isArray(meta.catalog) ? meta.catalog.length : 0;
    n += meta.origin && typeof meta.origin === 'object'
        ? Object.values(meta.origin).filter((value) => String(value ?? '').trim() !== '').length
        : 0;
    return n;
}

function unionBy(listA, listB, keyOf) {
    const out = Array.isArray(listA) ? [...listA] : [];
    const seen = new Set(out.map(keyOf));
    for (const item of Array.isArray(listB) ? listB : []) {
        const key = keyOf(item);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

const items = fs.readdirSync(dirs.bank, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && fs.existsSync(path.join(dirs.bank, entry.name, 'meta.yml')))
    .map((entry) => entry.name)
    .sort();

const records = new Map();
for (const id of items) {
    const dir = path.join(dirs.bank, id);
    const meta = parseMeta(fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8'));
    const tex = fs.readFileSync(path.join(dir, 'q.tex'), 'utf8');
    const live = itemContentFingerprint(dirs, id, tex, meta);
    records.set(id, { id, dir, meta, tex, live, stale: live !== meta.fingerprint });
}

const groups = new Map();
for (const record of records.values()) {
    if (!groups.has(record.live)) groups.set(record.live, []);
    groups.get(record.live).push(record);
}
const duplicateGroups = [...groups.values()].filter((list) => list.length > 1);

const plan = { remove: [], merges: [], groups: [], refresh: [] };
for (const list of duplicateGroups) {
    const ranked = [...list].sort((a, b) => {
        const pa = isPlaceholder(a.tex) ? 1 : 0;
        const pb = isPlaceholder(b.tex) ? 1 : 0;
        if (pa !== pb) return pa - pb;
        const sa = completeness(a.meta);
        const sb = completeness(b.meta);
        if (sa !== sb) return sb - sa;
        const ca = String(a.meta.created ?? '');
        const cb = String(b.meta.created ?? '');
        if (ca !== cb) return ca < cb ? -1 : 1;
        return a.id < b.id ? -1 : 1;
    });
    const keep = ranked[0];
    const drop = ranked.slice(1);
    const merged = { ...keep.meta };
    const mergeNotes = [];
    for (const other of drop) {
        for (const key of ['answer', 'analysis', 'answerSource', 'review', 'reviewNote', 'source', 'difficulty']) {
            if (String(merged[key] ?? '').trim() === '' && String(other.meta[key] ?? '').trim() !== '') {
                merged[key] = other.meta[key];
                mergeNotes.push(`${key}<-${other.id}`);
            }
        }
        for (const key of ['tags', 'knowledge', 'catalog']) {
            if (Array.isArray(other.meta[key]) && other.meta[key].length > 0) {
                const next = unionBy(merged[key], other.meta[key], (entry) => (key === 'tags' ? String(entry) : String(entry?.id ?? entry?.name ?? entry)));
                if (next.length !== (Array.isArray(merged[key]) ? merged[key].length : 0)) {
                    merged[key] = next;
                    mergeNotes.push(`${key}<-${other.id}`);
                }
            }
        }
        if (other.meta.origin && typeof other.meta.origin === 'object') {
            merged.origin = merged.origin && typeof merged.origin === 'object' ? { ...merged.origin } : {};
            for (const [key, value] of Object.entries(other.meta.origin)) {
                if (String(merged.origin[key] ?? '').trim() === '' && String(value ?? '').trim() !== '') {
                    merged.origin[key] = value;
                    mergeNotes.push(`origin.${key}<-${other.id}`);
                }
            }
        }
    }
    plan.groups.push({
        fingerprint: keep.live.slice(0, 12),
        keep: keep.id,
        remove: drop.map((entry) => entry.id),
        placeholder: isPlaceholder(keep.tex),
        completeness: completeness(keep.meta),
        mergeNotes
    });
    plan.remove.push(...drop.map((entry) => entry.id));
    if (mergeNotes.length > 0) plan.merges.push({ id: keep.id, meta: merged, notes: mergeNotes, from: drop.map((entry) => entry.id) });
}
const removeSet = new Set(plan.remove);
for (const record of records.values()) {
    if (!removeSet.has(record.id) && record.stale) plan.refresh.push(record.id);
}

const summary = {
    bank: bankRoot,
    total: records.size,
    duplicateGroups: plan.groups.length,
    redundant: plan.remove.length,
    stale: records.size - [...records.values()].filter((record) => !record.stale).length,
    refresh: plan.refresh.length,
    groups: plan.groups
};

if (asJson) console.log(JSON.stringify({ ...summary, remove: plan.remove, refresh: plan.refresh }, null, 2));
else {
    console.log(`题库共 ${records.size} 题：重复指纹 ${plan.groups.length} 组（可回收 ${plan.remove.length} 题），陈旧指纹 ${summary.stale} 题（其中待刷新 ${plan.refresh.length} 题）`);
    for (const group of plan.groups) {
        console.log(`- 留 ${group.keep}${group.placeholder ? '（空占位题）' : ''}，回收 ${group.remove.join('、')}${group.mergeNotes.length ? `；合并字段：${group.mergeNotes.join('，')}` : ''}`);
    }
    if (plan.refresh.length > 0) console.log(`待刷新指纹：${plan.refresh.slice(0, 12).join(', ')}${plan.refresh.length > 12 ? ' …' : ''}`);
}

if (!apply) {
    if (!asJson) console.log('未写入任何文件。确认无误后加 --apply 执行（会先备份 meta.yml 与 index.json，再移入回收站并重建索引）。');
    process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupRoot = path.join(bankRoot, 'backups', `repair-fingerprints-${stamp}`);
fs.mkdirSync(backupRoot, { recursive: true });
const indexPath = path.join(bankRoot, 'index.json');
if (fs.existsSync(indexPath)) fs.copyFileSync(indexPath, path.join(backupRoot, 'index.json'));
const backupMeta = (id) => {
    const target = path.join(backupRoot, id, 'meta.yml');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(dirs.bank, id, 'meta.yml'), target);
};
const changedMetaIds = new Set([...plan.merges.map((entry) => entry.id), ...plan.refresh]);
for (const id of changedMetaIds) backupMeta(id);

function writeMeta(id, meta) {
    const metaFile = path.join(dirs.bank, id, 'meta.yml');
    const temp = `${metaFile}.tmp-${process.pid}`;
    fs.writeFileSync(temp, dumpMeta(meta), 'utf8');
    fs.renameSync(temp, metaFile);
}

// 1) 合并被回收条目的独有字段到保留条目
for (const merge of plan.merges) {
    const record = records.get(merge.id);
    const current = parseMeta(fs.readFileSync(path.join(record.dir, 'meta.yml'), 'utf8'));
    const next = { ...current, ...merge.meta };
    writeMeta(merge.id, next);
}

// 2) 用统一口径刷新陈旧指纹
let refreshed = 0;
for (const id of plan.refresh) {
    const dir = path.join(dirs.bank, id);
    const meta = parseMeta(fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8'));
    const tex = fs.readFileSync(path.join(dir, 'q.tex'), 'utf8');
    const live = itemContentFingerprint(dirs, id, tex, meta);
    if (live === meta.fingerprint) continue;
    writeMeta(id, { ...meta, fingerprint: live });
    refreshed += 1;
}

// 3) 回收重复条目（deleteItems 内部重建索引）
const deletion = deleteItems(dirs, plan.remove);
rebuildIndex(dirs);
fs.writeFileSync(path.join(backupRoot, 'manifest.json'), JSON.stringify({
    stamp, summary, remove: plan.remove, mergeIds: plan.merges.map((entry) => entry.id), refresh: plan.refresh, trash: deletion.trash, failed: deletion.failed
}, null, 2), 'utf8');

console.log(`完成：回收 ${deletion.removed.length} 题${deletion.failed.length ? `（失败 ${deletion.failed.length}）` : ''}，刷新指纹 ${refreshed} 题，重建索引完成`);
console.log(`备份：${backupRoot}`);
if (deletion.failed.length > 0) console.log('回收失败：', JSON.stringify(deletion.failed));
