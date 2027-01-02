import { isPublicSearch } from './search-context.mjs';

/**
 * 过滤 / 分面 / 分页 / 检索（M1 · CR-01；M2 起按观察者选 haystack）。
 * 语义必须与 v3 `runtime/v1/lib/host/build.cjs` 的 `normalizeFilterLists` + `matchItem` + `facetsOf` + `listItems` 逐字段一致；
 * 有 tests/v4/integration/index-parity.test.mjs 做逐字节比对。
 */

/** 与 v3 build.cjs::toList 一致。 */
function toList(value) {
    if (Array.isArray(value)) return value.map((item) => String(item)).filter((item) => item !== '');
    if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter((item) => item !== '');
    return [];
}

/** 与 v3 build.cjs::normalizeFilterLists 一致。 */
export function normalizeFilterLists(filters = {}) {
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

/** 与 v3 build.cjs::matchItem 一致（q 用预计算的小写 haystack）。 */
export function matchItem(item, f, haystack) {
    const { query, tags, boards, types, sources, ids, knowledge, knowledgeGroups, catalog, tracks, stages, kinds, reviews, answerSources, difficulties } = f;
    if (boards.length > 0 && !boards.includes(item.board)) return false;
    if (types.length > 0 && !types.includes(item.type)) return false;
    if (sources.length > 0 && !sources.includes(item.source)) return false;
    if (ids.length > 0 && !ids.includes(item.id)) return false;
    if (tags.length > 0 && !tags.every((tag) => (item.tags ?? []).includes(tag))) return false;
    if (knowledgeGroups.length > 0) {
        const owned = (item.knowledge ?? []).map((kp) => String(kp.id ?? '')).filter(Boolean);
        if (!knowledgeGroups.every((group) => owned.some((id) => id === group || id.startsWith(`${group}.`)))) return false;
    }
    if (catalog.length > 0) {
        const owned = (item.catalog ?? []).map((node) => String(node.id ?? '')).filter(Boolean);
        if (catalog.includes('__unmapped__') && owned.length > 0) return false;
        const named = catalog.filter((node) => node !== '__unmapped__');
        if (named.length > 0 && !named.every((node) => owned.some((id) => id === node || id.startsWith(`${node}-`)))) return false;
    }
    if (knowledge.length > 0) {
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
        const hit = answerSources.some((source) => (source === '__none__' ? value === '' : value === source));
        if (!hit) return false;
    }
    if (difficulties.length > 0 && !difficulties.includes(String(item.difficulty))) return false;
    if (query !== '') {
        const text = haystack ?? '';
        if (!text.includes(query)) return false;
    }
    return true;
}

function dumpFacet(map) {
    return [...map.entries()]
        .map(([value, count]) => ({ value: String(value), count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** 由 store 的计数结构组装 v3 形状的 facets。 */
export function buildFacets(store) {
    const c = store.counts;
    const knowledge = [...store.knowledgeCounts.values()]
        .map((entry) => ({ value: entry.value, label: entry.label, library: entry.library, path: entry.path, count: entry.count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return {
        board: dumpFacet(c.board),
        type: dumpFacet(c.type),
        source: dumpFacet(c.source),
        tags: dumpFacet(c.tags),
        track: dumpFacet(c.track),
        stage: dumpFacet(c.stage),
        kind: dumpFacet(c.kind),
        review: dumpFacet(c.review),
        answerSource: dumpFacet(c.answerSource),
        difficulty: [...c.difficulty.entries()]
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => Number(a.value) - Number(b.value)),
        knowledge
    };
}

function bucketOf(store, field, value) {
    const map = store.buckets.get(field);
    return map ? map.get(value) : undefined;
}

const EMPTY = new Set();

/** 从某个筛选条件构造候选集（并集）；无可用条件返回 null。 */
function candidateFromFilter(store, f) {
    let best = null;
    const consider = (set) => {
        if (set === undefined || set === null) return;
        if (best === null) { best = set; return; }
        if (set.size < best.size) best = set;
    };
    const unionExact = (field, values) => {
        if (values.length === 0) return null;
        let out = null;
        for (const value of values) {
            const bucket = bucketOf(store, field, value);
            if (bucket === undefined) return EMPTY;
            if (out === null) { out = new Set(bucket); }
            else for (const idx of bucket) out.add(idx);
        }
        return out;
    };

    if (f.boards.length > 0) consider(unionExact('board', f.boards));
    if (f.types.length > 0) consider(unionExact('type', f.types));
    if (f.sources.length > 0) consider(unionExact('source', f.sources));
    if (f.tracks.length > 0) consider(unionExact('track', f.tracks));
    if (f.stages.length > 0) consider(unionExact('stage', f.stages));
    if (f.kinds.length > 0) consider(unionExact('kind', f.kinds));
    if (f.reviews.length > 0) consider(unionExact('review', f.reviews));
    if (f.difficulties.length > 0) consider(unionExact('difficulty', f.difficulties));
    if (f.answerSources.length > 0) {
        const values = f.answerSources.map((value) => (value === '__none__' ? '' : value));
        // 分面按非空值建桶；空值（__none__）无桶 → 单独处理为"其余"
        const nonEmpty = values.filter((value) => value !== '');
        if (nonEmpty.length > 0) {
            const union = unionExact('answerSource', nonEmpty);
            if (union !== null && values.includes('')) {
                // 需要把 answerSource 为空的题也并进来：从 id 全集减去非空并集（成本 O(N)，仅在混合选择时出现）
                const out = new Set(union);
                for (const idx of store.orderIdx) {
                    const item = store.items[idx];
                    if (item && (item.answerSource ?? '') === '') out.add(idx);
                }
                consider(out);
            } else if (union !== null) {
                consider(union);
            }
        } else if (values.includes('')) {
            const out = new Set();
            for (const idx of store.orderIdx) {
                const item = store.items[idx];
                if (item && (item.answerSource ?? '') === '') out.add(idx);
            }
            consider(out);
        }
    }
    if (f.tags.length > 0) consider(unionExact('tags', [f.tags[0]]));
    if (f.ids.length > 0) {
        const out = new Set();
        for (const id of f.ids) {
            const idx = store.idToIdx.get(id);
            if (idx !== undefined) out.add(idx);
        }
        consider(out);
    }
    if (f.knowledge.length > 0) {
        const bucket = bucketOf(store, 'knowledge', f.knowledge[0]);
        if (bucket !== undefined) consider(new Set(bucket));
    }
    if (f.knowledgeGroups.length > 0) {
        const group = f.knowledgeGroups[0];
        const out = new Set();
        for (const key of store.knowledgeKeys) {
            if (key === group || key.startsWith(`${group}.`)) {
                const bucket = bucketOf(store, 'knowledge', key);
                if (bucket !== undefined) for (const idx of bucket) out.add(idx);
            }
        }
        consider(out);
    }
    if (f.catalog.length > 0) {
        const node = f.catalog.find((value) => value !== '__unmapped__');
        if (node !== undefined) {
            const out = new Set();
            for (const key of store.catalogKeys) {
                if (key === node || key.startsWith(`${node}-`)) {
                    const bucket = bucketOf(store, 'catalog', key);
                    if (bucket !== undefined) for (const idx of bucket) out.add(idx);
                }
            }
            consider(out);
        }
    }
    return best;
}

/** 完全没有筛选条件（无 q、无任何维度）。 */
function isUnfiltered(f) {
    return f.query === '' && f.tags.length === 0 && f.boards.length === 0 && f.types.length === 0 && f.sources.length === 0
        && f.ids.length === 0 && f.knowledge.length === 0 && f.knowledgeGroups.length === 0 && f.catalog.length === 0
        && f.tracks.length === 0 && f.stages.length === 0 && f.kinds.length === 0 && f.reviews.length === 0
        && f.answerSources.length === 0 && f.difficulties.length === 0;
}

/**
 * 快速路径：恰好一个"精确字段"筛选且无其它条件时，用简单谓词按 order 扫描（与 matchItem 等价，免 Set/排序）。
 * 返回 (item) => boolean；不适用返回 null（走通用 matchItem）。
 */
function fastPredicate(f) {
    if (f.query !== '') return null;
    if (f.knowledge.length > 0 || f.knowledgeGroups.length > 0 || f.catalog.length > 0) return null;
    if (f.answerSources.length > 0) return null;
    const scalarFields = ['boards', 'types', 'sources', 'tracks', 'stages', 'kinds', 'reviews', 'difficulties'];
    const used = scalarFields.filter((key) => f[key].length > 0);
    if (used.length === 1 && f.tags.length === 0 && f.ids.length === 0) {
        const key = used[0];
        const field = { boards: 'board', types: 'type', sources: 'source', tracks: 'track', stages: 'stage', kinds: 'kind', reviews: 'review', difficulties: 'difficulty' }[key];
        const values = f[key];
        if (values.length === 1) {
            const value = values[0];
            if (field === 'difficulty') return (item) => String(item.difficulty) === value;
            return (item) => item[field] === value;
        }
        const set = new Set(values);
        if (field === 'difficulty') return (item) => set.has(String(item.difficulty));
        return (item) => set.has(item[field]);
    }
    if (used.length === 0 && f.tags.length === 1 && f.ids.length === 0) {
        const tag = f.tags[0];
        return (item) => (item.tags ?? []).includes(tag);
    }
    if (used.length === 0 && f.tags.length === 0 && f.ids.length > 0) {
        const ids = new Set(f.ids);
        return (item) => ids.has(item.id);
    }
    return null;
}

/**
 * 与 v3 build.listItems(dirs, filters) 同语义同返回。
 * @param store 内存索引 store（见 store.mjs）
 */
export function queryList(store, filters = {}, options = {}) {
    const f = normalizeFilterLists(filters);
    const items = store.items;
    // 学生且看不到答案时用去答案的 haystack（不搜 answer 字段）；教师/管理员/已开答案的学生用完整 haystack
    const publicOnly = options.publicOnly ?? isPublicSearch();
    const hay = publicOnly && Array.isArray(store.hayPublic) ? store.hayPublic : store.hayFull;

    let candidates = null; // number[]（gram 候选，升序）| Set<number>（桶并集）| null（全表）
    if (f.query !== '') {
        const gramCandidates = store.grams ? store.grams.candidates(f.query) : null;
        if (gramCandidates !== null) {
            candidates = gramCandidates;
        }
    }
    const fast = candidates === null ? fastPredicate(f) : null;
    const unfiltered = candidates === null && fast === null ? isUnfiltered(f) : false;
    if (candidates === null && fast === null && !unfiltered) candidates = candidateFromFilter(store, f);

    let matched;
    if (candidates === null && fast === null && unfiltered) {
        matched = store.orderIdx; // 零筛选：直接按 v3 顺序视图，无需扫描
    } else if (fast !== null) {
        matched = [];
        for (const idx of store.orderIdx) {
            const item = items[idx];
            if (item && fast(item)) matched.push(idx);
        }
    } else if (candidates === null) {
        matched = [];
        for (const idx of store.orderIdx) {
            const item = items[idx];
            if (item && matchItem(item, f, hay[idx])) matched.push(idx);
        }
    } else {
        matched = [];
        for (const idx of candidates) {
            const item = items[idx];
            if (item && matchItem(item, f, hay[idx])) matched.push(idx);
        }
        // 桶并集无序 / gram 候选是内部 id 升序（≠展示顺序），统一按 v3 顺序（rank）排序
        matched.sort((a, b) => store.rank[a] - store.rank[b]);
    }

    const facets = typeof store.getFacets === 'function' ? store.getFacets() : buildFacets(store);
    const wantsPaging = filters.page !== undefined || filters.pageSize !== undefined;
    if (wantsPaging) {
        const total = matched.length;
        const size = Math.max(1, Math.min(500, Math.floor(Number(filters.pageSize) || 20)));
        const pages = Math.max(1, Math.ceil(total / size));
        const current = Math.max(1, Math.min(pages, Math.floor(Number(filters.page) || 1)));
        const start = (current - 1) * size;
        const pageIdx = matched.slice(start, start + size);
        return { items: pageIdx.map((idx) => items[idx]), facets, total, page: current, pageSize: size, pages };
    }
    return { items: matched.map((idx) => items[idx]), facets, total: store.size };
}
