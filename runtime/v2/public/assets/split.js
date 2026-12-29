/**
 * 拆题：把「已规范化的物理题文本」排成 gua 结构。
 *
 * **逐条移植自用户的 `format_gua.py`**（源文件：`qwen3-物理量规范化/format_gua.py`），
 * 连"引用不误判"的判据、守卫条件、提示文案都保持一致。做三件事：
 *
 *   1. 每道题 → `\begin{djyproblem} … \end{djyproblem}`（题干写环境首行）；
 *   2. 选择题 → 题干末的答题括号换成 `\djykh{答案}`，选项换 `\djyxx{A}{B}{C}{D}`（恰好 4 项时）；
 *   3. 计算题 → 每个小问一行，装进裸 `enumerate`。
 *
 * 三处容易踩的地方（源脚本注释里都写过，这里保留）：
 *
 *   - **小问标记的合法性**：只认三种样式（`(1)`/`（1）`、`①…⑳`、`Ⅰ…Ⅹ`），
 *     且要求**行首**或**前一个字符是空白/标点**。「第（1）小问」「根据（1）的结果」
 *     「仿照（1）（2）」这类引用，标记前面是汉字 → 一律当普通括号，绝不拆成 `\item`。
 *   - **题号的正则要带 `(?!\d)`**：否则行首的 `0.5s` 会被当成"第 0 题"。
 *   - **选项只认 `A.`/`A．`，不收 `A、`**：源文「物块A、B、C、D、E」会被误判成四个选项。
 *
 * 浏览器侧不用 lookbehind（旧 Safari 不支持），所以边界一律在代码里判前一个字符。
 */

/** 行首题号：`12.` `12．` `12、`；分隔符后不能紧跟数字（排除行首 `0.5s` 这类量）。 */
const QNUM = /^\s*(\d{1,3})\s*[.．、](?!\d)\s*/;

/** 选项标签：`A.` / `A．`（故意不收 `A、`）。 */
const OPT_LABEL = /[A-D]\s*[.．]\s*/g;

/** 允许 `A、`（源文确实用顿号分隔选项时才开）。 */
const OPT_LABEL_IDEO = /[A-D]\s*、\s*/g;

/**
 * 小问标记：①括号数字 ②圈号 ③罗马数字（含小写）；标记后允许跟一个分隔符与空白。
 */
const SUBQ = new RegExp(
    '[（(]\\s*(\\d{1,2})\\s*[）)]\\s*[.．、]?[ \\t\\u3000]*'
    + '|([\\u2460-\\u2473])\\s*[.．、]?[ \\t\\u3000]*'
    + '|([\\u2160-\\u2169\\u2170-\\u2179])\\s*[.．、]?[ \\t\\u3000]*',
    'g'
);

/** ① 的码位（圈号基址）。 */
const CIRCLED_FIRST = 0x2460;
const ROMAN_UP = 'ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ';
const ROMAN_LOW = 'ⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ';
const ROMAN_TEX = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/**
 * 行内标记的合法前导字符：空白或标点。
 * **关键**：汉字/字母/数字之后的一律不算——引用天然被挡掉。
 */
const OK_BEFORE = new Set([...' \t\u3000\n', ...'。；;：:，,、！？!?）)】」》"\'…—']);

/** 选择题题干末尾的答题括号：`(    )` `（  ）` `( )`——只吃纯空白，不误伤 (a)/(b)。 */
const MCQ_BRACKET = /[（(][\s\u3000]*[）)]\s*[。．.]?\s*$/;

/**
 * 按行首题号切题。
 * @param text 文本。
 * @returns {Array<{num: string|null, body: string}>} 每道题的题号与题文。
 */
function splitProblems(text) {
    const problems = [];
    let current = [];
    let num = null;
    for (const line of String(text ?? '').split('\n')) {
        const match = QNUM.exec(line);
        if (match !== null) {
            if (current.length > 0) problems.push({ num, body: current.join('\n').trim() });
            num = match[1];
            current = [line.slice(match[0].length)];
        } else {
            current.push(line);
        }
    }
    if (current.length > 0) problems.push({ num, body: current.join('\n').trim() });
    return problems.filter((item) => item.body.trim() !== '');
}

/**
 * 从题文里分离选项（源脚本 `extract_options`）。
 *
 * 找出所有 `A./B./C./D.` 标签，取**最后一段连续的 A→B→C→D**；找不到、或不是恰好 4 项、
 * 或选项之间夹着长段中文（那是题干），就原样返回。
 *
 * @param block 题文。
 * @param ideographic 是否允许 `A、` 形式的标签。
 * @returns {{stem: string, options: string[]|null}}
 */
function extractOptions(block, ideographic = false) {
    const text = String(block ?? '');
    const pattern = ideographic
        ? new RegExp(OPT_LABEL_IDEO.source, 'g')
        : new RegExp(OPT_LABEL.source, 'g');

    const marks = [];
    let match = pattern.exec(text);
    while (match !== null) {
        const start = match.index;
        // 用代码判前一个字符（替代 lookbehind，旧 Safari 没有）
        const before = start === 0 ? '' : text[start - 1];
        const label = match[0].trim()[0];
        const blocked = /[A-Za-z0-9_.]/.test(before)
            || (ideographic && before !== '' && !/[。；：、\s]/.test(before));
        if (!blocked) marks.push({ start, end: start + match[0].length, label });
        match = pattern.exec(text);
    }
    if (marks.length < 4) return { stem: text, options: null };

    let run = null;
    for (let i = 0; i + 3 < marks.length; i += 1) {
        const labels = marks.slice(i, i + 4).map((mark) => mark.label).join('');
        if (labels === 'ABCD') run = i;   // 取最后一段合规的四连
    }
    if (run === null) return { stem: text, options: null };

    const start = marks[run].start;
    const contents = [];
    for (let k = 0; k < 4; k += 1) {
        const a = marks[run + k].end;
        const b = k < 3 ? marks[run + k + 1].start : text.length;
        contents.push(text.slice(a, b).trim());
    }

    // 守卫：选项之间不该夹长段中文（那是题干，不是选项）
    if (contents.some((content) => content.length > 80 || content.includes('\n\n')) || contents.some((content) => content === '')) {
        return { stem: text, options: null };
    }
    return { stem: text.slice(0, start).trim(), options: contents };
}

/** 从 SUBQ 匹配里取小问序号；不是已知样式返回 null（源脚本 `_marker_value`）。 */
function markerValue(match) {
    if (match[1] !== undefined) return Number(match[1]);
    if (match[2] !== undefined) return match[2].codePointAt(0) - CIRCLED_FIRST + 1;
    const ch = match[3];
    if (ch === undefined) return null;
    if (ROMAN_UP.includes(ch)) return ROMAN_UP.indexOf(ch) + 1;
    if (ROMAN_LOW.includes(ch)) return ROMAN_LOW.indexOf(ch) + 1;
    return null;
}

/**
 * 每个字符位置是否处于"行首（允许前面只有行首空白）"。
 * @param text 文本。
 * @returns {boolean[]} 与文本等长的标记数组。
 */
function lineStartFlags(text) {
    const flags = new Array(text.length).fill(false);
    let fresh = true;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\n') {
            fresh = true;
        } else if (fresh && (ch === ' ' || ch === '\t' || ch === '\u3000')) {
            // 行首空白，仍算行首
        } else {
            flags[i] = fresh;
            fresh = false;
        }
    }
    return flags;
}

/**
 * 收集所有"合法"小问标记（源脚本 `_candidates`）。
 * @param text 文本。
 * @returns {Array<{start: number, end: number, value: number, lineStart: boolean}>}
 */
function candidates(text) {
    const flags = lineStartFlags(text);
    const out = [];
    const pattern = new RegExp(SUBQ.source, 'g');
    let match = pattern.exec(text);
    while (match !== null) {
        const value = markerValue(match);
        if (value !== null) {
            const lineStart = flags[match.index] === true;
            const before = match.index === 0 ? '\n' : text[match.index - 1];
            if (lineStart || OK_BEFORE.has(before)) {
                out.push({ start: match.index, end: match.index + match[0].length, value, lineStart });
            }
        }
        match = pattern.exec(text);
    }
    return out;
}

/** 拆出所有"从 1 起、逐 1 递增"的极大连续串（源脚本 `_runs`）。 */
function runsOf(cands) {
    const runs = [];
    let current = [];
    for (const candidate of cands) {
        if (current.length > 0 && candidate.value === current[current.length - 1].value + 1) {
            current.push(candidate);
        } else {
            if (current.length > 0) runs.push(current);
            current = candidate.value === 1 ? [candidate] : [];
        }
    }
    if (current.length > 0) runs.push(current);
    return runs;
}

/** 一段串里每个标记之后、下一个标记之前的内容。 */
function contentsOf(text, run) {
    return run.map((marker, index) => {
        const next = index + 1 < run.length ? run[index + 1].start : text.length;
        return text.slice(marker.end, next).trim();
    });
}

/**
 * 把「题干+小问」切成 (题干, [小问…])（源脚本 `split_subqs`）。
 *
 * 判定优先级：行首串（≥2）→ 任意合法串（≥2）→ 单个行首标记 → 单个合法标记。
 * 串内不允许有空内容（空内容说明是引用被误当标记）。
 *
 * @param text 文本。
 * @param lineOnly 是否严格只认行首标记。
 * @returns {{stem: string, subqs: string[]}}
 */
function splitSubqs(text, lineOnly = false) {
    let cands = candidates(text);
    if (cands.length === 0) return { stem: text, subqs: [] };
    if (lineOnly) cands = cands.filter((candidate) => candidate.lineStart);

    const runs = runsOf(cands).filter((run) => contentsOf(text, run).every((content) => content !== ''));
    if (runs.length === 0) return { stem: text, subqs: [] };

    const lineStartRuns = runs.filter((run) => run.every((candidate) => candidate.lineStart));
    const longLineStart = lineStartRuns.filter((run) => run.length >= 2);
    const longAll = runs.filter((run) => run.length >= 2);
    let pool;
    if (longLineStart.length > 0) pool = longLineStart;
    else if (longAll.length > 0) pool = longAll;
    else if (lineStartRuns.length > 0) pool = lineStartRuns;
    else pool = runs;

    // 最长；同长取靠后的（小问在题末）
    let best = pool[0];
    for (const run of pool) {
        if (run.length > best.length || (run.length === best.length && run[0].start > best[0].start)) best = run;
    }
    return { stem: text.slice(0, best[0].start).trim(), subqs: contentsOf(text, best) };
}

/**
 * 把残留的 ①②… / Ⅰ…Ⅹ 换成 `\circled{1}` / `\djyRoman{1}`。
 *
 * ⚠️ 源脚本实测：模板字体（走 xeCJK）**没有这两个码位的字形**，编译出来是一块空白、
 * 日志只报 Missing character。所以出现这类字符时要如实提示（见 `countCircled`）。
 *
 * @param value 文本。
 * @returns {string} 替换后的文本。
 */
function texifyCircled(value) {
    let out = '';
    for (const ch of String(value ?? '')) {
        const index = ch.codePointAt(0) - CIRCLED_FIRST;
        if (index >= 0 && index < 20) out += `\\circled{${index + 1}}`;
        else if (ROMAN_UP.includes(ch)) out += `\\djyRoman{${ROMAN_UP.indexOf(ch) + 1}}`;
        else if (ROMAN_LOW.includes(ch)) out += `\\djyroman{${ROMAN_LOW.indexOf(ch) + 1}}`;
        else out += ch;
    }
    return out;
}

/**
 * 数一数文本里还有多少圈号/罗马数字（模板字体缺字形，要如实提示）。
 * @param value 文本。
 * @returns {number} 个数。
 */
function countCircled(value) {
    let count = 0;
    for (const ch of String(value ?? '')) {
        const index = ch.codePointAt(0) - CIRCLED_FIRST;
        if ((index >= 0 && index < 20) || ROMAN_UP.includes(ch) || ROMAN_LOW.includes(ch)) count += 1;
    }
    return count;
}

/** 填空题空位：连续下划线或空括号。每个空位都要保留一个 \djytk。 */
const FILL_UNDERSCORE = /(?:_{2,}|＿{2,})/g;
const FILL_PAREN = /[（(][\s\u3000]*[）)]/g;

/**
 * 把填空题的每个空位换成 `\djytk{答案}`。
 * 只应在没有 A–D 选项的题目上调用，避免误伤选择题答题括号。
 * @param value 文本。
 * @returns {string}
 */
function fillBlankPlaceholders(value) {
    return String(value ?? '')
        .replace(FILL_UNDERSCORE, '\\djytk{答案}')
        .replace(FILL_PAREN, '\\djytk{答案}');
}

/**
 * 把一道题渲染成 gua 片段（源脚本 `render`）。
 *
 * @param options.num 题号（默认丢弃：`djyproblem` 会自己按 1..N 编号）。
 * @param options.stem 题干。
 * @param options.options 四个选项内容（或 null）。
 * @param options.subqs 小问列表。
 * @param options.env 题目环境（默认 djyproblem）。
 * @param options.keepNumber 是否保留源题号。
 * @param options.mcqBracket 是否把题干末答题括号换成 `\djykh{答案}`（默认是）。
 * @param options.optLine 选项每个一行（默认用 `\djyxx` 四参数）。
 * @param options.mergeStemLines 题干多行并成一段（默认是）。
 * @returns {string} LaTeX 片段。
 */
function render(options = {}) {
    const env = options.env ?? 'djyproblem';
    const choices = options.options ?? null;
    let stem = String(options.stem ?? '');
    if (options.mergeStemLines !== false) stem = stem.split(/\s+/).filter(Boolean).join(' ');
    if (options.keepNumber === true && options.num) stem = `\\textbf{${options.num}.}\\quad{}` + stem;
    if (choices !== null && options.mcqBracket !== false) {
        stem = stem.replace(MCQ_BRACKET, '\\djykh{答案}');
    } else if (choices === null) {
        stem = fillBlankPlaceholders(stem);
    }

    const out = [`\\begin{${env}}`, stem];

    const subqs = choices === null
        ? (options.subqs ?? []).map(fillBlankPlaceholders)
        : (options.subqs ?? []);
    if (subqs.length > 0) {
        out.push('\\begin{enumerate}');
        for (const subq of subqs) out.push(`\\item ${subq}`);
        out.push('\\end{enumerate}');
    }

    if (choices !== null) {
        out.push('');   // 题干/小问 与选项之间的空行（约定要求）
        if (options.optLine === true) {
            choices.forEach((content, index) => {
                out.push(`\\noindent\\textbf{${String.fromCharCode(65 + index)}.}}~${content}`.replace('}}', '}'));
            });
        } else {
            out.push(`\\djyxx${choices.map((content) => `{${content}}`).join('')}`);
        }
    }

    out.push(`\\end{${env}}`);
    return out.join('\n');
}

/**
 * 整段文本 → gua 片段列表 + 排版提示（源脚本 `convert`）。
 *
 * @param text 文本（应当是已规范化的）。
 * @param options.env 题目环境。
 * @param options.keepNumber 保留源题号。
 * @param options.mcqBracket 答题括号换 `\djykh{答案}`。
 * @param options.optLine 选项每行一个。
 * @param options.ideographic 选项标签允许 `A、`。
 * @param options.subqLineOnly 严格只认行首小问标记。
 * @param options.circledTex 把 ①/Ⅰ 换成 `\circled{}`。
 * @param options.mergeStemLines 题干是否并成一段。
 * @returns {{blocks: Array<{num: string|null, tex: string, kind: string, options: number, subqs: number}>, notes: string[]}}
 */
function convert(text, options = {}) {
    const blocks = [];
    const notes = [];
    for (const { num, body } of splitProblems(text)) {
        /**
         * 提示里的题号。
         *
         * 源脚本在无题号时会打印 `第None题`（Python f-string 把 None 写进中文句子），
         * 这是它的一个瑕疵，中文界面里不照抄——**唯一一处有意偏离源脚本的地方**。
         */
        const where = num === null || num === undefined ? '（无题号）' : `第${num}题`;
        const extracted = extractOptions(body, options.ideographic === true);
        let stem = extracted.stem;
        let choices = extracted.options;
        if (choices === null) {
            const seen = (body.match(new RegExp(OPT_LABEL.source, 'g')) ?? []).length;
            if (seen > 0) notes.push(`${where}：识别到 ${seen} 个选项标签但凑不齐 A–D 四连，选项按原样保留`);
        }

        const split = splitSubqs(stem, options.subqLineOnly === true);
        stem = split.stem;
        let subqs = split.subqs;

        if (options.circledTex !== false) {   // 残留圈号/罗马数字 → \circled{} / \djyRoman{}（必须在切分之后做）
            stem = texifyCircled(stem);
            subqs = subqs.map(texifyCircled);
            if (choices !== null) choices = choices.map(texifyCircled);
        } else {
            const circled = countCircled([stem, ...subqs, ...(choices ?? [])].join(''));
            if (circled > 0) {
                notes.push(`${where}：正文里有 ${circled} 个圈号/罗马数字，模板字体没有这些字形（会编译成空白），`
                    + '可以在配置里开启「圈号转 \\circled{}」');
            }
        }

        if (choices === null && subqs.length === 0) notes.push(`${where}：未识别出选项与小问，仅作环境包裹`);

        blocks.push({
            num,
            tex: render({
                num,
                stem,
                options: choices,
                subqs,
                env: options.env ?? 'djyproblem',
                keepNumber: options.keepNumber === true,
                mcqBracket: options.mcqBracket !== false,
                optLine: options.optLine === true,
                mergeStemLines: options.mergeStemLines !== false
            }),
            kind: choices === null ? '计算/实验题' : '选择题',
            options: choices === null ? 0 : choices.length,
            subqs: subqs.length
        });
    }
    return { blocks, notes };
}

/**
 * 把 OCR 文本里的答案/解析拆出来。
 * 底层的 convert() 只负责题目/选项/小问；答案与解析在这里按 gua 模板拼接。
 */
function splitSolution(text) {
    const raw = String(text ?? '').trim();
    const answer = /【答案】\s*([\s\S]*?)(?=【(?:详解|解析|分析)】|$)/.exec(raw)?.[1]?.trim() ?? '';
    const analysis = /【(?:详解|解析|分析)】\s*([\s\S]*)/.exec(raw)?.[1]?.trim() ?? '';
    const question = raw.split(/【答案】|【详解】|【解析】|【分析】/)[0].trim();
    return { question, answer, analysis };
}

/**
 * convert 的答案/解析版本：题目仍交给 convert() 生成 djyproblem/djyxx/\\djykh，
 * 答案追加 \\djyda{...}，解析追加 djyjiexi 环境。
 */
function convertWithSolution(text, options = {}) {
    const parts = splitSolution(text);
    const result = convert(parts.question || text, options);
    const wrap = (block) => {
        let tex = String(block.tex ?? '');
        if (parts.answer) {
            const extra = `\n\\djyda{${parts.answer}}`
                + (parts.analysis ? `\n\\begin{djyjiexi}\n${parts.analysis}\n\\end{djyjiexi}` : '');
            tex = tex.replace(/\\end\{djyproblem\}\s*$/, extra + '\n\\end{djyproblem}');
        } else if (parts.analysis) {
            tex = tex.replace(/\\end\{djyproblem\}\s*$/, `\n\\begin{djyjiexi}\n${parts.analysis}\n\\end{djyjiexi}\n\\end{djyproblem}`);
        }
        return { ...block, tex };
    };
    return { ...result, blocks: result.blocks.map(wrap), solution: parts };
}

window.PhysicsSplit = {
    QNUM,
    OPT_LABEL,
    SUBQ,
    MCQ_BRACKET,
    OK_BEFORE,
    splitProblems,
    extractOptions,
    markerValue,
    lineStartFlags,
    candidates,
    runsOf,
    contentsOf,
    splitSubqs,
    texifyCircled,
    fillBlankPlaceholders,
    countCircled,
    render,
    convert,
    splitSolution,
    convertWithSolution
};
