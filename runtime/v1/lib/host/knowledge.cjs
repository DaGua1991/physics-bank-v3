/**
 * 知识点库（元数据里"知识点"字段的可选项）。
 *
 * 数据来源**两种都认**，题库里放的优先：
 *
 *   1. `<bankRoot>/_knowledge/knowledge-points.json` —— 放在题库里，方便你自己更新/替换；
 *   2. 插件自带的 `lib/host/data/knowledge-points.json` —— 由用户的
 *      `知识点库/knowledge-points.json` 派生（只留界面要用的字段，709 个点 / 134 个分组）。
 *
 * 文件本身**两种结构都认**：
 *   - 上游原始结构（`schema: gua-kp/1`，带 `tree` + `index`）；
 *   - 本插件派生的精简结构（`points` + `groups`）。
 * 这样你把上游文件原样丢进 `_knowledge/` 也能用，不必先转换。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 插件自带的数据目录（构建时随宿主半边一起复制；里面可以放多份库）。 */
const BUNDLED_DIR = path.join(__dirname, 'data');

/** 旧接口：默认那份（保持兼容）。 */
const BUNDLED_FILE = path.join(BUNDLED_DIR, 'knowledge-points.json');

/** 题库里覆盖用的相对路径。 */
const BANK_RELATIVE = path.join('_knowledge', 'knowledge-points.json');

/** 单个知识点的上限（防止畸形数据把界面拖死）。 */
const MAX_POINTS = 5000;
const MAX_GROUPS = 2000;

/**
 * 该读哪个文件。
 * @param bankRoot 题库根目录（可为空）。
 * @returns {{file: string, origin: 'bank'|'plugin'}|null} 选中的文件与来源；都没有返回 null。
 */
function resolveKnowledgeFile(bankRoot) {
    const all = resolveKnowledgeFiles(bankRoot);
    return all.length === 0 ? null : all[0];
}

/** 列出目录里的 .json（读不到就空数组）。 */
function jsonFilesIn(dir) {
    try {
        return fs.readdirSync(dir)
            .filter((name) => name.toLowerCase().endsWith('.json') && !name.startsWith('.'))
            .sort()
            .map((name) => path.join(dir, name));
    } catch {
        return [];
    }
}

/**
 * 找出**所有**知识点库文件：插件自带的 `data/knowledge-*.json` + 题库 `_knowledge/*.json`。
 *
 * 覆盖规则按**文件名**（不含扩展名）：
 *   - 题库里放了 `knowledge-competition.json` → 覆盖插件自带的同名那份；
 *   - 题库里放了别的名字 → 就是**新增**一份库。
 * 这样"用你自己的那份替换"和"再加一份竞赛库"用的是同一条规则，不必记两套。
 *
 * @param bankRoot 题库根（可为空）。
 * @returns {Array<{file: string, origin: 'bank'|'plugin', key: string}>}
 */
function resolveKnowledgeFiles(bankRoot) {
    const bundled = new Map();
    for (const file of jsonFilesIn(BUNDLED_DIR)) {
        if (!path.basename(file).startsWith('knowledge-')) continue;
        bundled.set(path.basename(file, '.json'), { file, origin: 'plugin', key: path.basename(file, '.json') });
    }
    const bankDir = typeof bankRoot === 'string' && bankRoot !== '' ? path.join(bankRoot, '_knowledge') : '';
    const bank = new Map();
    for (const file of (bankDir === '' ? [] : jsonFilesIn(bankDir))) {
        bank.set(path.basename(file, '.json'), { file, origin: 'bank', key: path.basename(file, '.json') });
    }
    // 题库优先，且保持"自带在前、题库覆盖同名"的稳定顺序
    const merged = new Map(bundled);
    for (const [key, entry] of bank) merged.set(key, entry);
    return [...merged.values()];
}

/** 字符串数组（丢空值）。 */
function stringsOf(value) {
    if (!Array.isArray(value)) return [];
    return value.map((item) => String(item ?? '').trim()).filter((item) => item !== '');
}

/**
 * 把上游 `gua-kp/1` 结构转成界面用的形状。
 * @param raw 上游 JSON。
 * @returns {{points: object[], groups: object[]}} 归一后的点与分组。
 */
function fromUpstream(raw) {
    const roots = new Map();
    for (const node of Array.isArray(raw.tree) ? raw.tree : []) {
        roots.set(String(node?.id ?? ''), String(node?.name ?? ''));
    }

    const points = [];
    for (const entry of Array.isArray(raw.index) ? raw.index : []) {
        if (entry === null || typeof entry !== 'object') continue;
        const id = String(entry.id ?? '').trim();
        const rootId = id.split('.')[0];
        points.push({
            id,
            seq: Number.isFinite(Number(entry.seq)) ? Number(entry.seq) : null,
            name: String(entry.name ?? entry.src_name ?? '').trim(),
            path: stringsOf(entry.path),
            root: roots.get(rootId) ?? '',
            board: rootId === 'R1' ? '一轮' : (rootId === 'R2' ? '二轮' : '')
        });
    }

    const groups = [];
    const walk = (node, depth, trail) => {
        for (const child of Array.isArray(node?.children) ? node.children : []) {
            const here = trail.concat([String(child?.name ?? '')]);
            if (Array.isArray(child?.children) && child.children.length > 0) {
                groups.push({
                    id: String(child?.id ?? ''),
                    name: String(child?.name ?? ''),
                    level: depth + 1,
                    path: here.slice(1)
                });
                walk(child, depth + 1, here);
            }
        }
    };
    for (const top of Array.isArray(raw.tree) ? raw.tree : []) {
        walk(top, 0, [String(top?.name ?? '')]);
    }
    return { points, groups };
}

/**
 * 把任意一种结构归一成 `{ name, points, groups }`。
 * @param raw 解析后的 JSON。
 * @returns {{name: string, generatedAt: string, points: object[], groups: object[], stats: object, upstream: boolean}}
 */
function normalizeKnowledge(raw) {
    if (raw === null || typeof raw !== 'object') {
        return { name: '', generatedAt: '', points: [], groups: [], stats: {}, upstream: false };
    }
    const upstream = !Array.isArray(raw.points) && Array.isArray(raw.index);
    const parsed = upstream
        ? fromUpstream(raw)
        : {
            points: (Array.isArray(raw.points) ? raw.points : []).map((point) => ({
                id: String(point?.id ?? '').trim(),
                seq: Number.isFinite(Number(point?.seq)) ? Number(point.seq) : null,
                name: String(point?.name ?? '').trim(),
                path: stringsOf(point?.path),
                root: String(point?.root ?? '').trim(),
                board: String(point?.board ?? '').trim()
            })),
            groups: (Array.isArray(raw.groups) ? raw.groups : []).map((group) => ({
                id: String(group?.id ?? '').trim(),
                name: String(group?.name ?? '').trim(),
                level: Number.isFinite(Number(group?.level)) ? Number(group.level) : 0,
                path: stringsOf(group?.path)
            }))
        };

    return {
        name: String(raw.name ?? '').trim() || '高中物理知识点库',
        generatedAt: String(raw.generatedAt ?? raw.generated_at ?? '').trim(),
        stats: raw.stats !== null && typeof raw.stats === 'object' ? raw.stats : {},
        upstream,
        // 丢掉没名字/没 id 的脏数据，并封顶
        points: parsed.points.filter((point) => point.name !== '' || point.id !== '').slice(0, MAX_POINTS),
        groups: parsed.groups.filter((group) => group.name !== '').slice(0, MAX_GROUPS)
    };
}

/** 缓存：同一文件（mtime 未变）只读一次。 */
let cache = { key: '', value: null };

/** 从文件名推一个库 id（文件里写了 `library` 就用它）。 */
function libraryIdOf(file, raw) {
    const declared = typeof raw?.library === 'string' ? raw.library.trim() : '';
    if (declared !== '') return declared;
    return path.basename(file, '.json').replace(/^knowledge-/, '');
}

/**
 * 读知识点库。
 * @param bankRoot 题库根目录（可为空）。
 * @param options.refresh 忽略缓存强制重读。
 * @returns {{ok: boolean, origin: string|null, file: string|null, name: string, generatedAt: string,
 *            stats: object, points: object[], groups: object[], upstream: boolean, error: string|null}}
 */
function loadKnowledge(bankRoot, options = {}) {
    const picked = resolveKnowledgeFiles(bankRoot);
    if (picked.length === 0) {
        return {
            ok: false, origin: null, file: null, name: '', generatedAt: '', stats: {},
            points: [], groups: [], libraries: [], upstream: false,
            error: '找不到知识点库文件（题库里 _knowledge/*.json 或插件自带的那几份都没有）'
        };
    }

    let stamp = picked.map((entry) => entry.file).join('|');
    try {
        stamp = picked.map((entry) => `${entry.file}@${fs.statSync(entry.file).mtimeMs}`).join('|');
    } catch {
        /* 读不到 mtime 就用路径当键 */
    }
    if (options.refresh !== true && cache.key === stamp && cache.value !== null) return cache.value;

    const libraries = [];
    const points = [];
    const groups = [];
    const problems = [];

    for (const entry of picked) {
        let raw;
        try {
            raw = JSON.parse(fs.readFileSync(entry.file, 'utf8'));
        } catch (error) {
            // 某一份坏了不该把其它库一起拖下水：如实记下来，其它的照用
            problems.push(`${path.basename(entry.file)} 解析失败：${error?.message ?? error}`);
            continue;
        }
        const normalized = normalizeKnowledge(raw);
        const id = libraryIdOf(entry.file, raw);
        libraries.push({
            id,
            name: normalized.name,
            origin: entry.origin,
            file: entry.file,
            count: normalized.points.length,
            generatedAt: normalized.generatedAt,
            // 每份库自己的统计（库里写了 stats 就用它）——早先漏了这个字段，
            // 而下面又取 libraries[0].stats，导致 /knowledge-points 的 stats 恒为 {}
            stats: normalized.stats ?? {},
            note: typeof raw?.note === 'string' ? raw.note : ''
        });
        for (const point of normalized.points) points.push({ ...point, library: id });
        for (const group of normalized.groups) groups.push({ ...group, library: id });
    }

    if (libraries.length === 0) {
        return {
            ok: false, origin: null, file: null, name: '', generatedAt: '', stats: {},
            points: [], groups: [], libraries: [], upstream: false,
            error: `知识点库都读不出来：${problems.join('；')}`
        };
    }

    const value = {
        ok: true,
        // 兼容旧键：默认取第一份库的名字/来源
        origin: libraries[0].origin,
        file: libraries[0].file,
        error: problems.length === 0 ? null : problems.join('；'),
        name: libraries.length === 1 ? libraries[0].name : `${libraries[0].name} 等 ${libraries.length} 份库`,
        generatedAt: libraries[0].generatedAt,
        stats: libraries[0].stats ?? {},
        upstream: libraries.some((entry) => entry.origin === 'bank'),
        libraries,
        points,
        groups
    };
    cache = { key: stamp, value };
    return value;
}

/** 清掉缓存（测试用）。 */
function resetKnowledge() {
    cache = { key: '', value: null };
}

module.exports = {
    BUNDLED_FILE,
    BUNDLED_DIR,
    resolveKnowledgeFiles,
    BANK_RELATIVE,
    resolveKnowledgeFile,
    normalizeKnowledge,
    loadKnowledge,
    resetKnowledge
};
