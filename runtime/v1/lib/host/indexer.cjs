'use strict';

/**
 * 题库索引：`index.json` + `index.csv`。
 *
 * **索引不是真源**——`bank/<id>/meta.yml` 才是。索引随时可以由 `rebuildIndex()` 从头扫出来，
 * 所以「索引写坏了」永远不是灾难，`ensureIndex()` 会在读不到时自动重建。
 *
 * 索引里额外记一项 `fingerprint`（与 `meta.yml` 同源），提交时的"重复提交"判断就靠它，
 * 不必把每个 q.tex 再读一遍。
 */

const fs = require('node:fs');
const path = require('node:path');

const { parseMeta } = require('./yaml.cjs');
// 难度的取值判断与草稿侧共用（`Number(null) === 0` 那个坑只在这里处理一次）
const { difficultyOf } = require('./drafts.cjs');

/**
 * v4 内存索引桥（M1 · CR-01，经用户确认）。
 * 未装配 store（PB_V4≠1 或 v4 未加载）→ 返回 null，本文件所有函数走原逻辑，行为与 v3 逐字一致。
 */
let v4HookResolved = false;
let v4Hook = null;
function activeIndexStore(dirs) {
    if (!v4HookResolved) {
        v4HookResolved = true;
        try { v4Hook = require('../../../v4/index/hook.cjs'); } catch { v4Hook = null; }
    }
    const store = v4Hook !== null && typeof v4Hook.getStore === 'function' ? v4Hook.getStore() : null;
    if (store !== null && typeof store.supports === 'function' && store.supports(dirs)) return store;
    return null;
}

/** 索引格式版本。 */
const INDEX_VERSION = 1;

/**
 * 索引条目的**字段清单**（顺序即重建时的写入顺序）。
 *
 * 为什么要它：`index.json` 是缓存。以前只靠 `INDEX_VERSION` 这个手写数字控制失效——
 * 只要忘了改它，**新增字段就不会出现在缓存里**，界面上表现为"字段永远是空的"
 * （要恰好再入库一次才会重建）。现在把字段清单本身也写进缓存，**清单变了就自动重建**，
 * 不再依赖谁记得 bump 版本号。
 */
const ITEM_SHAPE = [
    'id', 'board', 'type', 'tags', 'knowledge', 'catalog',
    'track', 'stage', 'difficulty', 'kind',
    'answer', 'analysis', 'answerSource', 'review', 'reviewNote', 'origin',
    'source', 'figs', 'assets', 'created', 'updated', 'fingerprint', 'excerpt', 'excerptPublic', 'hasTex'
];

/** 原子写文本。 */
function writeAtomic(file, text) {
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
}

/** 读文本（读不到返回 null）。 */
function readText(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
}

/** 列目录（不存在返回空数组）。 */
function readDir(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
}

/**
 * 从片段里抽一段"人能看的摘要"。
 *
 * 用途有两个：题库列表里显示（否则只能看到一串编号），以及全文搜索（按题干找题）。
 * 做法是**粗暴但可预期**的：去掉注释、去掉图、去掉命令名，留下文本与数学内容。
 * 不追求完美还原——它是索引字段，不是真源；真源永远是 q.tex。
 *
 * @param tex 片段文本。
 * @param limit 长度上限。
 * @returns {string} 单行摘要。
 */
function excerptOf(tex, limit = 120) {
    let text = String(tex ?? '');
    text = text.replace(/^[ \t]*%.*$/gm, ' ');                              // 注释（含标记块）
    text = text.replace(/\\includegraphics(\[[^\]]*\])?\{[^}]*\}/g, ' ');   // 图
    text = text.replace(/\\(?:begin|end)\s*\{[^}]*\}/g, ' ');              // 环境起止（否则会留下 djyproblem）
    text = text.replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ');            // 命令名 + 可选参数
    text = text.replace(/[{}]/g, ' ');                                      // 花括号
    text = text.replace(/\$+/g, '');                                         // 数学定界符
    text = text.replace(/\s*_\s*/g, '_');                                   // E_ {k} → E_k
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 答案宏（M4 · CR-17）：`\djykh{…}` 选择题答案、`\djytk{…}` 填空占位、`\djyda{…}` 答案 ——
 * 参数可含嵌套花括号，必须配对扫描（正则处理不了嵌套）；`\begin{djyjiexi}…\end{djyjiexi}` 解析环境整段去掉。
 * 其余内容（题干、选项 `\djyxx`、图引用、小问）原样保留。
 */
const ANSWER_MACRO_NAMES = ['djykh', 'djytk', 'djyda'];

function stripMacroWithBalancedArg(text, macro) {
    const needle = `\\${macro}`;
    let out = '';
    let i = 0;
    while (i < text.length) {
        const at = text.indexOf(needle, i);
        if (at < 0) { out += text.slice(i); break; }
        let j = at + needle.length;
        while (j < text.length && /\s/.test(text[j])) j += 1;
        if (text[j] !== '{') { out += text.slice(i, at + needle.length); i = at + needle.length; continue; }
        let depth = 0;
        let k = j;
        for (; k < text.length; k += 1) {
            const ch = text[k];
            if (ch === '\\') { k += 1; continue; }
            if (ch === '{') depth += 1;
            else if (ch === '}') { depth -= 1; if (depth === 0) break; }
        }
        if (k >= text.length) { out += text.slice(i); break; } // 花括号未闭合：保留原文，不切坏
        out += text.slice(i, at);
        i = k + 1;
    }
    return out;
}

/** 剥离一题源码里的答案/解析（配对花括号扫描；解析环境整段去掉）。 */
function stripAnswerMacros(tex) {
    let text = String(tex ?? '');
    text = text.replace(/\\begin\{djyjiexi\}[\s\S]*?\\end\{djyjiexi\}/g, ' ');
    for (const macro of ANSWER_MACRO_NAMES) text = stripMacroWithBalancedArg(text, macro);
    return text;
}

/** CSV 字段转义。 */
function csvField(value) {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 索引条目 → CSV 行。 */
function toCsv(items) {
    const header = [
        'id', 'track', 'stage', 'difficulty', 'kind', 'board', 'type', 'tags', 'knowledge', 'catalog',
        'source', 'origin', 'answer', 'review', 'figs', 'created', 'updated', 'excerpt'
    ];
    const rows = items.map((item) => [
        item.id,
        item.track ?? '',
        item.stage ?? '',
        item.difficulty ?? '',
        item.kind ?? '',
        item.board,
        item.type,
        (item.tags ?? []).join(' '),
        (item.knowledge ?? []).map((kp) => kp.name || kp.id).join(' '),
        (item.catalog ?? []).map((cp) => cp.name || cp.id).join(' '),
        item.source,
        Object.entries(item.origin ?? {}).map(([key, value]) => `${key}=${value}`).join(' '),
        item.answer ?? '',
        (item.figs ?? []).join(' '),
        item.review ?? '',
        item.created,
        item.updated,
        item.excerpt
    ].map(csvField).join(','));
    return `${[header.join(','), ...rows].join('\n')}\n`;
}

/**
 * 扫 `bank/` 重建索引（顺带写回 index.json / index.csv）。
 * @param dirs layout() 的结果。
 * @returns {object} 新索引。
 */
function collectIndex(dirs, onlyName = null) {
    const items = [];
    /** 读不出来的条目（界面可以据此提示"N 条有问题"）。 */
    const broken = [];
    let seq = 0;

    const scanEntries = onlyName === null ? readDir(dirs.bank) : [{ name: onlyName, isDirectory: () => true }];
    for (const entry of scanEntries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

        /**
         * 单条坏文件**不能**拖垮整个索引：早先这里 parseMeta 抛出去 → 整个 /items 500、
         * 连带入库后的索引更新失败 → 重试时指纹查不到 → 同一题反复分配新编号。
         * 现在坏条目跳过并记进 `broken`，其余照常。
         */
        let meta;
        try {
            meta = parseMeta(readText(path.join(dirs.bank, entry.name, 'meta.yml')) ?? '');
        } catch (error) {
            broken.push({ id: entry.name, error: `meta.yml 解析失败：${error?.message ?? error}` });
            continue;
        }
        const id = typeof meta.id === 'string' && meta.id !== '' ? meta.id : entry.name;

        const match = /^[A-Za-z]+-(\d{4})-(\d+)$/.exec(id);
        if (match !== null) seq = Math.max(seq, Number(match[2]));

        const texPath = path.join(dirs.bank, entry.name, 'q.tex');
        let texRaw = null;
        try {
            texRaw = fs.readFileSync(texPath, 'utf8');
        } catch {
            texRaw = null;
        }
        const excerpt = texRaw === null ? '' : excerptOf(texRaw);
        // 学生可见的“去答案摘要”（CR-17）：先剥答案宏再截断
        const excerptPublic = texRaw === null ? '' : excerptOf(stripAnswerMacros(texRaw));

        items.push({
            id,
            board: meta.board ?? '',
            type: meta.type ?? '',
            tags: Array.isArray(meta.tags) ? meta.tags : [],
            /** 轨道（高考/竞赛/…）：组卷第一刀；与知识点正交。 */
            track: typeof meta.track === 'string' ? meta.track : '',
            /** 阶段：按轨道解释（一轮/二轮 或 预赛/复赛/决赛）。 */
            stage: typeof meta.stage === 'string' ? meta.stage : '',
            difficulty: difficultyOf(meta.difficulty),
            /** 理论 / 实验（竞赛）。 */
            kind: typeof meta.kind === 'string' ? meta.kind : '',
            /** 答案：短文本，进索引（列表与搜索用得上）。 */
            answer: typeof meta.answer === 'string' ? meta.answer : '',
            /**
             * 解析：也进索引。
             * 早先为索引体积省掉了它，但**题卡的"编辑元数据"面板要预读它**
             * （用户要求：打开面板就能看到已存的值），省略的代价是不一致，所以放回来。
             */
            analysis: typeof meta.analysis === 'string' ? meta.analysis : '',
            /** 答案解析来源。 */
            answerSource: typeof meta.answerSource === 'string' ? meta.answerSource : '',
            /** 复核状态与备注。 */
            review: typeof meta.review === 'string' ? meta.review : '',
            /** 复核备注（短文本，跟 review 一起进索引；早先漏了这一行）。 */
            reviewNote: typeof meta.reviewNote === 'string' ? meta.reviewNote : '',
            /** 结构化的出处（年份/地区/卷名/题号 或 赛事/轮次/题号）。 */
            origin: meta.origin !== null && typeof meta.origin === 'object' && !Array.isArray(meta.origin) ? meta.origin : {},
            /**
             * 知识点：`[{ id, name, path }]`（入库时写进 meta.yml 的那份）。
             * 筛选按 **id** 匹配（精确），展示用 name/path。
             */
            knowledge: (Array.isArray(meta.knowledge) ? meta.knowledge : [])
                .map((item) => ({
                    id: String(item?.id ?? '').trim(),
                    name: String(item?.name ?? '').trim(),
                    // **保留 library**：多份知识点库并存时，两份库可能有相同 id
                    // （自定义 _knowledge/*.json 很容易撞），丢了它就分不清来源、也筛不出单库
                    library: String(item?.library ?? '').trim(),
                    path: Array.isArray(item?.path) ? item.path.map((part) => String(part)) : []
                }))
                .filter((item) => item.id !== '' || item.name !== ''),
            /** 高考章节目录：与知识点一样保存 id/name/path，筛选按 id 前缀匹配。 */
            catalog: (Array.isArray(meta.catalog) ? meta.catalog : [])
                .map((item) => ({
                    id: String(item?.id ?? '').trim(),
                    name: String(item?.name ?? '').trim(),
                    path: Array.isArray(item?.path) ? item.path.map((part) => String(part)) : []
                }))
                .filter((item) => item.id !== '' || item.name !== ''),
            source: meta.source ?? '',
            figs: Array.isArray(meta.figs) ? meta.figs : [],
            /** 片段里所有被引用的图（按出现顺序，含选项图）——题卡按它渲染、编号与正文一致。 */
            assets: (Array.isArray(meta.assets) ? meta.assets : [])
                .map((entry) => ({
                    file: String(entry?.file ?? ''),
                    // null/缺失不能经 Number(null)=0 变成 0：题卡会把 width:0cm 当成有效宽度，图会被压成 0 宽（看起来像图没了）
                    widthCm: entry?.widthCm === null || entry?.widthCm === undefined || !(Number(entry.widthCm) > 0)
                        ? null
                        : Number(entry.widthCm)
                }))
                .filter((entry) => entry.file !== ''),
            created: meta.created ?? null,
            updated: meta.updated ?? null,
            fingerprint: meta.fingerprint ?? null,
            excerpt,
            excerptPublic,
            hasTex: fs.existsSync(texPath)
        });
    }

    // 新的在前；同一时刻入库的用 id 定序，保证顺序确定
    items.sort((a, b) => {
        const byTime = String(b.created ?? '').localeCompare(String(a.created ?? ''));
        return byTime !== 0 ? byTime : String(b.id).localeCompare(String(a.id));
    });

    const index = {
        version: INDEX_VERSION,
        // 字段清单也写进去：读缓存时对不上就重建（自愈）
        shape: ITEM_SHAPE.join(','),
        generatedAt: new Date().toISOString(),
        seq,
        items,
        broken
    };
    return index;
}

/**
 * 单条目的索引条目（M1 · CR-01 抽自 collectIndex）：解析逻辑与全量扫描同源，不另写一份。
 * @returns {{ item: object } | { error: string }}
 */
function entryOf(dirs, dirName) {
    const index = collectIndex(dirs, dirName);
    if (index.items.length > 0) return { item: index.items[0] };
    const brokenEntry = index.broken[0];
    return { error: brokenEntry ? String(brokenEntry.error ?? 'broken') : '条目为空' };
}

/** 增量回调（M1 · CR-01）：有 store 走 store.applyDelta，没有则退回原来的全量重建。 */
function applyIndexDelta(dirs, delta) {
    const store = activeIndexStore(dirs);
    if (store !== null) return store.applyDelta(dirs, delta);
    return rebuildIndex(dirs);
}

/** 只读解析索引：优先读缓存，缓存缺失/过期时在内存里重建但**不写盘**（selection/resolve 用）。 */
function readOrCollectIndex(dirs) {
    const store = activeIndexStore(dirs);
    if (store !== null) return store.ensure(dirs);
    return readIndex(dirs) ?? collectIndex(dirs);
}

function rebuildIndex(dirs) {
    const store = activeIndexStore(dirs);
    if (store !== null) return store.rebuildFull(dirs);
    const index = collectIndex(dirs);
    /**
     * 缓存写不进去（题库只读、磁盘满、权限被系统挡住…）时：
     * **仍然返回刚重建的索引**——界面照常能用，只是下次还得重建。
     * 早先这里让异常冒出去，结果是"题库只读 → 整个题库页打不开"。
     */
    try {
        writeAtomic(dirs.indexJson, `${JSON.stringify(index, null, 2)}\n`);
        writeAtomic(dirs.indexCsv, toCsv(index.items));
    } catch (error) {
        index.cacheWriteError = String(error?.message ?? error);
    }
    return index;
}

/**
 * 读索引（不重建）。
 * @param dirs layout() 的结果。
 * @returns {object|null} 读不到或格式不对时 null。
 */
function readIndex(dirs) {
    const raw = readText(dirs.indexJson);
    if (raw === null) return null;
    try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null;
        // 版本或字段清单对不上 → 当作读不到（下游会重建），避免"新字段永远是空的"
        if (parsed.version !== INDEX_VERSION || parsed.shape !== ITEM_SHAPE.join(',')) return null;
        if (!Array.isArray(parsed.broken)) parsed.broken = [];
        return parsed;
    } catch {
        return null;
    }
}

/**
 * 拿索引（读不到就重建）。
 * @param dirs layout() 的结果。
 * @returns {object} 索引。
 */
function ensureIndex(dirs) {
    const store = activeIndexStore(dirs);
    if (store !== null) return store.ensure(dirs);
    return readIndex(dirs) ?? rebuildIndex(dirs);
}

/**
 * 缓存的字段清单与当前代码对不上？（对不上就该重建）
 * @param index readIndex() 的结果。
 * @returns {boolean} 是否需要重建。
 */
function shapeChanged(index) {
    if (index === null || typeof index !== 'object') return true;
    if (index.version !== INDEX_VERSION) return true;
    return index.shape !== ITEM_SHAPE.join(',');
}

/**
 * 按内容指纹找已入库的题目（幂等判断）。
 * @param dirs layout() 的结果。
 * @param fingerprint 内容指纹。
 * @returns {object|null} 命中的索引条目。
 */
function findByFingerprint(dirs, fingerprint) {
    if (typeof fingerprint !== 'string' || fingerprint === '') return null;
    const store = activeIndexStore(dirs);
    if (store !== null) return store.findByFingerprint(dirs, fingerprint);
    return ensureIndex(dirs).items.find((item) => item.fingerprint === fingerprint) ?? null;
}

module.exports = {
    INDEX_VERSION,
    excerptOf,
    stripAnswerMacros,
    entryOf,
    applyIndexDelta,
    activeIndexStore,
    rebuildIndex,
    readIndex,
    collectIndex,
    readOrCollectIndex,
    ensureIndex,
    findByFingerprint,
    toCsv
};
