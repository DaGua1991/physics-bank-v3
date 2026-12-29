'use strict';

/**
 * LaTeX / pgf 日志解析：把「工程师才看得懂」的报错翻译成「作图的人一眼能改」的话，
 * 并把行号映射回用户代码。
 *
 * 输入是 .log 内容 + buildDocument 的行号映射参数，输出是结构化错误列表：
 *   { line, message, hint, raw }
 * 面板只负责显示，不做任何文本猜测。
 */

const { mapLineToSource } = require('./doc.cjs');

/** LaTeX 在日志里把行折到 79 列，用这个函数还原逻辑行。 */
function unfoldLines(log) {
    const raw = String(log ?? '').split('\n');
    const out = [];
    let current = '';
    let prevEmpty = true;
    for (const line of raw) {
        if (line === '') {
            // 空行是折行块的分隔：把已经拼好的逻辑行落盘，别丢。
            if (current !== '') out.push(current);
            current = '';
            prevEmpty = true;
            continue;
        }
        const isContinuation = prevEmpty === false && /^\s/.test(line);
        if (isContinuation) current += line.slice(1);
        else {
            if (current !== '') out.push(current);
            current = line;
        }
        prevEmpty = false;
    }
    if (current !== '') out.push(current);
    return out;
}

/** 从日志行里取出行号（形如 `l.42`、`l.42 ...`）。 */
function lineOf(text) {
    const match = /^l\.(\d+)/m.exec(text);
    if (match === null) return null;
    return Number(match[1]);
}

/** 取报错行附近用户写的那段源码（日志里 `l.42 ...` 那一行的内容）。 */
function sourceExcerpt(text) {
    const match = /^l\.(\d+)\s*(.*)$/m.exec(text);
    if (match === null) return '';
    return match[2].replace(/\s+/g, ' ').trim();
}

/** TeX 把名字包成 `` `A' `` 或 `\`A'`，这里剥掉包装留下 A。 */
function bareName(name) {
    return String(name ?? '').replace(/[`'"\s]/g, '').replace(/^\\+/, '');
}

/**
 * 「看不出是命令」时的拼写建议：在已知的 TikZ 命令里找最接近的一两个。
 */
const KNOWN_COMMANDS = [
    'draw', 'fill', 'filldraw', 'shade', 'shadedraw', 'clip', 'node', 'coordinate', 'path',
    'foreach', 'tkzDefPoint', 'tkzDrawSegment', 'tkzDrawCircle', 'tkzDefLine', 'pic',
    'usetikzlibrary', 'begin', 'end', 'pgfmathsetmacro', 'pgfmathparse', 'def'
];

/** 极简编辑距离（只用于给建议，字符串都很短）。 */
function editDistance(a, b) {
    const m = a.length;
    const n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i += 1) {
        const cur = [i];
        for (let j = 1; j <= n; j += 1) {
            cur[j] = Math.min(
                prev[j] + 1,
                cur[j - 1] + 1,
                prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
            );
        }
        prev = cur;
    }
    return prev[n];
}

/**
 * 给一个未知命令名推荐相近的已知命令。
 * @param name 用户写的命令名（不含反斜杠）。
 * @returns {string|null} 建议的命令名。
 */
function suggestCommand(name) {
    if (typeof name !== 'string' || name === '') return null;
    let best = null;
    let bestScore = Infinity;
    for (const candidate of KNOWN_COMMANDS) {
        const score = editDistance(name.toLowerCase(), candidate.toLowerCase());
        if (score < bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    const limit = name.length <= 4 ? 1 : 2;
    return bestScore <= limit ? best : null;
}

/**
 * 常见 LaTeX 包缺失名 → 该装的宏包。
 * @param message 报错文本。
 * @returns {string|null} 宏包名。
 */
function missingPackage(message) {
    const match = /File `([^']+\.sty)' not found/.exec(message);
    return match === null ? null : match[1];
}

/**
 * 常见 tikz 键名拼错 → 建议。
 */
const KNOWN_KEYS = [
    'thick', 'thin', 'ultra thick', 'dashed', 'dotted', 'densely dashed', 'solid',
    'rounded corners', 'pattern', 'pattern color', 'fill', 'fill opacity', 'draw opacity',
    'radius', 'x radius', 'y radius', 'start angle', 'end angle', 'delta angle',
    'above', 'below', 'left', 'right', 'above left', 'above right', 'anchor',
    'node contents', 'shorten >=', 'shorten <=', '->', '<-', '<->', '-{Stealth}',
    'name path', 'name intersections', 'of', 'by', 'postaction', 'decoration'
];

/**
 * 给一个未知 tikz 键名推荐相近的键。
 * @param key 键名（可能带 =value，调用方已切掉）。
 * @returns {string|null} 建议。
 */
function suggestKey(key) {
    if (typeof key !== 'string' || key === '') return null;
    let best = null;
    let bestScore = Infinity;
    for (const candidate of KNOWN_KEYS) {
        const score = editDistance(key.toLowerCase(), candidate.toLowerCase());
        if (score < bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    const limit = key.length <= 4 ? 1 : 3;
    return bestScore <= limit ? best : null;
}

/**
 * 一条原始报错 → 人话。
 * @param raw 报错文本块。
 * @returns {{message: string, hint: string}} 说明与建议。
 */
function translate(raw) {
    const text = String(raw ?? '');

    // —— 包缺失 ——
    const pkg = missingPackage(text);
    if (pkg !== null) {
        const name = pkg.replace(/\.sty$/, '');
        return {
            message: `缺少宏包 ${pkg}`,
            hint: `本机 TeX Live 里没装它。复制下面这行到终端安装：`,
            // 面板上给一个「复制」按钮，不用手打命令
            command: `sudo tlmgr install ${name}`
        };
    }

    // —— 未知文档类 ——
    if (/Class .* not found|File `.*\.cls' not found/.test(text)) {
        return { message: '缺少文档类文件', hint: '本机 TeX Live 里没有这个 .cls，换用 article/standalone 或补装。' };
    }

    // —— pgf/tikz 的几条高频错 ——
    if (/No shape named\s+([^\s]+)\s+is known/.test(text)) {
        const name = /No shape named\s+([^\s]+)\s+is known/.exec(text)[1];
        const bare = bareName(name);
        return {
            message: `用了没定义的坐标 ${bare}`,
            hint: `先定义它：\\coordinate (${bare}) at (x,y);  或 \\node (${bare}) at (x,y) {…};（拼写也要一致）`,
            // 高置信度的一键修复：在文档里补一行坐标定义
            fix: { kind: 'insert-line', line: `\\coordinate (${bare}) at (0,0);`, where: 'start' }
        };
    }
    if (/No point named\s+([^\s]+)/.test(text)) {
        const name = bareName(/No point named\s+([^\s]+)/.exec(text)[1]);
        return { message: `引用了不存在的点 ${name}`, hint: `先 \\coordinate (${name}) at (x,y); 再引用它。` };
    }
    if (/Unknown key\/value|I do not know the key|unknown key/.test(text)) {
        const key = /key\s+\/\w+\/([^,\s)]+)/.exec(text)?.[1] ?? /I do not know the key '([^']+)'/.exec(text)?.[1] ?? '';
        const clean = key.split('=')[0].trim();
        const suggestion = suggestKey(clean);
        return {
            message: `tikz 不认识的选项 “${clean || '（见原文）'}”`,
            hint: suggestion === null
                ? '检查方括号里的键名拼写；填充用 pattern=…，圆的半径用 radius=…。'
                : `是不是想写 “${suggestion}”？`
        };
    }
    if (/No shape named|Shape .* unknown|unknown shape/.test(text)) {
        return { message: '用了不存在的形状（shape）', hint: '如 ellipse/rectangle/circle 都是形状名，circle 需要配 radius=。' };
    }
    if (/Cannot parse this coordinate|gave an error while parsing|Dimension too large/.test(text)) {
        return {
            message: /Dimension too large/.test(text) ? '坐标数值过大，pgf 算不动' : '坐标解析失败',
            hint: '检查圆括号是否配对、逗号是否遗漏，数值别超过 ±16000；坐标运算用 ($(A)+(1,0)$) 这种写法。'
        };
    }
    if (/Missing \$ inserted/.test(text)) {
        return { message: '数学模式没闭好', hint: 'node 里的公式要写 $…$，例如 {\\node at (0,0) {$F$};}' };
    }
    if (/Missing \} inserted|Missing \} |Extra \}/.test(text)) {
        return { message: '花括号 { } 不配对', hint: '检查 node 文本、\\foreach 体、样式定义里的 { }。' };
    }
    if (/Undefined control sequence/.test(text)) {
        const cmd = /^l\.\d+\s*\\([A-Za-z@]+)/m.exec(text)?.[1]
            ?? /\\([A-Za-z@]+)\s*$/.exec(text.split('\n').find((l) => l.includes('\\')) ?? '')?.[1]
            ?? '';
        const suggestion = suggestCommand(cmd);
        if (suggestion !== null) {
            return {
            message: `不认识的命令 \\${cmd}`,
            hint: `是不是想写 \\${suggestion}？`,
            fix: { kind: 'replace', from: `\\${cmd}`, to: `\\${suggestion}` }
        };
        }
        return {
            message: cmd === '' ? '有不认识的命令' : `不认识的命令 \\${cmd}`,
            hint: '可能是拼错，或该命令属于没加载的库 / 宏包（如 tkz-euclide 的 \\tkzDefPoint）。'
        };
    }
    if (/Environment tikzpicture undefined|\\begin\{tikzpicture\} on input line/.test(text)) {
        return { message: 'tikzpicture 环境没定义', hint: '缺 \\usepackage{tikz}，或代码被放在了导言区。' };
    }

    // —— 兜底的 LaTeX 通用报错 ——
    // 去掉 `-file-line-error` 的 `./main.tex:12: ` 前缀，留下人能看的信息。
    const stripped = text.replace(/^\.?\/?[\w./+-]*\.(?:tex|sty|cls|def|cfg|code\.tex):\d+:\s*/m, '').trim();
    const generic = /^! (.+)$/m.exec(stripped) ?? /^(Package \w+ Error:.+|LaTeX Error:.+|Undefined control sequence.+)$/m.exec(stripped);
    if (generic !== null) {
        return { message: generic[1].replace(/\s+$/, ''), hint: '' };
    }
    return { message: stripped.split('\n')[0].slice(0, 200), hint: '' };
}

/** 日志里以 `!` 开头的块（含它后面到下一个空行/下一条 `!` 的内容）。 */
function errorBlocks(log) {
    const lines = unfoldLines(log);
    const blocks = [];
    let current = null;
    let pendingSource = '';

    for (const line of lines) {
        // 开启新块：`! 报错` 或 `-file-line-error` 的 `./main.tex:12: 报错`。
        if (/^! /.test(line) || isFileLineError(line)) {
            if (current !== null) blocks.push(current);
            current = [line];
            pendingSource = '';
            continue;
        }
        if (current === null) continue;
        // `l.12 \draw` 后面可能跟一行续行（被折行的源码），拼起来更像人看的代码。
        const lMatch = /^l\.(\d+)\s?(.*)$/.exec(line);
        if (lMatch !== null) {
            current.push(line);
            pendingSource = lMatch[2];
            continue;
        }
        if (pendingSource !== '' && /^\s/.test(line) && current.length > 0) {
            const last = current.length - 1;
            current[last] = `${current[last]}${line.trim()}`;
            pendingSource = '';
            continue;
        }
        current.push(line);
    }
    if (current !== null) blocks.push(current);
    return blocks.map((block) => block.join('\n'));
}

/**
 * 这一行是不是 `-file-line-error` 风格的报错起点。
 * @param line 一行日志。
 * @returns {boolean} 是则 true。
 */
function isFileLineError(line) {
    return /^\.?\/?[\w./+-]*\.(?:tex|sty|cls|def|cfg|code\.tex):\d+: /.test(line)
        || /\.tex:\d+: .*(?:Error|error|Undefined|not found|cannot|Cannot)/.test(line);
}

/** 从 `-file-line-error` 行里取出「文件名 + 行号」。 */
function fileLineOf(text) {
    const match = /^\.?\/?([\w./+-]*\.(?:tex|sty|cls|def|cfg|code\.tex)):(\d+):/.exec(text);
    if (match === null) return null;
    return { file: match[1], line: Number(match[2]) };
}

/**
 * 解析日志。
 *
 * @param log .log 文件内容。
 * @param mapping buildDocument 的返回值（含 bodyStartLine / bodyLineOffset）。
 * @param options.sources 其它文件的源码表（如 { 'main.tex': '…' }），用于取报错代码片段。
 * @returns {{errors: Array<{line: number|null, message: string, hint: string, raw: string, excerpt: string}>}}
 */
function parseLog(log, mapping = {}, options = {}) {
    const text = String(log ?? '');
    const blocks = errorBlocks(text);
    const errors = [];
    const seen = new Set();
    const sources = options.sources ?? {};

    for (const block of blocks) {
        const translated = translate(block);
        const fileLine = fileLineOf(block);
        const generated = fileLine !== null ? fileLine.line : lineOf(block);
        let line = null;
        if (generated !== null) {
            if (fileLine === null || /main\.tex$/.test(fileLine.file)) {
                line = mapLineToSource(generated, mapping.bodyStartLine ?? 0, mapping.bodyLineOffset ?? 0);
            } else {
                // 报错出在别的宏包里：行号不是用户的，但从源码表里还能取出那行代码。
                line = generated;
            }
        }
        const excerpt = sourceExcerpt(block) || excerptFromSource(fileLine, sources);
        const key = `${line}|${translated.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        errors.push({
            line,
            file: fileLine?.file ?? null,
            message: translated.message,
            hint: translated.hint,
            // 可直接复制的安装命令 / 高置信度的一键修复（面板上按需显示按钮）
            command: translated.command ?? null,
            fix: translated.fix ?? null,
            excerpt,
            raw: block.slice(0, 2000)
        });
    }

    // 没有识别出报错块但也失败了（nonstopmode 下的 Emergency stop 等）时的兜底。
    if (errors.length === 0 && /Emergency stop|Fatal error occurred|No pages of output/.test(text)) {
        errors.push({
            line: null,
            file: null,
            message: 'LaTeX 中止编译（详见完整日志）',
            hint: '常见原因：宏包缺失、\\end{document} 丢失、命令拼错到 halt-on-error 直接中止。',
            excerpt: '',
            raw: text.slice(-2000)
        });
    }

    return { errors };
}

/** 从源码表里取某行代码（报错发生在宏包文件里时的兜底）。 */
function excerptFromSource(fileLine, sources) {
    if (fileLine === null || sources === undefined) return '';
    const source = sources[fileLine.file];
    if (typeof source !== 'string') return '';
    const lines = source.split('\n');
    return (lines[fileLine.line - 1] ?? '').trim();
}

module.exports = {
    parseLog,
    translate,
    unfoldLines,
    suggestCommand,
    suggestKey,
    mapLineToSource,
    KNOWN_COMMANDS,
    KNOWN_KEYS
};
