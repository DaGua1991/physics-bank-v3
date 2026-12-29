/**
 * 题目**相似度**判重（"这道题是不是已经在题库里了"）。
 *
 * 与 `commit.cjs` 的指纹不同：指纹是**精确**的（内容一字不差才算重复），
 * 而这里要回答的是"**很像**"——同一道题从不同来源进来（改了标点、换了选项顺序、
 * 题干里多了/少了一个图），指纹不同但本质是同一题。用户口径：相似度 ≥ 90% 就算已入库。
 *
 * 算法：**字符 3-gram 的 Jaccard**。
 *  - 先归一化：去掉 LaTeX 命令、注释、数学定界符、空白与标点，只留汉字/字母/数字；
 *  - 再切成 3 字符滑窗集合（中文没有空格分词，字符 n-gram 比词袋稳）；
 *  - `|A∩B| / |A∪B|` 就是相似度（0~1）。
 *
 * 为什么不用编辑距离：题目长度差异大（选项可有可无），编辑距离对长度敏感；
 * 3-gram Jaccard 对"插入/删除一段"不敏感，正好适合"同题不同来源"。
 */

/** 去掉注释与 LaTeX 命令，只留"内容字符"（汉字、字母、数字）。 */
function normalizeForSimilarity(tex) {
    let text = String(tex ?? '');
    // 行注释（保留 \%）
    text = text.replace(/(^|[^\\])%.*$/gm, '$1');
    /**
     * 先整体去掉 `\includegraphics[opts]{path}`——**图片文件名不是题目内容**。
     *
     * 踩过的坑：源文件里图是 `\includegraphics{3.6实验…_01.png}`，入库后片段里图被重命名成
     * `fig/q1.png`。文件名那串字符进了 3-gram 集合，把并集撑大，同一道题只算出 80% 左右
     * （阈值 0.9 就永远判不出"已入库"）。
     */
    text = text.replace(/\\includegraphics\s*(\[[^\]]*\])?\s*\{[^}]*\}/g, ' ');
    // 双栏排版壳：paracol 与 minipage 只是视觉容器，不参与题目内容判重。
    // 源文件里可能是 paracol，入库后/新管线可能已转成 minipage；两边都去掉。
    text = text.replace(/\\begin\{paracol\}\s*\{[^}]*\}/g, ' ')
        .replace(/\\end\{paracol\}/g, ' ')
        .replace(/\\begin\{multicols\*?\}\s*\{[^}]*\}/g, ' ')
        .replace(/\\end\{multicols\*?\}/g, ' ')
        .replace(/\\begin\{minipage\}\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g, ' ')
        .replace(/\\end\{minipage\}/g, ' ')
        .replace(/\\columnratio\s*\{[^}]*\}/g, ' ')
        .replace(/\\switchcolumn\*?(?:\s*\[[^\]]*\])?/g, ' ')
        .replace(/\\(?:raggedcolumns|columnbreak)\b/g, ' ')
        // 只去掉会跨源变化的排版环境名，保留 djyproblem/enumerate 等共同结构。
        .replace(/\\(?:begin|end)\s*\{(?:flushright|center|djyproblem|djyexample|djyquestion)\}/g, ' ');
    // 环境与命令名（\begin{djyproblem} / \djyxx / \dfrac …）
    text = text.replace(/\\[a-zA-Z@]+\*?/g, ' ');
    // 命令的可选/必选参数里的**花括号与括号本身**：只去掉符号，内容保留
    text = text.replace(/[{}[\]]/g, ' ');
    // 数学定界符与常见排版符号
    text = text.replace(/[$&~^_\\]/g, ' ');
    // 只留汉字与字母数字
    text = text.replace(/[^\u4e00-\u9fff\u3400-\u4dbf0-9a-zA-Z]/g, '');
    return text.toLowerCase();
}

/** 字符 n-gram 集合。 */
function shingles(normalized, size = 3) {
    const set = new Set();
    const text = String(normalized ?? '');
    if (text.length === 0) return set;
    if (text.length <= size) {
        set.add(text);
        return set;
    }
    for (let index = 0; index + size <= text.length; index += 1) set.add(text.slice(index, index + size));
    return set;
}

/**
 * 相似度 0~1（两侧都先归一化、切 3-gram，再算 Jaccard）。
 * @param aTex 题目 A 的片段原文。
 * @param bTex 题目 B 的片段原文。
 * @returns {number}
 */
function similarity(aTex, bTex) {
    const a = shingles(normalizeForSimilarity(aTex));
    const b = shingles(normalizeForSimilarity(bTex));
    if (a.size === 0 || b.size === 0) return 0;
    if (a.size === b.size && a.size === 1) return a.values().next().value === b.values().next().value ? 1 : 0;
    let shared = 0;
    for (const gram of a) if (b.has(gram)) shared += 1;
    return shared / (a.size + b.size - shared);
}

/**
 * 拿一批"候选片段"与题库里的题比，找出每一条**最像**的那道题。
 *
 * @param candidates `[{ key, tex }]`（`key` 由调用方定，用来把结果对回去）。
 * @param corpus `[{ id, tex }]`（题库条目：id + 片段原文）。
 * @param options.threshold 相似度阈值（默认 0.9，用户口径）。
 * @param options.limit 每条候选最多返回几个（默认 3）。
 * @returns {object} `{ [key]: [{ id, score }] }`（只含达到阈值的）。
 */
function matchCandidates(candidates, corpus, { threshold = 0.9, limit = 3 } = {}) {
    const prepared = (Array.isArray(corpus) ? corpus : []).map((entry) => ({
        id: String(entry?.id ?? ''),
        // 语料项可以**自带** grams（调用方已算好/来自缓存），省一次归一化
        grams: entry?.grams instanceof Set ? entry.grams : shingles(normalizeForSimilarity(entry?.tex))
    })).filter((entry) => entry.id !== '' && entry.grams.size > 0);

    const result = {};
    for (const candidate of Array.isArray(candidates) ? candidates : []) {
        const key = String(candidate?.key ?? '');
        if (key === '') continue;
        const grams = shingles(normalizeForSimilarity(candidate?.tex));
        if (grams.size === 0) { result[key] = []; continue; }
        const hits = [];
        for (const entry of prepared) {
            let shared = 0;
            for (const gram of grams) if (entry.grams.has(gram)) shared += 1;
            const score = shared / (grams.size + entry.grams.size - shared);
            if (score >= threshold) hits.push({ id: entry.id, score: Math.round(score * 1000) / 1000 });
        }
        hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
        result[key] = hits.slice(0, Math.max(1, limit));
    }
    return result;
}

module.exports = { normalizeForSimilarity, shingles, similarity, matchCandidates };
