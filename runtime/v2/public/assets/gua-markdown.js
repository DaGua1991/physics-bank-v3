'use strict';

/**
 * ⚠️ 唯一真源：本文件是清洗逻辑的唯一实现。
 * `solver-web/vendor/js/gua-markdown.js` 由 `scripts/sync-gua-markdown.mjs` 从本文件同步生成，
 * 请勿直接编辑那一份；`npm run test:gua-markdown` 会校验两份逐字一致，防止再次漂移。
 */

/**
 * gua 片段 → 可交给 `MarkdownText`（micromark + KaTeX）渲染的 Markdown。
 *
 * 为什么要这一层：题库里的片段是**以 `djyproblem` 环境为载体的 gua 命令**
 * （`\djykh`、`\djyxx`、`\djyda`、`djyjiexi`……），KaTeX 不认识这些命令。所以题卡里
 * 不能直接把片段丢给 KaTeX，得先：
 *
 *   1. 只取 `djyproblem` 环境里的正文（环境外的内容不属于这道题）；
 *   2. 把 gua 命令翻译成等价的 Markdown / 数学（`$…$` 原样保留，KaTeX 认识）；
 *   3. **默认不剧透**：答案（`\djykh`）渲染成空括号，解析（`djyjiexi`/`\djyda`）整段略去；
 *      需要时用 `{ answers: true }` 打开。
 *
 * 纯函数、零依赖，所以「翻译对不对」这件事可以逐条断言——它错了题卡会显示错内容，
 * 而错内容看起来又很像对的。
 */

/** 选项字母。 */
const OPTION_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

/** 去注释（含我们自己插的 `% >>> physics-bank figs` 标记块）。 */
function stripComments(text) {
    // 行内注释也要去：`%【待裁决】` 这种按行首匹配不到，后面的 `{…}` 就会留在题卡里。
    return String(text ?? '')
        .replace(/(^|[^\\])%[^\n]*/g, '$1')
        .replace(/^[ \t]*%[^\n]*/gm, '');
}

/**
 * 只取 `djyproblem` 环境里的正文。
 * @param tex 片段。
 * @returns {string} 环境内的内容（多个环境按顺序拼接）。
 */
function questionBody(tex) {
    const text = stripComments(tex);
    const begin = '\\begin{djyproblem}';
    const end = '\\end{djyproblem}';
    const bodies = [];
    let cursor = 0;
    while (cursor < text.length) {
        const open = text.indexOf(begin, cursor);
        if (open < 0) break;
        let p = open + begin.length;
        const skip = () => { while (p < text.length && /\s/.test(text[p])) p += 1; };
        // 可选参数：[答案] 与 {专题标题} 都可能换行后再出现。
        skip();
        if (text[p] === '[') {
            const close = text.indexOf(']', p + 1);
            if (close > 0) p = close + 1;
        }
        skip();
        let title = '';
        if (text[p] === '{') {
            let depth = 0;
            let close = p;
            for (; close < text.length; close += 1) {
                if (text[close] === '{') depth += 1;
                else if (text[close] === '}') { depth -= 1; if (depth === 0) break; }
            }
            title = text.slice(p + 1, close);
            p = close + 1;
        }
        const close = text.indexOf(end, p);
        if (close < 0) break;
        const body = text.slice(p, close);
        const heading = title.trim();
        bodies.push(heading === '' ? body : `**${heading}**\n\n${body}`);
        cursor = close + end.length;
    }
    return bodies.length > 0 ? bodies.join('\n\n') : text.trim();
}

/** 把 `\djyxx{a}{b}{c}{d}` 拆成各选项（注意参数里可能含花括号，要按配对切）。 */
function splitArguments(text) {
    const args = [];
    let depth = 0;
    let current = '';
    for (const char of String(text)) {
        if (char === '{') {
            depth += 1;
            if (depth === 1) continue;
        } else if (char === '}') {
            depth -= 1;
            if (depth === 0) {
                args.push(current);
                current = '';
                continue;
            }
        }
        if (depth >= 1) current += char;
    }
    return args;
}

/**
 * 多选题选项：`\djyxx[4]{甲}{乙}{丙}{丁}` → `A．甲　B．乙　…`。
 *
 * 用**配对扫描**而不是正则：选项里常有 `$ \frac{a}{b} $` 这种两层花括号，
 * 正则写"允许一层嵌套"必然漏掉它们（这是踩过的）。
 */
function convertOptions(text) {
    const parts = [];
    let index = 0;

    while (index < text.length) {
        const at = text.indexOf('\\djyxx', index);
        if (at < 0) {
            parts.push(text.slice(index));
            break;
        }
        parts.push(text.slice(index, at));

        let cursor = at + '\\djyxx'.length;
        // 可选的 [4] 之类
        if (text[cursor] === '[') {
            const close = text.indexOf(']', cursor);
            cursor = close < 0 ? cursor : close + 1;
        }

        // 连续的花括号参数（按配对计数提取）
        //
        // ⚠️ 组与组之间**常常换行**（真实文件里四个选项各占一行，前面还有制表符）：
        // 早先直接判 `text[cursor] === '{'`，遇到换行就停了 → 只切出第一个选项，
        // 剩下的 `{…}` 原样留在题卡里（用户看到的"显示不正常"就是这个）。
        // 所以先跳过空白；若跳过之后不是 `{`，把这截空白**还回去**（它属于后面的正文）。
        const items = [];
        const skipSpace = () => {
            let probe = cursor;
            while (probe < text.length && (text[probe] === ' ' || text[probe] === '\t' || text[probe] === '\n' || text[probe] === '\r')) probe += 1;
            return probe;
        };
        while (true) {
            const afterSpace = skipSpace();
            if (text[afterSpace] !== '{') break;
            cursor = afterSpace;
            let depth = 0;
            let position = cursor;
            for (; position < text.length; position += 1) {
                if (text[position] === '{') depth += 1;
                else if (text[position] === '}') {
                    depth -= 1;
                    if (depth === 0) break;
                }
            }
            items.push(text.slice(cursor + 1, position));
            cursor = position + 1;
        }

        parts.push(items.length === 0
            ? ' '
            // 每个选项**各占一行**（空行分隔：两个渲染器都会把它当独立段落）
            : `\n\n${items.map((item, order) => `${OPTION_LABELS[order] ?? '?'}．${item.trim()}`).join('\n\n')}\n\n`);
        index = cursor;
    }

    return parts.join('');
}

/**
 * 只对**数学之外**的部分做变换。
 *
 * 为什么必须区分：`$ \frac{1}{2} $` 里的 `\frac` 是数学命令，必须留着给 KaTeX；
 * 而 `\begin{center}`、`\vspace{1cm}` 这类排版命令在题卡里没有意义、原样留下就会
 * 被当成普通文字显示出来（MarkdownText 会丢弃原始 HTML，所以也没法用 HTML 居中）。
 * 所以：数学段落原样跳过，非数学段落才做清理。
 *
 * @param text 文本。
 * @param transform 只作用于非数学段落的函数。
 * @returns {string}
 */
function outsideMath(text, transform) {
    return String(text)
        .split(/(\$\$[\s\S]*?\$\$|\$[^$]*\$)/)
        .map((part, index) => (index % 2 === 1 ? part : transform(part)))
        .join('');
}

/** 在题卡里没有意义、直接去掉的**环境**（保留环境里的内容）。 */
const DROP_ENVIRONMENTS = [
    'center', 'flushright', 'flushleft', 'figure', 'table', 'minipage',
    'itemize', 'quote', 'spacing', 'adjustbox'
];

/** 在题卡里没有意义、直接去掉的**排版命令**（带参数的一起去掉）。 */
const DROP_COMMANDS = [
    'centering', 'noindent', 'newpage', 'clearpage', 'par', 'quad', 'qquad', 'hfill', 'vfill',
    'medskip', 'bigskip', 'smallskip', 'vskip', 'hskip', 'vspace', 'hspace',
    'small', 'large', 'Large', 'LARGE', 'footnotesize', 'scriptsize', 'tiny', 'normalsize',
    'bfseries', 'itshape', 'ttfamily', 'sffamily', 'rmfamily', 'upshape',
    'linebreak', 'pagebreak', 'newline', 'mbox', 'hbox', 'linewidth',
    'raggedcolumns', 'columnbreak'
];

/** 去掉排版环境与排版命令（不含数学）。 */
function stripLayout(chunk) {
    let out = chunk;
    // 分栏环境自带 `{N}` 参数：不连参数一起去掉的话，卡片上会残留一个孤立的列数
    out = out.replace(/\\begin\{multicols\*?\}\s*\{[^}]*\}/g, ' ');
    out = out.replace(/\\end\{multicols\*?\}/g, ' ');
    out = out.replace(/\\begin\{paracol\}(?:\s*\[[^\]]*\])?\s*\{[^}]*\}/g, ' ');
    out = out.replace(/\\end\{paracol\}/g, ' ');
    for (const env of DROP_ENVIRONMENTS) {
        out = out.replace(new RegExp(`\\\\begin\\{${env}\\}(\\[[^\\]]*\\])?`, 'g'), ' ');
        out = out.replace(new RegExp(`\\\\end\\{${env}\\}`, 'g'), ' ');
    }
    // 兜底：任何剩余的 begin/end 标记都去掉（内容保留）——比如别人自己定义的环境
    out = out.replace(/\\(begin|end)\{[^}]*\}(\[[^\]]*\])?/g, ' ');
    for (const command of DROP_COMMANDS) {
        out = out.replace(new RegExp(`\\\\${command}\\b(\\[[^\\]]*\\])?(\\{[^{}]*\\})?`, 'g'), ' ');
    }
    return out;
}

/** 多级 enumerate 编号：一级（1）、二级（a）、三级（i）。 */
function enumerateLabel(depth, index) {
    if (depth <= 1) return `（${index}）`;
    if (depth === 2) return `（${String.fromCharCode(96 + index)}）`;
    if (depth === 3) {
        const roman = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
        return `（${roman[index] ?? index}）`;
    }
    return `（${index}）`;
}

function findEnumerateEnd(text, start) {
    const token = /\\(begin|end)\{enumerate\}/g;
    token.lastIndex = start;
    let depth = 0;
    let match;
    while ((match = token.exec(text)) !== null) {
        if (match[1] === 'begin') depth += 1;
        else {
            depth -= 1;
            if (depth === 0) return match.index;
        }
    }
    return -1;
}

function renderEnumerateLevel(inner, depth) {
    const token = /\\(begin|end)\{enumerate\}|\\item\b/g;
    let match;
    let last = 0;
    let nested = 0;
    let seen = false;
    let preamble = '';
    const items = [];
    while ((match = token.exec(inner)) !== null) {
        if (match[1] === 'begin') { nested += 1; continue; }
        if (match[1] === 'end') { nested = Math.max(0, nested - 1); continue; }
        if (nested > 0) continue;
        const piece = inner.slice(last, match.index);
        if (!seen) { preamble = piece; seen = true; } else { items.push(piece); }
        last = match.index + match[0].length;
    }
    if (!seen) return inner;
    items.push(inner.slice(last));
    const head = preamble.trim();
    const body = items.map((item, index) => {
        const content = item.replace(/^\s*\[[^\]]*\]\s*/, '').trim();
        const converted = convertEnumerate(content, depth + 1);
        return `${'  '.repeat(depth - 1)}${enumerateLabel(depth, index + 1)} ${converted}`;
    }).join('\n');
    return `${head}${head ? '\n' : ''}${body}`;
}

/** 数字列表环境：多级 `\item` → （1）/（a）/（i）。 */
function convertEnumerate(text, depth = 1) {
    let source = String(text ?? '');
    let out = '';
    let cursor = 0;
    while (cursor < source.length) {
        const start = source.indexOf('\\begin{enumerate}', cursor);
        if (start < 0) { out += source.slice(cursor); break; }
        out += source.slice(cursor, start);
        if (out !== '') out += depth === 1 ? '\n\n' : '\n';
        const end = findEnumerateEnd(source, start);
        if (end < 0) { out += source.slice(start); break; }
        const inner = source.slice(start + '\\begin{enumerate}'.length, end);
        out += renderEnumerateLevel(inner, depth);
        cursor = end + '\\end{enumerate}'.length;
        if (cursor < source.length) out += depth === 1 ? '\n\n' : '\n';
    }
    return out;
}

/**
 * 主转换。
 *
 * @param tex gua 片段。
 * @param options.answers 是否显示答案与解析（默认否：题卡不剧透）。
 * @returns {string} Markdown 文本（可直接给 `MarkdownText`）。
 */
/**
 * 取下一个**配对**的花括号内容（从 `{` 开始按深度计数）。
 *
 * 为什么不能用 `\{([\s\S]*?)\}`：答案里全是数学花括号（`\dfrac{1}{2}`、`\text{…}`、`\left(…\right)`），
 * 非贪婪匹配会停在**第一个 `}`** ——`\djyda{…}` 多小问时，从第一个嵌套括号往后（往往就是第一个分号之后）
 * 的内容会**原样留在题卡里**（用户反馈的正是这个）。
 *
 * @param text 全文。
 * @param start `{` 的下标。
 * @returns {{inner: string, end: number}|null} 内容与结束下标（`}` 之后）。
 */
function takeBraced(text, start) {
    if (text[start] !== '{') return null;
    let depth = 0;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (char === '{') depth += 1;
        else if (char === '}') {
            depth -= 1;
            if (depth === 0) return { inner: text.slice(start + 1, index), end: index + 1 };
        }
    }
    return null;   // 没配对（片段被截断）：不猜，交给上层原样处理
}

/**
 * 把 `\命令{…}`（内容可含嵌套花括号）按配对替换掉。
 *
 * @param text 全文。
 * @param command 形如 `\djyda`。
 * @param renderInner `(inner) => string`。
 * @returns {string} 替换后的全文。
 */
function replaceBracedCommand(text, command, renderInner) {
    let out = '';
    let cursor = 0;
    while (cursor < text.length) {
        const at = text.indexOf(command, cursor);
        if (at < 0) {
            out += text.slice(cursor);
            break;
        }
        // 命令名后面允许有空白再跟花括号
        let brace = at + command.length;
        while (brace < text.length && (text[brace] === ' ' || text[brace] === '\t')) brace += 1;
        const taken = takeBraced(text, brace);
        if (taken === null) {
            out += text.slice(cursor, at + command.length);
            cursor = at + command.length;
            continue;
        }
        out += text.slice(cursor, at) + renderInner(taken.inner);
        cursor = taken.end;
    }
    return out;
}

/** 去掉颜色命令，只保留文字内容；`\textcolor{red}{x}` → x。 */
function stripColors(text) {
    let out = '';
    let cursor = 0;
    while (cursor < text.length) {
        const at = text.indexOf('\\textcolor', cursor);
        if (at < 0) { out += text.slice(cursor); break; }
        out += text.slice(cursor, at);
        let i = at + '\\textcolor'.length;
        while (i < text.length && /\s/.test(text[i])) i += 1;
        const color = takeBraced(text, i);
        if (color === null) { out += text.slice(at, i); cursor = i; continue; }
        let contentAt = color.end;
        while (contentAt < text.length && /\s/.test(text[contentAt])) contentAt += 1;
        const content = takeBraced(text, contentAt);
        if (content === null) { out += text.slice(at, color.end); cursor = color.end; continue; }
        out += content.inner;
        cursor = content.end;
    }
    return out
        .replace(/\\colorbox\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
        .replace(/\\fcolorbox\s*\{[^{}]*\}\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
        .replace(/\\color\s*\{[^{}]*\}/g, ' ')
        .replace(/\\definecolor\s*\{[^{}]*\}\s*\{[^{}]*\}\s*\{[^{}]*\}/g, ' ');
}

/** 圈号 1..20（`\circled{1}` → ①）。 */
const CIRCLED = ['', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'];
/** 罗马数字 1..10（`\djyRoman{2}` → Ⅱ，小问常用）。 */
const ROMAN = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ'];
const ROMAN_LOWER = ['', 'ⅰ', 'ⅱ', 'ⅲ', 'ⅳ', 'ⅴ', 'ⅵ', 'ⅶ', 'ⅷ', 'ⅸ', 'ⅹ'];

/**
 * `tabular` → **GFM Markdown 表格**。
 *
 * 为什么不是 KaTeX：KaTeX（以及 MathJax）只会排数学，`array`/`matrix` 只能出现在公式里，
 * 拿它画一张**文字表**既别扭又不受支持。而题卡正文走的是**宿主 Markdown 渲染层**，
 * 它支持 GFM 表格语法 → 所以这里把 `tabular` 转成真表格，交给它画。
 *
 * 处理细节：去掉 `\hline`/`\cline`/`\toprule` 等线；`\multicolumn{n}{c}{x}` 只留 x；
 * `&` 分列、`\\` 分行；第一行当表头（补 `|---|` 分隔行）；单元格里的换行压成空格；
 * 单元格里的 `|` 转义成 `\|`（否则会拆列）。
 */
function tabularToText(text) {
    return String(text).replace(
        /\\begin\{tabular\}(\{[^}]*\})?([\s\S]*?)\\end\{tabular\}/g,
        (_whole, _cols, inner) => {
            // 单图排版壳（如 \begin{tabular}[t]{@{}c@{}} \includegraphics \parbox … \end{tabular}）
            // 不是数据表：只提取图 token + 说明文字，按原顺序输出。
            // 多图并排（含 & 分列、无 \parbox）仍走下面的表格转换，保持 (a)(b) 两列排版。
            if (/［图\s*\d+\|/.test(inner) && !inner.includes('&') && /\\parbox/.test(inner)) {
                const figAt = inner.search(/［图\s*\d+\|/);
                const body = figAt > 0 ? inner.slice(figAt) : inner;  // 丢掉列格式头 [t]{@{}c@{}}
                const plain = String(body)
                    .replace(/\\\\\s*\[[^\]]*\]/g, ' ')
                    .replace(/\\\\/g, ' ')
                    .replace(/\\parbox(?:\[[^\]]*\])?\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
                    .replace(/\\(?:raggedright|raggedleft|centering)\b\s*/g, '')
                    .replace(/\s+/g, ' ').trim();
                return `\n\n${plain}\n\n`;
            }
            const rows = String(inner)
                .replace(/\\hline\b/g, '')
                .replace(/\\(?:cline|toprule|midrule|bottomrule)\s*(\{[^}]*\})?/g, '')
                .replace(/\\multicolumn\{(\d+)\}\{[^}]*\}\{([\s\S]*?)\}/g, '$2')
                .split(/\\\\/)
                .map((row) => row.split('&').map((cell) => cell.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')))
                .filter((cells) => cells.some((cell) => cell !== ''));
            if (rows.length === 0) return '\n\n';
            const width = Math.max(...rows.map((cells) => cells.length));
            const line = (cells) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
            const head = rows[0];
            const body = rows.slice(1);
            const separator = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
            return `\n\n${line(head)}\n${separator}\n${body.length === 0 ? '' : body.map(line).join('\n') + '\n'}\n`;
        }
    );
}

/** 给每个 \includegraphics 加上所在 center/flushright/flushleft 环境的对齐。 */
function markFigureAlignments(text) {
    const token = /\\(begin|end)\{(center|flushright|flushleft)\}|\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g;
    const stack = [];
    let out = '';
    let last = 0;
    let figure = 0;
    let match;
    while ((match = token.exec(text)) !== null) {
        out += text.slice(last, match.index);
        if (match[1] === 'begin') {
            stack.push(match[2]);
        } else if (match[1] === 'end') {
            const index = stack.lastIndexOf(match[2]);
            if (index >= 0) stack.splice(index, 1);
        } else {
            figure += 1;
            const align = stack[stack.length - 1] || 'flushleft';
            const args = /\[([^\]]*)\]/.exec(match[0])?.[1] ?? '';
            const width = /(?:^|,)\s*width\s*=\s*([^,\]]+)/.exec(args)?.[1]?.trim() ?? '';
            out += `［图 ${figure}|${align}|${width}］`;
        }
        last = token.lastIndex;
    }
    return out + text.slice(last);
}

/** UTF-8 → base64（不依赖 btoa/TextEncoder，Node 测试与浏览器都能跑）。 */
function base64Utf8(text) {
    const bytes = [];
    for (const char of String(text)) {
        let code = char.codePointAt(0);
        if (code < 0x80) bytes.push(code);
        else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let index = 0; index < bytes.length; index += 3) {
        const a = bytes[index];
        const b = bytes[index + 1];
        const c = bytes[index + 2];
        out += table[a >> 2];
        out += table[((a & 3) << 4) | ((b ?? 0) >> 4)];
        out += b === undefined ? '=' : table[((b & 15) << 2) | ((c ?? 0) >> 6)];
        out += c === undefined ? '=' : table[c & 63];
    }
    return out;
}

/** TikZ 源码 → 可安全放进 markdown 的 token（base64，避免被数学/转义拆坏）。 */
function tikzToken(source) {
    const text = String(source ?? '');
    return `@@TIKZ:${base64Utf8(text)}@@`;
}

/* ================================================================== */
/* 自定义命令统一处理：\djy* 家族 + 未知命令兜底                         */
/* ================================================================== */

/** 粘性正则：从指定位置读一个 `\名字` 命令（避免整串 slice 的 O(n²) 拷贝）。 */
const COMMAND_TOKEN = /\\([A-Za-z@]+)/y;

/**
 * 读一个 TeX 风格命令：`\名字*[可选]{必选}{必选}`。
 * 花括号按配对取（`takeBraced`），所以 `{ $x = \frac{a}{b}$ }` 不会被截半。
 * 可选参数最多读两个：再多极可能是正文里的 `[...]`。
 *
 * @returns {{name: string, starred: boolean, optional: string[], braced: string[], end: number, raw: string}|null}
 */
function readCommand(text, at) {
    COMMAND_TOKEN.lastIndex = at;
    const token = COMMAND_TOKEN.exec(text);
    if (token === null || token.index !== at) return null;
    let pos = at + token[0].length;
    // `*` 只在它确实是命令的参数标记时吞掉（\tag*{\circled{1}}）。
    // `\djyhard**` 里的 `**` 是 Markdown 加粗，吞掉一个就会变成 `** *`。
    const starred = text[pos] === '*' && /[\[{\s]/.test(text[pos + 1] ?? '');
    if (starred) pos += 1;
    // 命令与 `[...]` / `{...}` 之间允许有空格；只有后面确实跟参数时才跳过，
    // 否则 `\命令 正文` 里的空格属于正文，不能吞。
    let probe = pos;
    while (probe < text.length && (text[probe] === ' ' || text[probe] === '\t')) probe += 1;
    if (text[probe] === '[' || text[probe] === '{') pos = probe;
    const optional = [];
    for (let i = 0; i < 2 && text[pos] === '['; i += 1) {
        const close = text.indexOf(']', pos + 1);
        if (close < 0) break;
        optional.push(text.slice(pos + 1, close));
        pos = close + 1;
    }
    const braced = [];
    while (text[pos] === '{') {
        const taken = takeBraced(text, pos);
        if (taken === null) break;
        braced.push(taken.inner);
        pos = taken.end;
    }
    return { name: token[1], starred, optional, braced, end: pos, raw: text.slice(at, pos) };
}

/** 通用兜底：剥离命令标识（含 `*` 与 `[…]`），按原顺序保留 `{…}` 里的有效内容。 */
function fallbackCustomCommand(args) {
    const content = args.braced.map((part) => String(part).trim()).filter((part) => part !== '').join(' ');
    return content === '' ? ' ' : content;
}

const firstArgument = (args) => String(args.braced[0] ?? '').trim();

/**
 * 已识别的 djy 命令 → 渲染规则。
 * 未列名但以 `\djy` 开头的命令一律走 `fallbackCustomCommand`，
 * 因此题库新增命令变体不会出现「命令名残留」或「整段消失」。
 *
 * 注意分工：
 *   - 答案/解析门控（djykh / djytk / djyda / djyjiexi）在前面用配对提取处理；
 *   - 选项（djyxx 及其别名）交给 `convertOptions`；
 *   - 数学宏（djyRoman / djyAtomicNucleus）与单位宏一起在原位翻译；
 *   - 这里集中处理其余**文本模式**命令与兜底。
 */
const CUSTOM_COMMAND_HANDLERS = {
    djykp: (args) => `**${firstArgument(args)}**`,
    djykeypoint: (args) => `**${firstArgument(args)}**`,
    djyhard: () => ' ',
    djylanmu: () => ' ',
    djyblankArea: () => '＿＿＿＿',
    djyselectArea: () => '（\u3000\u3000）',
    djydatiqu: () => '',
    djyanswerArea: () => '',
    djytiankong: (args, ctx) => (ctx.answers ? `＿＿${firstArgument(args)}＿＿` : '＿＿＿＿')
};

/** 不允许落到通用兜底的命令：选项交给 convertOptions；答案类残留一律丢弃，防剧透。 */
const CUSTOM_COMMAND_SKIP = new Set(['djyxx']);
const CUSTOM_COMMAND_DROP = new Set(['djykh', 'djytk', 'djyda', 'djyjiexi']);
/** 旧规则会连同命令后的空白一起吞掉（`\djyblankArea Hz` → `＿＿＿＿Hz`），保持一致。 */
const CUSTOM_COMMAND_EAT_SPACE = new Set(['djyblankArea']);

/** 把文本模式里的 djy 命令统一归一化（数学段落整体跳过）。 */
function normalizeCustomCommands(text, ctx) {
    return outsideMath(text, (chunk) => {
        let out = '';
        let cursor = 0;
        while (cursor < chunk.length) {
            if (chunk[cursor] !== '\\') { out += chunk[cursor]; cursor += 1; continue; }
            const parsed = readCommand(chunk, cursor);
            if (parsed === null) { out += chunk[cursor]; cursor += 1; continue; }
            let next = parsed.end;
            // 旧规则吃掉的是「命令与可选参数之间」的空白；带 [...] 时其后的空格属于正文。
            if (CUSTOM_COMMAND_EAT_SPACE.has(parsed.name) && parsed.optional.length === 0) {
                while (next < chunk.length && (chunk[next] === ' ' || chunk[next] === '\t')) next += 1;
            }
            if (CUSTOM_COMMAND_SKIP.has(parsed.name)) {
                out += chunk.slice(cursor, parsed.end);       // 原样留给 convertOptions
            } else if (CUSTOM_COMMAND_DROP.has(parsed.name)) {
                // 理论上前面已消费；残留时直接丢弃，绝不把答案参数带进可见文本
            } else if (CUSTOM_COMMAND_HANDLERS[parsed.name]) {
                out += CUSTOM_COMMAND_HANDLERS[parsed.name](parsed, ctx);
            } else if (/^djy/.test(parsed.name)) {
                out += fallbackCustomCommand(parsed);
            } else {
                out += chunk.slice(cursor, parsed.end);       // 非 djy 命令交给收尾统一处理
            }
            cursor = next;
        }
        return out;
    });
}

/** 转义符号必须连反斜杠一起留下（`\%` → 可见 `%`，不能变成注释符）。 */
const KEEP_ESCAPED = new Set(['%', '&', '_', '#', '$', '{', '}', '\\']);
/** 纯计数/排版命令：命令与参数一并去掉（`\setcounter{enumi}{3}` 不应变成可见的 `enumi3`）。 */
const DROP_WITH_ARGUMENTS = new Set(['setcounter', 'addtocounter', 'stepcounter', 'refstepcounter']);

/**
 * 收尾的残留命令清理：未知命令去掉命令名与 `[…]` 参数，保留 `{…}` 内容。
 * 与 `normalizeCustomCommands` 共用同一个 `readCommand`，避免两套解析口径再次漂移。
 */
function stripResidualCommands(chunk, depth = 0) {
    let out = '';
    let cursor = 0;
    while (cursor < chunk.length) {
        if (chunk[cursor] !== '\\') { out += chunk[cursor]; cursor += 1; continue; }
        const parsed = readCommand(chunk, cursor);
        if (parsed !== null) {
            if (KEEP_ESCAPED.has(parsed.name)) out += chunk.slice(cursor, parsed.end);
            else if (!DROP_WITH_ARGUMENTS.has(parsed.name)) {
                // 参数内容要留下，但里面若还嵌着 \sigma / \mathrm 等命令，必须继续剥离，
                // 否则 `\frac{\sigma_{\mathrm{e}}}{x}` 会把裸 TeX 混进可见文本。
                const content = parsed.braced.join('');
                out += depth < 5 ? stripResidualCommands(content, depth + 1) : content;
            }
            cursor = parsed.end;
            continue;
        }
        const next = chunk[cursor + 1];
        if (next !== undefined && KEEP_ESCAPED.has(next)) {
            out += chunk.slice(cursor, cursor + 2);            // `\%`、`\\`、`\{` 等
            cursor += 2;
        } else {
            out += chunk[cursor];
            cursor += 1;
        }
    }
    return out;
}

/**
 * 数学定界符边界规范化（渲染前的最后一道清洗）。
 *
 * 两个历史遗留缺陷都在这里收口，避免散落到渲染层：
 *  A. 行内 `$...$` 内部带了换行 —— 渲染层行内正则是 `/\$([^$\n]+?)\$/`（禁止换行），
 *     一旦公式跨行就 token 化失败，整段被 escapeHtml 当纯文本，\frac 等命令字面泄漏。
 *  B. `$$...$$` 没独占段落 —— convertEnumerate 的 `join('\n')` 把 `$$` 前后的空行
 *     压成单个 `\n`，渲染层按 `/\n{2,}/` 切 block 时拿不到纯 display 块，降级到逐行
 *     行内渲染，同样造成命令字面泄漏。
 *
 * 策略：先摘出所有 display 块（内容原样保留，含内部换行），再把行内公式里的换行
 * 压成空格，最后把 display 块放回并确保前后各有空行。只动定界符边界与行内空白，
 * 不改公式语义；无公式 / 单块 display / 正常行内公式的输出保持不变。
 */
function normalizeMathBoundaries(text) {
    const src = String(text ?? '');
    const display = [];
    // 1. 摘出 display 块，用局部占位符保护（\u0004 不与渲染层 \u0001、tag \u0002/\u0003 冲突）
    let out = src.replace(/\$\$([\s\S]*?)\$\$/g, (_whole, math) => {
        display.push(String(math));
        return `\u0004${display.length - 1}\u0004`;
    });
    // 2. 行内公式：把内部换行/制表压成单个空格（渲染层行内正则不接受换行）
    out = out.replace(/\$([^$]*?)\$/g, (_whole, math) => (
        '$' + String(math).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ') + '$'
    ));
    // 3. 放回 display 块，前后强制留空行，保证独占 block
    out = out.replace(/\u0004(\d+)\u0004/g, (_whole, idx) => (
        `\n\n$$${display[Number(idx)].trim()}$$\n\n`
    ));
    // 4. 规整多余空行与首尾空白（前面的 enumerate join 可能留下 3+ 连换行）
    return out.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

function toMarkdown(tex, { answers = false } = {}) {
    let text = questionBody(tex).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    text = markFigureAlignments(text);
    // 先把 \[ ... \] / \( ... \) 统一成 $$/$，后面的 outsideMath 才能保护数学。
    text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_whole, inner) => `\n\n$$${inner}$$\n\n`);
    text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_whole, inner) => `$${inner}$`);

    // —— 解析/答案：默认整段略去，打开时保留并标注 ——
    text = text.replace(/\\begin\{djyjiexi\}([\s\S]*?)\\end\{djyjiexi\}/g, (_whole, inner) => (
        answers ? `\n\n**解析**\n\n${inner.trim()}\n\n` : ' '
    ));
    // ⚠️ 配对提取（内容里有数学花括号）：非贪婪正则会在第一个 `}` 就断掉，把后半段答案留在题卡里
    text = replaceBracedCommand(text, '\\djyda', (inner) => (
        answers ? `\n\n**答案**：${inner.trim()}\n\n` : ' '
    ));
    text = replaceBracedCommand(text, '\\djyjiexi', (inner) => (
        answers ? `\n\n**解析**\n\n${inner.trim()}\n\n` : ' '
    ));

    // —— 作答占位：默认留空括号（同样用配对版：万一答案里写了 \dfrac 之类也不会漏）——
    text = replaceBracedCommand(text, '\\djykh', (inner) => (
        answers ? `（ ${String(inner).trim()} ）` : '（\u3000）'
    ));
    /**
     * 填空（`\djytk{答案}`）：卡里要显示成**下划线填空**，不是方括号。
     * 不剧透时是一段空白下划线；打开答案时把答案写进下划线中间。
     */
    text = replaceBracedCommand(text, '\\djytk', (inner) => {
        const answer = String(inner).trim();
        return answers ? `＿＿${answer}＿＿` : '＿＿＿＿';
    });

    // —— TikZ 绘图：题卡渲染不了（那是代码）→ 原位折成占位，不改变题面顺序 ——
    // 先处理完整环境，再处理裸命令；占位必须留在原位置，不能整体提到题首。
    {
        text = text.replace(/\\begin\{(tikzpicture|tikzcd|axis)\}[\s\S]*?\\end\{\1\}/g, (whole) => tikzToken(whole));
        text = text.replace(/\\tikz\s*\{[\s\S]*?\}/g, (whole) => tikzToken(whole));
        const tikzBlock = /(?:^[ \t]*\\(?:draw|fill|filldraw|shade|shadedraw|node|coordinate|path|clip|pic|foreach|useasboundingbox|pattern|matrix|graph)\b[^\n]*(?:\n|$))+/gm;
        text = text.replace(tikzBlock, (whole) => `${tikzToken(whole)}\n`);
        // 题面里也可能写成 `前面文字\draw ...; 后面文字`，按命令段原位替换。
        text = text.replace(/\\(?:draw|fill|filldraw|shade|shadedraw|node|coordinate|path|clip|pic|foreach|useasboundingbox|pattern|matrix|graph)\b[^;\n]*;?/g, (whole) => tikzToken(whole));
    }

    // —— 常见讲义自定义宏：KaTeX 不认，换成等价写法 ——
    text = text.replace(/\\centi\s*\\meter/g, '\\mathrm{cm}')
        .replace(/\\centi\s*\\second/g, '\\mathrm{cs}')
        .replace(/\\per\s*\\second/g, '/\\mathrm{s}')
        .replace(/\\per\b/g, '/')
        .replace(/\\radian\s*\\per\s*\\second/g, '\\mathrm{rad}/\\mathrm{s}')
        .replace(/\\second\b/g, '\\mathrm{s}')
        .replace(/\\meter\b/g, '\\mathrm{m}')
        .replace(/\\radian\b/g, '\\mathrm{rad}')
        .replace(/\\centi\b/g, '\\mathrm{c}')
        .replace(/\\Hertz\b/g, '\\mathrm{Hz}')
        .replace(/\\mili\b/g, '\\mathrm{m}')
        .replace(/\\power\b/g, '^{2}')
        .replace(/\\x(?![A-Za-z])/g, '\\times')
        .replace(/\\Watt\b/g, '\\mathrm{W}')
        .replace(/\\Joule\b/g, '\\mathrm{J}')
        .replace(/\\Mega\b/g, '\\mathrm{M}')
        .replace(/\\nano\b/g, '\\mathrm{n}')
        .replace(/\\kilo\b/g, '\\mathrm{k}')
        .replace(/\\K\b/g, '\\mathrm{K}')
        .replace(/\\eV\b/g, '\\mathrm{eV}')
        .replace(/\\ee(?![A-Za-z])/g, '\\mathcal{E}')
        .replace(/\\mi(?![A-Za-z])/g, '\\mathrm{i}')
        .replace(/\\degree(?![A-Za-z])/g, '{}^{\\circ}')
        .replace(/\\dbar(?![A-Za-z])/g, '\\mathrm{d}')
        .replace(/\\iiiint(?![A-Za-z])/g, '\\int\\!\\!\\!\\int\\!\\!\\!\\int\\!\\!\\!\\int')
        .replace(/\\dddot\b/g, '\\ddot')
        .replace(/\\RA\b/g, '\\Rightarrow');
    // 行间公式里的 \tag{}/\tag*{}：KaTeX 只在 display 模式支持 tag。
    // 普通编号去掉；`\tag*{\circled{1}}` 里的圈号要留下，否则教师端解析里 ①②③ 全丢。
    // 圈号用控制字符占位，避免被后面「circled → Unicode ①」的通用规则改写。
    function keepTagCircle(inner) {
        const match = /\\(?:circled|textcircled|cir|cirr)\s*\{([^{}]*)\}/.exec(String(inner));
        return match ? '\u0002' + String(match[1]).trim() + '\u0003' : '';
    }
    text = replaceBracedCommand(text, '\\tag*', keepTagCircle);
    text = replaceBracedCommand(text, '\\tag', keepTagCircle);
    // 讲义里常见的 `\,^\circ`（^\circ 没有花括号）会让 KaTeX 在部分版本报 internal。
    text = text.replace(/\\,\s*\^\{?\\circ\}?/g, '\\,{}^{\\circ}');
    // \cirr{1} 是讲义里的圈号简写。
    text = text.replace(/\\cirr\s*\{([^{}]*)\}/g, (whole, inner) => {
        const key = String(inner).trim();
        return CIRCLED[Number(key)] ?? `（${key}）`;
    });

    // —— 颜色命令：KaTeX 不认，去掉外壳保留文字 ——
    text = stripColors(text);

    // —— 列表/圈号/数学简写宏：讲义与作业里很常见 ——
    text = text.replace(/\\hitem\b\s*/g, '\n- ');                                   // 作业里的条目
    text = text.replace(/\\(?:textcircled|cir)\s*\{([^{}]*)\}/g, (whole, inner) => {
        const key = String(inner).trim();
        return CIRCLED[Number(key)] ?? `（${key}）`;
    });
    text = text.replace(/\\md\b/g, '\\,\\mathrm{d}');                               // 微分 d
    text = text.replace(/\\me\b/g, '\\mathrm{e}');                                  // 自然常数 e
    text = text.replace(/\\oC\b/g, '^\\circ\\mathrm{C}');                           // 摄氏度
    text = text.replace(/\\bm\s*\{([^{}]*)\}/g, '\\mathbf{$1}');                    // 矢量（花括号写法）
    text = text.replace(/\\boldsymbol\s*\{([^{}]*)\}/g, '\\mathbf{$1}');
    // ⚠️ 讲义里更常见的是**单 token 写法**：`\bm A`、`\bm P`（不加花括号）——不加这条会残留 190+ 处
    text = text.replace(/\\bm\s*([A-Za-z0-9])/g, '\\mathbf{$1}');
    text = text.replace(/\\boldsymbol\s*([A-Za-z0-9])/g, '\\mathbf{$1}');
    text = text.replace(/\\bm\s*\\([a-zA-Z]+)/g, '\\mathbf{\\$1}');           // \bm \omega 这种
    text = text.replace(/\\A(?![a-zA-Z])/g, '\\mathbf{A}');                       // 该讲义里的矢量简写
    text = text.replace(/\\md\b\s*\{([^{}]*)\}/g, '\\,\\mathrm{d}{$1}');        // 有时带花括号
    text = text.replace(/\\mD\b/g, '\\mathrm{D}');                              // 微分算子
    // \centerline{…}：参数里可能嵌着 \includegraphics{…}（有花括号）→ 用**配对提取**，简单正则匹配不到
    text = replaceBracedCommand(text, '\\centerline', (inner) => inner);
    text = text.replace(/\\dw\b\s*(?=\{)/g, '\\mathrm');                        // 单位宏（可能有空格）
    text = text.replace(/\\dw\b/g, '\\mathrm{}');                                // 兜底：无参数的 \dw
    text = text.replace(/\\v(?![a-zA-Z])/g, 'v');                                  // 速度简写（与文本重音 \v 冲突，这里按物理惯例）
    text = text.replace(/\\varPhi\b/g, '\\Phi').replace(/\\varOmega\b/g, '\\Omega');
    text = text.replace(/\\parbox\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1');            // 只留内容
    text = text.replace(/\\(?:kaishu|songti|heiti|fangsong|lishu|youyuan)\b\s*/g, '');
    text = text.replace(/\\(?:marginnote|sidenote|marginpar|caption|figcaption|label|ref|eqref|autoref|columnratio|switchcolumn|newpage|clearpage|vfill|null)\s*(\{[^{}]*\})?/g, ' ');
    text = text.replace(/\\only\s*<[^>]*>/g, '');
    // 列表环境的**可选参数**（[label=…,leftmargin=…]）会原样显示出来，去掉它们本身
    // ⚠️ 只去 `[…]`，**不能动环境名**（enumerate 后面还有专门的转换；动了两处已有断言会红）
    text = text.replace(/(\\(?:begin|end)\{(?:enumerate|itemize|description)\})\s*\[[^\]]*\]/g, '$1');
    text = text.replace(/\[(?:label|leftmargin|itemsep|topsep|parsep|partopsep|noitemsep|resume)\s*=[^\]]*\]/g, '');

    /**
     * `\quad` / `\qquad` / `\ ` → **空白**，不要删掉。
     *
     * 踩过的坑：这份实验题里选项是用 `\qquad` 分隔的
     * （`\textbf{A.}~$a_1=a_2$\qquad\textbf{B.}…`）。把 `\qquad` 当"排版垃圾"删掉之后，
     * 四个选项在题卡里粘成一行、只隔一个空格，看着像一句话。
     * 换算：`\qquad` → 两个全角空格，`\quad` → 一个，`\ ` → 一个不间断空格。
     */
    text = text.replace(/\\qquad\b/g, '\u3000\u3000');
    text = text.replace(/\\quad\b/g, '\u3000');
    // 只认「反斜杠 + 空格」：写成 \\s 会连行尾 \\ + 换行一起吃掉，表格行与硬换行全毁
    // 负向后顾：前面已是反斜杠的不动（表格行分隔符 `\\ \hline` 里的第二个 \ 紧跟空格，
    // 旧写法会把它当成间距命令吃掉 → \\ 降级成 \ → tabularToText 拆不开行，表格压成一行）
    text = text.replace(/(?<!\\)\\[^\S\n]/g, ' ');

    // —— 表格、字号/单位/粗体/圈号/罗马数字：题卡里要"看得懂" ——
    text = tabularToText(text);
    text = text.replace(/\\dw\s*\{([^{}]*)\}/g, '\\mathrm{$1}');
    // 文本模式里的 `~`（LaTeX 不断行空格）：卡里会原样显示一个 `~`，换成不间断空格。
    // 数学里的不动（KaTeX 自己把 `~` 当空格，支持）。
    text = outsideMath(text, (chunk) => chunk.replace(/~/g, '\u00A0'));                       // 单位宏 → 正体
    text = text.replace(/\\textbf\s*\{([^{}]*)\}/g, '**$1**');                        // 粗体
    text = text.replace(/\\textit\s*\{([^{}]*)\}/g, '_$1_');
    text = text.replace(/\\circled\s*\{([^{}]*)\}/g, (whole, inner) => {
        const key = String(inner).trim();
        return CIRCLED[Number(key)] ?? `（${key}）`;                                   // 圈号 1..20，其余退成括号
    });
    // 罗马数字：讲义里出现过 djyRoman / djyRomen / djyroman 三种拼写
    text = text.replace(/\\djy(?:Roman|Romen|roman)\s*\{([^{}]*)\}/g, (whole, inner) => {
        const key = String(inner).trim();
        const lower = /roman/.test(whole);
        const table = lower ? ROMAN_LOWER : ROMAN;
        if (table[Number(key)] !== undefined && table[Number(key)] !== '') return table[Number(key)];
        if (key.includes('/')) return key.split('/').map((part) => table[Number(part.trim())] ?? part.trim()).join('/');
        return key;
    });
    // 选项命令的别名：一行 / 两行 / 四行，渲染层统一按选项处理
    text = text.replace(/\\(?:djyoneLineOption|djytwoLineOption|djyfourLineOption)\b/g, '\\djyxx');
    // 原子核：\djyAtomicNucleus{X}{Z}{A} → 同位素记号（数学宏，留在原位翻译）
    text = text.replace(/\\djyAtomicNucleus\s*\{([^{}]*)\}\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,
        (whole, element, z, a) => `{}^{${a}}_{${z}}\\mathrm{${element}}`);
    // —— 其余文本模式 djy 命令（含 djykp 与未知变体）：统一注册表 + 兜底 ——
    text = normalizeCustomCommands(text, { answers });
    // 其他样式里出现的填空线 / 分栏线
    text = text.replace(/\\answerUnderThisLine\b/g, '＿＿＿＿＿＿');
    text = text.replace(/\\tcblower\b/g, '\n\n');
    // 题源前缀：保留内容（去掉命令壳），内容里的罗马数字已在上一步处理
    text = replaceBracedCommand(text, '\\questionSource', (inner) => `（${inner.trim()}）`);
    text = text.replace(/\\CJKunderdot\s*\{([^{}]*)\}/g, '$1');
    // \raisebox{2pt}[h][d]{内容}：只去掉命令与前面的长度参数，**保留内容**
    text = text.replace(/\\raisebox\s*\{[^{}]*\}\s*(\[[^{}]*\]\s*)?(\[[^{}]*\]\s*)?/g, '');
    // 字号/排版开关与长度设置：阅读视图里没有意义，直接去掉
    text = text.replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b\s*/g, '');
    text = text.replace(/\\setlength\s*\{[^{}]*\}\s*\{[^{}]*\}/g, '');
    text = text.replace(/\\(?:emergencystretch|tabcolsep|arraycolsep)\b\s*=?\s*[^\\\s]*/g, '');

    // —— 选项与列表 ——
    text = convertOptions(text);
    text = convertEnumerate(text);

    // —— 图：占位符**带编号**，与题卡里缩略图的「图 1 / 图 2」对应 ——
    // （题卡里把图渲染成图片，真版式仍由 xelatex 负责）
    /**
     * 分栏与居中环境：题卡是**单栏阅读视图**，所以把它们"拆开"，内容按顺序流下来。
     *
     * 真实文件里常见这样两栏（一栏文字、一栏图）：
     *   \begin{minipage}[t]{0.74\linewidth}\vspace{0pt} … \end{minipage}\hfill
     *   \begin{minipage}[t]{0.24\linewidth}\vspace{0pt}\begin{center}\includegraphics…\end{center}\end{minipage}
     * 不处理的话，`\begin{minipage}{0.74\linewidth}` 这些会原样显示在题卡里（用户反馈的"渲染错误"）。
     * 处理方式：**去掉环境的壳、保留内容**，并把 `\hfill` 变成换行 → 两栏在单栏里变成上下两块。
     */
    text = text.replace(/\\(begin|end)\{minipage\}(\s*\[[^\]]*\])?(\s*\{[^{}]*\})?/g, () => '');
    text = text.replace(/\\(begin|end)\{(center|flushright|flushleft)\}/g, () => '');
    text = text.replace(/\\hfill\s*/g, '\n\n');
    text = text.replace(/\\vspace\*?\s*\{[^{}]*\}/g, '');
    text = text.replace(/\\(noindent|centering|raggedright|raggedleft)\b\s*/g, '');
    text = text.replace(/\\hspace\*?\s*\{[^{}]*\}/g, '');
    // `\\[4pt]` 这种"换行并留白"：**只在正文**变成换行。
    // 数学段内 `\\` 是 array/cases/vmatrix 的行分隔符，`\\[2pt]` 是带间距的行分隔；
    // 若换成 `\n`，会与行尾原有换行叠成 `\n\n`，把 `$$…$$` 从中间割成两段
    // （PHY-2026-3761 的 vmatrix 曾被劈成两个 block，行分隔符字面泄漏）。
    // KaTeX 原生支持 `\\[2pt]`，数学段内必须原样保留。
    text = outsideMath(text, (chunk) => chunk.replace(/\\\\\s*\[[^\]]*\d[^\]]*\]/g, '\n'));

    // 先把 \[ ... \] / \( ... \) 统一成 $$/$，这样 aligned/array 等数学环境
    // 不会被 outsideMath 当成普通排版环境拆掉。
    text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_whole, inner) => `\n\n$$${inner}$$\n\n`);
    text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_whole, inner) => `$${inner}$`);

    // —— 排版清理（数学之外）：\begin{center} 之类不该出现在题卡里 ——
    text = outsideMath(text, stripLayout);

    // —— 数学定界符统一成 KaTeX 认的形式 ——
    text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_whole, inner) => `\n\n$$${inner}$$\n\n`);
    text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_whole, inner) => `$${inner}$`);

    // —— 换行与剩余命令 ——
    // 正文行尾 `\\` = Markdown 硬换行（转两空格）；数学段内的 `\\` 是矩阵/方程组行分隔符，
    // 必须原样留给 KaTeX，否则 array/cases/vmatrix 的行被拆散。
    text = outsideMath(text, (chunk) => chunk.replace(/\\\\\s*$/gm, '  '));
    text = text.replace(/\\item\b\s*/g, '');
    // djy 命令已在 normalizeCustomCommands 里统一处理（含未知变体兜底），此处不再重复。

    // 收尾：数学之外不应再有花括号或 TeX 命令（宏都已翻译过）。
    // 残留命令统一走 stripResidualCommands：剥离命令名与 […] 参数，保留 {…} 内容。
    text = outsideMath(text, (chunk) => stripResidualCommands(chunk).replace(/[{}]/g, ''));
    // 还原 tag 圈号占位符：display 用 KaTeX 原生 \tag*{\textcircled{n}}，行内退成 \textcircled{n}。
    text = text.replace(/\$\$([\s\S]*?)\$\$/g, (whole, math) => (
        '$$' + math.replace(/\u0002([^{}\u0002\u0003]+)\u0003/g, (_w, n) => `\\tag*{\\textcircled{${n}}}`) + '$$'
    ));
    text = text.replace(/\u0002([^{}\u0002\u0003]+)\u0003/g, (_whole, n) => `\\textcircled{${n}}`);

    // —— 收尾：**逐行去掉行首缩进**、压掉多余空行 ——
    //
    // 行首缩进必须去掉：Markdown 里 4 空格或一个 Tab = **缩进代码块**，
    // 而 gua 片段的行首本来就有制表符。留着的话宿主渲染器会把整段题干当代码块
    // （表现为：框里有复制/换行按钮，`$m$` 原样显示、换行位置也不对）。
    //
    // 行尾的两空格要**保留**：那是 `\\` 对应的硬换行标记。
    text = text
        .split('\n')
        .map((line) => {
            const isEnumerate = /^[ \t]*（[^）]+）\s/.test(line);
            return (isEnumerate ? line : line.replace(/^[ \t]+/, '')).replace(/[ \t]+$/, (trailing) => (trailing === '  ' ? '  ' : ''));
        })
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\n+|\n+$/g, '');
    // 数学定界符边界规范化：行内跨行压平 + display 独占段落（类型 A/B 统一收口）
    return normalizeMathBoundaries(text);
}

/**
 * 片段是否"干净"：`djyproblem` 环境之外没有任何内容。
 *
 * 这是题库的硬规则（用户定的）：片段进库后就是一道题的正文，板块标题之类的
 * 归导出时按分组生成，混在片段里会导致导出重复出现。
 *
 * @param tex 片段。
 * @returns {{ok: boolean, outside: string[]}} 不合规时列出环境外的非空行。
 */
function checkFragment(tex) {
    const text = stripComments(tex);
    const ranges = [];
    const pattern = /\\begin\{djyproblem\}(?:\[[^\]]*\])?[\s\S]*?\\end\{djyproblem\}/g;
    let match;
    while ((match = pattern.exec(text)) !== null) ranges.push([match.index, match.index + match[0].length]);

    const outside = [];
    const lines = text.split('\n');
    let cursor = 0;
    lines.forEach((line) => {
        const start = cursor;
        const end = cursor + line.length;
        cursor = end + 1;
        if (line.trim() === '') return;
        // 这一行是否完全落在某个环境里
        const covered = ranges.some(([from, to]) => start >= from && end <= to);
        if (!covered) outside.push(line.trim());
    });

    return { ok: outside.length === 0 && ranges.length > 0, outside, hasEnvironment: ranges.length > 0 };
}

window.GuaMarkdown = {
    toMarkdown, checkFragment, questionBody, splitArguments, stripComments, outsideMath, stripLayout,
    takeBraced, replaceBracedCommand,
    // 命令统一处理入口（测试与排障用）
    readCommand, normalizeCustomCommands, stripResidualCommands, normalizeMathBoundaries
};
