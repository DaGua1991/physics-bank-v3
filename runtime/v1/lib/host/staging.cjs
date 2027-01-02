'use strict';

/**
 * 会话级临时入库（STG）仓库：`<题库根>/_staging/<batchId>/`。
 *
 * 设计规则（第 12 轮方案）：
 *   - 暂存题目 ID 使用独立编号体系 `TMP-YYYY-NNNN`（`_staging/id-sequence.json`）；
 *   - 暂存批次 ID `STG-YYYYMMDD-<6位hex>`；
 *   - 未确认的暂存批次在编辑框关闭后保留 24h（关闭时刷新 expiresAt），过期自动清理；
 *   - 暂存区不淘汰旧草稿箱（_drafts），但导入产物统一落在这里等待“编辑确认”；
 *   - 确认动作依据「前置流程 + 当前数据状态」解析：
 *       * 待入库暂存题（originKind=import）→ 正式入库（新建 / 覆盖 / 冲突 / 重复）；
 *       * 已入库题目编辑（originKind=edit，refId=已入库 ID）→ 修改已入库题目；
 *   - 取消（discard）只清暂存项；确认成功后同样清掉暂存项。
 *
 * 只提供数据层函数（CJS）；HTTP 路由见 routes.cjs。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { repairQtexText } = require('./qtex-spec.cjs');

const BATCH_PREFIX = 'STG-';
const ITEM_ID_PATTERN = /^TMP-\d{4}-\d{4}$/;
const BATCH_ID_PATTERN = /^STG-\d{8}-[0-9a-f]{6}$/;

/** 暂存保留时长：24 小时（编辑框关闭后重新计时）。 */
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FIGURE_BYTES = 16 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

class StagingError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.name = 'StagingError';
        this.code = code;
        this.status = status;
    }
}

function nowIso() {
    return new Date().toISOString();
}

function isItemId(id) {
    return typeof id === 'string' && ITEM_ID_PATTERN.test(id);
}

function isBatchId(id) {
    return typeof id === 'string' && BATCH_ID_PATTERN.test(id);
}

function stagingRoot(dirs) {
    return dirs.staging || path.join(dirs.root, '_staging');
}

function batchDir(dirs, batchId) {
    if (!isBatchId(batchId)) throw new StagingError('bad-batch-id', `批次编号不合法：${batchId}`);
    return path.join(stagingRoot(dirs), batchId);
}

function itemDir(dirs, batchId, itemId) {
    if (!isItemId(itemId)) throw new StagingError('bad-item-id', `暂存题编号不合法：${itemId}`);
    return path.join(batchDir(dirs, batchId), itemId);
}

function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
}

function writeAtomicBuffer(file, buffer) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, file);
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/** 分配下一个暂存题 ID：`TMP-YYYY-NNNN`（跨年重置，持久序列）。 */
function nextItemId(dirs) {
    const root = stagingRoot(dirs);
    fs.mkdirSync(root, { recursive: true });
    const file = path.join(root, 'id-sequence.json');
    const year = new Date().getFullYear();
    const state = readJson(file) || {};
    let seq = state.year === year ? Number(state.seq) || 0 : 0;
    seq += 1;
    writeAtomic(file, `${JSON.stringify({ year, seq, updatedAt: nowIso() }, null, 2)}\n`);
    return `TMP-${year}-${String(seq).padStart(4, '0')}`;
}

function newBatchId() {
    const date = new Date();
    const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    return `STG-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * 从 tex 提取题图与全部图引用（与 workbench-source 的 extractFigures 同口径简化版）。
 * 题图 figs：全部 \includegraphics 目标（去重）；assets：按出现顺序带宽度与对齐。
 */
function extractFigures(tex) {
    const source = String(tex ?? '').replace(/^[ \t]*%.*$/gm, '');
    const refs = [];
    const seen = new Set();
    const re = /\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g;
    let match;
    while ((match = re.exec(source)) !== null) {
        const file = match[2].trim().replace(/^["']|["']$/g, '');
        if (file === '') continue;
        const width = /width\s*=\s*([\d.]+)\s*cm/.exec(match[1] ?? '');
        const widthCm = width ? Number(width[1]) : null;
        refs.push({ file, widthCm });
        seen.add(file);
    }
    return { figs: [...seen], assets: refs };
}

function formatGuatexOnly(raw) {
    let formatGuatex;
    try {
        formatGuatex = require('./tex-format.cjs').formatGuatex;
    } catch {
        formatGuatex = null;
    }
    const source = String(raw ?? '');
    if (typeof formatGuatex === 'function') {
        try {
            const formatted = formatGuatex(source);
            if (formatted.ok) return formatted.tex.endsWith('\n') ? formatted.tex : `${formatted.tex}\n`;
        } catch { /* 保底原文 */ }
    }
    return source.endsWith('\n') ? source : `${source}\n`;
}

/** 暂存写盘统一口径：先缩进整理，再规范自检 + 无损自动修复；任何异常静默降级，不阻断保存。 */
function formatTexWithSpec(raw) {
    let tex = formatGuatexOnly(raw);
    let spec = { specFixed: 0, specWarnings: [], specNotice: '' };
    try {
        const res = repairQtexText(tex);
        if (res.changed) tex = res.tex;
        spec = { specFixed: res.specFixed, specWarnings: res.specWarnings, specNotice: res.specNotice };
    } catch { /* 规范检查异常不影响暂存写入 */ }
    return { tex, ...spec };
}

function formatTex(raw) {
    return formatTexWithSpec(raw).tex;
}

function hashTex(tex) {
    return crypto.createHash('sha256').update(String(tex ?? '')).digest('hex');
}

function excerptOf(tex) {
    const text = String(tex ?? '')
        .replace(/\\begin\{djyproblem\}(\[[^\]]*\])?/g, '')
        .replace(/\\end\{djyproblem\}/g, '')
        .replace(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g, '')
        .replace(/\\djyxx[\s\S]*$/, '')
        .replace(/\\[a-zA-Z]+/g, ' ')
        .replace(/[{}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return text.slice(0, 120);
}

function normalizeSource(source, fallback = { kind: 'import', name: '' }) {
    const kind = typeof source?.kind === 'string' && source.kind !== '' ? source.kind : fallback.kind;
    const name = typeof source?.name === 'string' ? source.name : (fallback.name ?? '');
    return { kind, name };
}

function decodeFigure(data, label) {
    if (typeof data !== 'string' || data === '') throw new StagingError('bad-figure', `${label}：缺少图片数据`);
    const base64 = data.replace(/^data:[^,]+,/, '');
    if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) throw new StagingError('bad-figure', `${label}：不是合法的 base64`);
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) throw new StagingError('bad-figure', `${label}：图片数据为空`);
    if (buffer.length > MAX_FIGURE_BYTES) throw new StagingError('bad-figure', `${label}：超过 16MB`);
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new StagingError('bad-figure', `${label}：不是 PNG`);
    return buffer;
}

/** 保存 item 的 figures 数组到 `<itemDir>/fig/qN.png`，并把 tex 里的占位符替换为真实路径。 */
function writeItemFigures(dir, tex, figures) {
    const figDir = path.join(dir, 'fig');
    fs.mkdirSync(figDir, { recursive: true });
    // 清理旧图
    for (const name of fs.readdirSync(figDir)) {
        if (/^q\d+\.png$/.test(name)) fs.rmSync(path.join(figDir, name), { force: true });
    }
    let nextTex = String(tex ?? '');
    const list = Array.isArray(figures) ? figures : [];
    list.forEach((figure, index) => {
        const file = `fig/q${index + 1}.png`;
        const buffer = decodeFigure(figure?.data, `第 ${index + 1} 张题图`);
        writeAtomicBuffer(path.join(dir, file), buffer);
        if (figure?.key !== undefined) {
            const escaped = String(figure.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            nextTex = nextTex.replace(new RegExp(`\\{\\{fig:${escaped}\\}\\}`, 'g'), file);
        }
        nextTex = nextTex.replace(new RegExp(`\\{\\{fig:${index + 1}\\}\\}`, 'g'), file);
    });
    return nextTex;
}

function itemSummary(item) {
    return {
        id: item.id,
        batchId: item.batchId,
        title: item.title || '',
        type: item.meta?.type || '选择题',
        source: item.meta?.source || item.source?.name || '',
        status: item.status || 'staged',
        updatedAt: item.updatedAt,
        excerpt: excerptOf(item.tex),
        meta: item.meta ?? {},
        figs: Array.isArray(item.figs) ? item.figs : [],
        assets: Array.isArray(item.assets) ? item.assets : [],
        overwriteTarget: item.overwriteTarget ?? null,
        specFixed: item.specFixed ?? 0,
        specWarnings: Array.isArray(item.specWarnings) ? item.specWarnings : []
    };
}

function itemFull(item, batch) {
    return {
        ...itemSummary(item),
        tex: item.tex ?? '',
        hash: item.hash ?? hashTex(item.tex ?? ''),
        sourceRef: item.source ?? batch?.source ?? { kind: 'import', name: '' },
        originKind: item.originKind || 'import',
        refId: item.refId ?? null,
        batch: batch ? { id: batch.id, source: batch.source, createdAt: batch.createdAt, expiresAt: batch.expiresAt, closedAt: batch.closedAt ?? null } : null,
        createdAt: item.createdAt,
        assetScope: 'staging',
        assetRoot: batch ? `${batch.id}/${item.id}` : undefined
    };
}

function readBatchFile(dirs, batchId) {
    return readJson(path.join(batchDir(dirs, batchId), 'batch.json'));
}

function writeBatchFile(dirs, batch) {
    batch.updatedAt = nowIso();
    writeAtomic(path.join(batchDir(dirs, batch.id), 'batch.json'), `${JSON.stringify(batch, null, 2)}\n`);
    return batch;
}

function readItem(dirs, batchId, itemId) {
    return readJson(path.join(itemDir(dirs, batchId, itemId), 'item.json'));
}

function writeItem(dirs, batchId, itemId, item) {
    item.updatedAt = nowIso();
    item.hash = hashTex(item.tex ?? '');
    writeAtomic(path.join(itemDir(dirs, batchId, itemId), 'item.json'), `${JSON.stringify(item, null, 2)}\n`);
    return item;
}

/** 清理过期批次（expiresAt 到期）。 */
function cleanupExpired(dirs) {
    const root = stagingRoot(dirs);
    let entries;
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return 0;
    }
    const now = Date.now();
    let removed = 0;
    for (const entry of entries) {
        if (!entry.isDirectory() || !isBatchId(entry.name)) continue;
        const batch = readJson(path.join(root, entry.name, 'batch.json'));
        const deadline = Date.parse(batch?.expiresAt ?? batch?.updatedAt ?? '') || 0;
        // 目录存在但没有 batch.json 的残骸同样按 mtime 判过期
        let expired = deadline > 0 ? deadline <= now : false;
        if (deadline === 0) {
            try {
                const stat = fs.statSync(path.join(root, entry.name));
                expired = stat.mtimeMs + TTL_MS <= now;
            } catch { expired = false; }
        }
        if (expired) {
            fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
            removed += 1;
        }
    }
    return removed;
}

function findItem(dirs, itemId) {
    if (!isItemId(itemId)) throw new StagingError('bad-item-id', `暂存题编号不合法：${itemId}`);
    let entries;
    try {
        entries = fs.readdirSync(stagingRoot(dirs), { withFileTypes: true });
    } catch {
        return null;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || !isBatchId(entry.name)) continue;
        const item = readItem(dirs, entry.name, itemId);
        if (item) return { item, batch: readBatchFile(dirs, entry.name) };
    }
    return null;
}

function saveItemToBatch(dirs, batch, payload, index) {
    const itemId = nextItemId(dirs);
    const dir = itemDir(dirs, batch.id, itemId);
    fs.mkdirSync(dir, { recursive: true });
    const rawTex = String(payload.tex ?? '');
    const tex = writeItemFigures(dir, rawTex, payload.figures);
    const { tex: formatted, specFixed, specWarnings } = formatTexWithSpec(tex);
    const meta = require('./drafts.cjs').normalizeMeta(payload.meta ?? {}, undefined);
    const derived = extractFigures(formatted);
    const item = {
        id: itemId,
        batchId: batch.id,
        source: batch.source,
        originKind: payload.originKind === 'edit' ? 'edit' : 'import',
        refId: typeof payload.refId === 'string' && payload.refId !== '' ? payload.refId : null,
        overwriteTarget: typeof payload.overwriteTarget === 'string' && payload.overwriteTarget !== '' ? payload.overwriteTarget : null,
        appendSource: payload.appendSource === true,
        title: typeof payload.title === 'string' && payload.title !== '' ? payload.title : `暂存题 ${payload.order ?? index + 1}`,
        tex: formatted,
        hash: hashTex(formatted),
        meta,
        figs: derived.figs,
        assets: derived.assets,
        status: 'staged',
        specFixed,
        specWarnings,
        createdAt: nowIso(),
        updatedAt: nowIso()
    };
    writeAtomic(path.join(dir, 'item.json'), `${JSON.stringify(item, null, 2)}\n`);
    writeAtomic(path.join(dir, 'q.tex'), formatted);
    return item;
}

/**
 * 创建暂存批次。
 * payload:
 *   source: { kind, name }
 *   items: [{ tex, title?, meta?, figures?: [{data,widthCm,role,slot,key,placement,box}], overwriteTarget?, appendSource? }]
 *   draftIds: [draftId]（可选；与 items 合并，从 _drafts 迁移内容）
 *   overwriteByDraft: { draftId: targetId }（配合 draftIds，记录 tex 判重覆盖目标）
 */
function createBatch(dirs, payload = {}) {
    cleanupExpired(dirs);
    const source = normalizeSource(payload.source, { kind: 'import', name: '' });
    const itemsPayload = Array.isArray(payload.items) ? payload.items : [];
    const draftIds = Array.isArray(payload.draftIds) ? payload.draftIds.filter((id) => typeof id === 'string' && id !== '') : [];
    if (itemsPayload.length === 0 && draftIds.length === 0) {
        throw new StagingError('empty-batch', '暂存批次至少需要一道题');
    }
    const batch = {
        id: newBatchId(),
        source,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        closedAt: null,
        expiresAt: new Date(Date.now() + TTL_MS).toISOString(),
        items: []
    };
    const batchPath = batchDir(dirs, batch.id);
    fs.mkdirSync(batchPath, { recursive: true });
    writeBatchFile(dirs, batch);

    try {
        itemsPayload.forEach((entry, index) => {
            const item = saveItemToBatch(dirs, batch, entry, index);
            batch.items.push(item.id);
        });

        // 从既有草稿迁移（一键入库 / TeX 扫描）：读 draft.json 与 fig/qN.png
        if (draftIds.length > 0) {
            const draftsMod = require('./drafts.cjs');
            const overwriteMap = payload.overwriteByDraft && typeof payload.overwriteByDraft === 'object' ? payload.overwriteByDraft : {};
            for (const draftId of draftIds) {
                const draft = draftsMod.readDraft(dirs, draftId);
                if (!draft) continue;
                const itemId = nextItemId(dirs);
                const dir = itemDir(dirs, batch.id, itemId);
                fs.mkdirSync(path.join(dir, 'fig'), { recursive: true });
                const draftFigDir = path.join(dirs.drafts, draftId, 'fig');
                const allFigs = [...(Array.isArray(draft.figs) ? draft.figs : []), ...(Array.isArray(draft.optionFigs) ? draft.optionFigs : [])];
                const fileNames = new Set();
                for (const fig of allFigs) {
                    const name = path.basename(String(fig?.file ?? ''));
                    if (name !== '') fileNames.add(name);
                }
                // 按 qN.png 顺序复制全部实际存在的图
                try {
                    for (const name of fs.readdirSync(draftFigDir)) {
                        if (!/^q\d+\.png$/.test(name)) continue;
                        writeAtomicBuffer(path.join(dir, 'fig', name), fs.readFileSync(path.join(draftFigDir, name)));
                    }
                } catch { /* 无图 */ }
                const { tex, specFixed, specWarnings } = formatTexWithSpec(String(draft.tex ?? ''));
                const derived = extractFigures(tex);
                const meta = draftsMod.normalizeMeta(draft.meta ?? {}, undefined);
                const item = {
                    id: itemId,
                    batchId: batch.id,
                    source: normalizeSource(draft.source, source),
                    originKind: 'import',
                    refId: null,
                    overwriteTarget: typeof overwriteMap[draftId] === 'string' && overwriteMap[draftId] !== '' ? overwriteMap[draftId] : null,
                    appendSource: overwriteMap[draftId] ? true : false,
                    title: draft.title || `暂存题 ${batch.items.length + 1}`,
                    tex,
                    hash: hashTex(tex),
                    meta,
                    figs: derived.figs,
                    assets: derived.assets,
                    status: 'staged',
                    specFixed,
                    specWarnings,
                    createdAt: nowIso(),
                    updatedAt: nowIso()
                };
                writeAtomic(path.join(dir, 'item.json'), `${JSON.stringify(item, null, 2)}\n`);
                writeAtomic(path.join(dir, 'q.tex'), tex);
                batch.items.push(item.id);
            }
        }
        writeBatchFile(dirs, batch);
    } catch (error) {
        fs.rmSync(batchPath, { recursive: true, force: true });
        throw error;
    }
    return { batch, items: batch.items.map((id) => readItem(dirs, batch.id, id)).filter(Boolean) };
}

function listBatches(dirs) {
    cleanupExpired(dirs);
    const root = stagingRoot(dirs);
    let entries;
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return [];
    }
    const batches = [];
    for (const entry of entries) {
        if (!entry.isDirectory() || !isBatchId(entry.name)) continue;
        const batch = readJson(path.join(root, entry.name, 'batch.json'));
        if (!batch) continue;
        const items = (Array.isArray(batch.items) ? batch.items : [])
            .map((id) => readItem(dirs, batch.id, id))
            .filter(Boolean)
            .map(itemSummary);
        if (items.length === 0) continue;
        batches.push({
            id: batch.id,
            source: batch.source,
            createdAt: batch.createdAt,
            updatedAt: batch.updatedAt,
            closedAt: batch.closedAt ?? null,
            expiresAt: batch.expiresAt,
            items
        });
    }
    return batches.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/** 关闭编辑框：刷新 24h 倒计时（暂存批次保留）。 */
function closeBatch(dirs, batchId) {
    const batch = readBatchFile(dirs, batchId);
    if (!batch) throw new StagingError('batch-not-found', `暂存批次不存在：${batchId}`, 404);
    batch.closedAt = nowIso();
    batch.expiresAt = new Date(Date.now() + TTL_MS).toISOString();
    writeBatchFile(dirs, batch);
    return batch;
}

function touchBatch(dirs, batchId) {
    const batch = readBatchFile(dirs, batchId);
    if (!batch) return null;
    batch.expiresAt = new Date(Date.now() + TTL_MS).toISOString();
    writeBatchFile(dirs, batch);
    return batch;
}

function deleteBatch(dirs, batchId) {
    const dir = batchDir(dirs, batchId);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
}

function readItemFull(dirs, itemId) {
    cleanupExpired(dirs);
    const found = findItem(dirs, itemId);
    if (!found) throw new StagingError('item-not-found', `暂存题不存在或已过期：${itemId}`, 404);
    return found;
}

/** 保存暂存题（源码 / 元数据），返回最新完整条目。 */
function updateItem(dirs, itemId, patch = {}) {
    const { item, batch } = readItemFull(dirs, itemId);
    const dir = itemDir(dirs, batch.id, itemId);
    if (typeof patch.baseHash === 'string' && patch.baseHash !== '' && patch.baseHash !== item.hash) {
        throw new StagingError('stale-source', '暂存题已被修改，请刷新后再编辑', 409);
    }
    if (typeof patch.tex === 'string') {
        const { tex: nextTex, specFixed, specWarnings } = formatTexWithSpec(patch.tex);
        const derived = extractFigures(nextTex);
        item.tex = nextTex;
        item.specFixed = specFixed;
        item.specWarnings = specWarnings;
        item.figs = derived.figs;
        item.assets = derived.assets;
        writeAtomic(path.join(dir, 'q.tex'), nextTex);
    }
    if (patch.meta !== undefined && patch.meta !== null && typeof patch.meta === 'object') {
        item.meta = require('./drafts.cjs').normalizeMeta(patch.meta, item.meta);
    }
    if (typeof patch.title === 'string') item.title = patch.title;
    if (Array.isArray(patch.figures)) {
        // 整批替换题图（框选裁图等）
        const nextTex = writeItemFigures(dir, item.tex ?? '', patch.figures);
        const { tex: next, specFixed, specWarnings } = formatTexWithSpec(nextTex);
        const derived = extractFigures(next);
        item.tex = next;
        item.specFixed = specFixed;
        item.specWarnings = specWarnings;
        item.figs = derived.figs;
        item.assets = derived.assets;
        writeAtomic(path.join(dir, 'q.tex'), next);
    }
    writeItem(dirs, batch.id, itemId, item);
    touchBatch(dirs, batch.id);
    return itemFull(item, batch);
}

function discardItem(dirs, itemId) {
    const { batch } = readItemFull(dirs, itemId);
    fs.rmSync(itemDir(dirs, batch.id, itemId), { recursive: true, force: true });
    batch.items = (batch.items ?? []).filter((id) => id !== itemId);
    if (batch.items.length === 0) {
        fs.rmSync(batchDir(dirs, batch.id), { recursive: true, force: true });
    } else {
        writeBatchFile(dirs, batch);
    }
    return { removed: itemId, batchId: batch.id, rest: batch.items.length };
}

/** 把暂存题转成草稿并调用统一 commit（新建 / 覆盖）。 */
async function commitItemToBank(dirs, item, { overwriteTarget = null } = {}) {
    const draftsMod = require('./drafts.cjs');
    const commitMod = require('./commit.cjs');
    const dir = itemDir(dirs, batchIdOfItem(dirs, item.id), item.id);
    const draft = draftsMod.createDraft(dirs, { source: item.source ?? { kind: 'staging', name: '' }, tex: '' });
    try {
        const figDir = path.join(dir, 'fig');
        const figures = [];
        let names = [];
        try { names = fs.readdirSync(figDir).filter((name) => /^q\d+\.png$/.test(name)).sort((a, b) => Number(a.slice(1, -4)) - Number(b.slice(1, -4))); } catch { names = []; }
        for (const name of names) {
            figures.push({ data: `data:image/png;base64,${fs.readFileSync(path.join(figDir, name)).toString('base64')}` });
        }
        if (figures.length > 0) draftsMod.saveFigures(dirs, draft.id, figures);
        draftsMod.saveDraft(dirs, draft.id, {
            tex: item.tex ?? '',
            title: item.title ?? '',
            meta: item.meta ?? {},
            source: item.source ?? { kind: 'staging', name: '' }
        });
        const current = draftsMod.readDraft(dirs, draft.id);
        const result = await commitMod.commit(dirs, current, {
            skipIndex: true,
            overwriteTarget: overwriteTarget || null,
            appendSource: item.appendSource === true || overwriteTarget !== null
        });
        return result;
    } finally {
        draftsMod.deleteDraft(dirs, draft.id);
    }
}

function batchIdOfItem(dirs, itemId) {
    const found = findItem(dirs, itemId);
    if (!found) throw new StagingError('item-not-found', `暂存题不存在：${itemId}`, 404);
    return found.batch.id;
}

/**
 * 确认暂存题。
 * 动作解析：
 *   - edit 来源（refId 已入库题）→ update：覆盖回原题并应用元数据修改；
 *   - import 来源：
 *       * 指定覆盖目标且目标存在 → overwrite；
 *       * 未指定覆盖目标但调用方显式 overwriteTarget 且存在 → overwrite；
 *       * 内容指纹与已入库重复 → duplicate（不写入，保留暂存题并返回已存在 ID）；
 *       * 否则 → create。
 *
 * 成功后移除暂存项；批次为空则删除批次目录。
 */
async function confirmItem(dirs, itemId, options = {}) {
    const { item, batch } = readItemFull(dirs, itemId);
    const indexerMod = require('./indexer.cjs');
    const builder = require('./build.cjs');

    const explicitTarget = typeof options.overwriteTarget === 'string' && options.overwriteTarget !== '' ? options.overwriteTarget : '';
    const existingEdit = item.originKind === 'edit' && typeof item.refId === 'string' && item.refId !== ''
        ? path.join(dirs.bank, item.refId)
        : null;
    const editTargetExists = existingEdit && fs.existsSync(existingEdit);
    const targetId = editTargetExists ? item.refId : (item.overwriteTarget || explicitTarget);
    const targetExists = targetId ? fs.existsSync(path.join(dirs.bank, targetId)) : false;

    let action = 'create';
    let result = null;
    if (editTargetExists) action = 'update';
    else if (targetExists) action = 'overwrite';

    const draftBefore = item.meta ?? {};

    if (action === 'update' || action === 'overwrite') {
        try {
            result = await commitItemToBank(dirs, item, { overwriteTarget: targetId });
        } catch (error) {
            if (error instanceof require('./commit.cjs').CommitError) {
                throw new StagingError(error.code || 'commit-failed', error.message);
            }
            throw error;
        }
    } else {
        try {
            result = await commitItemToBank(dirs, item, {});
        } catch (error) {
            if (error instanceof require('./commit.cjs').CommitError) {
                // 指纹重复：已入库过同一内容 —— 保留暂存题，返回冲突信息由前端提示
                const message = String(error.message || '');
                if (error.code === 'duplicate' || /重复|duplicate/i.test(message)) {
                    throw new StagingError('duplicate', '题库中已存在内容完全相同的题目', 409);
                }
                throw new StagingError(error.code || 'commit-failed', error.message);
            }
            throw error;
        }
    }

    if (result?.duplicate === true && action === 'create') {
        return {
            ok: false,
            code: 'duplicate',
            action: 'duplicate',
            id: result.id || null,
            message: `题库中已存在内容相同的题目：${result.id || ''}`,
            item: itemFull(item, batch)
        };
    }

    // 覆盖/修改已入库题：把用户在暂存编辑中修改的元数据一并写入（commit 覆盖只换内容/题图，保留旧 meta）
    if ((action === 'update' || action === 'overwrite') && result?.id) {
        try {
            builder.updateItems(dirs, { ids: [result.id], patch: draftsPatchFromMeta(item.meta ?? draftBefore) });
        } catch { /* meta patch 失败不撤销已写入的内容 */ }
    }

    // 移除暂存项
    fs.rmSync(itemDir(dirs, batch.id, itemId), { recursive: true, force: true });
    batch.items = (batch.items ?? []).filter((id) => id !== itemId);
    if (batch.items.length === 0) {
        fs.rmSync(batchDir(dirs, batch.id), { recursive: true, force: true });
    } else {
        writeBatchFile(dirs, batch);
    }
    try { indexerMod.applyIndexDelta(dirs, { upsert: [result?.id ?? targetId].filter(Boolean) }); } catch { /* 下次读取会重建 */ }
    return {
        ok: true,
        action,
        id: result?.id ?? targetId,
        overwritten: action === 'overwrite' || action === 'update',
        created: action === 'create',
        duplicate: result?.duplicate === true,
        rest: batch.items.length,
        batchId: batch.id,
        specFixed: (Number(item.specFixed) || 0) + (Number(result?.specFixed) || 0),
        specWarnings: Array.isArray(result?.specWarnings) ? result.specWarnings : []
    };
}

/** 只挑出可安全批量写入 meta 的字段（不含派生图/指纹）。 */
function draftsPatchFromMeta(meta) {
    const keys = ['board', 'type', 'tags', 'source', 'knowledge', 'catalog', 'track', 'stage', 'difficulty', 'kind', 'review', 'reviewNote', 'answer', 'analysis', 'answerSource', 'origin'];
    const patch = {};
    for (const key of keys) {
        if (meta[key] !== undefined) patch[key] = meta[key];
    }
    return patch;
}

module.exports = {
    TTL_MS,
    ITEM_ID_PATTERN,
    BATCH_ID_PATTERN,
    StagingError,
    isItemId,
    isBatchId,
    stagingRoot,
    batchDir,
    itemDir,
    nextItemId,
    newBatchId,
    extractFigures,
    formatTex,
    hashTex,
    excerptOf,
    createBatch,
    listBatches,
    closeBatch,
    touchBatch,
    deleteBatch,
    readItem,
    readItemFull,
    updateItem,
    discardItem,
    confirmItem,
    cleanupExpired,
    itemSummary,
    itemFull
};
