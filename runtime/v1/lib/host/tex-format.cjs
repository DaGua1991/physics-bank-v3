'use strict';

/**
 * guatex 片段（`q.tex`）的源码格式整理：**只动行首缩进与连续空行**。
 *
 * 不变量（任何情况下都不破坏）：
 *   - 每行去掉行首缩进后的内容逐字不变（不拆行、不合并行、不重排、不替换命令）；
 *   - 空行只压缩「连续 ≥2 个」为 1 个，原本没有空行的地方不新增空行，单个空行保留（段落语义）；
 *   - 变量/逐字环境（verbatim、lstlisting、minted 等）整块原样保留；
 *   - 缩进只认 `\begin{env}` / `\end{env}` 栈；配平异常（缺 end、环境名错配、多余 end）时整文件放弃，
 *     返回 `ok: false`，调用方按原文继续（绝不写半截结果）。
 *
 * 增强（思路参考 tex-fmt v0.6.0，https://github.com/WGUNDERWOOD/tex-fmt ，MIT License，
 * Copyright 2025–2026 William George Underwood；本文件为独立 JavaScript 实现，未引入外部二进制）：
 *   - A 档（默认开启）：
 *       · 跳过标记 `% tex-fmt: skip`（单行）与 `% tex-fmt: off` / `% tex-fmt: on`（块）；
 *         被保护行原样输出，但仍同步环境栈，保证后续缩进与配平判断连续；
 *       · 字面量命令保护：`\verb`、`\Verb`、`\lstinline`、`\mintinline`、`\mint`、
 *         `\url`、`\nolinkurl`、`\href`（URL 参数）内的 `%`、`\begin` 不参与注释/环境识别；
 *         未闭合字面量后续行保护至闭合（保底保留原文）；
 *       · 诊断 issues：新增 `issues: [{ code, line, message }]`（不改原有 warnings 契约）。
 *   - B 档（默认关闭，需显式 options 开启）：
 *       · `continuationIndent: true`：按 `{}`、`[]`、`()` 与 `\left…\right` 深度给续行缩进；
 *       · `listIndent: true`：itemize/enumerate/description（及 options.listEnvs）内列表额外缩进、
 *         `\item` 行退回一级；
 *       · `verbatimEnvs` / `noIndentEnvs` / `listEnvs`：自定义逐字环境、不缩进环境、列表环境名单。
 *
 * 缩进单位默认 Tab（与题库现有 q.tex 的缩进习惯一致），可用 options.indent = 'spaces' 改为 4 空格。
 *
 * @param {string} source 原始源码。
 * @param {{
 *   indent?: 'tab'|'spaces',
 *   continuationIndent?: boolean,
 *   listIndent?: boolean,
 *   verbatimEnvs?: string[],
 *   noIndentEnvs?: string[],
 *   listEnvs?: string[]
 * }} [options]
 * @returns {{
 *   ok: boolean,
 *   tex: string,
 *   changed: boolean,
 *   warnings: string[],
 *   issues: Array<{code: string, line: number, message: string}>
 * }}
 */
function formatGuatex(source, options = {}) {
    const input = String(source ?? '');
    const warnings = [];
    const issues = [];
    const issueKeys = new Set();
    /** 诊断上限，避免严重损坏的文件产生超大返回体。 */
    const MAX_ISSUES = 100;

    function addIssue(code, line, message) {
        if (issues.length >= MAX_ISSUES) return;
        const key = `${code}\u0000${line}\u0000${message}`;
        if (issueKeys.has(key)) return;
        issueKeys.add(key);
        issues.push({ code, line, message });
    }

    if (input === '') return { ok: true, tex: '', changed: false, warnings, issues };

    const opts = options !== null && typeof options === 'object' ? options : {};
    const runContinuation = opts.continuationIndent === true;
    const runListIndent = opts.listIndent === true;
    const verbatimSet = new Set(VERBATIM_ENVS);
    for (const name of nameList(opts.verbatimEnvs)) verbatimSet.add(name);
    const noIndentSet = new Set(nameList(opts.noIndentEnvs));
    const listSet = new Set(runListIndent ? [...DEFAULT_LIST_ENVS, ...nameList(opts.listEnvs)] : []);
    const verbatimBeginRe = buildVerbatimBeginRe(verbatimSet);

    const unit = opts.indent === 'spaces' ? '    ' : '\t';
    if (/\r\n?/.test(input)) warnings.push('crlf-normalized');
    const normalized = input.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');

    /** 环境栈：{ env, weight }；weight 为该环境对缩进的贡献（普通 1、列表 2、不缩进 0）。 */
    const stack = [];
    const out = [];
    let pendingBlank = false;
    let verbatimEnv = null;
    let verbatimStartLine = 0;
    let literalContinuation = null;
    let ignoreBlock = false;
    let ignoreStartLine = 0;
    /** B: continuationIndent 的定界符深度（跨行累计）；pendingDelimiter 用于 \left/\right 的定界符在下一行。 */
    let delimDepth = 0;
    let pendingDelimiter = false;
    let emitted = false;
    let config = true;

    function nameList(value) {
        if (!Array.isArray(value)) return [];
        return value.map((item) => String(item ?? '').trim()).filter((item) => item !== '');
    }

    function endPattern(env) {
        const escaped = env.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\\\end\\s*\\{\\s*${escaped}\\s*\\}`);
    }

    function envTokens(line) {
        const tokens = [];
        const re = /\\(begin|end)\s*\{([^{}]+)\}/g;
        let match;
        while ((match = re.exec(line)) !== null) {
            let backslashes = 0;
            for (let k = match.index - 1; k >= 0 && line[k] === '\\'; k -= 1) backslashes += 1;
            // `\\begin` 是换行命令 + 文本，不是环境开关
            if (backslashes % 2 === 1) continue;
            const env = match[2].trim();
            if (verbatimSet.has(env)) continue;
            tokens.push({ kind: match[1], env });
        }
        return tokens;
    }

    function depthOfStack() {
        let depth = 0;
        for (const entry of stack) depth += entry.weight;
        return depth;
    }

    function applyBalanceTokens(tokens, lineNo) {
        for (const token of tokens) {
            if (token.kind === 'begin') {
                const weight = noIndentSet.has(token.env) ? 0 : (runListIndent && listSet.has(token.env) ? 2 : 1);
                stack.push({ env: token.env, weight });
            } else if (stack.length === 0 || stack[stack.length - 1].env !== token.env) {
                config = false;
                const expected = stack.length > 0 ? stack[stack.length - 1].env : '';
                addIssue(
                    'unbalanced-environments',
                    lineNo,
                    expected === ''
                        ? `第 ${lineNo} 行出现多余的 \\end{${token.env}}`
                        : `第 ${lineNo} 行环境不匹配：期望 \\end{${expected}}，实际 \\end{${token.env}}`
                );
            } else {
                stack.pop();
            }
        }
    }

    function computeBase(tokens, code) {
        let base = depthOfStack();
        // 行首连续多个 `\end`（如 `\end{center}\end{djyproblem}`）：按实际闭合的环境数逐级退栈，
        // 与对应 `\begin` 同级；只退行首连续的 end，遇到第一个非 end token 即停止。
        if (tokens.length > 0 && tokens[0].kind === 'end') {
            let stackIndex = stack.length;
            for (const token of tokens) {
                if (token.kind !== 'end' || stackIndex === 0) break;
                const top = stack[stackIndex - 1];
                if (top.env !== token.env) break;
                base = Math.max(0, base - top.weight);
                stackIndex -= 1;
            }
        }
        if (runListIndent && /^\s*\\item(?![A-Za-z])/.test(code)) {
            base = Math.max(0, base - 1);
        }
        return base;
    }

    /**
     * 扫描定界符深度变化（B 档 continuationIndent）。
     * @returns {{dedent: number, next: number}}
     */
    function scanDelimiters(code, apply) {
        const start = delimDepth;
        let depth = start;
        let low = start;
        let i = 0;
        // `\left` / `\right` 的定界符若写在下一行（`\left` 换行 `(`），本行先跳过该定界符，避免重复计深。
        if (pendingDelimiter) {
            let skip = 0;
            while (skip < code.length && (code[skip] === ' ' || code[skip] === '\t')) skip += 1;
            if (skip < code.length) {
                if (code[skip] === '\\') {
                    const nx = code[skip + 1];
                    if (nx === '{' || nx === '}' || nx === '[' || nx === ']' || nx === '(' || nx === ')' || nx === '|' || nx === '.') skip += 2;
                } else if ('()[]|.{}'.includes(code[skip])) {
                    skip += 1;
                }
                pendingDelimiter = false;
            }
            i = skip;
        }
        for (; i < code.length; i += 1) {
            const ch = code[i];
            if (ch === '\\') {
                const j = i + 1;
                if (j < code.length && /[A-Za-z]/.test(code[j])) {
                    let k = j;
                    while (k < code.length && /[A-Za-z]/.test(code[k])) k += 1;
                    const name = code.slice(j, k);
                    if (name === 'left' || name === 'right') {
                        if (name === 'left') {
                            depth += 1;
                        } else {
                            depth = Math.max(0, depth - 1);
                            if (depth < low) low = depth;
                        }
                        // 跳过 \left / \right 后的定界符本身；若定界符在下一行则挂起状态
                        let m = k;
                        while (m < code.length && (code[m] === ' ' || code[m] === '\t')) m += 1;
                        let consumed = false;
                        let nextIndex = k;
                        if (m < code.length && code[m] === '\\') {
                            const nx = code[m + 1];
                            if (nx === '{' || nx === '}' || nx === '[' || nx === ']' || nx === '(' || nx === ')' || nx === '|' || nx === '.') {
                                nextIndex = m + 2;
                                consumed = true;
                            }
                        } else if (m < code.length && '()[]|.{}'.includes(code[m])) {
                            nextIndex = m + 1;
                            consumed = true;
                        }
                        if (!consumed && m >= code.length) pendingDelimiter = true;
                        i = nextIndex - 1;
                        continue;
                    }
                    i = k - 1;
                    continue;
                }
                const nx = code[j];
                if (nx === '[' || nx === '(') {
                    depth += 1;
                } else if (nx === ']' || nx === ')') {
                    depth = Math.max(0, depth - 1);
                    if (depth < low) low = depth;
                }
                // \{ \} 视为字面量花括号；\\ 为换行命令，均不计深度
                i = j;
                continue;
            }
            if (ch === '{' || ch === '[' || ch === '(') {
                depth += 1;
            } else if (ch === '}' || ch === ']' || ch === ')') {
                depth = Math.max(0, depth - 1);
                if (depth < low) low = depth;
            }
        }
        if (apply) delimDepth = depth;
        return { dedent: start - low, next: depth };
    }

    function openVerbatimIfNeeded(code, lineNo) {
        const begin = verbatimBeginRe.exec(code);
        if (begin === null) return;
        const env = begin[1];
        const rest = code.slice(begin.index + begin[0].length);
        if (!endPattern(env).test(rest)) {
            verbatimEnv = env;
            verbatimStartLine = lineNo;
        }
    }

    function emitRaw(text) {
        if (pendingBlank) {
            if (emitted) out.push('');
            pendingBlank = false;
        }
        out.push(text);
        emitted = true;
    }

    for (let idx = 0; idx < lines.length; idx += 1) {
        const raw = lines[idx];
        const lineNo = idx + 1;

        if (verbatimEnv !== null) {
            // 逐字环境内容原样保留（含空行与缩进，不参与空行压缩）
            emitRaw(raw);
            if (endPattern(verbatimEnv).test(raw)) verbatimEnv = null;
            continue;
        }

        if (literalContinuation !== null) {
            // 跨行字面量参数（\Verb{...}、\url{...} 等）延续行：原样保留直至闭合
            emitRaw(raw);
            if (hasLiteralClose(raw, literalContinuation.close)) literalContinuation = null;
            continue;
        }

        if (ignoreBlock) {
            // % tex-fmt: off ... on：块内原样输出，但同步环境栈（保证区块外缩进/配平连续）
            if (raw.trim() !== '') {
                const scanned = scanLine(raw);
                if (scanned.unclosed !== null) literalContinuation = { close: scanned.unclosed, line: lineNo };
                applyBalanceTokens(envTokens(scanned.code), lineNo);
                if (runContinuation) scanDelimiters(scanned.code, true);
                openVerbatimIfNeeded(scanned.code, lineNo);
                if (scanned.marker === 'on') {
                    emitRaw(raw);
                    ignoreBlock = false;
                    continue;
                }
                if (scanned.marker === 'off') {
                    addIssue('ignore-off-nested', lineNo, `第 ${lineNo} 行在忽略块内再次出现 % tex-fmt: off`);
                }
            }
            emitRaw(raw);
            continue;
        }

        if (raw.trim() === '') {
            if (emitted) pendingBlank = true;
            continue;
        }

        const scanned = scanLine(raw);

        if (scanned.marker === 'off') {
            emitRaw(raw);
            if (scanned.unclosed !== null) literalContinuation = { close: scanned.unclosed, line: lineNo };
            applyBalanceTokens(envTokens(scanned.code), lineNo);
            if (runContinuation) scanDelimiters(scanned.code, true);
            openVerbatimIfNeeded(scanned.code, lineNo);
            ignoreBlock = true;
            ignoreStartLine = lineNo;
            continue;
        }

        if (scanned.marker === 'on') {
            addIssue('ignore-on-without-off', lineNo, `第 ${lineNo} 行出现 % tex-fmt: on，但当前不在忽略块内`);
            emitRaw(raw);
            if (scanned.unclosed !== null) literalContinuation = { close: scanned.unclosed, line: lineNo };
            applyBalanceTokens(envTokens(scanned.code), lineNo);
            if (runContinuation) scanDelimiters(scanned.code, true);
            continue;
        }

        if (scanned.marker === 'skip') {
            emitRaw(raw);
            if (scanned.unclosed !== null) literalContinuation = { close: scanned.unclosed, line: lineNo };
            applyBalanceTokens(envTokens(scanned.code), lineNo);
            if (runContinuation) scanDelimiters(scanned.code, true);
            openVerbatimIfNeeded(scanned.code, lineNo);
            continue;
        }

        if (scanned.unclosed !== null) {
            // 未闭合字面量所在行按原文保护（与 tex-fmt incomplete 行一致），后续行由 literalContinuation 保护
            applyBalanceTokens(envTokens(scanned.code), lineNo);
            if (runContinuation) scanDelimiters(scanned.code, true);
            emitRaw(raw);
            literalContinuation = { close: scanned.unclosed, line: lineNo };
            continue;
        }

        const tokens = envTokens(scanned.code);
        const base = computeBase(tokens, scanned.code);
        applyBalanceTokens(tokens, lineNo);

        let indentLevel = base;
        if (runContinuation) {
            const before = delimDepth;
            const info = scanDelimiters(scanned.code, true);
            indentLevel = base + (before - info.dedent);
        }

        const line = `${indentLevel > 0 ? unit.repeat(indentLevel) : ''}${raw.replace(/^[ \t]+/, '')}`;
        if (pendingBlank) {
            if (emitted) out.push('');
            pendingBlank = false;
        }
        out.push(line);
        emitted = true;

        openVerbatimIfNeeded(scanned.code, lineNo);
    }

    if (literalContinuation !== null) {
        addIssue('unclosed-literal', literalContinuation.line, `第 ${literalContinuation.line} 行起的字面量参数直到文件结束仍未闭合`);
    }
    if (ignoreBlock) {
        addIssue('unclosed-ignore-block', ignoreStartLine, `第 ${ignoreStartLine} 行开始的 % tex-fmt: off 块直到文件结束仍未闭合`);
    }
    if (verbatimEnv !== null) {
        addIssue('unterminated-verbatim', verbatimStartLine, `第 ${verbatimStartLine} 行开始的逐字环境 ${verbatimEnv} 直到文件结束仍未闭合`);
    }

    if (stack.length !== 0) config = false;
    if (!config) {
        warnings.push('unbalanced-environments');
        if (stack.length !== 0) {
            const lastSourceLine = Math.max(1, lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length);
            addIssue(
                'unbalanced-environments',
                lastSourceLine,
                `文件结束时仍有未闭合环境：${stack.map((entry) => entry.env).join(', ')}`
            );
        }
        return { ok: false, tex: input, changed: false, warnings, issues };
    }

    let result = out.join('\n');
    if (result !== '') result += '\n';
    return { ok: true, tex: result, changed: result !== input, warnings, issues };
}

/** 逐字/原样环境：内容不得缩进、不得压缩空行、不得计入环境栈。 */
const VERBATIM_ENVS = new Set([
    'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*',
    'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*'
]);

const DEFAULT_LIST_ENVS = ['itemize', 'enumerate', 'description'];

/** 字面量参数命令（命令名后的参数内容不做注释/环境语法解析）。 */
const LITERAL_COMMANDS = new Set([
    'verb', 'Verb', 'lstinline', 'mintinline', 'mint', 'url', 'nolinkurl', 'href'
]);

/** 跳过标记：`% tex-fmt: skip | off | on`（注释内容去空白后需整体匹配）。 */
const MARKER_RE = /^tex-fmt:\s*(skip|off|on)$/;

/** 构造逐字环境 `\begin{...}` 识别正则（支持 options.verbatimEnvs 扩展）。 */
function buildVerbatimBeginRe(names) {
    const escaped = [...names]
        .sort((a, b) => b.length - a.length)
        .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`\\\\begin\\s*\\{\\s*(${escaped.join('|')})\\s*\\}`);
}

/** 读取 `\` 起的命令：字母命令读到字母末尾，控制符号消费一个字符。 */
function readCommand(text, index) {
    const len = text.length;
    const j = index + 1;
    if (j >= len) return { name: '', end: j };
    if (/[A-Za-z]/.test(text[j])) {
        let k = j;
        while (k < len && /[A-Za-z]/.test(text[k])) k += 1;
        return { name: text.slice(j, k), end: k };
    }
    const codePoint = text.codePointAt(j);
    const symbol = String.fromCodePoint(codePoint);
    return { name: symbol, end: j + symbol.length };
}

/** 从开定界符位置起找成对闭合，返回闭合后一位索引；找不到返回 -1。 */
function findBalanced(text, openIndex, open, close) {
    const len = text.length;
    let depth = 1;
    let braces = 0;
    for (let i = openIndex + 1; i < len; i += 1) {
        const ch = text[i];
        if (ch === '\\') {
            i += 1;
            continue;
        }
        if (open === '[') {
            if (ch === '{') {
                braces += 1;
                continue;
            }
            if (ch === '}' && braces > 0) {
                braces -= 1;
                continue;
            }
            if (braces > 0) continue;
        }
        if (ch === open) {
            depth += 1;
        } else if (ch === close) {
            depth -= 1;
            if (depth === 0) return i + 1;
        }
    }
    return -1;
}

/**
 * 解析字面量命令的参数范围。
 * @returns {{end: number, ranges: Array<[number, number]>, unclosed: string|null}|null}
 */
function parseLiteral(text, start, name, afterName) {
    const len = text.length;
    let j = afterName;
    const skipSpace = () => {
        while (j < len && (text[j] === ' ' || text[j] === '\t')) j += 1;
    };
    const readDelimited = () => {
        if (j >= len) return null;
        const delim = String.fromCodePoint(text.codePointAt(j));
        if (/\s/.test(delim)) return null;
        const closeAt = text.indexOf(delim, j + delim.length);
        if (closeAt < 0) return { end: len, ranges: [[start, len]], unclosed: delim };
        const end = closeAt + delim.length;
        return { end, ranges: [[start, end]], unclosed: null };
    };
    const readGroup = (open, close) => {
        const end = findBalanced(text, j, open, close);
        if (end < 0) return { end: len, ranges: [[start, len]], unclosed: close };
        return { end, ranges: [[start, end]], unclosed: null };
    };

    if (name === 'verb' || name === 'Verb') {
        if (text[j] === '*') j += 1;
        if (j >= len) return null;
        if (name !== 'verb' && text[j] === '{') return readGroup('{', '}');
        return readDelimited();
    }

    if (name === 'url' || name === 'nolinkurl' || name === 'href') {
        skipSpace();
        if (name === 'href' && text[j] === '[') {
            const optEnd = findBalanced(text, j, '[', ']');
            if (optEnd < 0) return null;
            j = optEnd;
            skipSpace();
        }
        if (j >= len) return null;
        if (text[j] === '{') return readGroup('{', '}');
        return readDelimited();
    }

    // lstinline / mintinline / mint
    skipSpace();
    if (text[j] === '[') {
        const optEnd = findBalanced(text, j, '[', ']');
        if (optEnd < 0) return null;
        j = optEnd;
        skipSpace();
    }
    if (name === 'mint' || name === 'mintinline') {
        if (text[j] === '{') {
            const langEnd = findBalanced(text, j, '{', '}');
            if (langEnd < 0) return null;
            j = langEnd;
            skipSpace();
        } else if (name !== 'mintinline') {
            return null;
        }
    }
    if (j >= len) return null;
    if (text[j] === '{') return readGroup('{', '}');
    return readDelimited();
}

/**
 * 扫描一行：解析字面量参数与注释，返回去注释后的掩码代码、跳过标记、未闭合字面量。
 * 掩码保持字符位置不变（字面量内容替换为空格），供环境/定界符识别。
 */
function scanLine(raw) {
    const chars = raw.split('');
    const len = raw.length;
    const maskRange = (from, to) => {
        for (let k = from; k < to && k < len; k += 1) {
            if (chars[k] !== '\r' && chars[k] !== '\n') chars[k] = ' ';
        }
    };
    let commentIndex = -1;
    let unclosed = null;
    let i = 0;
    while (i < len) {
        const ch = raw[i];
        if (ch === '\\') {
            const cmd = readCommand(raw, i);
            if (LITERAL_COMMANDS.has(cmd.name)) {
                const literal = parseLiteral(raw, i, cmd.name, cmd.end);
                if (literal !== null) {
                    for (const [from, to] of literal.ranges) maskRange(from, to);
                    if (literal.unclosed !== null) unclosed = literal.unclosed;
                    i = Math.max(literal.end, i + 1);
                    continue;
                }
            }
            i = Math.max(cmd.end, i + 1);
            continue;
        }
        if (ch === '%') {
            commentIndex = i;
            break;
        }
        i += 1;
    }
    const masked = chars.join('');
    let marker = null;
    if (commentIndex >= 0) {
        const match = MARKER_RE.exec(raw.slice(commentIndex + 1).trim());
        if (match !== null) marker = match[1];
    }
    return {
        code: commentIndex >= 0 ? masked.slice(0, commentIndex) : masked,
        marker,
        unclosed,
        commentIndex
    };
}

/** 跨行字面量延续行是否出现闭合符。 */
function hasLiteralClose(text, close) {
    if (close === '') return false;
    if (close === '}') {
        for (let i = 0; i < text.length; i += 1) {
            if (text[i] === '\\') {
                i += 1;
                continue;
            }
            if (text[i] === '}') return true;
        }
        return false;
    }
    return text.includes(close);
}

module.exports = { formatGuatex, VERBATIM_ENVS };
