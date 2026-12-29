/** 从 q.tex 中抽取答案/解析；与 v1 的 qtex-answers.cjs 保持同一规则。 */
export function findBraceArg(text, command) {
    const marker = `${command}{`;
    const at = String(text).indexOf(marker);
    if (at < 0) return null;
    let i = at + marker.length;
    let depth = 1;
    const start = i;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') { depth -= 1; if (depth === 0) return text.slice(start, i); }
        i += 1;
    }
    return null;
}
export function findEnv(text, name) {
    const begin = `\\begin{${name}}`; const end = `\\end{${name}}`;
    const start = String(text).indexOf(begin); if (start < 0) return null;
    const bodyStart = start + begin.length; const finish = text.indexOf(end, bodyStart);
    return finish < 0 ? null : text.slice(bodyStart, finish);
}
function clean(value) { return String(value ?? '').trim().replace(/^["']|["']$/g, '').trim(); }
export function extractQtexAnswers(tex) {
    const text = String(tex ?? '');
    const choice = findBraceArg(text, '\\djykh');
    const da = findBraceArg(text, '\\djyda');
    const jiexi = findEnv(text, 'djyjiexi');
    const answer = [choice, da].map(clean).find((value) => value !== '' && !/^(?:答案|解析|略)$/.test(value)) ?? '';
    return { answer, analysis: clean(jiexi ?? ''), choice: clean(choice ?? ''), da: clean(da ?? '') };
}
