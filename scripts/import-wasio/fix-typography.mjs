#!/usr/bin/env node
/**
 * 用外部模型逐题判定「物理符号正斜体 / gua tex 规范」并输出精确替换清单。
 *
 * 说明（2026-12-30 需求）：
 *   - 正斜体属「认知判断」，必须由模型逐题判断，不得用脚本正则猜；
 *   - 修复写法完全按 gua tex 规范（\dw、\md、\bm、\text、\djyRoman、\circled …）；
 *   - 本脚本只做机械活：把题面送给模型、校验 old 出现且唯一、顺序套用、落盘清单。
 *
 * 用法：
 *   node scripts/import-wasio/fix-typography.mjs --paper 16798af6 [--only 2,3] [--force]
 *
 * 输入：docs/wasio-import/stage/<slug>/<no>/q.tex
 * 输出：docs/wasio-import/edits/<slug>/<no>.json  （{no, model, edits:[{old,new,reason}], attempts}）
 *       docs/wasio-import/edits/<slug>/report.json
 * 之后 run.mjs（shadow / write / repair）会自动把该清单套用到生成的 q.tex 上。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const next = argv[i + 1];
            if (next !== undefined && !next.startsWith('--')) { out[key] = next; i += 1; }
            else out[key] = true;
        }
    }
    return out;
}
const args = parseArgs(process.argv.slice(2));
const PAPER = String(args.paper ?? '');
if (!PAPER) { console.error('缺少 --paper <slug>'); process.exit(2); }
const ONLY = args.only ? new Set(String(args.only).split(',').map((s) => s.trim()).filter(Boolean)) : null;
const FORCE = args.force === true || args.force === '1';
const AUDIT = args.audit === true || args.audit === '1';

const STAGE_DIR = path.join(ROOT, 'docs/wasio-import/stage', PAPER);
const EDITS_DIR = path.join(ROOT, 'docs/wasio-import/edits', PAPER);
const MODEL = process.env.WASIO_TYPO_MODEL || 'deepseek-chat';
const KEY_FILE = process.env.PB3_MODEL_KEY_FILE || path.join((process.env.HOME || process.env.USERPROFILE || ''), '.config', 'keyanke', 'deepseek.key');
const ENDPOINT = process.env.WASIO_TYPO_ENDPOINT || 'https://api.deepseek.com/chat/completions';
const CONCURRENCY = Number(process.env.WASIO_TYPO_CONCURRENCY || 4);

function apiKey() {
    if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
    return fs.readFileSync(KEY_FILE, 'utf8').trim();
}

/* ------------------------------------------------------------------ */
/* gua tex 规范摘要（出处：gua-learningplan-organizer/references/custom_commands.md §4、
 *   gua-docx-pipeline/references/step1-3-input.md §3a、gua-physics-solver/references/03-formula-units.md） */
/* ------------------------------------------------------------------ */
const RULES = `【gua 物理符号排版规范（必须遵守）】
1. 物理量斜体：物理量、变量、坐标、点、轴、角度（m、F、v_0、x_1、O、A、B、x、y、\\theta、\\omega、\\mu、R、g、h、e、a …）一律放进数学模式斜体。题干/答案/解析正文里裸写的物理量字母必须包成 $...$（例："半径为 R 的球" → "半径为 $R$ 的球"；"质量为m" → "质量为 $m$"）；物理量与中文之间保留空格风格与原题一致。
2. 单位正体：数字与单位之间用细空格；优先用 gua 单位宏 \\dw{...}（定义 = \\,\\mathrm{...}），如 $10\\dw{m/s^2}$、$5\\dw{kg}$、$1.5\\dw{s}$；已有 \\,\\mathrm{...} 写法可保留。不得写斜体单位（$10m/s$ 错）、不得裸写无数学模式的带单位数字（10m 错）。
3. 正体下标：说明性/文字下标用 \\mathrm{}（如 $E_{\\mathrm{eff}}$、$\\omega_{0\\mathrm{min}}$、$f_{\\max}$）；中文下标用 \\text{}（如 $T_{\\text{月}}$、$a_{\\text{向}}$）。数学模式内不得裸写汉字。
4. 微分 d 正体：用 gua 宏 \\md（如 $\\md x$、$\\md I_A$、$\\md t$），不要把 d 写成斜体（$dx$、$dv/dt$ 错）；已有 \\mathrm{d} 可保留或改 \\md。
5. 矢量/向量一律 \\bm{}（如 $\\bm{v}$、$\\bm{F}$、$\\bm{e}_x$）；禁止 \\vec{}、\\overrightarrow{}。
6. 函数名用标准命令：\\sin \\cos \\tan \\cot \\arcsin \\arccos \\arctan \\ln \\lg \\log \\exp；不得写 \\mathrm{sin} 或斜体 sin。
7. 仪器/开关/元件符号正体：电压表 V、电流表 A、灵敏电流计 G、开关 S 等写作 $\\mathrm{V}_1$、$\\mathrm{A}$、$\\mathrm{S}$、$\\mathrm{G}$；但它们作物理量（体积 V、功 W、面积 S 等）时按物理量用斜体。
8. 度/温度/乘除/区间：$37^\\circ$（或 \\degree）、摄氏 $^\\circ\\mathrm{C}$（或 \\oC）、乘号 $\\times$、除号 $\\div$、区间 $\\sim$；不得在文本模式裸写 × ÷ °。
9. 罗马数字与圈码禁止裸 Unicode：Ⅰ/Ⅱ（U+2160…）改用 \\djyRoman{1}/\\djyRoman{2}（如 情形Ⅰ → 情形\\djyRoman{1}、Ⅰ．→ \\djyRoman{1}．）；①②③（U+2460…）改用 \\circled{1}。这些字形在当前字体栈下会静默丢失。
10. 自然常数 e / 虚数单位 i 正体（\\me、\\mi）；圆周率 $\\pi$。
11. 物理量符号的下标若为变量符号（如 $x_i$、$v_c$）保持斜体；若为说明文字/编号（min、max、eff、A 轴、B 盘等轴/物编号）统一用正体 \\mathrm{} 或 \\text{}（中文）。同一题内保持一致。

【硬性约束】
- 只做符号正斜体、单位、命令写法规范化所需的替换；不改变题目内容、数值、公式含义、文字措辞，不改写、不省略、不归纳。
- 不改动 \\begin{djyproblem}[...] 的来源标签、不改动 fig 块（% >>> physics-bank figs:end … % <<< physics-bank figs:end 内 \\includegraphics）、不改动 \\begin{enumerate}/\\begin{itemize} 结构、不改动 \\tag{} 编号。
- 保留 original 中的标点与空格风格（例如全角逗号不改成半角）；"图(a)" 这类子图标签保持原样，不要塞进数学模式。
- 每一条替换的 old 必须是【原文的逐字子串】（含空格/标点完全一致），且在全文唯一出现；若同一子串出现多次，请带足够上下文使其唯一。new 为替换后的子串。替换之间不得重叠。
- 只输出需要改的地方；已经规范的写法不要动。

【输出格式】只输出一个 JSON 对象（不要 Markdown 代码块、不要解释）：
{"edits":[{"old":"原文精确子串","new":"替换后子串","reason":"斜体/单位/下标/微分/矢量/函数/仪器/罗马数字/圈码…"}, ...]}
如果没有需要修改的地方：{"edits":[]}`;

/* ------------------------------------------------------------------ */
/* 校验 + 应用                                                          */
/* ------------------------------------------------------------------ */
function applyEdits(tex, edits) {
    let out = tex;
    const failures = [];
    const applied = [];
    for (const e of edits) {
        const old = String(e?.old ?? '');
        const neu = String(e?.new ?? '');
        if (old === '') { failures.push({ old, reason: 'old 为空' }); continue; }
        if (old === neu) continue;
        const first = out.indexOf(old);
        if (first < 0) { failures.push({ old: old.slice(0, 60), reason: 'old 在文本中找不到' }); continue; }
        const second = out.indexOf(old, first + 1);
        if (second >= 0) { failures.push({ old: old.slice(0, 60), reason: 'old 出现多次（不唯一）' }); continue; }
        out = out.slice(0, first) + neu + out.slice(first + old.length);
        applied.push(e);
    }
    return { out, failures, applied };
}

/** 基础体检：$ 成对、花括号平衡、无 $$、无裸 Unicode 罗马数字/圈码。 */
function sanity(tex) {
    const issues = [];
    const noEsc = tex.replace(/\\[$\\]/g, '');
    const dollars = (noEsc.match(/\$/g) ?? []).length;
    if (dollars % 2 !== 0) issues.push(`$ 数量为奇数（${dollars}）`);
    if (noEsc.includes('$$')) issues.push('出现 $$');
    let depth = 0;
    for (let i = 0; i < tex.length; i += 1) {
        const c = tex[i];
        if (c === '\\') { i += 1; continue; }
        if (c === '{') depth += 1;
        else if (c === '}') { depth -= 1; if (depth < 0) break; }
    }
    if (depth !== 0) issues.push(`花括号不平衡（${depth}）`);
    const risky = [];
    for (let i = 0; i < tex.length; i += 1) {
        const cp = tex.codePointAt(i);
        if ((cp >= 0x2160 && cp <= 0x217f) || (cp >= 0x2460 && cp <= 0x24ff)) risky.push(tex[i]);
    }
    return { issues, risky: [...new Set(risky)] };
}

async function callModel(messages, signal) {
    const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey()}` },
        body: JSON.stringify({
            model: MODEL,
            messages,
            temperature: 0,
            max_tokens: 8000,
            response_format: { type: 'json_object' }
        }),
        signal
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text);
    return {
        content: json.choices?.[0]?.message?.content ?? '',
        usage: json.usage ?? null,
        model: json.model ?? MODEL
    };
}

function parseEdits(content) {
    let s = String(content ?? '').trim();
    if (s.startsWith('```')) s = s.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    const obj = JSON.parse(s.slice(start, end + 1));
    if (!Array.isArray(obj.edits)) throw new Error('缺少 edits 数组');
    return obj.edits;
}

async function fixOne(no, original) {
    const editsPath = path.join(EDITS_DIR, `${no}.json`);
    if (!FORCE && fs.existsSync(editsPath)) {
        return { no, skipped: true, edits: JSON.parse(fs.readFileSync(editsPath, 'utf8')).edits };
    }
    let current = original;
    const allApplied = [];
    let lastContent = '';
    let modelUsed = MODEL;
    const tokens = { prompt: 0, completion: 0 };
    let riskyRounds = 0;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
        const userText = attempt === 1
            ? `下面是一道物理题导入题库所用的完整 q.tex。请按规范逐处检查并给出精确替换清单。\n\n【q.tex 开始】\n${current}\n【q.tex 结束】`
            : `上一轮你给出的替换清单中，以下替换未通过校验（old 找不到/不唯一）。下面是【当前最新文本】，请针对仍未修复的地方重新给出一份完整的替换清单（只列当前文本中还需要改的）。\n校验失败：\n${lastContent}\n\n【q.tex 开始】\n${current}\n【q.tex 结束】`;
        const messages = [
            { role: 'system', content: RULES },
            { role: 'user', content: userText }
        ];
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 180000);
        let result;
        try {
            result = await callModel(messages, controller.signal);
        } finally {
            clearTimeout(timer);
        }
        modelUsed = result.model;
        tokens.prompt += result.usage?.prompt_tokens ?? 0;
        tokens.completion += result.usage?.completion_tokens ?? 0;
        let edits;
        try {
            edits = parseEdits(result.content);
        } catch (err) {
            lastContent = `（模型输出不是合法 JSON：${String(err.message).slice(0, 160)}）`;
            continue;
        }
        const { out, failures, applied } = applyEdits(current, edits);
        current = out;
        allApplied.push(...applied);
        if (failures.length === 0) {
            // 没有失败项，但仍有裸 Unicode 罗马数字/圈码 → 再给一轮，点名具体行
            const check = sanity(current);
            if (check.risky.length > 0 && riskyRounds < 2) {
                riskyRounds += 1;
                const badLines = current.split('\n').filter((l) => /[\u2160-\u217f\u2460-\u24ff]/.test(l));
                lastContent = `以下行仍含禁止裸用的 Unicode 罗马数字/圈码字符（${check.risky.join(' ')}），在当前字体栈下会静默丢字，必须改为 \\djyRoman{n} / \\circled{n}：\n${badLines.map((l, i) => `${i + 1}. ${l.trim().slice(0, 80)}`).join('\n')}`;
                continue;
            }
            break;
        }
        lastContent = failures.map((f, i) => `${i + 1}. old=${JSON.stringify(f.old)} → ${f.reason}`).join('\n');
    }
    const record = {
        no,
        model: modelUsed,
        generatedAt: new Date().toISOString(),
        edits: allApplied,
        tokens
    };
    fs.mkdirSync(EDITS_DIR, { recursive: true });
    fs.writeFileSync(editsPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    // 把修订结果写回影子稿（便于人工核对/重跑 repair 时对照；run.mjs 重新生成时会再套一遍清单）
    const stageTex = path.join(STAGE_DIR, no, 'q.tex');
    if (fs.existsSync(stageTex)) fs.writeFileSync(stageTex, current, 'utf8');
    return { no, edits: allApplied, sanity: sanity(current), tokens };
}


/* ------------------------------------------------------------------ */
/* 第二轮：模型复查（机器只列可疑候选，判断仍由模型做）                     */
/* ------------------------------------------------------------------ */
const AUDIT_SYSTEM = `${RULES}

【本轮任务（复查轮）】
这道题的 q.tex 已经做过一轮正斜体修订。请做第二轮复查，只输出【当前文本】中仍需修改的额外替换：
1. 中文下标必须写成 \\text{汉字}（如 $N_{\\text{地}}$、$E_{\\text{离}}$），绝对不要用 \\mathrm{汉字}（\\mathrm 不认汉字）；
2. 检查是否还有漏网的裸写物理量（正文里的 m、R、h、e、f、N、v、θ、α 等）、漏改的单位写法（\\dw{...}）、未转正的微分 d（用 \\md）、\\mathrm{sin}/\\mathrm{cos} 等函数、\\vec/\\overrightarrow/\\boldsymbol（改用 \\bm）、仪器符号正体与说明性下标；
3. 不要做内容层面的"纠错"：不得改动题目数值、公式中的字母与上下标含义（疑似原书笔误只写进 notes 数组，不要放进 edits）；
4. 已经规范的写法不要动，没有需要改的就返回 {"edits":[],"notes":[]}。`;

/** 机械筛查：只给模型提示候选片段（可能误报，由模型判断）。 */
function auditHints(tex) {
    const hints = [];
    const runs = [];
    // 行内 $…$ 与行间 \[…\] 片段（不处理嵌套，仅作候选提示）
    const reMath = /\$([^$\n]+)\$|\\\[([\s\S]*?)\\\]/g;
    let m;
    while ((m = reMath.exec(tex)) !== null) {
        const seg = m[1] ?? m[2] ?? '';
        const noText = seg.replace(/\\text\s*\{[^{}]*\}/g, '');
        if (/[\u4e00-\u9fff]/.test(noText)) {
            const mm = /[\u4e00-\u9fff]+/.exec(noText);
            const ctx = tex.slice(Math.max(0, m.index - 18), Math.min(tex.length, m.index + m[0].length + 18)).replace(/\n/g, ' ');
            hints.push(`数学模式内有裸汉字「${mm[0]}」：…${ctx}…`);
        }
        if (/\\mathrm\s*\{[^{}]*[\u4e00-\u9fff]/.test(seg)) {
            const ctx = tex.slice(Math.max(0, m.index - 18), Math.min(tex.length, m.index + m[0].length + 18)).replace(/\n/g, ' ');
            hints.push(`\\mathrm{汉字} 写法：…${ctx}…`);
        }
        if (/\\(?:vec|overrightarrow|boldsymbol)\b/.test(seg)) hints.push(`矢量旧写法：${seg.slice(0, 50)}`);
        if (/\\mathrm\s*\{\s*(sin|cos|tan|cot|ln|lg|log|exp|arcsin|arccos|arctan)\s*\}/.test(seg)) hints.push(`\\mathrm{函数}：${seg.slice(0, 50)}`);
    }
    if (/[×÷][^$]*$/m.test(tex) && /[×÷]/.test(tex.replace(/\$[^$]*\$/g, ''))) hints.push('正文（数学模式外）出现 × 或 ÷');
    if (/°|℃/.test(tex.replace(/\$[^$]*\$/g, ''))) hints.push('正文（数学模式外）出现 ° 或 ℃');
    // 数学模式外的裸拉丁字母
    let plain = tex.replace(/\$[^$]*\$/g, ' ').replace(/\\\[[\s\S]*?\\\]/g, ' ');
    plain = plain.replace(/%.*$/gm, ' ').replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, ' ').replace(/\\[{}]/g, ' ').replace(/[{}]/g, ' ');
    plain = plain.replace(/\\begin\{[^}]*\}|\\end\{[^}]*\}/g, ' ');
    const bare = new Map();
    for (const line of plain.split('\n')) {
        const toks = line.match(/(?<![A-Za-z])[A-Za-z]{1,4}(?![A-Za-z])/g) ?? [];
        for (const t of toks) {
            if (['djyproblem', 'flushright', 'enumerate', 'itemize', 'item', 'fig', 'jpg', 'png', 'tabular', 'IPhO', 'ccccc'].includes(t)) continue;
            if (!bare.has(t)) bare.set(t, line.trim().slice(0, 40));
        }
    }
    if (bare.size > 0) hints.push(`数学模式外疑似裸写拉丁符号：${[...bare.entries()].map(([k, v]) => `${k}（…${v}…）`).join('；').slice(0, 600)}`);
    return hints;
}

async function auditOne(no) {
    const stageTex = path.join(STAGE_DIR, no, 'q.tex');
    const original = fs.readFileSync(stageTex, 'utf8');
    const editsPath = path.join(EDITS_DIR, `${no}.json`);
    const record = fs.existsSync(editsPath)
        ? JSON.parse(fs.readFileSync(editsPath, 'utf8'))
        : { no, model: MODEL, generatedAt: new Date().toISOString(), edits: [], tokens: { prompt: 0, completion: 0 } };
    if (record.auditedAt && !FORCE) return { no, skipped: true, edits: record.edits };
    let current = original;
    const added = [];
    let lastContent = '';
    const hints = auditHints(current);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
        const hintBlock = hints.length > 0 ? `\n机器筛查的候选提示（可能误报，请自行判断）：\n- ${hints.join('\n- ')}\n` : '';
        const retryBlock = attempt === 1 ? '' : `\n上一轮以下替换未通过校验，请重新输出当前文本中仍需修改的清单：\n${lastContent}\n`;
        const userText = `下面是已做过一轮正斜体修订的 q.tex。${hintBlock}${retryBlock}\n【q.tex 开始】\n${current}\n【q.tex 结束】`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 180000);
        let result;
        try {
            result = await callModel([{ role: 'system', content: AUDIT_SYSTEM }, { role: 'user', content: userText }], controller.signal);
        } finally { clearTimeout(timer); }
        record.tokens = record.tokens ?? { prompt: 0, completion: 0 };
        record.tokens.prompt += result.usage?.prompt_tokens ?? 0;
        record.tokens.completion += result.usage?.completion_tokens ?? 0;
        let edits;
        try {
            const raw = String(result.content ?? '').trim().replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '');
            const obj = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
            edits = Array.isArray(obj.edits) ? obj.edits : [];
            if (Array.isArray(obj.notes)) record.notes = [...(record.notes ?? []), ...obj.notes.map(String)];
        } catch (err) {
            lastContent = `（模型输出不是合法 JSON：${String(err.message).slice(0, 160)}）`;
            continue;
        }
        const { out, failures, applied } = applyEdits(current, edits);
        current = out;
        added.push(...applied);
        if (failures.length === 0) break;
        lastContent = failures.map((f, i) => `${i + 1}. old=${JSON.stringify(f.old)} → ${f.reason}`).join('\n');
    }
    record.edits = [...(record.edits ?? []), ...added];
    record.auditedAt = new Date().toISOString();
    fs.writeFileSync(editsPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    fs.writeFileSync(stageTex, current, 'utf8');
    return { no, edits: added, sanity: sanity(current), notes: record.notes ?? [] };
}

async function auditMain() {
    const dirs = fs.readdirSync(STAGE_DIR).filter((d) => /^\d+$/.test(d)).sort((a, b) => Number(a) - Number(b));
    const target = ONLY ? dirs.filter((d) => ONLY.has(d)) : dirs;
    const results = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, target.length) }, async () => {
        while (cursor < target.length) {
            const no = target[cursor]; cursor += 1;
            try {
                const r = await auditOne(no);
                results.push(r);
                console.log(`[audit] 第 ${no} 题：补 ${r.edits?.length ?? 0} 处${r.sanity?.issues?.length ? ` ⚠ ${r.sanity.issues.join('; ')}` : ''}${r.sanity?.risky?.length ? ` ⚠ 高危字符 ${r.sanity.risky.join('')}` : ''}${r.notes?.length ? ` notes=${r.notes.length}` : ''}`);
            } catch (err) { console.error(`[audit] 第 ${no} 题失败：${err.message}`); results.push({ no, error: err.message }); }
        }
    }));
    const total = results.reduce((s, r) => s + (r.edits?.length ?? 0), 0);
    console.log(`[audit] 完成：${results.length} 题，补充 ${total} 处`);
}

/* ------------------------------------------------------------------ */
async function main() {
    if (AUDIT) { await auditMain(); return; }
    const dirs = fs.readdirSync(STAGE_DIR).filter((d) => /^\d+$/.test(d)).sort((a, b) => Number(a) - Number(b));
    const target = ONLY ? dirs.filter((d) => ONLY.has(d)) : dirs;
    fs.mkdirSync(EDITS_DIR, { recursive: true });
    const results = [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, target.length) }, async () => {
        while (cursor < target.length) {
            const no = target[cursor];
            cursor += 1;
            const original = fs.readFileSync(path.join(STAGE_DIR, no, 'q.tex'), 'utf8');
            try {
                const r = await fixOne(no, original);
                results.push(r);
                const n = r.edits?.length ?? 0;
                console.log(`[typo] 第 ${no} 题：${r.skipped ? '跳过（已有清单，--force 可重跑）' : `改 ${n} 处`}${r.sanity?.issues?.length ? ` ⚠ ${r.sanity.issues.join('; ')}` : ''}${r.sanity?.risky?.length ? ` ⚠ 仍含高危字符 ${r.sanity.risky.join('')}` : ''}`);
            } catch (err) {
                console.error(`[typo] 第 ${no} 题失败：${err.message}`);
                results.push({ no, error: err.message });
            }
        }
    });
    await Promise.all(workers);
    results.sort((a, b) => Number(a.no) - Number(b.no));
    const summary = {
        paper: PAPER,
        model: MODEL,
        generatedAt: new Date().toISOString(),
        questions: results.map((r) => ({
            no: r.no, error: r.error ?? null, edits: r.edits?.length ?? 0,
            tokens: r.tokens ?? null, sanity: r.sanity ?? null
        }))
    };
    fs.writeFileSync(path.join(EDITS_DIR, 'report.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    const totalEdits = results.reduce((s, r) => s + (r.edits?.length ?? 0), 0);
    const errs = results.filter((r) => r.error);
    console.log(`[typo] 完成：${results.length} 题，共 ${totalEdits} 处替换，失败 ${errs.length} 题`);
}
main().catch((e) => { console.error(e); process.exit(1); });
