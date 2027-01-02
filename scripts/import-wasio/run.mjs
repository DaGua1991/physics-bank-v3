#!/usr/bin/env node
/**
 * Wasio 题库 → physics-bank v3 导入执行器（先影子、后写库）
 *
 * 用法：
 *   node scripts/import-wasio/run.mjs --paper 16798af6 --mode shadow --img-offset 4
 *   node scripts/import-wasio/run.mjs --paper 16798af6 --mode write  --img-offset 4
 *   node scripts/import-wasio/run.mjs --paper 16798af6 --mode repair --img-offset 4  # 原地修复已入库题目（id 不变）
 *
 * 选项：--limit N 只处理前 N 题；--bank <dir> 指定题库根；--mirror <dir> 指定镜像根；
 *       --img-offset N 图片引用前移校正量（源号 r → 实际 r−N，模本卷图片总数）。
 *       --img-map <json> 显式逐题图片映射表（引用编号错乱、不能靠固定偏移时用；见 docs/wasio-import/img-map-*.json）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as lib from './lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);
const HOST = path.join(ROOT, 'runtime/v1/lib/host');
const { layout } = require(path.join(HOST, 'paths.cjs'));
const { formatGuatex } = require(path.join(HOST, 'tex-format.cjs'));
const { repairQtexText, checkText } = require(path.join(HOST, 'qtex-spec.cjs'));
const { checkFragment } = require(path.join(HOST, 'fragment.cjs'));
const { extractQtexAnswers } = require(path.join(HOST, 'qtex-answers.cjs'));
const { itemContentFingerprint, commit } = require(path.join(HOST, 'commit.cjs'));
const { parseMeta, dumpMeta } = require(path.join(HOST, 'yaml.cjs'));
const { rebuildIndex, ensureIndex } = require(path.join(HOST, 'indexer.cjs'));
const texImport = require(path.join(HOST, 'tex-import.cjs'));

/* ---------------- 参数 ---------------- */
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
const MODE = String(args.mode ?? 'shadow');
const MIRROR = path.resolve(String(args.mirror ?? path.join((process.env.HOME || process.env.USERPROFILE || ''), 'Documents', 'wasio-mirror')));
const BANK = path.resolve(String(args.bank ?? path.join((process.env.HOME || process.env.USERPROFILE || ''), 'Documents', '物理题库', 'physics-bank')));
const LIMIT = args.limit ? Number(args.limit) : null;

const PAPER_SLUG = String(args.paper ?? '');
if (!PAPER_SLUG) {
    console.error('缺少 --paper <slug>');
    process.exit(2);
}
if (!['shadow', 'write', 'repair'].includes(MODE)) {
    console.error('--mode 只能是 shadow / write / repair');
    process.exit(2);
}

const DATA_DIR = path.join(MIRROR, 'problems/data');
const papersIndex = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'papers.json'), 'utf8'));
const paperMeta = papersIndex.papers.find((p) => p.slug === PAPER_SLUG);
if (!paperMeta) {
    console.error(`papers.json 中找不到 slug=${PAPER_SLUG}`);
    process.exit(2);
}
const paper = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'papers', `${PAPER_SLUG}.json`), 'utf8'));

/** 图片引用偏移校正（上游 md 的图片编号系统性前移，见 lib.remapImageSrc 注释）。 */
const IMG_OFFSET = args['img-offset'] !== undefined ? Number(args['img-offset']) : 0;
const IMAGES_DIR = path.join(DATA_DIR, 'images', PAPER_SLUG);
const IMG_TOTAL = args['img-total'] !== undefined
    ? Number(args['img-total'])
    : (fs.existsSync(IMAGES_DIR) ? fs.readdirSync(IMAGES_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).length : null);
function mapSrc(src) {
    return lib.remapImageSrc(src, IMG_OFFSET, IMG_TOTAL);
}
/** 显式逐题图片映射表（--img-map）：上游引用编号错乱无法用固定偏移时，按目视核对表装配图片。 */
let IMG_MAP = null;
if (args['img-map']) {
    const mp = path.isAbsolute(args['img-map']) ? args['img-map'] : path.join(ROOT, args['img-map']);
    IMG_MAP = JSON.parse(fs.readFileSync(mp, 'utf8')).questions ?? {};
}
const IMAGE_FILE_BY_NUM = new Map();
if (fs.existsSync(IMAGES_DIR)) {
    for (const f of fs.readdirSync(IMAGES_DIR)) {
        const m = /-(\d+)\.[A-Za-z0-9]+$/.exec(f);
        if (m) IMAGE_FILE_BY_NUM.set(Number(m[1]), f);
    }
}
function imagePathByNum(n) {
    const f = IMAGE_FILE_BY_NUM.get(Number(n));
    return f ? path.join(IMAGES_DIR, f) : null;
}

const IMPORT_DIR = path.join(ROOT, 'docs/wasio-import');
const STAGE_DIR = path.join(IMPORT_DIR, 'stage', PAPER_SLUG);
const EDITS_DIR = path.join(IMPORT_DIR, 'edits', PAPER_SLUG);
const WORK_DIR = path.join(IMPORT_DIR, '_work');
const BACKUP_DIR = path.join(ROOT, 'docs/backups/20261230-wasio-import');

const prettyName = lib.prettyPaperName(paper.name);

/* ---------------- 图片宽度 ---------------- */
function widthCmOf(srcPath) {
    const m = texImport.imageMetricsOfFile(srcPath);
    const px = Number(m?.width ?? 0);
    if (!(px > 0)) return 6;
    const raw = px / 118; // 约 300dpi 原书尺寸
    const rounded = Math.round(raw * 2) / 2;
    return Math.max(3, Math.min(13, rounded));
}


/* ---------------- 模型修订（正斜体/符号规范） ---------------- */
/** 从最终 q.tex 抽取 \\djyda{…} 与 djyjiexi 内容，作为 meta.answer / meta.analysis。 */
function extractAnswerAnalysis(tex) {
    const BEGIN = '\\begin{djyjiexi}';
    const END = '\\end{djyjiexi}';
    const DA = '\\djyda{';
    let ans = '';
    let ana = '';
    const i = tex.indexOf(DA);
    if (i >= 0) {
        let j = i + DA.length;
        let depth = 1;
        for (; j < tex.length; j += 1) {
            const c = tex[j];
            if (c === '\\') { j += 1; continue; }
            if (c === '{') depth += 1;
            else if (c === '}') { depth -= 1; if (depth === 0) break; }
        }
        ans = tex.slice(i + DA.length, j);
    }
    const a = tex.indexOf(BEGIN);
    const b = tex.lastIndexOf(END);
    if (a >= 0 && b > a) ana = tex.slice(a + BEGIN.length, b);
    const dedent = (s) => {
        const lines = s.replace(/\r/g, '').split('\n');
        let min = Infinity;
        for (const l of lines) {
            if (l.trim() === '') continue;
            const m = /^\t*/.exec(l)[0].length;
            if (m < min) min = m;
        }
        if (!Number.isFinite(min)) min = 0;
        return lines.map((l) => l.slice(min)).join('\n').trim();
    };
    return { answer: dedent(ans), analysis: dedent(ana) };
}

/** 读取并顺序应用模型给出的精确替换清单（edits/<slug>/<no>.json）。 */
function applyModelEdits(tex, no, warnings) {
    const file = path.join(EDITS_DIR, `${no}.json`);
    if (!fs.existsSync(file)) return tex;
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        warnings.push(`EDITS-BAD-JSON: ${no}`);
        return tex;
    }
    let out = tex;
    for (const e of data.edits ?? []) {
        const old = String(e.old ?? '');
        const neu = String(e.new ?? '');
        if (old === '') continue;
        const first = out.indexOf(old);
        if (first < 0) { warnings.push(`EDIT-MISS: ${old.slice(0, 24)}`); continue; }
        if (out.indexOf(old, first + 1) >= 0) { warnings.push(`EDIT-AMBIGUOUS: ${old.slice(0, 24)}`); continue; }
        out = out.slice(0, first) + neu + out.slice(first + old.length);
    }
    return out;
}

/* ---------------- 单题构建 ---------------- */
function buildQuestion(q, nowIso, defaults = {}) {
    const warnings = [];
    const rawContent = String(q.content ?? '');
    const rawAnalysis = String(q.analysis ?? '');
    // content 末尾夹带的【分析】/【解】段属于解析，不留在题面；图片仍按 content 全量取（是本题题图）
    const { stem: rawStem, detail } = lib.splitContentAnalysis(rawContent);
    const content = lib.convertContent(rawStem);
    const figSource = lib.convertContent(rawContent);
    const answer = lib.convertRichText(q.answer ?? '', { images: 'placeholder', numbered: 'paragraph', displayStyle: 'inline' });
    const qImgMap = IMG_MAP ? IMG_MAP[String(q.id)] : null;
    const analysisMd = (qImgMap
        ? [detail, rawAnalysis]
        : [lib.stripMarkdownImages(detail), rawAnalysis]
    ).filter((s) => s.trim() !== '').join('\n\n');
    const analysis = lib.convertRichText(analysisMd, {
        images: 'placeholder',
        imageLabel: qImgMap
            ? (i) => {
                const n = (qImgMap.rawAnalysis ?? [])[i];
                const pos = (qImgMap.analysis ?? []).indexOf(n);
                return pos >= 0 ? `［解析图 ${pos + 1}］` : '';
            }
            : undefined
    });
    warnings.push(...content.warnings, ...answer.warnings, ...analysis.warnings);

    const numbering = lib.figureNumbering(`${rawContent}\n${rawAnalysis}`);
    const chapter = numbering?.chapter ?? defaults.chapter ?? null;
    const problem = numbering?.problem ?? Number(q.id);
    const label = chapter !== null ? `${chapter}-${problem}` : String(q.id);
    if (numbering !== null && String(numbering.problem) !== String(q.id)) {
        warnings.push(`NUMBER-MISMATCH: 图号 ${numbering.chapter}.${numbering.problem} vs 题序 ${q.id}`);
    }
    if (numbering === null) warnings.push('NO-FIG-LABEL: 未找到「力图 a.b.c」，章号按本套卷多数推定');
    const sourceLabel = `【难题集萃 ${label}】`;

    // 图片装配：有显式映射表时按表取；否则按 img-offset 偏移校正（题图取自 content 全文，含夹带分析段里的图）
    let figs;
    let analysisFigs;
    if (qImgMap) {
        const mk = (nums, prefix) => nums.map((n, idx) => {
            const src = imagePathByNum(n);
            if (src === null) { warnings.push(`IMG-NOT-FOUND: #${n}`); return null; }
            const ext = path.extname(src).toLowerCase() || '.jpg';
            return {
                src,
                rawSrc: src,
                num: Number(n),
                file: `${prefix}${idx + 1}${ext}`,
                widthCm: prefix === 'q' ? widthCmOf(src) : undefined
            };
        }).filter(Boolean);
        figs = mk(qImgMap.stem ?? [], 'q');
        analysisFigs = mk(qImgMap.analysis ?? [], 'a');
        const slotCount = (analysisMd.match(/!\[[^\]]*\]\([^)]+\)/g) ?? []).length;
        if ((qImgMap.rawAnalysis ?? []).length !== slotCount) {
            warnings.push(`IMG-MAP-SLOT-MISMATCH: q${q.id} rawAnalysis=${(qImgMap.rawAnalysis ?? []).length} text=${slotCount}`);
        }
    } else {
        const contentFigures = figSource.figures.map((f) => ({ ...f, src: mapSrc(f.src), rawSrc: f.src }));
        const analysisImageSrcs = analysis.images.map((s) => mapSrc(s));
        figs = contentFigures.map((f, idx) => {
            const ext = path.extname(f.src).toLowerCase() || '.jpg';
            return {
                src: path.join(MIRROR, 'problems', f.src),
                rawSrc: f.rawSrc,
                file: `q${idx + 1}${ext}`,
                widthCm: widthCmOf(path.join(MIRROR, 'problems', f.src))
            };
        });
        // 解析图 → fig/aN.ext
        analysisFigs = analysisImageSrcs.map((src, idx) => {
            const ext = path.extname(src).toLowerCase() || '.jpg';
            return { src: path.join(MIRROR, 'problems', src), rawSrc: analysis.images[idx], file: `a${idx + 1}${ext}` };
        });
        if (IMG_OFFSET !== 0) {
            for (const f of [...figs, ...analysisFigs]) {
                if (path.basename(f.src) === path.basename(f.rawSrc)) warnings.push(`IMG-UNCHANGED: ${f.rawSrc}`);
                if (!fs.existsSync(f.src)) warnings.push(`IMG-NOT-FOUND: ${path.basename(f.src)}`);
            }
        }
    }


    // 类型推断
    const bodyLines = String(q.content ?? '').split('\n');
    const optionLines = bodyLines.filter((l) => /^\s*[A-DＡ-Ｄ][.．、)\）]/.test(l)).length;
    const type = optionLines >= 2 ? '选择题' : '计算题';
    if (type === '选择题') warnings.push('TYPE-CHOICE-GUESS');

    // q.tex 组装（题图只放图，不再写「力图 a.b.c」图注）
    const blocks = [];
    if (figs.length > 0) {
        const figLines = ['% >>> physics-bank figs:end', '\\begin{flushright}'];
        figs.forEach((f, idx) => {
            if (idx > 0) figLines.push('');
            figLines.push(`\\includegraphics[width=${f.widthCm}cm]{fig/${f.file}}`);
        });
        figLines.push('\\end{flushright}', '% <<< physics-bank figs:end');
        blocks.push(figLines.join('\n'));
    }
    if (answer.tex !== '') blocks.push(`\\djyda{${answer.tex}}`);
    if (analysis.tex !== '') blocks.push(`\\begin{djyjiexi}\n${analysis.tex}\n\\end{djyjiexi}`);
    const inner = [content.bodyTex, ...blocks].filter((s) => String(s).trim() !== '').join('\n\n');
    const rawTex = `\\begin{djyproblem}[${sourceLabel}]\n${inner}\n\\end{djyproblem}\n`;
    if (/[\u0001\u0002\u0003]/.test(rawTex)) warnings.push('TOKEN-LEFTOVER: 正文残留内部占位符');
    const formatted = formatGuatex(rawTex);
    let tex = formatted.ok ? formatted.tex : rawTex;
    const repaired = repairQtexText(tex.endsWith('\n') ? tex : `${tex}\n`);
    tex = repaired.tex;
    tex = applyModelEdits(tex, String(q.id), warnings);

    const frag = checkFragment(tex);
    const issues = checkText(Buffer.from(tex, 'utf8'));
    const specA = issues.filter((i) => i.level === 'A');
    const specB = issues.filter((i) => i.level === 'B');
    const specC = issues.filter((i) => i.level === 'C');

    const extracted = extractAnswerAnalysis(tex);
    if (extracted.answer.trim() !== answer.tex.trim() || extracted.analysis.trim() !== analysis.tex.trim()) {
        // 模型修订改了答案/解析内容 → meta 与最终 q.tex 对齐
        q._metaAnswer = extracted.answer;
        q._metaAnalysis = extracted.analysis;
    }
    const meta = {
        board: '高中物理',
        type,
        tags: [],
        knowledge: lib.knowledgeEntriesOfTags(q.tags),
        track: '竞赛',
        stage: '',
        difficulty: null,
        kind: '理论',
        source: prettyName,
        origin: { paper: prettyName, no: label },
        answer: q._metaAnswer ?? answer.tex,
        analysis: q._metaAnalysis ?? analysis.tex,
        answerSource: answer.tex || analysis.tex ? 'human' : '',
        figs: figs.map((f) => `fig/${f.file}`),
        assets: figs.map((f) => ({ file: `fig/${f.file}`, widthCm: f.widthCm })),
        review: '待订正',
        reviewNote: '',
        created: nowIso,
        updated: nowIso,
        catalog: []
    };

    return {
        no: String(q.id),
        label,
        sourceLabel,
        tex,
        rawTex,
        meta,
        bodyTex: content.bodyTex,
        figs,
        analysisFigs,
        answerTex: q._metaAnswer ?? answer.tex,
        analysisTex: q._metaAnalysis ?? analysis.tex,
        checks: {
            fragOk: frag.ok,
            fragOutside: frag.outside,
            specA: specA.map((i) => ({ id: i.id, message: i.message, snippet: i.snippet })),
            specB: specB.map((i) => ({ id: i.id, message: i.message, snippet: i.snippet })),
            specC: specC.map((i) => ({ id: i.id, message: i.message, snippet: i.snippet })),
            formattedOk: formatted.ok,
            formatChanges: formatted.changed === true
        },
        warnings
    };
}

/* ---------------- jsonl 合并写（保留其它卷条目，仅替换当前卷） ---------------- */
function writeMergedJsonl(file, lines) {
    const keep = fs.existsSync(file)
        ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => {
            if (l.trim() === '') return false;
            try { return JSON.parse(l).paper !== PAPER_SLUG; } catch { return false; }
        })
        : [];
    fs.writeFileSync(file, `${[...keep, ...lines].join('\n')}\n`, 'utf8');
}

/* ---------------- 执行：影子阶段 ---------------- */
function writeShadow(built, extra) {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
    fs.mkdirSync(STAGE_DIR, { recursive: true });
    for (const q of built) {
        const dir = path.join(STAGE_DIR, q.no);
        fs.mkdirSync(path.join(dir, 'fig'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'q.tex'), q.tex, 'utf8');
        const withId = { id: extra.expectedIds?.[q.no] ?? 'PHY-2026-TBD', ...q.meta, fingerprint: '' };
        fs.writeFileSync(path.join(dir, 'meta.yml'), dumpMeta(withId), 'utf8');
        for (const f of [...q.figs, ...q.analysisFigs]) {
            if (fs.existsSync(f.src)) fs.copyFileSync(f.src, path.join(dir, 'fig', f.file));
            else q.warnings.push(`FIG-MISSING: ${f.src}`);
        }
    }
    // 审计原始映射（含不落库字段）
    const mapLines = built.map((q) => JSON.stringify({
        paper: PAPER_SLUG, no: q.no, label: q.label, source: prettyName,
        expectedId: extra.expectedIds?.[q.no] ?? null,
        raw: extra.rawByNo[q.no],
        warnings: q.warnings
    }));
    writeMergedJsonl(path.join(IMPORT_DIR, 'raw-map.jsonl'), mapLines);
}

/* ---------------- 报告 ---------------- */
function writeReport(built, extra) {
    const rows = built.map((q) => {
        const a = q.checks.specA.length;
        const b = q.checks.specB.length;
        const c = q.checks.specC.length;
        return `| ${q.no} | ${q.label} | ${q.meta.type} | ${q.figs.length} | ${q.analysisFigs.length} | ${q.answerTex.length} | ${q.analysisTex.length} | ${a} | ${b} | ${c} | ${q.checks.fragOk ? 'OK' : 'FAIL'} | ${q.warnings.join('; ') || '-'} |`;
    });
    const totalA = built.reduce((s, q) => s + q.checks.specA.length, 0);
    const totalB = built.reduce((s, q) => s + q.checks.specB.length, 0);
    const totalQ = built.reduce((s, q) => s + q.figs.length, 0);
    const totalAFig = built.reduce((s, q) => s + q.analysisFigs.length, 0);
    const specMarks = new Map();
    for (const q of built) {
        for (const i of [...q.checks.specA, ...q.checks.specB, ...q.checks.specC]) {
            const key = `${i.id} ${i.message}`;
            specMarks.set(key, (specMarks.get(key) ?? 0) + 1);
        }
    }
    const warnMarks = new Map();
    for (const q of built) for (const w of q.warnings) warnMarks.set(w, (warnMarks.get(w) ?? 0) + 1);

    const lines = [
        `# Wasio 导入报告 · ${prettyName}`,
        '',
        `- 试卷：\`${PAPER_SLUG}\` · ${paperMeta.count} 题（本批处理 ${built.length} 题）· 上游配图 ${paperMeta.images} 张`,
        `- 模式：${extra.mode} · 生成时间：${extra.now}`,
        `- 题库：\`${BANK}\``,
        IMG_MAP
            ? `- 图片引用校正：显式映射表（逐张目视核对，${Object.keys(IMG_MAP).length} 题）`
            : `- 图片引用校正：offset=${IMG_OFFSET}${IMG_OFFSET ? `（源号 r → 实际 r−${IMG_OFFSET}，模 ${IMG_TOTAL}）` : '（未校正）'}`,
        '',
        '## 汇总',
        '',
        `| 项目 | 数值 |`,
        `|---|---|`,
        `| 处理题数 | ${built.length} |`,
        `| 题图（fig/qN） | ${totalQ} 张 |`,
        `| 解析图（fig/aN，占位显示） | ${totalAFig} 张 |`,
        `| checkFragment 通过 | ${built.filter((q) => q.checks.fragOk).length} / ${built.length} |`,
        `| qtex-spec A 级问题 | ${totalA} |`,
        `| qtex-spec B 级问题 | ${totalB} |`,
        `| 有答案 / 有解析 | ${built.filter((q) => q.answerTex.trim() !== '').length} / ${built.filter((q) => q.analysisTex.trim() !== '').length} |`,
        `| 知识点条目（去重） | ${new Set(built.flatMap((q) => q.meta.knowledge.map((k) => k.id))).size} |`,
        '',
        '## 逐题',
        '',
        '| 题序 | 书号 | 题型 | 题图 | 解析图 | 答案字符 | 解析字符 | A | B | C | 片段 | 告警 |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|',
        ...rows,
        '',
        '## 规范问题明细',
        '',
        ...(specMarks.size === 0 ? ['（无）'] : [...specMarks.entries()].map(([k, v]) => `- ${k} ×${v}`)),
        '',
        '## 告警码统计',
        '',
        ...(warnMarks.size === 0 ? ['（无）'] : [...warnMarks.entries()].map(([k, v]) => `- ${k} ×${v}`)),
        ''
    ];
    if (IMG_MAP) {
        lines.push('## 图片归属对照（显式映射表）', '', '| 题序 | 题图 | 解析图 |', '|---|---|---|');
        for (const q of built) {
            const numOf = (p) => (/^.*-(\d+)\.[A-Za-z0-9]+$/.exec(path.basename(String(p ?? ''))) ?? [])[1] ?? '?';
            const as = q.analysisFigs.map((f) => `#${f.num ?? numOf(f.src)}`).join(' ') || '-';
            lines.push(`| ${q.no} | ${q.figs.map((f) => `#${f.num ?? numOf(f.src)}`).join(' ') || '-'} | ${as} |`);
        }
        lines.push('');
    } else if (IMG_OFFSET !== 0) {
        const numOf = (p) => (/^.*-(\d+)\.[A-Za-z0-9]+$/.exec(path.basename(String(p ?? ''))) ?? [])[1] ?? '?';
        lines.push('## 图片引用校正对照', '', '| 题序 | 题图 源号→实际号 | 解析图 源号→实际号 |', '|---|---|---|');
        for (const q of built) {
            const qs = q.figs.map((f) => `${numOf(f.rawSrc)}→${numOf(f.src)}`).join(' ') || '-';
            const as = q.analysisFigs.map((f) => `${numOf(f.rawSrc)}→${numOf(f.src)}`).join(' ') || '-';
            lines.push(`| ${q.no} | ${q.figs.map((f) => `#${f.num ?? numOf(f.src)}`).join(' ') || '-'} | ${as} |`);
        }
        lines.push('');
    }
    if (extra.writeResult) {
        lines.push('## 写库结果', '', '| 题序 | 新 id |', '|---|---|');
        for (const [no, id] of Object.entries(extra.writeResult)) lines.push(`| ${no} | ${id} |`);
        lines.push('');
    }
    fs.writeFileSync(path.join(IMPORT_DIR, `report-${PAPER_SLUG}.md`), lines.join('\n'), 'utf8');
    return lines.join('\n');
}

/* ---------------- 主流程 ---------------- */
async function main() {
    const nowIso = new Date().toISOString();
    const questions = paper.questions.slice(0, LIMIT ?? paper.questions.length);
    const chapterVotes = new Map();
    for (const q of paper.questions) {
        const n = lib.figureNumbering(`${q.content ?? ''}\n${q.analysis ?? ''}`);
        if (n !== null) chapterVotes.set(n.chapter, (chapterVotes.get(n.chapter) ?? 0) + 1);
    }
    const majorityChapter = [...chapterVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const built = [];
    for (const q of questions) {
        const item = buildQuestion(q, nowIso, { chapter: majorityChapter });
        item.raw = q;
        built.push(item);
    }
    const rawByNo = Object.fromEntries(built.map((b) => [b.no, b.raw]));

    // 影子/预期 ID
    const baseDirs = layout(BANK);
    const indexBefore = ensureIndex(baseDirs);
    const baseSeq = Number(indexBefore.seq) || 0;
    const expectedIds = {};
    built.forEach((b, i) => { expectedIds[b.no] = `PHY-2026-${String(baseSeq + i + 1).padStart(4, '0')}`; });

    writeShadow(built, { expectedIds, rawByNo });

    const extra = { mode: MODE, now: nowIso, expectedIds, rawByNo };
    writeReport(built, extra);

    console.log(`[shadow] ${built.length} 题 → ${STAGE_DIR}`);
    const badA = built.reduce((s, q) => s + q.checks.specA.length, 0);
    const badFrag = built.filter((q) => !q.checks.fragOk).length;
    console.log(`[shadow] A级=${badA} 片段不通过=${badFrag} 预期ID ${expectedIds[built[0]?.no]}..${expectedIds[built[built.length - 1]?.no]}`);

    if (MODE === 'shadow') return;

    /* ---------------- 修复阶段（原地更新已入库题目，保持 id 不变） ---------------- */
    if (MODE === 'repair') {
        const mapPath = path.join(IMPORT_DIR, 'import-map.jsonl');
        if (!fs.existsSync(mapPath)) { console.error(`缺少 ${mapPath}，无法定位已入库 id`); process.exit(2); }
        const idByKey = new Map();
        for (const line of fs.readFileSync(mapPath, 'utf8').split('\n')) {
            if (line.trim() === '') continue;
            try {
                const e = JSON.parse(line);
                if (e.paper === PAPER_SLUG && e.id) idByKey.set(String(e.no), e.id);
            } catch { /* 跳过坏行 */ }
        }
        const dirs = layout(BANK);
        const repairBackup = path.join(ROOT, 'docs/backups/20261230-wasio-repair');
        fs.mkdirSync(repairBackup, { recursive: true });
        for (const name of ['index.json', 'index.csv']) {
            const from = path.join(BANK, name);
            if (fs.existsSync(from)) fs.copyFileSync(from, path.join(repairBackup, `before-${PAPER_SLUG}-${name}`));
        }
        for (const q of built) {
            const id = idByKey.get(String(q.no));
            if (!id) { console.error(`[repair] 第 ${q.no} 题不在 import-map.jsonl 中，跳过`); continue; }
            const bankDir = path.join(dirs.bank, id);
            if (!fs.existsSync(path.join(bankDir, 'meta.yml'))) {
                console.error(`[repair] 题库目录缺 ${id}，跳过`); continue;
            }
            const backupDir = path.join(repairBackup, id);
            if (!fs.existsSync(backupDir)) fs.cpSync(bankDir, backupDir, { recursive: true });
            const oldMeta = parseMeta(fs.readFileSync(path.join(bankDir, 'meta.yml'), 'utf8'));
            if (oldMeta === null) { console.error(`[repair] ${id} meta.yml 解析失败，跳过`); continue; }
            // 图目录整体重建（题图/解析图数量可能变化）
            fs.rmSync(path.join(bankDir, 'fig'), { recursive: true, force: true });
            fs.mkdirSync(path.join(bankDir, 'fig'), { recursive: true });
            for (const f of [...q.figs, ...q.analysisFigs]) {
                fs.copyFileSync(f.src, path.join(bankDir, 'fig', f.file));
            }
            fs.writeFileSync(path.join(bankDir, 'q.tex'), q.tex, 'utf8');
            const merged = {
                ...oldMeta,
                answer: q.meta.answer,
                analysis: q.meta.analysis,
                answerSource: q.meta.answerSource,
                figs: q.meta.figs,
                assets: q.meta.assets,
                updated: nowIso
            };
            delete merged.fingerprint;
            merged.fingerprint = itemContentFingerprint(dirs, id, q.tex, merged);
            fs.writeFileSync(path.join(bankDir, 'meta.yml'), dumpMeta(merged), 'utf8');
            q.writtenId = id;
            console.log(`[repair] ${q.no} → ${id}`);
        }
        const rebuilt = rebuildIndex(dirs);
        extra.writeResult = Object.fromEntries(built.filter((q) => q.writtenId).map((q) => [q.no, q.writtenId]));
        writeReport(built, extra);
        const verify = verifyWritten(built.filter((q) => q.writtenId), dirs);
        console.log(`[verify] ${verify.ok ? 'PASS' : 'FAIL'} — ${verify.messages.join(' | ')}`);
        if (!verify.ok) process.exitCode = 1;
        console.log(`[done] index items=${rebuilt.items.length} seq=${rebuilt.seq}`);
        return;
    }

    /* ---------------- 写库阶段 ---------------- */
    const dirs = layout(BANK);
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    for (const name of ['index.json', 'index.csv']) {
        const from = path.join(BANK, name);
        if (fs.existsSync(from)) fs.copyFileSync(from, path.join(BACKUP_DIR, `before-${PAPER_SLUG}-${name}`));
    }

    // 知识点库（增量合并）
    const knowledgeFile = path.join(BANK, '_knowledge', 'knowledge-wasio.json');
    let existingKnowledge = null;
    if (fs.existsSync(knowledgeFile)) {
        try { existingKnowledge = JSON.parse(fs.readFileSync(knowledgeFile, 'utf8')); } catch { existingKnowledge = null; }
    }
    const allPaths = built.flatMap((b) => rawByNo[b.no].tags ?? []);
    const knowledgeLib = lib.mergeKnowledgeLibrary(existingKnowledge, allPaths);
    fs.mkdirSync(path.dirname(knowledgeFile), { recursive: true });
    fs.writeFileSync(knowledgeFile, `${JSON.stringify(knowledgeLib, null, 2)}\n`, 'utf8');
    console.log(`[knowledge] ${knowledgeFile} points=${knowledgeLib.points.length} groups=${knowledgeLib.groups.length}`);

    // 写库（复用 host commit）
    fs.rmSync(WORK_DIR, { recursive: true, force: true });
    const draftsRoot = path.join(WORK_DIR, 'drafts');
    fs.mkdirSync(draftsRoot, { recursive: true });
    const commitDirs = { ...dirs, drafts: draftsRoot };
    const writeResult = {};
    for (const q of built) {
        const draftId = `d-${crypto.createHash('md5').update(`${PAPER_SLUG}:${q.no}`).digest('hex').slice(0, 8)}`;
        const draftDir = path.join(draftsRoot, draftId);
        fs.mkdirSync(path.join(draftDir, 'fig'), { recursive: true });
        for (const f of [...q.figs, ...q.analysisFigs]) {
            fs.copyFileSync(f.src, path.join(draftDir, 'fig', f.file));
        }
        const draft = {
            id: draftId,
            tex: q.tex,
            createdAt: nowIso,
            meta: {
                board: q.meta.board,
                type: q.meta.type,
                tags: q.meta.tags,
                knowledge: q.meta.knowledge,
                track: q.meta.track,
                stage: q.meta.stage,
                difficulty: q.meta.difficulty,
                kind: q.meta.kind,
                source: q.meta.source,
                origin: q.meta.origin,
                answer: q.meta.answer,
                analysis: q.meta.analysis,
                answerSource: q.meta.answerSource,
                review: q.meta.review,
                reviewNote: q.meta.reviewNote
            },
            figs: q.figs.map((f) => ({ file: `fig/${f.file}` }))
        };
        const result = await commit(commitDirs, draft, { skipIndex: true });
        writeResult[q.no] = result.id;
        q.writtenId = result.id;
        q.duplicate = result.duplicate === true;
        console.log(`[write] ${q.no} → ${result.id}${result.duplicate ? ' (已存在/幂等命中)' : ''}`);
    }
    const rebuilt = rebuildIndex(dirs);
    writeMergedJsonl(path.join(IMPORT_DIR, 'import-map.jsonl'), built.map((q) => JSON.stringify({
        paper: PAPER_SLUG, no: q.no, label: q.label, id: q.writtenId,
        dup: q.duplicate === true, source: q.meta.source,
        figFiles: [...q.figs, ...q.analysisFigs].map((f) => `fig/${f.file}`),
        warnings: q.warnings
    })));
    extra.writeResult = writeResult;
    writeReport(built, extra);
    fs.rmSync(WORK_DIR, { recursive: true, force: true });

    // 写后校验
    const verify = verifyWritten(built, dirs);
    console.log(`[verify] ${verify.ok ? 'PASS' : 'FAIL'} — ${verify.messages.join(' | ')}`);
    if (!verify.ok) process.exitCode = 1;

    console.log(`[done] index items=${rebuilt.items.length} seq=${rebuilt.seq}`);
}

function verifyWritten(built, dirs) {
    const messages = [];
    let ok = true;
    const index = JSON.parse(fs.readFileSync(dirs.indexJson, 'utf8'));
    const byId = new Map(index.items.map((i) => [i.id, i]));
    for (const q of built) {
        const id = q.writtenId;
        const item = byId.get(id);
        if (!item) { ok = false; messages.push(`${id} 不在索引`); continue; }
        const dir = path.join(dirs.bank, id);
        const tex = fs.readFileSync(path.join(dir, 'q.tex'), 'utf8');
        const metaRaw = fs.readFileSync(path.join(dir, 'meta.yml'), 'utf8');
        const meta = parseMeta(metaRaw);
        if (meta === null || meta.id !== id) { ok = false; messages.push(`${id} meta 回读异常`); }
        const fp = itemContentFingerprint(dirs, id, tex.replace(/\n$/, ''), meta);
        if (fp !== meta.fingerprint) { ok = false; messages.push(`${id} 指纹不一致`); }
        for (const f of meta.figs ?? []) {
            const p = path.join(dir, f);
            if (!fs.existsSync(p) || fs.statSync(p).size === 0) { ok = false; messages.push(`${id} 缺图 ${f}`); }
        }
        for (const entry of meta.assets ?? []) {
            if (!fs.existsSync(path.join(dir, entry.file))) { ok = false; messages.push(`${id} 缺资源 ${entry.file}`); }
        }
        if (!q.checks.fragOk) { ok = false; messages.push(`${id} 片段不合规`); }
        if (item.review !== '待订正') { ok = false; messages.push(`${id} review=${item.review}`); }
    }
    messages.unshift(`共 ${built.length} 题，索引 ${index.items.length} 条，seq=${index.seq}`);
    return { ok, messages };
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
