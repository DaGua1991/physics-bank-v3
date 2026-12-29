'use strict';

/**
 * 【继承自 dsh-ollama-ocr 的 preserve.cjs】—— 原样保留，不改写。
 *
 * 作用：小模型做"排版整理"时的**内容保真校验**。小模型最容易犯的错不是排错版，
 * 而是**改内容**（漏抄一段、把 S₁ 抄成 S₂、顺手把题解了、只输出半截）。
 * 所以整理结果先过这里，给出 ok / warn / reject 三档，而不是盲信模型。
 *
 * 上游：dsh-ollama-ocr/src/host/preserve.cjs
 */

'use strict';

/**
 * 小模型输出的「内容保真」校验。
 *
 * 为什么需要它：本地小模型（如 qwen3:1.7b）做排版整理时最容易犯的错不是排错版，
 * 而是**改内容** —— 漏抄一段、把 S₁ 抄成 S₂、顺手把题解了、或者只输出半截。
 * 所以模型返回后先过这里：
 *
 *   1. stripModelWrapper()  去掉代码围栏、「整理后：」这类外壳
 *   2. normalizeForFidelity() 把两边都压成「只用汉字/字母/数字表示的内容流」，
 *      排版标记（$、\mathrm{}、\,、^、_、空格、括号）一律丢弃
 *   3. checkFidelity()      比长度比与字符覆盖率，给出 ok / warn / reject
 *
 * 注意这里是**分档**而不是逐字相等：修 OCR 错字本来就会改动个别字符，
 * 逐字相等会把正常修正也拒掉；反过来，漏抄/截断会让覆盖率显著下降。
 */

/** 希腊字母与常见符号：统一成同一套拉丁写法再比较（`\Omega` 与 `Ω` 要算同一个）。 */
const SYMBOL_WORDS = [
    [/\\Omega|\\omega|[Ωω]/g, 'omega'],
    [/\\Phi|\\phi|[Φφ]/g, 'phi'],
    [/\\mu|[μµ]/g, 'mu'],
    [/\\theta|[θϑ]/g, 'theta'],
    [/\\alpha|[α]/g, 'alpha'],
    [/\\beta|[β]/g, 'beta'],
    [/\\lambda|[λ]/g, 'lambda'],
    [/\\rho|[ρ]/g, 'rho'],
    [/\\Delta|\\delta|[Δδ]/g, 'delta'],
    [/\\pi|[π]/g, 'pi'],
    [/\\times|×/g, 'x'],
    [/\\sqrt|√/g, 'sqrt'],
    [/\\circ|°/g, 'deg'],
    [/\\pm|±/g, 'pm'],
    [/\\approx|≈/g, 'approx'],
    [/\\leq|≤/g, 'le'],
    [/\\geq|≥/g, 'ge'],
    [/\\rightarrow|→/g, 'to']
];

/** 上下标与分数符号：展开成普通数字。 */
const GLYPH_EXPANSIONS = [
    [/½/g, '1/2'], [/¼/g, '1/4'], [/¾/g, '3/4'],
    [/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (ch) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch))],
    [/[₀₁₂₃₄₅₆₇₈₉]/g, (ch) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(ch))],
    [/⁻/g, '-']
];

/**
 * 去掉模型爱加的外壳：代码围栏、开场白、结尾寒暄。
 * @param text 模型原始输出。
 * @returns 只留正文的文本。
 */
function stripModelWrapper(text) {
    let out = String(text ?? '');

    // ```latex … ``` / ``` … ```
    const fenced = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(out);
    if (fenced !== null && fenced[1].trim() !== '') out = fenced[1];

    const lines = out.split('\n');
    // 去掉开头的「整理后：」「修正结果：」这类只有提示词没有内容的行
    while (lines.length > 0) {
        const first = lines[0].trim();
        if (first === '') {
            lines.shift();
            continue;
        }
        if (/^(整理|修正|规范化|排版|输出|结果|如下)[^\n]{0,12}[:：]$/.test(first)) {
            lines.shift();
            continue;
        }
        break;
    }
    // 去掉结尾的「（完）」「以上。」这类寒暄
    while (lines.length > 0) {
        const last = lines[lines.length - 1].trim();
        if (last === '' || /^[（(]?(以上|完|完毕|谢谢)[）)。!！]?$/.test(last)) {
            lines.pop();
            continue;
        }
        break;
    }
    return lines.join('\n').trim();
}

/**
 * 压成「内容流」：只保留汉字、字母、数字，以及被转写过的希腊字母/符号词。
 * 排版标记（$、\\mathrm{}、\\,、^、_、空白、结构括号）全部丢弃。
 * @param text 任意文本。
 * @returns 归一化后的内容流。
 */
function normalizeForFidelity(text) {
    let out = String(text ?? '').toLowerCase();
    for (const [pattern, replacement] of GLYPH_EXPANSIONS) out = out.replace(pattern, replacement);
    for (const [pattern, replacement] of SYMBOL_WORDS) out = out.replace(pattern, replacement);
    out = out.replace(/\\[a-zA-Z]+/g, '');          // 其余 LaTeX 命令（\mathrm、\frac…）丢掉
    out = out.replace(/[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff]/g, ''); // 只留字母/数字/汉字
    return out;
}

/**
 * 输入流在输出流里的**字符覆盖率**（多重集交集，与顺序无关）。
 * @param source 输入内容流。
 * @param produced 输出内容流。
 * @returns 0–1。
 */
function coverageOf(source, produced) {
    if (source.length === 0) return 1;
    const pool = new Map();
    for (const ch of produced) pool.set(ch, (pool.get(ch) ?? 0) + 1);
    let kept = 0;
    for (const ch of source) {
        const left = pool.get(ch) ?? 0;
        if (left > 0) {
            pool.set(ch, left - 1);
            kept += 1;
        }
    }
    return kept / source.length;
}

/**
 * 校验模型输出是否保住了原文内容。
 * @param input 送进模型的原文。
 * @param output 模型输出（未经 strip 也行，这里内部会处理）。
 * @returns {{verdict: 'ok'|'warn'|'reject', coverage: number, lengthRatio: number, inputChars: number, outputChars: number, reason: string, text: string}}
 */
function checkFidelity(input, output) {
    const text = stripModelWrapper(output);
    const source = normalizeForFidelity(input);
    const produced = normalizeForFidelity(text);

    if (produced.length === 0) {
        return {
            verdict: 'reject', coverage: 0, lengthRatio: 0,
            inputChars: source.length, outputChars: 0,
            reason: '模型没有返回任何可用内容', text
        };
    }

    const coverage = coverageOf(source, produced);
    const lengthRatio = source.length === 0 ? 1 : produced.length / source.length;
    const detail = { coverage: Number(coverage.toFixed(3)), lengthRatio: Number(lengthRatio.toFixed(3)), inputChars: source.length, outputChars: produced.length };

    // 漏抄/截断：长度明显短，或原文大量字符没出现
    if (lengthRatio < 0.8 || coverage < 0.85) {
        return { verdict: 'reject', ...detail, reason: `内容疑似被截断或漏抄（覆盖率 ${(coverage * 100).toFixed(0)}%，长度比 ${lengthRatio.toFixed(2)}）`, text };
    }
    // 正常修正：允许改动个把错字（覆盖率 ≥95%、长度比 0.9–1.1）
    if (coverage >= 0.95 && lengthRatio >= 0.9 && lengthRatio <= 1.1) {
        return { verdict: 'ok', ...detail, reason: '内容与原文一致（仅排版变化）', text };
    }
    // 中间地带：改了较多字符，可能是修错字，也可能夹带私货 —— 交给用户判断
    return { verdict: 'warn', ...detail, reason: `内容有较明显改动（覆盖率 ${(coverage * 100).toFixed(0)}%，长度比 ${lengthRatio.toFixed(2)}），请核对`, text };
}

module.exports = {
    SYMBOL_WORDS,
    GLYPH_EXPANSIONS,
    stripModelWrapper,
    normalizeForFidelity,
    coverageOf,
    checkFidelity
};
