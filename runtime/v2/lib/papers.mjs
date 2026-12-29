/**
 * 精品试卷树：轻量状态存储 + 路由。
 *
 * 试卷 = 一组有序题目 ID（不复制题目正文/答案/图片）。
 * 数据落点：**题库内** `<bankRoot>/工具箱/试卷/papers.json`，与判卷 `工具箱/judge/`
 * 同级，随题库整体备份/迁移。只写这一个子目录，`bank/<id>/` 题目本体只读。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configStore from '../../config-store.cjs';
import { randomUUID } from 'node:crypto';

const PREFIX = '/physics-bank-v2';
const PAPERS_PREFIX = `${PREFIX}/papers`;

const bankRoot = () => path.resolve(configStore.resolveBankRoot() || configStore.suggestedBankRoot());
const papersDir = () => path.join(bankRoot(), '工具箱', '试卷');
const storeFile = () => path.join(papersDir(), 'papers.json');

const json = (res, status, value) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
};
const now = () => new Date().toISOString();
const newId = () => String(randomUUID()).replace(/-/g, '').slice(0, 10);
const emptyStore = () => ({ version: 1, paperTree: { nodes: [] }, sourceGroups: {} });

/**
 * 精品卷元数据白名单（2026-12-09）。
 * 全部可选：旧节点缺字段时前端用 ?? '' 兜底，不改历史数据、不写迁移脚本。
 * 注意：只是卷级别的描述字段；题目本体 meta.yml 一概不动。
 */
const PAPER_META_FIELDS = ['stage', 'grade', 'year', 'region', 'school', 'source', 'note'];
const PAPER_META_LIMITS = { stage: 40, grade: 20, year: 12, region: 40, school: 80, source: 120, note: 500 };

/** 文件夹元数据白名单（2026-12-23）：全部可选，旧节点缺字段由前端兜底。 */
const FOLDER_META_FIELDS = ['note', 'color'];
const FOLDER_META_LIMITS = { note: 500, color: 32 };

/**
 * 精品卷导出配置（决策 5，2026-12-23；2026-12-26 调整）：
 * 可选字段，旧节点缺省合法、不迁移。写入严格校验（非法值整次不落盘）；读取按字段容错兜底。
 * 模板缺省为 guaExam（试卷模板）；「试卷信息」写入卷头第 3 行（\date）。
 * 答题卡配置不在此处保存，留待后续「考试阅卷」针对试卷处理。
 */
const EXPORT_TEMPLATES = ['guaExam', 'guaLearningPlan'];
const EXPORT_GROUP_BY = ['none', 'track', 'type', 'board', 'difficulty', 'kind', 'source'];
const EXPORT_DEFAULTS = {
    template: 'guaExam', title: '', paperInfo: '', groupBy: 'none',
    printAnswer: false, compile: true, clean: true
};

class ExportConfigError extends Error {
    constructor(field, message) {
        super(message || `导出配置字段不合法：${field}`);
        this.name = 'ExportConfigError';
        this.code = 'bad-export-config';
        this.field = field;
    }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function invalid(field) { throw new ExportConfigError(field); }

/** 已知字段逐个校验；strict=true 时非法即抛（写入），否则回退默认（读取容错）。 */
function pickTemplate(value, strict) {
    if (value === undefined) return undefined;
    if (typeof value === 'string' && EXPORT_TEMPLATES.includes(value)) return value;
    if (strict) invalid('template');
    return EXPORT_DEFAULTS.template;
}
function pickBool(value, field, strict, fallback) {
    if (value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    if (strict) invalid(field);
    return fallback;
}
function pickTitle(value, strict) {
    if (value === undefined) return '';
    if (typeof value === 'string' && value.length <= 120) return value;
    if (strict) invalid('title');
    return typeof value === 'string' ? value.slice(0, 120) : '';
}
function pickPaperInfo(value, strict) {
    if (value === undefined) return '';
    if (typeof value === 'string' && value.length <= 200) return value.trim();
    if (strict) invalid('paperInfo');
    return typeof value === 'string' ? value.trim().slice(0, 200) : '';
}
function pickGroupBy(value, strict) {
    if (value === undefined) return undefined;
    if (typeof value === 'string' && EXPORT_GROUP_BY.includes(value)) return value;
    if (strict) invalid('groupBy');
    return 'none';
}
/**
 * 归一化 exportConfig（写入严格 / 读取容错）。
 * 未知键一律丢弃（旧数据里的 card 等答题卡字段不再输出）。
 */
function normalizeExportConfig(input, { strict = false } = {}) {
    if (!isPlainObject(input)) {
        if (strict) invalid('exportConfig');
        return { ...EXPORT_DEFAULTS };
    }
    const out = {
        template: pickTemplate(input.template, strict) ?? EXPORT_DEFAULTS.template,
        title: pickTitle(input.title, strict),
        paperInfo: pickPaperInfo(input.paperInfo, strict),
        groupBy: pickGroupBy(input.groupBy, strict) ?? 'none',
        printAnswer: pickBool(input.printAnswer, 'printAnswer', strict, false) ?? false,
        compile: pickBool(input.compile, 'compile', strict, true) ?? true,
        clean: pickBool(input.clean, 'clean', strict, true) ?? true
    };
    return out;
}

function sanitizeExportNode(node) {
    if (node.type === 'paper' && node.exportConfig !== undefined && node.exportConfig !== null) {
        return { ...node, exportConfig: normalizeExportConfig(node.exportConfig, { strict: false }) };
    }
    return node;
}

function applyFolderMeta(node, body) {
    if (node.type !== 'folder' || !body || typeof body !== 'object') return;
    for (const field of FOLDER_META_FIELDS) {
        if (body[field] === undefined) continue;
        const limit = FOLDER_META_LIMITS[field] ?? 120;
        node[field] = String(body[field] ?? '').trim().slice(0, limit);
    }
}

/** 手动排序号：文件夹/试卷通用；不传时不动，空值清除。 */
function applyNodeOrder(node, body) {
    if (!body || typeof body !== 'object' || body.order === undefined) return;
    if (body.order === null || body.order === '') { delete node.order; return; }
    const value = Number(body.order);
    if (Number.isFinite(value)) node.order = value;
}

/** 同级副本递增命名：原文名 副本2、副本3……（自动剥离已有副本后缀）。 */
function nextCopyName(nodes, parentId, sourceName) {
    const base = String(sourceName ?? '').replace(/\s*副本\d+$/, '').trim() || '未命名';
    const used = new Set(
        nodes
            .filter((node) => (node.parent ?? null) === (parentId ?? null))
            .map((node) => String(node.name ?? '').trim())
    );
    let index = 2;
    while (used.has(`${base} 副本${index}`)) index += 1;
    return `${base} 副本${index}`;
}

/** 深复制节点（文件夹连同全部子文件夹与试卷）；返回新根节点与实际复制数量。 */
function copyNodeDeep(nodes, sourceId, targetParent, stamp) {
    const original = nodes.map((node) => ({ ...node }));
    const byId = new Map(original.map((node) => [node.id, node]));
    const source = byId.get(sourceId);
    if (!source) return null;
    const rootParent = targetParent === undefined ? (source.parent ?? null) : targetParent;
    const rootName = nextCopyName(original, rootParent, source.name);
    const created = [];
    const clone = (originalId, parentId, isRoot) => {
        const src = byId.get(originalId);
        if (!src) return null;
        const node = {
            id: newId(), type: src.type,
            name: isRoot ? rootName : src.name,
            parent: parentId, createdAt: stamp, updatedAt: stamp
        };
        if (src.type === 'paper') {
            node.ids = Array.isArray(src.ids) ? [...src.ids] : [];
            node.origin = 'manual';
            for (const field of PAPER_META_FIELDS) if (src[field] !== undefined) node[field] = src[field];
            if (Array.isArray(src.tags)) node.tags = [...src.tags];
            if (src.exportConfig !== undefined && src.exportConfig !== null) node.exportConfig = JSON.parse(JSON.stringify(src.exportConfig));
            node.downloads = 0;
            if (src.order !== undefined) node.order = src.order;
        } else {
            for (const field of FOLDER_META_FIELDS) if (src[field] !== undefined) node[field] = src[field];
            if (!isRoot && src.order !== undefined) node.order = src.order;
        }
        nodes.push(node);
        created.push(node);
        const children = original
            .filter((child) => (child.parent ?? null) === src.id)
            .sort((a, b) => {
                const oa = Number.isFinite(Number(a.order)) && a.order !== undefined ? Number(a.order) : Infinity;
                const ob = Number.isFinite(Number(b.order)) && b.order !== undefined ? Number(b.order) : Infinity;
                if (oa !== ob) return oa - ob;
                return original.indexOf(a) - original.indexOf(b);
            });
        for (const child of children) clone(child.id, node.id, false);
        return node;
    };
    const root = clone(source.id, rootParent, true);
    if (root && root.type === 'folder' && root.order === undefined) {
        const siblingOrders = original
            .filter((node) => (node.parent ?? null) === (rootParent ?? null) && node.type === 'folder')
            .map((node) => Number(node.order))
            .filter((value) => Number.isFinite(value));
        if (siblingOrders.length > 0) root.order = Math.max(...siblingOrders) + 1;
    }
    return { root, created };
}

/** 把请求体里的卷级元数据写入节点；只认白名单，字段缺失就跳过。 */
function applyPaperMeta(node, body) {
    if (node.type !== 'paper' || !body || typeof body !== 'object') return;
    for (const field of PAPER_META_FIELDS) {
        if (body[field] === undefined) continue;
        const limit = PAPER_META_LIMITS[field] ?? 120;
        node[field] = String(body[field] ?? '').trim().slice(0, limit);
    }
    if (body.tags !== undefined) {
        node.tags = Array.isArray(body.tags)
            ? [...new Set(body.tags.map((tag) => String(tag).trim()).filter(Boolean))].slice(0, 24)
            : [];
    }
    if (body.downloads !== undefined) {
        const value = Number(body.downloads);
        node.downloads = Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    }
    if (body.exportConfig !== undefined) {
        if (body.exportConfig === null) delete node.exportConfig;
        else node.exportConfig = normalizeExportConfig(body.exportConfig, { strict: true });
    }
}

/** 列表页用的派生统计；不落盘、不进 store，避免冗余与不一致。 */
function storeStats(store) {
    const papers = store.paperTree.nodes.filter((node) => node.type === 'paper');
    const folders = store.paperTree.nodes.filter((node) => node.type === 'folder');
    const uniqueIds = new Set(papers.flatMap((node) => Array.isArray(node.ids) ? node.ids : []));
    return { papers: papers.length, folders: folders.length, questions: uniqueIds.size };
}

function readStore() {
    const file = storeFile();
    if (!fs.existsSync(file)) return emptyStore();
    try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || typeof data !== 'object' || !data.paperTree || !Array.isArray(data.paperTree.nodes)) return emptyStore();
        return data;
    } catch {
        return emptyStore();
    }
}

function writeStore(data) {
    const dir = papersDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = storeFile();
    if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.bak`); } catch { /* 备份失败不阻断保存 */ }
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
}

async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    if (text === '') return {};
    return JSON.parse(text);
}

/** 含自身的后代集合，用于防止把父节点挂到自己的子孙下（成环）。 */
function descendantsOf(nodes, id) {
    const set = new Set([id]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const node of nodes) {
            if (node.parent && set.has(node.parent) && !set.has(node.id)) { set.add(node.id); changed = true; }
        }
    }
    return set;
}

/** 把 build/<工程>/*.tex 的题目编号注释反推成试卷节点（只读 build，不写）。 */
function importExports() {
    const buildRoot = path.join(bankRoot(), 'build');
    const store = readStore();
    const nodes = store.paperTree.nodes;
    const existing = new Set(nodes.filter((n) => n.origin === 'export' && n.exportDir).map((n) => n.exportDir));
    let added = 0;
    let skipped = 0;
    // 自检/编译冒烟/最小工程不是真正的试卷，不进精品试卷树。
    const noisePattern = /自检|冒烟|字体回退|在线编译|最小工程|纯文本|smoke|selftest/i;
    if (fs.existsSync(buildRoot)) {
        for (const entry of fs.readdirSync(buildRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            if (noisePattern.test(entry.name)) { skipped += 1; continue; }
            if (existing.has(entry.name)) { skipped += 1; continue; }
            const dir = path.join(buildRoot, entry.name);
            let ids = [];
            try {
                for (const file of fs.readdirSync(dir)) {
                    if (path.extname(file).toLowerCase() !== '.tex') continue;
                    const text = fs.readFileSync(path.join(dir, file), 'utf8');
                    const match = /% 题目编号（顺序即拼接顺序）：(.+)/.exec(text);
                    if (match) {
                        ids = match[1].split(',').map((value) => value.trim()).filter(Boolean);
                        break;
                    }
                }
            } catch { /* 目录读不出来就跳过这个工程 */ }
            if (ids.length === 0) { skipped += 1; continue; }
            const stamp = now();
            nodes.push({
                id: newId(), type: 'paper', name: entry.name, parent: null,
                ids, origin: 'export', exportDir: entry.name, createdAt: stamp, updatedAt: stamp
            });
            added += 1;
        }
    }
    if (added > 0) {
        // 试卷按题数降序：有实质内容的卷子排在前面，避免一堆单题调试卷霸屏。
        const folders = nodes.filter((n) => n.type === 'folder');
        const papers = nodes.filter((n) => n.type === 'paper').sort((a, b) => (b.ids?.length ?? 0) - (a.ids?.length ?? 0));
        store.paperTree.nodes = [...folders, ...papers];
        writeStore(store);
    }
    return { ok: true, added, skipped, total: nodes.filter((n) => n.type === 'paper').length, file: storeFile() };
}

export function registerPapers(ctx) {
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: PAPERS_PREFIX,
        // method 故意不指定：宿主按单方法精确匹配，这里由 handler 内按 method + path 分派。
        handler: async (req, res) => {
            try {
                const url = new URL(req.url ?? '/', 'http://127.0.0.1');
                const rest = url.pathname.slice(PAPERS_PREFIX.length);
                const method = String(req.method || 'GET').toUpperCase();

                if (rest === '' && method === 'GET') {
                    const store = readStore();
                    const sanitized = { ...store, paperTree: { ...store.paperTree, nodes: store.paperTree.nodes.map(sanitizeExportNode) } };
                    json(res, 200, { ok: true, ...sanitized, stats: storeStats(store), file: storeFile() });
                    return;
                }
                if (rest === '/health' && method === 'GET') {
                    const store = readStore();
                    json(res, 200, { ok: true, file: storeFile(), exists: fs.existsSync(storeFile()), nodes: store.paperTree.nodes.length });
                    return;
                }
                if (rest === '/import-exports' && method === 'POST') {
                    json(res, 200, importExports());
                    return;
                }
                if (rest === '/nodes' && method === 'POST') {
                    const body = await readBody(req);
                    const type = body?.type === 'folder' ? 'folder' : 'paper';
                    const name = String(body?.name ?? '').trim();
                    if (name === '') { json(res, 400, { ok: false, error: '名称不能为空' }); return; }
                    const store = readStore();
                    const nodes = store.paperTree.nodes;
                    const parent = String(body?.parent ?? '') || null;
                    if (parent !== null && !nodes.some((n) => n.id === parent && n.type === 'folder')) {
                        json(res, 400, { ok: false, error: '归属文件夹不存在' }); return;
                    }
                    const stamp = now();
                    const warnings = [];
                    const duplicate = nodes.find((n) => n.type === type && (n.parent ?? null) === parent && String(n.name ?? '').trim() === name);
                    if (duplicate) warnings.push(`同一位置已有同名${type === 'folder' ? '文件夹' : '试卷'}「${name}」，已照常创建`);
                    const node = { id: newId(), type, name, parent, createdAt: stamp, updatedAt: stamp };
                    if (type === 'paper') {
                        const ids = Array.isArray(body?.ids) ? body.ids.map((id) => String(id)).filter(Boolean) : [];
                        node.ids = [...new Set(ids)];
                        node.origin = 'manual';
                        try { applyPaperMeta(node, body); } catch (error) {
                            if (error instanceof ExportConfigError) { json(res, 400, { ok: false, code: error.code, field: error.field, message: error.message }); return; }
                            throw error;
                        }
                    } else {
                        applyFolderMeta(node, body);
                    }
                    if (type === 'paper') {
                        // 失效题号提示（不改写 ids、不阻断创建；评审 P2-04）
                        try {
                            const indexFile = path.join(bankRoot(), 'index.json');
                            const known = new Set((JSON.parse(fs.readFileSync(indexFile, 'utf8')).items ?? []).map((item) => String(item.id)));
                            const missing = node.ids.filter((id) => !known.has(id));
                            if (missing.length > 0) warnings.push(`其中 ${missing.length} 个题号不在题库索引中：${missing.slice(0, 5).join('、')}${missing.length > 5 ? ' 等' : ''}`);
                        } catch { /* 索引缺失时跳过提示 */ }
                    }
                    applyNodeOrder(node, body);
                    nodes.push(node);
                    writeStore(store);
                    json(res, 200, { ok: true, node, file: storeFile(), warnings });
                    return;
                }
                if (rest === '/reorder' && method === 'POST') {
                    const body = await readBody(req);
                    const items = Array.isArray(body?.items) ? body.items : [];
                    if (items.length === 0) { json(res, 400, { ok: false, error: '缺少排序数据' }); return; }
                    const store = readStore();
                    const nodes = store.paperTree.nodes;
                    const byId = new Map(nodes.map((node) => [node.id, node]));
                    let updated = 0;
                    for (const item of items) {
                        const node = byId.get(String(item?.id ?? ''));
                        if (!node) continue;
                        const value = Number(item?.order);
                        if (Number.isFinite(value)) node.order = value;
                        else delete node.order;
                        updated += 1;
                    }
                    writeStore(store);
                    json(res, 200, { ok: true, updated });
                    return;
                }
                if (rest.startsWith('/nodes/') && rest.endsWith('/copy') && method === 'POST') {
                    const id = decodeURIComponent(rest.slice('/nodes/'.length, -'/copy'.length));
                    const body = await readBody(req);
                    const store = readStore();
                    const nodes = store.paperTree.nodes;
                    const source = nodes.find((node) => node.id === id);
                    if (!source) { json(res, 404, { ok: false, error: '节点不存在' }); return; }
                    let targetParent;
                    if (body && Object.prototype.hasOwnProperty.call(body, 'parent')) {
                        targetParent = body.parent === null || body.parent === '' ? null : String(body.parent);
                        if (targetParent !== null && !nodes.some((node) => node.id === targetParent && node.type === 'folder')) {
                            json(res, 400, { ok: false, error: '目标文件夹不存在' }); return;
                        }
                    }
                    const result = copyNodeDeep(nodes, id, targetParent, now());
                    if (!result) { json(res, 404, { ok: false, error: '节点不存在' }); return; }
                    writeStore(store);
                    json(res, 200, { ok: true, node: result.root, copied: result.created.length });
                    return;
                }
                if (rest.startsWith('/nodes/') && (method === 'PATCH' || method === 'DELETE')) {
                    const id = decodeURIComponent(rest.slice('/nodes/'.length));
                    const store = readStore();
                    const nodes = store.paperTree.nodes;
                    const index = nodes.findIndex((n) => n.id === id);
                    if (index < 0) { json(res, 404, { ok: false, error: '节点不存在' }); return; }
                    if (method === 'DELETE') {
                        const target = nodes[index];
                        // 文件夹级联删除：连同全部子孙文件夹与试卷一起删除
                        if (target.type === 'folder' && url.searchParams.get('cascade') === '1') {
                            const doomed = descendantsOf(nodes, id);
                            store.paperTree.nodes = nodes.filter((node) => !doomed.has(node.id));
                            writeStore(store);
                            json(res, 200, { ok: true, removed: id, removedCount: doomed.size });
                            return;
                        }
                        // 删文件夹：其下直接子项上移到被删文件夹的父级，不连带删除
                        if (target.type === 'folder') {
                            for (const node of nodes) if (node.parent === id) node.parent = target.parent ?? null;
                        }
                        nodes.splice(index, 1);
                        writeStore(store);
                        json(res, 200, { ok: true, removed: id });
                        return;
                    }
                    const body = await readBody(req);
                    const node = nodes[index];
                    if (typeof body?.name === 'string' && body.name.trim() !== '') node.name = body.name.trim();
                    if (body?.parent !== undefined) {
                        const parent = body.parent === null || body.parent === '' ? null : String(body.parent);
                        if (parent !== null) {
                            if (!nodes.some((n) => n.id === parent && n.type === 'folder')) { json(res, 400, { ok: false, error: '归属文件夹不存在' }); return; }
                            if (descendantsOf(nodes, id).has(parent)) { json(res, 400, { ok: false, error: '不能移动到自己的子文件夹里' }); return; }
                        }
                        node.parent = parent;
                    }
                    if (node.type === 'paper' && Array.isArray(body?.ids)) {
                        node.ids = [...new Set(body.ids.map((item) => String(item)).filter(Boolean))];
                    }
                    try { applyPaperMeta(node, body); } catch (error) {
                        if (error instanceof ExportConfigError) { json(res, 400, { ok: false, code: error.code, field: error.field, message: error.message }); return; }
                        throw error;
                    }
                    applyFolderMeta(node, body);
                    applyNodeOrder(node, body);
                    node.updatedAt = now();
                    writeStore(store);
                    json(res, 200, { ok: true, node: sanitizeExportNode(node) });
                    return;
                }
                json(res, 404, { ok: false, error: '未知试卷路由' });
            } catch (error) {
                json(res, 500, { ok: false, error: String(error?.message ?? error) });
            }
        }
    }), 'papers tree');
}
