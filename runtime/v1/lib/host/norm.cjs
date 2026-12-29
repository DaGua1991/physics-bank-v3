/**
 * 物理量规范化：提示词 + 确定性后处理 + 五重自检。
 *
 * **这一支是从用户的 `qwen3-物理量规范化` 工具原样移植的**，源文件：
 *   - `prompt_system.txt`（提示词唯一真源）        → `SYSTEM_PROMPT`
 *   - `run_norm.py`（调用 + 后处理 + 自检）        → 本文件其余部分
 *   - `qwen3-物理量规范化-说明.md`（设计理由）      → 各函数上方的注释
 *
 * 移植时逐条对齐，连错误文案都保持一致，这样"哪条规则在报错"在两边说的是同一句话。
 * 唯一新增的是 `normalizeUnitSpacing()`（见文件末尾）：原脚本没有"数字紧跟 \mathrm 但缺 \,"
 * 这条规则，而那是本项目需求里明确要求的写法，所以补了一条并单独标注。
 *
 * Python 版的关键教训（移植时保留）：
 *   - 扫描裸量**绝不能用 `\w` 做边界**（Python 的 `\w` 含汉字，中文语境永远匹配不到）；
 *   - 自检必须是**中文骨架逐字比对**，"长度比例"查不出"整句被吞"；
 *   - 只收公式**内侧**空格，公式外侧的空格是原文标点，属于"一字不动"的范围。
 */

/** 提示词（`prompt_system.txt` 逐字照抄）。 */
const SYSTEM_PROMPT = [
    '你是物理文本的「公式规范化」工具。',
    '',
    '任务：把文本里的物理量、数值和单位改写成规定的 LaTeX 写法，统一用单个美元号 $...$ 包裹。',
    '',
    '【规则】',
    '1. 只改数学记号，其余一个字都不许动：不改写句子、不增删内容、不调整顺序、不解题、不计算、不给出答案。',
    '2. 物理量、数值、单位、公式一律用 $...$ 包裹（前后各一个美元号）。',
    '   数字与单位之间加 \\,，单位用 \\mathrm{} 直立书写，幂用上标，下标写 _{...}。',
    '   t=0 → $t=0$ ；t=0.5s → $t=0.5\\,\\mathrm{s}$ ；8 m/s → $8\\,\\mathrm{m/s}$ ；10 m/s^2 → $10\\,\\mathrm{m/s^{2}}$ ；103.67m → $103.67\\,\\mathrm{m}$ ；v0 → $v_{0}$ ；v-t → $v-t$ ；g → $g$ 。',
    '3. 输入里原有的 $ 和 $$ 先全部删掉，再按规则重新生成；不许嵌套、不许重复包裹、不许出现空壳 $...$。',
    '4. 题号、小问编号、答题括号（如「(    )」）、不表示物理量的普通数字保持原样。',
    '5. 只输出改写后的正文，不要解释、不要标题、不要代码块、不要任何前后缀。',
    '',
    '【示例】',
    '输入：泸定桥全长103.67m，宽3m。战士由静止开始以0.1m/s^2的加速度前进了80m，t=0.5s 后加速度 a 变为 10 m/s^2，经过5s后以1.5m/s匀速到达，其 v-t 图像如图(a)，过桥总时间是 (    ) A.40.78s B.36.88s',
    '输出：泸定桥全长$103.67\\,\\mathrm{m}$，宽$3\\,\\mathrm{m}$。战士由静止开始以$0.1\\,\\mathrm{m/s^{2}}$的加速度前进了$80\\,\\mathrm{m}$，$t=0.5\\,\\mathrm{s}$ 后加速度 $a$ 变为 $10\\,\\mathrm{m/s^{2}}$，经过$5\\,\\mathrm{s}$后以$1.5\\,\\mathrm{m/s}$匀速到达，其 $v-t$ 图像如图(a)，过桥总时间是 (    ) A.$40.78\\,\\mathrm{s}$ B.$36.88\\,\\mathrm{s}$'
].join('\n');

/** 公式范围：`$$...$$` 优先，其次 `$...$`。 */
const MATH_SPAN = /\$\$[^$]*\$\$|\$[^$]*\$/g;

/** 模型偶尔把单位拆成 `\mathrm{m}/\mathrm{s}`，这里强制收回 `\mathrm{m/s}`。 */
const UNIT_FIX = [
    [/\\mathrm\{m\}\s*\/\s*\\mathrm\{s\}\s*\^\{?2\}?/g, '\\mathrm{m/s^{2}}'],
    [/\\mathrm\{m\}\s*\/\s*\\mathrm\{s\}/g, '\\mathrm{m/s}'],
    [/\\mathrm\{m\s*\/\s*s\s*\^\{?2\}?\}/g, '\\mathrm{m/s^{2}}'],
    [/\\mathrm\{m\s*\/\s*s\}/g, '\\mathrm{m/s}'],
    // 一般复合单位：\mathrm{N}/\mathrm{cm} → \mathrm{N/cm}（斜杠收进 \mathrm 内）
    [/\\mathrm\{([A-Za-z]+)\}\s*\/\s*\\mathrm\{([A-Za-z]+)\}/g, '\\mathrm{$1/$2}']
];

/** 中文骨架：只留汉字与中文标点，丢掉一切 ASCII（公式怎么写都不该影响它）。 */
const CJK = /[\u4e00-\u9fff。，、；：？！…—·“”‘’《》〈〉【】]/g;

/**
 * 裸「数+单位」——用来扫"该包没包"，并在 autofix 下自动兜底包上。
 *
 * 边界**只排除 ASCII**，绝不用 `\w`：中文语境下「前进了80m」前后都是汉字，
 * 用 `\w` 做边界永远匹配不到（源脚本踩过这个坑）。
 */
const BARE_QTY = /(?<![A-Za-z0-9_\\])(\d+(?:\.\d+)?)\s*(m\/s\^?2|m\/s²|m·s|m\/s|m\/s2|km|cm|mm|kg|N|J|W|V|A|Ω|Hz|m|s|t)(?![A-Za-z0-9_])/g;

/**
 * 剥掉模型爱套的 ``` 代码块。
 * @param value 模型输出。
 * @returns {string} 剥完的结果。
 */
function stripFence(value) {
    const text = String(value ?? '').trim();
    const match = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(text);
    return match === null ? text : match[1].trim();
}

/**
 * 单位写法归一（源脚本 `fix_units`）。
 * @param value 文本。
 * @returns {string} 归一后的文本。
 */
function fixUnits(value) {
    let text = String(value ?? '');
    for (const [pattern, replacement] of UNIT_FIX) text = text.replace(pattern, replacement);
    return text;
}

/**
 * 只收公式**内侧**的多余空格：`$ x $` → `$x$`、`$$ g $$` → `$$g$$`。
 *
 * 严格不动公式**外侧**的空格——那是原文标点/间隔，属于"一字不动"的范围，
 * 否则 `A.$40.78\,\mathrm{s}$ B.…` 会被粘成 `…$B.…`（源脚本踩过）。
 *
 * @param value 文本。
 * @returns {string} 文本。
 */
function tidyMath(value) {
    return String(value ?? '').replace(MATH_SPAN, (whole) => {
        const delimiter = whole.startsWith('$$') ? '$$' : '$';
        let body = whole.slice(delimiter.length, whole.length - delimiter.length).trim();
        // 数字与 \, 之间的多余空格（模型常写成 `1 \,kg`）：`1 \,` → `1\,`
        body = body.replace(/[ \t]+\\,/g, '\\,');
        return delimiter + body + delimiter;
    });
}

/**
 * 单位里的上标写法（源脚本 `unit_latex`）。
 * @param unit 单位片段。
 * @returns {string} LaTeX 单位。
 */
function unitLatex(unit) {
    const text = String(unit ?? '').replace(/²/g, '2');
    if (text === 'm/s2' || text === 'm/s^2') return 'm/s^{2}';
    return text;
}

/** 公式区间（用于判断某个位置在不在公式里）。 */
function mathSpans(text) {
    const spans = [];
    const pattern = new RegExp(MATH_SPAN.source, 'g');
    let match = pattern.exec(text);
    while (match !== null) {
        spans.push([match.index, match.index + match[0].length]);
        match = pattern.exec(text);
    }
    return spans;
}

/**
 * 公式外还裸着的「数+单位」（源脚本 `uncovered`）。
 * @param text 文本。
 * @param limit 最多列几条。
 * @returns {string[]} 裸量清单。
 */
function uncovered(text, limit = 8) {
    const spans = mathSpans(text);
    const inside = (index) => spans.some(([start, end]) => start <= index && index < end);
    const hits = [];
    const pattern = new RegExp(BARE_QTY.source, 'g');
    let match = pattern.exec(text);
    while (match !== null) {
        if (!inside(match.index)) hits.push(match[0].trim());
        match = pattern.exec(text);
    }
    if (hits.length > limit) return hits.slice(0, limit).concat([`…另有 ${hits.length - limit} 处`]);
    return hits;
}

/**
 * 确定性兜底：把公式外还裸着的「数+单位」直接包成 `$80\,\mathrm{m}$`。
 *
 * 模型漏包的那几处由脚本收尾——这是整条链路上唯一能保证 100% 的一环。
 *
 * @param text 文本。
 * @returns {string} 补包后的文本。
 */
function autowrap(text) {
    const spans = mathSpans(text);
    const inside = (index) => spans.some(([start, end]) => start <= index && index < end);
    const parts = [];
    let last = 0;
    const pattern = new RegExp(BARE_QTY.source, 'g');
    let match = pattern.exec(text);
    while (match !== null) {
        if (!inside(match.index)) {
            parts.push(text.slice(last, match.index));
            parts.push(`$${match[1]}\\,\\mathrm{${unitLatex(match[2])}}$`);
            last = match.index + match[0].length;
        }
        match = pattern.exec(text);
    }
    parts.push(text.slice(last));
    return parts.join('');
}

/**
 * 按**输入**的换行结构还原输出——模型爱在小问之间擅自插空行。
 * 只在两边非空行数一致时动手（1:1 可映射才安全），否则原样返回交人工。
 *
 * @param source 输入文本。
 * @param output 输出文本。
 * @returns {string} 还原后的文本。
 */
function restoreLines(source, output) {
    const sourceLines = String(source ?? '').split('\n');
    const nonEmptySource = sourceLines.filter((line) => line.trim() !== '');
    const nonEmptyOutput = String(output ?? '').split('\n').filter((line) => line.trim() !== '');
    if (nonEmptySource.length !== nonEmptyOutput.length) return output;
    const result = [];
    let index = 0;
    for (const line of sourceLines) {
        if (line.trim() !== '') {
            result.push(nonEmptyOutput[index]);
            index += 1;
        } else {
            result.push('');
        }
    }
    return result.join('\n').trim();
}

/**
 * 中文文字骨架。
 * @param text 文本。
 * @returns {string} 只含汉字与中文标点的骨架。
 */
function skeleton(text) {
    return (String(text ?? '').match(CJK) ?? []).join('');
}

/**
 * 最长公共子序列的差异段（对应 Python 的 `difflib.SequenceMatcher.get_opcodes()`）。
 *
 * 自己写是因为要跟源脚本报同一套文案（"漏掉/多出/被改写"），
 * 骨架只有几百字，O(n·m) 完全够用。
 *
 * @param a 原文骨架。
 * @param b 输出骨架。
 * @returns {Array<{tag: string, i1: number, i2: number, j1: number, j2: number}>}
 */
function diffOpcodes(a, b) {
    const n = a.length;
    const m = b.length;
    // lcs[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const opcodes = [];
    const push = (tag, i1, i2, j1, j2) => {
        if (i1 === i2 && j1 === j2) return;
        const last = opcodes[opcodes.length - 1];
        // 相邻同类合并，读起来更像 difflib 的输出
        if (last !== undefined && last.tag === tag && last.i2 === i1 && last.j2 === j1) {
            last.i2 = i2;
            last.j2 = j2;
            return;
        }
        opcodes.push({ tag, i1, i2, j1, j2 });
    };
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            push('equal', i, i + 1, j, j + 1);
            i += 1;
            j += 1;
        } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            push('delete', i, i + 1, j, j);
            i += 1;
        } else {
            push('insert', i, i, j, j + 1);
            j += 1;
        }
    }
    if (i < n) push('delete', i, n, j, j);
    if (j < m) push('insert', i, i, j, m);

    // difflib 会把"同一位置上的删+插"合成一个 replace（报"原文被改写：甲→乙"更好懂），
    // 这里对齐它的语义：相邻的 delete+insert 合并成 replace。
    const merged = [];
    for (const op of opcodes) {
        const last = merged[merged.length - 1];
        if (last !== undefined && last.tag === 'delete' && op.tag === 'insert'
            && last.i2 === op.i1 && last.j2 === op.j1) {
            last.tag = 'replace';
            last.i2 = op.i2;
            last.j2 = op.j2;
            continue;
        }
        merged.push(op);
    }
    return merged;
}

/**
 * 中文骨架逐字比对：专治"模型偷懒略掉半句"——长度比例、数字检查都查不出来的那种错。
 *
 * @param source 输入。
 * @param output 输出。
 * @param limit 最多报几条。
 * @returns {string[]} 问题清单。
 */
function contentIssues(source, output, limit = 6) {
    const a = skeleton(source);
    const b = skeleton(output);
    const messages = [];
    for (const { tag, i1, i2, j1, j2 } of diffOpcodes(a, b)) {
        if (tag === 'equal') continue;
        if (tag === 'delete') messages.push(`输出漏掉原文内容：「${a.slice(i1, i2).slice(0, 40)}」`);
        else if (tag === 'insert') messages.push(`输出多出原文没有的字：「${b.slice(j1, j2).slice(0, 40)}」`);
        else messages.push(`原文被改写：「${a.slice(i1, i2).slice(0, 30)}」→「${b.slice(j1, j2).slice(0, 30)}」`);
    }
    if (messages.length > limit) return messages.slice(0, limit).concat([`…另有 ${messages.length - limit} 处未列出`]);
    return messages;
}

/** 抹掉 OCR 残留在数字/小数点中间的空格：`1 0`→`10`、`0. 1`→`0.1`。 */
function squashDigits(text) {
    return String(text ?? '').replace(/(?<=[\d.])\s+(?=[\d.])/g, '');
}

/** 文本里的数字多重集。 */
function numbersOf(text) {
    return squashDigits(text).match(/\d+(?:\.\d+)?/g) ?? [];
}

/** 非空行数。 */
function nonEmptyLineCount(text) {
    return String(text ?? '').split('\n').filter((line) => line.trim() !== '').length;
}

/**
 * 五重确定性校验（源脚本 `check`）。
 *
 * 1. 数字多重集；2. 公式结构；3. 段落数；4. 中文骨架逐字；5. 漏包扫描。
 *
 * @param source 输入文本。
 * @param output 输出文本。
 * @returns {string[]} 问题清单（空数组 = 全部通过）。
 */
function check(source, output) {
    const src = String(source ?? '');
    const out = String(output ?? '');
    const bad = [];

    const numbersIn = numbersOf(src);
    const numbersOut = numbersOf(out);
    if (JSON.stringify(numbersIn) !== JSON.stringify(numbersOut)) {
        bad.push(`数字被改动：输入 ${JSON.stringify(numbersIn)} / 输出 ${JSON.stringify(numbersOut)}`);
    }

    if ((out.match(/\$/g) ?? []).length % 2 !== 0) bad.push('$ 数量为奇数，公式未闭合');
    if (out.includes('$$$')) bad.push('出现 $$$，存在嵌套或重复包裹');
    if (/\$[\s]*[\d.]+\s*\$/.test(out)) bad.push('存在只包数字的空壳公式，应保持纯文本');

    const linesIn = nonEmptyLineCount(src);
    const linesOut = nonEmptyLineCount(out);
    if (linesIn !== linesOut) bad.push(`段落数变化：输入 ${linesIn} 行 → 输出 ${linesOut} 行，小问可能被合并或拆分`);

    bad.push(...contentIssues(src, out));

    const missing = uncovered(out);
    if (missing.length > 0) bad.push(`疑似漏包（公式外的裸量，需人工确认）：${missing.join('、')}`);
    return bad;
}

/**
 * 模型返回之后的确定性收尾（源脚本主流程里那几行，顺序一致）。
 *
 * `fix_units(tidy_math(out))` → `autowrap` → `restore_lines`。
 * 不做 `promote_symbols`：进 gua 学案要全篇统一 `$...$`（源脚本说明里明确建议）。
 *
 * @param source 输入文本。
 * @param output 模型输出。
 * @param options.autofix 是否自动补包漏量（默认开）。
 * @param options.keepLines 是否按输入行结构还原（默认开）。
 * @returns {{text: string, fixed: {autowrapped: number, restoredLines: boolean}}}
 */
function postProcess(source, output, options = {}) {
    const autofix = options.autofix !== false;
    const keepLines = options.keepLines !== false;
    let text = fixUnits(tidyMath(stripFence(output)));
    const beforeWrap = uncovered(text).length;
    if (autofix) text = autowrap(text);
    const afterWrap = uncovered(text).length;
    const beforeRestore = text;
    if (keepLines) text = restoreLines(source, text);
    return {
        text,
        fixed: {
            autowrapped: Math.max(0, beforeWrap - afterWrap),
            restoredLines: text !== beforeRestore
        }
    };
}

/**
 * **本项目新增的一条**（源脚本里没有）：数字紧跟 `\mathrm{}` 但中间没有 `\,` 时补上。
 *
 * 源脚本靠提示词让模型写出 `2\,\mathrm{kg}`，但没写出来时它的 `check` 不会报，
 * 而"数值与单位之间必须有 `\,`"是本项目需求里明确要求的硬指标，所以补这条兜底。
 * 只动"数字 + \mathrm"这一种位置，不碰别的东西。
 *
 * @param text 文本。
 * @returns {string} 文本。
 */
function normalizeUnitSpacing(text) {
    return String(text ?? '').replace(MATH_SPAN, (whole) => {
        const delimiter = whole.startsWith('$$') ? '$$' : '$';
        const body = whole.slice(delimiter.length, whole.length - delimiter.length);
        return delimiter + body.replace(/(\d)(?=\\mathrm\b)/g, '$1\\,') + delimiter;
    });
}

module.exports = {
    SYSTEM_PROMPT,
    MATH_SPAN,
    UNIT_FIX,
    BARE_QTY,
    CJK,
    stripFence,
    fixUnits,
    tidyMath,
    unitLatex,
    mathSpans,
    uncovered,
    autowrap,
    restoreLines,
    skeleton,
    diffOpcodes,
    contentIssues,
    numbersOf,
    nonEmptyLineCount,
    check,
    postProcess,
    normalizeUnitSpacing
};
