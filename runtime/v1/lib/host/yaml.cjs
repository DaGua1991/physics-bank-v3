'use strict';

/**
 * meta.yml 的读写：**受控的 YAML 子集**，不引第三方依赖。
 *
 * 为什么手写而不装 `yaml`：本插件的三个同族插件都是零依赖风格，而且 meta.yml 的形状
 * 完全由我们自己定，只需要支持这几种：
 *
 *     key: 标量
 *     key: null
 *     key: [a, b, c]        ← 流式数组（标签、来源、图文件名）
 *     key: '带冒号或 # 的字符串'
 *
 * 刻意**不支持**嵌套对象、块式数组、锚点引用——需要更复杂结构时请改数据结构，
 * 而不是把这里撑成半个 YAML 实现。`dumpMeta` 与 `parseMeta` 互为逆运算（有往返测试）。
 */

/** 需要加引号的标量：含结构字符、首尾空白、看起来像别的类型的，以及空串。 */
const NEEDS_QUOTE = /^[\s]|[\s]$|[:#[\]{},"'&*!|>%@`]|^(null|true|false|yes|no|on|off|~)$|^-?\d+(\.\d+)?$/i;

/** 单引号转义（YAML 里两个单引号表示一个）。 */
function quote(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 写一个标量。
 * @param value 值（字符串 / 数字 / 布尔 / null）。
 * @returns {string} YAML 片段。
 */
/**
 * 双引号写法（**含换行/制表符的值必须走这里**）。
 *
 * 这是个"单行一个字段"的 YAML 子集，值里出现真换行会把文件写成解析不了的样子
 * ——而且这条坏文件会让**整份索引重建**失败（踩过：入库 500 + 同一题反复入库）。
 * 所以把控制字符转义成 `\n` `\r` `\t`，解析侧再还原。
 */
function quoteDouble(text) {
    const escaped = text
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t');
    return `"${escaped}"`;
}

function dumpScalar(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);

    const text = String(value);
    // 含控制字符 → 双引号 + 转义（否则会写出多行，文件直接不可解析）
    if (/[\r\n\t]/.test(text)) return quoteDouble(text);
    if (text === '' || NEEDS_QUOTE.test(text)) return quote(text);
    return text;
}

/**
 * 写一个字符串数组（流式）。
 * @param values 数组。
 * @returns {string} `[a, b]` 或 `[]`。
 */
function dumpArray(values) {
    const items = (Array.isArray(values) ? values : []).filter((item) => item !== null && item !== undefined);
    if (items.length === 0) return '[]';
    return `[${items.map((item) => dumpScalar(item)).join(', ')}]`;
}

/** meta.yml 的字段顺序（固定下来，diff 才稳定）。 */
const FIELD_ORDER = [
    'id', 'board', 'type',
    // 轨道/阶段/难度/种类：先是"这题给谁用、在体系里什么位置"，再是内容标签
    'track', 'stage', 'difficulty', 'kind',
    'tags', 'knowledge',
    'source', 'origin', 'answer', 'analysis', 'answerSource',
    'figs', 'assets', 'review', 'reviewNote', 'created', 'updated'
];

/**
 * 把元数据写成 meta.yml 的文本。
 * @param meta 元数据对象。
 * @returns {string} 以换行结尾的 YAML 文本。
 */
function dumpMeta(meta) {
    const source = meta ?? {};
    const lines = [];
    const keys = [...FIELD_ORDER.filter((key) => key in source), ...Object.keys(source).filter((key) => !FIELD_ORDER.includes(key))];

    for (const key of keys) {
        lines.push(`${key}: ${dumpValue(source[key])}`);
    }
    return `${lines.join('\n')}\n`;
}

/**
 * 写一个值（**流式**，不产生缩进结构）。
 *
 * 支持标量、数组、以及"对象数组"——知识点就是后者：
 * `knowledge: [{id: R1.1.1.1, name: 质点, path: [力学模块, 运动的描述]}]`。
 * 保持一行一个字段：解析器明确拒绝缩进结构（见 parseMeta），所以必须流式。
 *
 * @param value 任意值。
 * @returns {string} 文本。
 */
function dumpValue(value) {
    if (Array.isArray(value)) {
        const items = value.filter((item) => item !== null && item !== undefined);
        return `[${items.map((item) => dumpValue(item)).join(', ')}]`;
    }
    if (value !== null && typeof value === 'object') {
        const parts = Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .map((key) => `${key}: ${dumpValue(value[key])}`);
        return `{${parts.join(', ')}}`;
    }
    return dumpScalar(value);
}

/** 去掉值两侧的单引号并还原转义。 */
function unquote(text) {
    const trimmed = text.trim();
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed;
}

/**
 * 解析一个标量。
 * @param text 值的原始文本。
 * @returns {string|number|boolean|null}
 */
/** 解析双引号字符串（还原 `\\n` `\\r` `\\t` `\\"` `\\\\`）。 */
function unquoteDouble(text) {
    const inner = text.trim().slice(1, -1);
    let out = '';
    for (let i = 0; i < inner.length; i += 1) {
        const char = inner[i];
        if (char !== '\\') {
            out += char;
            continue;
        }
        const next = inner[i + 1];
        i += 1;
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === '"') out += '"';
        else if (next === '\\') out += '\\';
        else out += `\\${next ?? ''}`;
    }
    return out;
}

function parseScalar(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) return unquoteDouble(trimmed);
    if (trimmed.startsWith("'")) return unquote(trimmed);
    if (trimmed === '' || trimmed === '~' || /^null$/i.test(trimmed)) return null;
    if (/^(true|yes|on)$/i.test(trimmed)) return true;
    if (/^(false|no|off)$/i.test(trimmed)) return false;
    // 只把"看起来就是数字"的还原成数字（meta 里其实不需要数字，但别把 '2026' 变成 2026）
    if (/^-?\d+$/.test(trimmed)) {
        const asNumber = Number(trimmed);
        return String(asNumber) === trimmed ? asNumber : trimmed;
    }
    return trimmed;
}

/** 解析流式数组 `[a, b, 'c, d']`（按引号切分，不在引号内的逗号才算分隔符）。 */
/**
 * 在**引号之外、括号深度为 0** 的地方按分隔符切分。
 * @param text 括号内的文本。
 * @param separator 分隔符（`,` 或 `:`）。
 * @returns {string[]} 片段。
 */
function splitTop(text, separator) {
    const parts = [];
    let current = '';
    let quoted = false;
    let quoteChar = '';
    let depth = 0;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        // 单引号与双引号都算"引号内"（双引号里还会出现转义的 \" ）
        if (char === "'" || char === '"') {
            if (quoted && char === quoteChar && text[index - 1] !== '\\') {
                // YAML 的单引号里两个连续单引号表示一个
                if (quoteChar === "'" && text[index + 1] === "'") {
                    current += "''";
                    index += 1;
                    continue;
                }
                quoted = false;
                quoteChar = '';
                current += char;
                continue;
            }
            if (!quoted) {
                quoted = true;
                quoteChar = char;
            }
            current += char;
            continue;
        }
        if (!quoted && (char === '[' || char === '{')) depth += 1;
        if (!quoted && (char === ']' || char === '}')) depth -= 1;
        if (!quoted && depth === 0 && char === separator) {
            parts.push(current);
            current = '';
            continue;
        }
        current += char;
    }
    parts.push(current);
    return parts;
}

/**
 * 解析一个值：标量、数组、或"对象数组"（知识点）。
 * @param text 值的原始文本。
 * @returns {any} 解析结果。
 */
function parseValue(text) {
    const trimmed = String(text ?? '').trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1);
        if (inner.trim() === '') return [];
        return splitTop(inner, ',').filter((part) => part.trim() !== '').map((part) => parseValue(part));
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        const inner = trimmed.slice(1, -1);
        if (inner.trim() === '') return {};
        const result = {};
        for (const part of splitTop(inner, ',')) {
            if (part.trim() === '') continue;
            const [key, ...rest] = splitTop(part, ':');
            const name = String(key ?? '').trim();
            if (name === '') continue;
            result[name] = parseValue(rest.join(':'));
        }
        return result;
    }
    return parseScalar(trimmed);
}

function parseArray(text) {
    const parsed = parseValue(text);
    return Array.isArray(parsed) ? parsed : [];
}

/**
 * 解析 meta.yml。
 * @param text YAML 文本。
 * @returns {object} 元数据（未知行忽略；损坏的行抛出，免得写出坏索引）。
 */
function parseMeta(text) {
    const result = {};
    const lines = String(text ?? '').split(/\r?\n/);

    for (const raw of lines) {
        const line = raw.replace(/\s+$/, '');
        if (line.trim() === '' || line.trim().startsWith('#')) continue;
        // 缩进行属于更复杂的结构，这个子集不支持——明确报错，别猜
        if (/^\s/.test(line)) throw new Error(`meta.yml 不支持缩进结构：${line}`);

        const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
        if (match === null) throw new Error(`meta.yml 有无法解析的行：${line}`);

        const [, key, rest] = match;
        // 数组与"对象数组"都交给 parseValue；标量仍是标量
        result[key] = /^[\[{]/.test(rest.trim()) ? parseValue(rest) : parseScalar(rest);
    }
    return result;
}

module.exports = { dumpMeta, parseMeta, dumpScalar, dumpArray, dumpValue, parseScalar, parseArray, parseValue, FIELD_ORDER };
