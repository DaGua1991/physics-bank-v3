'use strict';

/** 从已经定稿的 q.tex 中抽取答案/解析（用于入库时补 meta.yml，以及精修打开时预填）。 */

function findBraceArg(text, command) {
    const marker = command + '{';
    const at = String(text).indexOf(marker);
    if (at < 0) return null;
    let i = at + marker.length;
    let depth = 1;
    const start = i;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(start, i);
        }
        i += 1;
    }
    return null;
}

function findEnv(text, name) {
    const begin = `\\begin{${name}}`;
    const end = `\\end{${name}}`;
    const start = String(text).indexOf(begin);
    if (start < 0) return null;
    const bodyStart = start + begin.length;
    const finish = text.indexOf(end, bodyStart);
    if (finish < 0) return null;
    return text.slice(bodyStart, finish);
}

function clean(value) {
    return String(value ?? '').replace(/^\s+|\s+$/g, '').replace(/^["']|["']$/g, '').trim();
}

function isPlaceholder(value) {
    return value === '' || /^(?:答案|解析|略)$/.test(value);
}

function extractQtexAnswers(tex) {
    const text = String(tex ?? '');
    const choice = findBraceArg(text, '\\djykh');
    const da = findBraceArg(text, '\\djyda');
    const jiexi = findEnv(text, 'djyjiexi');
    const answer = [choice, da].map(clean).find((value) => !isPlaceholder(value)) ?? '';
    const analysis = clean(jiexi ?? '');
    return { answer, analysis, choice: clean(choice ?? ''), da: clean(da ?? '') };
}

module.exports = { extractQtexAnswers, findBraceArg, findEnv };
