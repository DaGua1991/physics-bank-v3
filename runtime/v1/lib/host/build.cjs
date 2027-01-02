'use strict';

/**
 * 题库视图的数据 + 导出可编译工程。
 *
 * 导出**只产出文件、不负责编译**（需求 §5.4）：主 `.tex` + `guaLearningPlan.cls` +
 * `guaStyles.sty` + `images/<logo>` + `fig/`，用户在本地自己 `xelatex`。
 *
 * 两处必须小心的地方：
 *
 *   1. **片段是原样拼接的**（需求 §2.2"导出 = 片段拼接，不做格式转换"），
 *      但题图文件名会撞车——每道题的图都叫 `q1.png`。所以拷贝时改成
 *      `fig/<题目编号>_q1.png`，**同时改写片段里的 `\includegraphics` 路径**，
 *      否则拼出来所有题都指向同一张图。
 *   2. 导出目录自包含：cls/sty/logo 都从 `templates/` 拷进来，拿走就能编译。
 */

const fs = require('node:fs');
const path = require('node:path');

const { ensureIndex, rebuildIndex, applyIndexDelta, activeIndexStore } = require('./indexer.cjs');
const drafts = require('./drafts.cjs');
const { itemContentFingerprint } = require('./commit.cjs');
const { parseMeta, dumpMeta } = require('./yaml.cjs');
const { isInside } = require('./paths.cjs');
const { ensureTemplates, LOGO_FILE, EXAM_IMAGE_FILE, TEMPLATE_NAMES } = require('./templates.cjs');

/** 导出错误。 */
class BuildError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'BuildError';
        this.code = code;
    }
}

/** 把筛选参数统一成数组。 */
function toList(value) {
    if (Array.isArray(value)) return value.map((item) => String(item)).filter((item) => item !== '');
    if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter((item) => item !== '');
    return [];
}

/** 分面统计（每个维度有哪些取值、各多少条）。 */
function facetsOf(items) {
    const facets = {
        board: new Map(),
        type: new Map(),
        source: new Map(),
        tags: new Map(),
        // 新维度：轨道 / 阶段 / 难度 / 种类 / 复核
        track: new Map(),
        stage: new Map(),
        difficulty: new Map(),
        kind: new Map(),
        review: new Map(),
        answerSource: new Map(),
        /** 知识点按 **id** 计数，同时记住名字与路径（筛选用 id，界面显示名字）。 */
        knowledge: new Map()
    };
    const bump = (map, key) => {
        if (key === null || key === undefined || key === '') return;
        map.set(key, (map.get(key) ?? 0) + 1);
    };

    for (const item of items) {
        bump(facets.board, item.board);
        bump(facets.type, item.type);
        bump(facets.source, item.source);
        bump(facets.track, item.track);
        bump(facets.stage, item.stage);
        bump(facets.kind, item.kind);
        bump(facets.review, item.review);
        bump(facets.answerSource, item.answerSource);
        // ⚠️ 别写成 Number.isFinite(Number(item.difficulty))：null 会变成 0，于是"没标难度"被算成一档
        if (item.difficulty !== null && item.difficulty !== undefined && item.difficulty !== '') {
            bump(facets.difficulty, String(item.difficulty));
        }
        for (const tag of item.tags ?? []) bump(facets.tags, tag);
        for (const kp of item.knowledge ?? []) {
            const bare = kp.id !== '' ? kp.id : kp.name;
            if (bare === '') continue;
            // 分面用 `库:id` 作键：同 id 不同库不会合并成一个选项
            const key = kp.library !== undefined && kp.library !== '' ? `${kp.library}:${bare}` : bare;
            const found = facets.knowledge.get(key);
            if (found === undefined) {
                facets.knowledge.set(key, {
                    value: key,
                    label: kp.name !== '' ? kp.name : key,
                    library: kp.library ?? '',
                    path: kp.path ?? [],
                    count: 1
                });
            } else {
                found.count += 1;
            }
        }
    }

    // 值统一成字符串再排序：老索引里可能有数字（比如 difficulty），别让排序炸掉整个列表
    const dump = (map) => [...map.entries()]
        .map(([value, count]) => ({ value: String(value), count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

    return {
        board: dump(facets.board),
        type: dump(facets.type),
        source: dump(facets.source),
        tags: dump(facets.tags),
        track: dump(facets.track),
        stage: dump(facets.stage),
        kind: dump(facets.kind),
        review: dump(facets.review),
        answerSource: dump(facets.answerSource),
        // 难度按数值排（1→5），不按出现次数
        difficulty: [...facets.difficulty.entries()]
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => Number(a.value) - Number(b.value)),
        // 按出现次数排；次数相同按名字排
        knowledge: [...facets.knowledge.values()]
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    };
}

/**
 * 题库列表与 selection/resolve 共用的筛选语义（同源，纯函数）。
 * 参数与 /physics-bank/items 保持一致（q/tags/boards/types/sources/ids/knowledge/knowledgeGroups/catalog/tracks/stages/kinds/reviews/answerSources/difficulties）。
 */
function normalizeFilterLists(filters = {}) {
    return {
        query: String(filters.q ?? '').trim().toLowerCase(),
        tags: toList(filters.tags),
        boards: toList(filters.boards),
        types: toList(filters.types),
        sources: toList(filters.sources),
        ids: toList(filters.ids),
        knowledge: toList(filters.knowledge),
        knowledgeGroups: toList(filters.knowledgeGroups),
        catalog: toList(filters.catalog),
        tracks: toList(filters.tracks),
        stages: toList(filters.stages),
        kinds: toList(filters.kinds),
        reviews: toList(filters.reviews),
        answerSources: toList(filters.answerSources),
        difficulties: toList(filters.difficulties)
    };
}

function matchItem(item, f) {
    const { query, tags, boards, types, sources, ids, knowledge, knowledgeGroups, catalog, tracks, stages, kinds, reviews, answerSources, difficulties } = f;
    if (boards.length > 0 && !boards.includes(item.board)) return false;
    if (types.length > 0 && !types.includes(item.type)) return false;
    if (sources.length > 0 && !sources.includes(item.source)) return false;
    if (ids.length > 0 && !ids.includes(item.id)) return false;
    // 多选标签取"都要有"（交集），这比"有其一"更符合"再收窄一层"的直觉
    if (tags.length > 0 && !tags.every((tag) => (item.tags ?? []).includes(tag))) return false;
    // 知识点按 id 匹配（老索引没有这个字段时按"没有知识点"处理，不会误筛掉）
    if (knowledgeGroups.length > 0) {
        const ids = (item.knowledge ?? []).map((kp) => String(kp.id ?? '')).filter(Boolean);
        if (!knowledgeGroups.every((group) => ids.some((id) => id === group || id.startsWith(`${group}.`)))) return false;
    }
    if (catalog.length > 0) {
        const ids = (item.catalog ?? []).map((node) => String(node.id ?? '')).filter(Boolean);
        if (catalog.includes('__unmapped__') && ids.length > 0) return false;
        const named = catalog.filter((node) => node !== '__unmapped__');
        if (named.length > 0 && !named.every((node) => ids.some((id) => id === node || id.startsWith(`${node}-`)))) return false;
    }
    if (knowledge.length > 0) {
        /**
         * 每道题名下**两种写法都算命中**：
         *   - `库:id`（分面产生的规范写法，含库名，能区分同名 id）
         *   - 裸 `id`（老链接/手写查询，保持兼容）
         */
        const owned = [];
        for (const kp of item.knowledge ?? []) {
            const bare = kp.id !== '' ? kp.id : kp.name;
            if (bare === '') continue;
            owned.push(bare);
            if (kp.library !== undefined && kp.library !== '') owned.push(`${kp.library}:${bare}`);
        }
        if (!knowledge.every((kp) => owned.includes(kp))) return false;
    }
    if (tracks.length > 0 && !tracks.includes(item.track)) return false;
    if (stages.length > 0 && !stages.includes(item.stage)) return false;
    if (kinds.length > 0 && !kinds.includes(item.kind)) return false;
    if (reviews.length > 0 && !reviews.includes(item.review)) return false;
    if (answerSources.length > 0) {
        const value = item.answerSource ?? '';
        const hit = answerSources.some((source) => source === '__none__' ? value === '' : value === source);
        if (!hit) return false;
    }
    if (difficulties.length > 0 && !difficulties.includes(String(item.difficulty))) return false;
    if (query !== '') {
        // 摘要也算进来：按题干找题是最自然的搜法（"我好像录过一道电磁感应的题"）
        const haystack = [
            item.id, item.source, item.board, item.type, item.excerpt ?? '',
            item.track ?? '', item.stage ?? '', item.kind ?? '', item.answer ?? '',
            // 难度写成「难度3」而不是裸数字：搜"难度3"能命中，搜"3"不会被编号/年份淹没
            item.difficulty === null || item.difficulty === undefined ? '' : `难度${item.difficulty}`,
            ...Object.values(item.origin ?? {}).map((value) => String(value)),
            ...(item.tags ?? []),
            ...(item.knowledge ?? []).map((kp) => kp.name ?? ''),
            ...(item.catalog ?? []).flatMap((cp) => [cp.name ?? '', ...(cp.path ?? [])])
        ]
            .join(' ')
            .toLowerCase();
        if (!haystack.includes(query)) return false;
    }
    return true;
}

function filterIndexItems(items, filters = {}) {
    const f = normalizeFilterLists(filters);
    return items.filter((item) => matchItem(item, f));
}

/**
 * 列出题目（带筛选）与分面。
 *
 * 分面基于**全部**题目算（不是筛完之后），这样用户才能看到"还有哪些标签可选"。
 *
 * @param dirs layout() 的结果。
 * @param filters `{ q, tags, boards, types, sources }`（数组或逗号分隔字符串）。
 * @returns {{items: object[], facets: object, total: number}}
 */
function listItems(dirs, filters = {}) {
    // M1 · CR-01：有内存索引就直接走内存查询（语义与下面完全等价，见 index-parity 测试）
    const v4store = activeIndexStore(dirs);
    if (v4store !== null) return v4store.listItems(dirs, filters);
    const index = ensureIndex(dirs);
    const items = filterIndexItems(index.items, filters);

    /**
     * **服务端分页**（可选）。
     *
     * 不传 `page` / `pageSize` 时行为与以前完全一致（返回全部）——客户端老版本、测试桩、
     * 导出逻辑都照旧；传了就只回这一页。
     *
     * 细节：
     *  - `facets` 仍然按**筛选后的全集**算（不是按当前页）——否则分面数字会随翻页跳变；
     *  - `page` 越界**夹取**到 [1, pages]，`pageSize` 夹到 [1, 500]；
     *  - `pages` 至少为 1（空结果也是 1 页），`total` 是筛选后的总数（不受分页影响）。
     */
    const wantsPaging = filters.page !== undefined || filters.pageSize !== undefined;
    if (wantsPaging) {
        // 注意：这里的 total 是**筛选后**的总数（客户端"共 N 题"要用它）。
        // 不分页的老路径仍返回 `index.items.length`（全库总数），保持兼容。
        const total = items.length;
        const size = Math.max(1, Math.min(500, Math.floor(Number(filters.pageSize) || 20)));
        const pages = Math.max(1, Math.ceil(total / size));
        const current = Math.max(1, Math.min(pages, Math.floor(Number(filters.page) || 1)));
        const start = (current - 1) * size;
        const pageItems = items.slice(start, start + size);
        return { items: pageItems, facets: facetsOf(index.items), total, page: current, pageSize: size, pages };
    }

    return { items, facets: facetsOf(index.items), total: index.items.length };
}

/**
 * **批量改已入库题目的元数据**（给现有题补字段、批量设轨道/难度/复核…）。
 *
 * 为什么需要：题一旦入库就不能改，补元数据只能手改几十个 `meta.yml`。
 * 这里只动元数据，**绝不碰 `q.tex` 与题图**；改完重算内容指纹并重建索引。
 *
 * @param dirs layout() 的结果。
 * @param options.ids 题目编号数组。
 * @param options.patch 要改的字段（只认 drafts.normalizeMeta 里那些键，其余忽略）。
 * @returns {{updated: string[], failed: object[], skipped: string[]}}
 */
function updateItems(dirs, { ids = [], patch = {} } = {}) {
    const updated = [];
    const failed = [];
    const skipped = [];

    for (const id of ids) {
        /**
         * **id 必须是一个"文件名"**：不能带路径分隔符、不能是 `..`。
         * 早先只查了 `typeof string` → `id="../../../tmp/evil"` 会把 meta.yml 写到题库外面
         * （meta.yml 存在时才会走到写盘，所以是个真实的越界写）。
         */
        const raw = String(id);
        if (raw === '' || raw !== path.basename(raw) || raw === '.' || raw === '..') {
            failed.push({ id: raw, message: '题目编号不合法（不能包含路径）' });
            continue;
        }
        const dir = path.join(dirs.bank, raw);
        const metaFile = path.join(dir, 'meta.yml');
        const texFile = path.join(dir, 'q.tex');
        // 再兜一道：确认解析出来的路径仍在 bank/ 之内
        if (!isInside(dirs.bank, metaFile)) {
            failed.push({ id: raw, message: '题目编号不合法（越出题库目录）' });
            continue;
        }
        if (!fs.existsSync(metaFile)) {
            skipped.push(id);
            continue;
        }
        try {
            const current = parseMeta(fs.readFileSync(metaFile, 'utf8'));
            // 归一 + 合并：保留 id / figs / created 等库内字段（base 传当前 meta 即可）
            const next = drafts.normalizeMeta(patch, current);
            next.id = current.id ?? id;
            next.figs = current.figs ?? [];
            /**
             * `assets` 也要原样保留。
             *
             * 踩过的坑：这一行是后加的字段（"片段里所有被引用的图，按出现顺序"），
             * 而 `normalizeMeta(patch, current)` 只认它认识的键 → **任何**元数据编辑
             * （题库题卡的面板、试题栏的批量设置）都会把 `assets` 冲成空，
             * 题卡随即丢掉全部配图。被 `items-meta.test.mjs` 当场抓住。
             */
            next.assets = Array.isArray(current.assets) ? current.assets : [];
            next.created = current.created ?? null;
            next.updated = new Date().toISOString();
            // 指纹要跟着元数据走（否则改完元数据，重复检测还在用旧指纹）
            const tex = fs.existsSync(texFile) ? fs.readFileSync(texFile, 'utf8').replace(/\n$/, '') : '';
            next.fingerprint = itemContentFingerprint(dirs, raw, tex, next);
            // 原子写：先写同目录临时文件再 rename（半截文件会被 xelatex / 索引读到）
            const temp = `${metaFile}.tmp-${process.pid}`;
            fs.writeFileSync(temp, dumpMeta(next), 'utf8');
            fs.renameSync(temp, metaFile);
            updated.push(String(id));
        } catch (error) {
            failed.push({ id: String(id), message: String(error?.message ?? error) });
        }
    }

    // 索引里有这些字段，改完必须同步（M1 · CR-01：有内存索引走增量，否则退回全量重建）
    if (updated.length > 0) applyIndexDelta(dirs, { upsert: updated });
    return { updated, failed, skipped };
}

/**
 * 只同步 q.tex 派生出来的题图信息（figs/assets），不动其它人工字段。
 * 精修保存 q.tex 后调用：题图宽度/顺序/对齐是 q.tex 的事实，不是人工覆盖项。
 */
function updateDerived(dirs, { ids = [], figs = [], assets = [], answer = '', analysis = '' } = {}) {
    const updated = [];
    const failed = [];
    for (const id of Array.isArray(ids) ? ids : []) {
        const raw = String(id);
        if (raw === '' || raw !== path.basename(raw) || raw === '.' || raw === '..') {
            failed.push({ id: raw, message: '题目编号不合法' });
            continue;
        }
        const dir = path.join(dirs.bank, raw);
        const metaFile = path.join(dir, 'meta.yml');
        const texFile = path.join(dir, 'q.tex');
        if (!isInside(dirs.bank, metaFile) || !fs.existsSync(metaFile)) continue;
        try {
            const current = parseMeta(fs.readFileSync(metaFile, 'utf8'));
            const oldAssets = new Map((Array.isArray(current.assets) ? current.assets : []).map((entry) => [String(entry?.file ?? ''), entry]));
            const nextAssets = (Array.isArray(assets) ? assets : (Array.isArray(current.assets) ? current.assets : [])).map((entry) => {
                const old = oldAssets.get(String(entry?.file ?? ''));
                return {
                    ...entry,
                    widthCm: entry?.widthCm === null || entry?.widthCm === undefined ? (old?.widthCm ?? null) : entry.widthCm,
                    align: entry?.align ?? old?.align ?? 'center'
                };
            });
            const next = {
                ...current,
                figs: Array.isArray(figs) ? figs : (Array.isArray(current.figs) ? current.figs : []),
                assets: nextAssets,
                updated: new Date().toISOString()
            };
            if (typeof answer === 'string' && answer.trim() !== '') next.answer = answer;
            if (typeof analysis === 'string' && analysis.trim() !== '') next.analysis = analysis;
            if (typeof answer === 'string' && answer.trim() !== '' && !String(next.answerSource ?? '').trim()) next.answerSource = 'human';
            const tex = fs.existsSync(texFile) ? fs.readFileSync(texFile, 'utf8').replace(/\n$/, '') : '';
            next.fingerprint = itemContentFingerprint(dirs, raw, tex, next);
            const temp = `${metaFile}.tmp-${process.pid}`;
            fs.writeFileSync(temp, dumpMeta(next), 'utf8');
            fs.renameSync(temp, metaFile);
            updated.push(raw);
        } catch (error) {
            failed.push({ id: raw, message: String(error?.message ?? error) });
        }
    }
    if (updated.length > 0) applyIndexDelta(dirs, { upsert: updated });
    return { updated, failed };
}

/**
 * 批量读题目的片段原文（题卡渲染用）。
 *
 * 索引里只有摘要（够列表显示与搜索），题卡要渲染完整题目就得读原文。所以这里是一次
 * 有上限的批量读：上限之外的不返回，客户端对缺失项回退到摘要——宁可少渲染几张卡，
 * 也不让一次请求把几百个 tex 全塞过去。
 *
 * @param dirs layout() 的结果。
 * @param ids 题目编号数组。
 * @param limit 本次最多返回几篇。
 * @returns {{texts: object, skipped: number}}
 */
function readItemTexts(dirs, ids, limit = 60) {
    const texts = {};
    let skipped = 0;

    for (const id of ids) {
        if (Object.keys(texts).length >= limit) {
            skipped += 1;
            continue;
        }
        const clean = path.basename(String(id));
        try {
            texts[clean] = fs.readFileSync(path.join(dirs.bank, clean, 'q.tex'), 'utf8');
        } catch {
            // 读不到就当没有（客户端会回退到摘要）
        }
    }

    return { texts, skipped };
}

/** LaTeX 特殊字符转义（标题、板块名）。 */
function escapeLatex(text) {
    return String(text).replace(/[\\{}$&#^_%~]/g, (char) => {
        if (char === '\\') return '\\textbackslash{}';
        if (char === '~') return '\\textasciitilde{}';
        if (char === '^') return '\\textasciicircum{}';
        return `\\${char}`;
    });
}

/** 文件名安全化：保留中文，替换掉文件系统不友好的字符。 */
function slugify(text, fallback = '未命名') {
    const cleaned = String(text ?? '')
        .replace(/[\/\\:*?"<>|\n\r\t]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[.\s]+|[.\s]+$/g, '');
    const sliced = cleaned.slice(0, 60).trim();
    return sliced === '' ? fallback : sliced;
}

/** 找一个不冲突的目录名。 */
function uniqueDir(parent, name) {
    for (let index = 1; index < 1000; index += 1) {
        const candidate = index === 1 ? name : `${name}-${index}`;
        if (!fs.existsSync(path.join(parent, candidate))) return path.join(parent, candidate);
    }
    throw new BuildError('output-name-exhausted', `导出目录重名太多次：${name}`);
}

/**
 * 移除片段自带的大题/板块标题命令（\section / \djylanmu / \lanmu）。
 * 由导出模板统一按「按题型」场景插入标题；片段里的旧标题先剥离，避免重复。
 * 注释（% 到行尾）内的命令保持原样；支持 \section*{...} 与可选 [...] 参数。
 */
function stripFragmentHeadingCommands(text) {
    const source = String(text ?? '');
    const names = new Set(['section', 'djylanmu', 'lanmu']);
    let out = '';
    let i = 0;
    const n = source.length;
    while (i < n) {
        const ch = source[i];
        if (ch === '%') {
            let j = i;
            while (j < n && source[j] !== '\n') j += 1;
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (ch !== '\\') { out += ch; i += 1; continue; }
        let j = i + 1;
        while (j < n && /[A-Za-z]/.test(source[j])) j += 1;
        if (j === i + 1) {
            // 转义字符（如 \% \{ \\）：整对原样保留
            const end = Math.min(n, i + 2);
            out += source.slice(i, end);
            i = end;
            continue;
        }
        const name = source.slice(i + 1, j);
        if (!names.has(name)) { out += source.slice(i, j); i = j; continue; }
        let k = j;
        if (source[k] === '*') k += 1;
        while (k < n && /\s/.test(source[k])) k += 1;
        if (source[k] === '[') {
            let depth = 1;
            let m = k + 1;
            while (m < n && depth > 0) {
                if (source[m] === '\\') { m += 2; continue; }
                if (source[m] === '[') depth += 1;
                else if (source[m] === ']') depth -= 1;
                m += 1;
            }
            if (depth === 0) {
                k = m;
                while (k < n && /\s/.test(source[k])) k += 1;
            }
        }
        if (source[k] === '{') {
            let depth = 1;
            let m = k + 1;
            while (m < n && depth > 0) {
                if (source[m] === '\\') { m += 2; continue; }
                if (source[m] === '{') depth += 1;
                else if (source[m] === '}') depth -= 1;
                m += 1;
            }
            if (depth === 0) { i = m; continue; }
        }
        i = j;
    }
    return out.replace(/^(?:[ \t]*\r?\n)+/, '');
}

/**
 * 拷一道题的题图并改写片段里的引用。
 * @param dirs layout() 的结果。
 * @param item 索引条目。
 * @param figOutDir 导出工程的 fig/ 目录。
 * @param warnings 警告收集器。
 * @returns {string} 改写后的片段。
 */
function copyFragment(dirs, item, figOutDir, warnings) {
    const texPath = path.join(dirs.bank, item.id, 'q.tex');
    let text;
    try {
        text = fs.readFileSync(texPath, 'utf8');
    } catch {
        warnings.push(`${item.id}：没有 q.tex，已跳过`);
        return '';
    }

    const cleaned = stripFragmentHeadingCommands(text);
    if (cleaned !== text) {
        warnings.push(`${item.id}：已移除片段自带的标题命令（\\section / \\djylanmu / \\lanmu）`);
    }

    return cleaned.replace(/\\includegraphics(\[[^\]]*\])?\{([^}]+)\}/g, (whole, options, reference) => {
        const base = path.basename(String(reference));
        const source = path.join(dirs.bank, item.id, 'fig', base);
        if (!fs.existsSync(source)) {
            warnings.push(`${item.id}：片段引用了不存在的题图 ${reference}`);
            return whole;
        }
        // 编号前缀：不同题的 q1.png 不可以指向同一个文件
        const target = `${item.id}_${base}`;
        fs.copyFileSync(source, path.join(figOutDir, target));
        return `\\includegraphics${options ?? ''}{fig/${target}}`;
    });
}

/** 按分组维度取分组名。 */
function groupValue(item, groupBy) {
    if (groupBy === 'type') return item.type || '未分类';
    if (groupBy === 'board') return item.board || '未分类';
    if (groupBy === 'source') return item.source || '未分类';
    if (groupBy === 'track') return item.track || '未标轨道';
    if (groupBy === 'kind') return item.kind || '未标种类';
    if (groupBy === 'difficulty') return item.difficulty === null || item.difficulty === undefined ? '未标难度' : `${item.difficulty} 级`;
    return null;
}

/**
 * 拼出可编译工程。
 *
 * @param dirs layout() 的结果。
 * @param config 归一后的配置。
 * @param options.ids 题目编号（顺序即拼接顺序）。
 * @param options.title 工程标题（也是文件名与 `\title`）。
 * @param options.printAnswer 是否带答案（`\documentclass[printanswer]{...}`）。
 * @param options.groupBy 分组维度；仅 `type`（按题型展示）会插入大题/板块标题：`guaExam` 用 `\section{}`，`guaLearningPlan` 用 `\lanmu{}`（等同 `\djylanmu`，无编号）。
 * @param options.template 未指定时默认 `guaExam`（试卷模板）。
 * @param options.paperInfo 试卷信息（卷头第 3 行，写入 `\date{...}`）；留空时沿用导出日期。
 * @returns {object} `{ outDir, mainTex, files, warnings, count, ids }`
 */
function build(dirs, config, { ids = [], title = '物理题库导出', printAnswer = false, groupBy = 'none', template = 'guaExam', paperInfo = '' } = {}) {
    if (!TEMPLATE_NAMES.includes(template)) {
        throw new BuildError('bad-template', `不支持的导出模板：${template}（可选 ${TEMPLATE_NAMES.join(' / ')}）`);
    }
    const isExam = template === 'guaExam';
    const index = ensureIndex(dirs);
    const byId = new Map(index.items.map((item) => [item.id, item]));

    const chosen = [];
    const warnings = [];
    for (const id of ids) {
        const item = byId.get(String(id));
        if (item === undefined) warnings.push(`${id}：题库里没有这道题，已跳过`);
        else chosen.push(item);
    }
    if (chosen.length === 0) throw new BuildError('empty-selection', '没有选中任何可导出的题目');

    // 分组导出时按「首次出现顺序」把同组题目连续排列，避免板块标题重复/交错（评审 P2-08）。
    let ordered = chosen;
    if (groupBy !== 'none') {
        const groupRank = new Map();
        for (const item of ordered) {
            const group = groupValue(item, groupBy);
            if (group !== null && !groupRank.has(group)) groupRank.set(group, groupRank.size);
        }
        if (groupRank.size > 1) {
            ordered = chosen
                .map((item, index) => ({ item, index, rank: groupRank.get(groupValue(item, groupBy)) ?? 0 }))
                .sort((a, b) => a.rank - b.rank || a.index - b.index)
                .map((entry) => entry.item);
            if (ordered.some((item, index) => item !== chosen[index])) {
                warnings.push('已按分组整理导出顺序（同组连续）');
            }
        }
    }

    const templates = ensureTemplates(dirs.root, config);
    if (!templates.ok) {
        throw new BuildError('templates-missing', `模板资产缺失：${templates.missing.join('、')}`);
    }

    // —— 目录 ——
    const outRoot = path.join(dirs.root, config.build?.outDir ?? 'build');
    fs.mkdirSync(outRoot, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const outDir = uniqueDir(outRoot, `${stamp}-${slugify(title)}`);
    const figOutDir = path.join(outDir, 'fig');
    fs.mkdirSync(figOutDir, { recursive: true });
    fs.mkdirSync(path.join(outDir, 'images'), { recursive: true });

    // —— 模板资产（自包含：拿走就能编译；按所选模板复制对应 cls 与图片）——
    fs.copyFileSync(isExam ? templates.files.examCls : templates.files.cls, path.join(outDir, isExam ? 'guaExam.cls' : 'guaLearningPlan.cls'));
    fs.copyFileSync(templates.files.sty, path.join(outDir, 'guaStyles.sty'));
    fs.copyFileSync(templates.files.logo, path.join(outDir, 'images', LOGO_FILE));
    if (isExam) fs.copyFileSync(templates.files.examImage, path.join(outDir, 'images', EXAM_IMAGE_FILE));

    // —— 正文：片段原样拼接，只在「按题型」分组处插标题 ——
    // 试卷 guaExam 的 \section 被重定义为大题题干（一、二、…）；学案 guaLearningPlan 用 \lanmu 板块标题（等同 \djylanmu，无编号，不触碰 prob 题号计数器）。
    // 大题干描述仅适用于按题型展示场景：groupBy !== 'type' 时不插入标题（仅保留分组排序）。
    const groupCommand = isExam ? '\\section' : '\\lanmu';
    const body = [];
    let lastGroup = null;
    for (const item of ordered) {
        const group = groupBy === 'type' ? groupValue(item, groupBy) : null;
        if (group !== null && group !== lastGroup) {
            body.push(`${groupCommand}{${escapeLatex(group)}}`, '');
            lastGroup = group;
        }
        const fragment = copyFragment(dirs, item, figOutDir, warnings);
        if (fragment.trim() !== '') body.push(fragment.replace(/\s+$/, ''), '');
    }

    const classFile = isExam ? 'guaExam' : 'guaLearningPlan';
    const documentClass = printAnswer
        ? `\\documentclass[printanswer]{${classFile}}`
        : `\\documentclass{${classFile}}`;

    const mainTex = path.join(outDir, `${slugify(title)}.tex`);
    const head = [
        `% 由 dsh-physics-bank 导出：${chosen.length} 题`,
        `% 题目编号（顺序即拼接顺序）：${ordered.map((item) => item.id).join(', ')}`,
        `% 编译：xelatex ${path.basename(mainTex)}`,
        documentClass,
        `\\title{${escapeLatex(title)}}`
    ];
    // guaExam 卷头三行：\title（标题）/ \author（科目）/ \date（试卷信息：考试时间/时长文本，或学校、姓名等）
    // 试卷信息留空时沿用导出日期，保持旧行为；内容统一转义。
    if (isExam) {
        const infoLine = String(paperInfo ?? '').trim().slice(0, 200) || stamp;
        head.push('\\author{物理}', `\\date{${escapeLatex(infoLine)}}`);
    }
    const tex = [
        ...head,
        '\\begin{document}',
        '\\maketitle',
        '',
        ...body,
        '\\end{document}',
        ''
    ].join('\n');
    fs.writeFileSync(mainTex, tex, 'utf8');

    // —— 说明文件：省得下次忘了怎么编 ——
    fs.writeFileSync(path.join(outDir, '导出说明.txt'), [
        `由 dsh-physics-bank 导出，共 ${chosen.length} 题。`,
        `模板：${classFile}`,
        '',
        '编译：',
        `  cd "${outDir}"`,
        `  xelatex "${path.basename(mainTex)}"`,
        '',
        '注意：交叉引用（页眉"共 N 页"）要编两遍才准，这也是插件里预览的做法。',
        '',
        '题目编号：',
        ...ordered.map((item) => `  ${item.id}  ${item.type}  ${(item.tags ?? []).join(' ')}`),
        ''
    ].join('\n'), 'utf8');

    const files = fs.readdirSync(outDir)
        .filter((name) => fs.statSync(path.join(outDir, name)).isFile())
        .concat(fs.existsSync(figOutDir) ? ['fig'] : []);

    return {
        outDir,
        mainTex,
        files,
        warnings,
        count: chosen.length,
        ids: ordered.map((item) => item.id)
    };
}

/**
 * 只读解析选择集（决策 1，2026-12-23）：mode = ids | filter | paper。
 * 不写任何文件、不改题库、不改试题栏；全量解析不受分页 pageSize / 500 夹取影响。
 * @returns {{total:number, items?:object[], missingIds?:string[], duplicates?:number, warnings?:string[]}}
 */
function resolveSelection(dirs, { mode = 'ids', ids = [], filter = {}, paperId = '', countOnly = false } = {}) {
    const indexer = require('./indexer.cjs');
    const index = indexer.readOrCollectIndex(dirs);
    const byId = new Map((index.items ?? []).map((item) => [item.id, item]));
    let rawIds = [];
    if (mode === 'filter') {
        rawIds = filterIndexItems(index.items ?? [], filter ?? {}).map((item) => item.id);
    } else if (mode === 'paper') {
        const file = path.join(dirs.root, '工具箱', '试卷', 'papers.json');
        try {
            const store = JSON.parse(fs.readFileSync(file, 'utf8'));
            const node = (store?.paperTree?.nodes ?? []).find((entry) => entry.id === String(paperId) && entry.type === 'paper');
            rawIds = Array.isArray(node?.ids) ? node.ids.map((id) => String(id)) : [];
        } catch { rawIds = []; }
    } else {
        rawIds = Array.isArray(ids) ? ids.map((id) => String(id)).filter(Boolean) : [];
    }
    const seen = new Set();
    const unique = [];
    for (const id of rawIds) {
        if (id === '' || seen.has(id)) continue;
        seen.add(id);
        unique.push(id);
    }
    if (countOnly) return { total: unique.length };
    const items = [];
    const missingIds = [];
    const warnings = [];
    for (const id of unique) {
        const entry = byId.get(id);
        const safe = id === path.basename(id) && id !== '.' && id !== '..';
        const dir = path.join(dirs.bank, id);
        const hasMeta = safe && fs.existsSync(path.join(dir, 'meta.yml'));
        const hasText = safe && fs.existsSync(path.join(dir, 'q.tex'));
        const exists = hasMeta || hasText;
        const missingFigs = [];
        if (exists) {
            const refs = [];
            for (const asset of entry?.assets ?? []) if (asset?.file) refs.push(String(asset.file));
            for (const fig of entry?.figs ?? []) {
                if (typeof fig === 'string') refs.push(fig);
                else if (fig?.file) refs.push(String(fig.file));
            }
            for (const ref of refs) {
                const base = path.basename(ref);
                if (base && !missingFigs.includes(base) && !fs.existsSync(path.join(dir, 'fig', base))) missingFigs.push(base);
            }
        }
        if (!exists) { missingIds.push(id); warnings.push(`${id}：题库里没有这道题`); }
        for (const fig of missingFigs) warnings.push(`${id}：缺少题图 ${fig}`);
        items.push({ id, exists, hasText, missingFigs });
    }
    return { total: unique.length, items, missingIds, duplicates: rawIds.length - unique.length, warnings };
}

module.exports = {
    updateItems,
    updateDerived,
    BuildError, listItems, facetsOf, build, slugify, escapeLatex, copyFragment, stripFragmentHeadingCommands, readItemTexts,
    filterIndexItems, resolveSelection
};
