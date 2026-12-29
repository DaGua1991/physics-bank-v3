/**
 * 统一识别核心链路（先于前后端接入实现，可独立冒烟）：
 *   输入预处理（本地脚本渲染/提候选/裁切）
 *   → 统一提示词 → 外部视觉模型 → JSON 解析/校验
 *   → 题图配对与本地落地（prep_image.py，不自写裁图脚本）
 *   → 服务端确定性装配 q.tex（djyproblem）+ 一致性核对
 *
 * 装配口径（当前确定）：
 *   - 模型返回 qtex（已含完整 \begin{djyproblem}…\end{djyproblem} 与 {{fig:<id>}} 占位）；
 *   - 服务端负责：校验环境与答案规则、按本地实测结果替换占位为
 *     \includegraphics[width=Xcm]{fig/qN.png}、整理格式（formatGuatex）、
 *     统一 qN 编号与文件落地。若模型漏写 djyproblem 外壳，服务端可确定性补壳并记账。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chat as modelChat } from './model-gateway.mjs';
import { findBraceArg, findEnv } from './qtex-answers.mjs';
import { applySolutionToQtex } from './qtex-apply.mjs';
import {
    PROMPT_VERSION, SCHEMA_VERSION, MODES, QUESTION_TYPES, FIGURE_ROLES,
    buildMessages, buildRepairMessages
} from './intake-prompt.mjs';

const require = createRequire(import.meta.url);
const platform = require('../../platform.cjs');
const { repairQtexText } = require('../../v1/lib/host/qtex-spec.cjs');
const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_IMAGE = path.resolve(HERE, '..', 'tools', 'image');
/** 既有 gua skill 的拼版工具（probe.py sheet）：把本地裁出的候选图拼成一张带文件名/尺寸的确认图。 */
const SHEET_SCRIPTS = [
    path.resolve(HERE, '..', 'vendor', 'gua-skills', 'gua-docx-pipeline', 'vendor', 'gua-learningplan-organizer', 'scripts', 'probe.py'),
    path.resolve(HERE, '..', 'vendor', 'gua-skills', 'gua-docx-pipeline', 'scripts', 'probe.py')
];
const GS_CANDIDATES = ['/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/Library/TeX/texbin/gs', '/opt/local/bin/gs', '/usr/bin/gs'];
const RENDER_DPI = 150;

function pythonBin() { return process.env.PB_PYTHON || platform.pythonBinWith(['PIL']) || platform.pythonBin(); }
/** pdf_figures.py 依赖 pymupdf（fitz）。 */
function pymupdfBin() { return process.env.PB_PYTHON || platform.pythonBinWith(['PIL', 'pymupdf']) || pythonBin(); }
function ghostscriptBin() {
    if (process.env.GS_BIN && fs.existsSync(process.env.GS_BIN)) return process.env.GS_BIN;
    const found = GS_CANDIDATES.find((file) => fs.existsSync(file));
    if (found) return found;
    // Windows：Ghostscript 可执行文件名是 gswin64c / gswin32c，不在 macOS 候选里
    return platform.findBinary('gswin64c') || platform.findBinary('gswin32c') || platform.findBinary('gs') || 'gs';
}
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }
function sha1(text) { return createHash('sha1').update(String(text)).digest('hex'); }
function pad(n, len = 3) { return String(n).padStart(len, '0'); }

function parseJsonFromStdout(stdout) {
    const text = String(stdout ?? '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('脚本没有返回 JSON 输出');
    return JSON.parse(text.slice(start, end + 1));
}

async function runScript(script, args, { timeout = 180000, maxBuffer = 8 * 1024 * 1024, bin = null } = {}) {
    const out = await execFileAsync(bin || pythonBin(), [script, ...args], { timeout, maxBuffer });
    return out.stdout;
}

/**
 * 拼版确认图：完全复用 gua skill 的 probe.py sheet（不另写拼图脚本）。
 * 候选裁图按 id 升序、行优先排入网格，每格左上角标“文件名 宽x高”。
 * 失败（缺 Pillow 等）返回 null，由调用方回退为逐张附图，不阻断识别。
 */
async function buildCandidateSheet({ candidates = [], candidatesDir, workDir, cols = 4, cellW = 300, cellH = 280 } = {}) {
    const usable = candidates.filter((c) => c.usable && c.file && fs.existsSync(c.file));
    const script = SHEET_SCRIPTS.find((file) => fs.existsSync(file));
    if (!script || usable.length === 0) return null;
    const out = path.join(workDir, 'candidate-sheet.png');
    const sheetCols = Math.max(1, Math.min(cols, usable.length));
    try {
        await runScript(script, [
            'sheet', '--fig-dir', candidatesDir, '--cols', String(sheetCols),
            '--cell-w', String(cellW), '--cell-h', String(cellH),
            '--names', usable.map((c) => c.id).join(','), '--out', out
        ], { timeout: 120000 });
        if (!fs.existsSync(out)) return null;
        return { file: out, ids: usable.map((c) => c.id), count: usable.length, cols: sheetCols };
    } catch {
        return null;
    }
}

/** 供 image_full/selection 记录图片尺寸（只读 PNG 头，不参与裁图）。 */
export function readPngSize(file) {
    const buf = fs.readFileSync(file);
    if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** 调用现有 prep_image.py 裁切/量宽；绝不自行裁图。 */
export async function prepImageFile(source, outDir, { name, crop = null, dpi = RENDER_DPI } = {}) {
    ensureDir(outDir);
    const args = [source, '-o', outDir, '--no-preview', '--json', '--dpi', String(dpi)];
    if (name) args.push('-n', String(name));
    if (Array.isArray(crop) && crop.length === 4) args.push('--crop', crop.map((v) => Math.round(Number(v) || 0)).join(','));
    const parsed = parseJsonFromStdout(await runScript(path.join(TOOLS_IMAGE, 'prep_image.py'), args));
    const item = Array.isArray(parsed?.images) ? parsed.images[0] : null;
    if (!item) throw new Error('prep_image 没有返回图片结果');
    const file = path.isAbsolute(item.out_path || '') ? item.out_path : path.join(parsed.out_dir || outDir, item.file || `${name}.png`);
    return {
        file,
        exists: fs.existsSync(file),
        widthPx: Number(item.width_px) || null,
        heightPx: Number(item.height_px) || null,
        widthCm: Number(item.width_cm) || null,
        heightCm: Number(item.height_cm) || null,
        dpi: Number(item.dpi) || dpi,
        srcWidthPx: Number(item.src_width_px) || null,
        srcHeightPx: Number(item.src_height_px) || null,
        crop: item.crop_box_inclusive ?? null,
        raw: item
    };
}

/** Render PDF pages to PNG (gs -r150, matches pdf_figures default). */
export async function renderPdfPages(pdfFile, pagesDir, { dpi = RENDER_DPI } = {}) {
    ensureDir(pagesDir);
    const pattern = path.join(pagesDir, 'page-%03d.png');
    await execFileAsync(ghostscriptBin(), [
        '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', `-r${dpi}`, `-sOutputFile=${pattern}`, pdfFile
    ], { timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
    const files = fs.readdirSync(pagesDir).filter((n) => /^page-\d+\.png$/.test(n)).sort();
    return files.map((name) => path.join(pagesDir, name));
}

/** 模型 bbox 与本地候选归一化 bbox 的最大边偏差阈值：超过即认为"不一致"，按模型 bbox 重新裁切。 */
const BBOX_DRIFT_TOL = 0.08;

/** 现有 pdf_figures.py 提取 PDF 内嵌图精确坐标与宽度；整页扫描图（不算题图）单独返回。 */
export async function extractPdfFigures(pdfFile, { dpi = RENDER_DPI } = {}) {
    const parsed = parseJsonFromStdout(await runScript(path.join(TOOLS_IMAGE, 'pdf_figures.py'), [pdfFile, '--dpi', String(dpi)], { timeout: 120000, bin: pymupdfBin() }));
    const pages = Array.isArray(parsed?.figures) ? parsed.figures : [];
    const fullPage = Array.isArray(parsed?.full_page) ? parsed.full_page : [];
    return {
        dpi: Number(parsed?.dpi) || dpi,
        pageSizePt: Array.isArray(parsed?.page_size_pt) ? parsed.page_size_pt : null,
        figures: pages.map((f, i) => ({ ...f, index: f.index ?? i + 1, id: `fig-${pad(f.index ?? i + 1)}` })),
        fullPage: fullPage.map((p) => ({
            page: Number(p.page),
            bbox_pt: Array.isArray(p.bbox_pt) ? p.bbox_pt : null,
            frac_w: Number(p.frac_w) || null,
            frac_h: Number(p.frac_h) || null,
            frac_area: Number(p.frac_area) || null
        }))
    };
}

/**
 * 预处理 PDF：渲染整页 + 提取候选图 + 调用 prep_image 逐个裁出候选图（供模型看/供最终复用）。
 * 若某页的内嵌图是整页扫描图（pdf_figures 记入 full_page，且该页没有其它局部内嵌图），
 * 改用 layout_probe.py 在渲染页上检测局部图块作为候选，避免候选是整页图、模型只能自估 bbox。
 */
export async function preparePdfInputs({ pdfPath, workDir }) {
    ensureDir(workDir);
    const pagesDir = path.join(workDir, 'pages');
    const candidatesDir = ensureDir(path.join(workDir, 'candidates'));
    const pageFiles = await renderPdfPages(pdfPath, pagesDir);
    if (pageFiles.length === 0) throw new Error('PDF 没有渲染出任何页面');
    const extracted = await extractPdfFigures(pdfPath);
    const dpi = extracted.dpi || RENDER_DPI;
    const raw = [];
    for (const figure of extracted.figures) {
        if (!pageFiles[figure.page - 1]) continue;
        raw.push({
            page: figure.page,
            bbox_pt: figure.bbox_pt ?? null,
            bbox_px: figure.bbox_px ?? null,
            width_cm_pdf: Number(figure.width_cm) || null,
            pixel_w: figure.pixel_w ?? null,
            pixel_h: figure.pixel_h ?? null,
            xref: figure.xref ?? null,
            source: 'embedded'
        });
    }
    const fullPagePages = [...new Set((extracted.fullPage || []).map((p) => p.page).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
    const embeddedPages = new Set(raw.map((c) => c.page));
    const probedPages = [];
    for (const pageNo of fullPagePages) {
        if (embeddedPages.has(pageNo)) continue; // 该页另有局部内嵌图：直接用内嵌图，不重复探测
        const pageFile = pageFiles[pageNo - 1];
        if (!pageFile) continue;
        let probe = null;
        try {
            const stdout = await runScript(path.join(TOOLS_IMAGE, 'layout_probe.py'), [pageFile, '--json'], { timeout: 120000 });
            probe = parseJsonFromStdout(stdout);
        } catch (error) {
            probedPages.push({ page: pageNo, ok: false, error: String(error?.message ?? error) });
            continue;
        }
        const boxes = Array.isArray(probe?.figures) ? probe.figures : [];
        const ptPerPx = 72 / dpi; // 渲染页 px → pt（与 pdf_figures 的 dpi 对齐，供归一化 bbox）
        let added = 0;
        for (const entry of boxes) {
            const box = [entry.x0, entry.y0, entry.x1, entry.y1].map((v) => Math.round(Number(v)));
            if (!(box[0] < box[2] && box[1] < box[3])) continue;
            raw.push({
                page: pageNo,
                bbox_pt: box.map((v) => Number((v * ptPerPx).toFixed(2))),
                bbox_px: box,
                width_cm_pdf: Number((((box[2] - box[0] + 1) / dpi) * 2.54).toFixed(2)),
                pixel_w: null,
                pixel_h: null,
                xref: null,
                source: 'layout_probe'
            });
            added += 1;
        }
        probedPages.push({ page: pageNo, ok: true, count: added, textH: probe?.text_h ?? null });
    }
    raw.sort((a, b) => (a.page - b.page)
        || ((a.bbox_px?.[1] ?? 0) - (b.bbox_px?.[1] ?? 0))
        || ((a.bbox_px?.[0] ?? 0) - (b.bbox_px?.[0] ?? 0)));
    const candidates = [];
    for (let i = 0; i < raw.length; i += 1) {
        const figure = raw[i];
        const id = `fig-${pad(i + 1)}`;
        const pageFile = pageFiles[figure.page - 1];
        try {
            const crop = await prepImageFile(pageFile, candidatesDir, { name: id, crop: figure.bbox_px, dpi });
            if (!crop.exists) throw new Error('裁切输出不存在');
            candidates.push({
                id,
                page: figure.page,
                bbox_pt: figure.bbox_pt,
                bbox_px: figure.bbox_px,
                width_cm_pdf: figure.width_cm_pdf,
                width_cm: crop.widthCm,
                width_px: crop.widthPx,
                height_px: crop.heightPx,
                pixel_w: figure.pixel_w,
                pixel_h: figure.pixel_h,
                xref: figure.xref,
                source: figure.source,
                file: crop.file,
                usable: true
            });
        } catch (error) {
            candidates.push({ id, page: figure.page, bbox_pt: figure.bbox_pt, bbox_px: figure.bbox_px, source: figure.source, usable: false, error: String(error?.message ?? error) });
        }
    }
    const sheet = await buildCandidateSheet({ candidates, candidatesDir, workDir });
    return { pageFiles, pagesDir, candidatesDir, candidates, extracted, sheet, dpi, probedPages };
}

/**
 * image_full 输入预处理：先复制源图；调用现有 layout_probe.py 检测候选图框（如有倾斜按其摆正结果，
 * 模型和裁切使用同一张图）；再用 prep_image.py 把候选框裁成预览/可供最终复用。
 */
async function prepareImageFullInputs({ imagePath, workDir }) {
    ensureDir(workDir);
    const ext = path.extname(imagePath).toLowerCase() || '.png';
    const copied = path.join(workDir, `source${ext}`);
    if (path.resolve(imagePath) !== path.resolve(copied)) fs.copyFileSync(imagePath, copied);
    let sourceImage = copied;
    let parsed = null;
    let probeError = null;
    try {
        const stdout = await runScript(path.join(TOOLS_IMAGE, 'layout_probe.py'), [sourceImage, '--json', '--save-deskew', ensureDir(path.join(workDir, 'deskew'))], { timeout: 120000 });
        parsed = parseJsonFromStdout(stdout);
        if (parsed?.rotation?.applied) {
            const deskewed = path.join(workDir, 'deskew', `${path.basename(sourceImage, path.extname(sourceImage))}.png`);
            if (fs.existsSync(deskewed)) sourceImage = deskewed;
        }
    } catch (error) {
        probeError = String(error?.message ?? error);
    }
    const size = Array.isArray(parsed?.size)
        ? { width: Number(parsed.size[0]), height: Number(parsed.size[1]) }
        : (readPngSize(sourceImage) || null);
    const candidatesDir = ensureDir(path.join(workDir, 'candidates'));
    const bboxList = Array.isArray(parsed?.figures) ? parsed.figures : [];
    const candidates = [];
    for (let i = 0; i < bboxList.length; i += 1) {
        const entry = bboxList[i];
        const box = [entry.x0, entry.y0, entry.x1, entry.y1].map((v) => Math.round(Number(v)));
        if (!(box[0] < box[2] && box[1] < box[3])) continue;
        const id = `fig-${pad(i + 1)}`;
        try {
            const crop = await prepImageFile(sourceImage, candidatesDir, { name: id, crop: box, dpi: RENDER_DPI });
            if (!crop.exists) throw new Error('裁切输出不存在');
            candidates.push({
                id, page: 1, bbox_px: box,
                bbox_norm: size ? [box[0] / size.width, box[1] / size.height, box[2] / size.width, box[3] / size.height].map((v) => Number(v.toFixed(4))) : null,
                width_cm: crop.widthCm, width_cm_pdf: null,
                width_px: crop.widthPx, height_px: crop.heightPx,
                file: crop.file, usable: true
            });
        } catch (error) {
            candidates.push({ id, page: 1, bbox_px: box, usable: false, error: String(error?.message ?? error) });
        }
    }
    const sheet = await buildCandidateSheet({ candidates, candidatesDir, workDir });
    return { sourceImage, sourceSize: size, candidates, sheet, probeError, probe: parsed };
}

function imageDataUrl(file) {
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.png' ? 'png' : ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.webp' ? 'webp' : 'png';
    return `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function buildPdfMessages({ pdfPath, prepared, solveMissingAnswer }) {
    const images = [];
    prepared.pageFiles.forEach((file, index) => {
        images.push({ label: `page ${index + 1}（整页）`, dataUrl: imageDataUrl(file) });
    });
    if (prepared.sheet) {
        images.push({
            label: `候选图拼版（${prepared.sheet.count} 张本地候选裁图，按 fig-001… 升序、${prepared.sheet.cols} 列行优先；每格左上角标注 文件名 宽x高）`,
            dataUrl: imageDataUrl(prepared.sheet.file)
        });
    } else {
        for (const candidate of prepared.candidates) {
            if (!candidate.usable || !candidate.file || !fs.existsSync(candidate.file)) continue;
            images.push({
                label: `候选图 ${candidate.id}（page ${candidate.page}${candidate.width_cm ? `，${candidate.width_cm}cm` : ''}）`,
                dataUrl: imageDataUrl(candidate.file)
            });
        }
    }
    return buildMessages({
        mode: 'pdf_full',
        sourceName: path.basename(pdfPath),
        sourceLabel: 'PDF 文档',
        pageCount: prepared.pageFiles.length,
        candidates: prepared.candidates.map((c) => ({
            id: c.id,
            page: c.page,
            width_cm: c.width_cm_pdf ?? c.width_cm,
            bbox_norm: candidateNormalizedBBox(c, prepared.extracted.pageSizePt)
        })),
        candidateSheet: prepared.sheet ? { cols: prepared.sheet.cols, count: prepared.sheet.count } : null,
        images,
        solveMissingAnswer
    });
}

/** 平衡括号截取 JSON 对象（忽略字符串内的括号）。 */
export function extractJsonObject(text) {
    const source = String(text ?? '').replace(/^\uFEFF/, '').trim();
    const fence = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(source);
    const body = fence ? fence[1].trim() : source;
    const start = body.indexOf('{');
    if (start < 0) throw new Error('模型输出中没有 JSON 对象');
    let depth = 0; let inString = false; let escaped = false;
    for (let i = start; i < body.length; i += 1) {
        const ch = body[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') { inString = true; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                const candidate = body.slice(start, i + 1);
                try { return JSON.parse(candidate); }
                catch {
                    // 常见问题：尾逗号；保留原文继续报错
                    const repaired = candidate.replace(/,\s*([}\]])/g, '$1');
                    return JSON.parse(repaired);
                }
            }
        }
    }
    throw new Error('模型输出的 JSON 括号不闭合（可能被截断）');
}

function asString(value) { return typeof value === 'string' ? value : (value == null ? '' : String(value)); }
/**
 * 核心题型只保留三类：选择题 / 实验题 / 计算题。
 * 兼容旧模型口径（填空题、解答题、单选/多选等）做确定性归并，不让第四种题型流出核心端口。
 */
const TYPE_ALIASES = new Map([
    ['选择题', '选择题'], ['单选题', '选择题'], ['多选题', '选择题'], ['不定项选择题', '选择题'],
    ['单选', '选择题'], ['多选', '选择题'], ['选择', '选择题'],
    ['实验题', '实验题'], ['实验探究题', '实验题'], ['填空题', '实验题'], ['实验填空题', '实验题'],
    ['实验填空', '实验题'], ['选择+填空', '实验题'], ['选择+填空混合', '实验题'], ['填空+选择', '实验题'],
    ['计算题', '计算题'], ['解答题', '计算题'], ['计算与解答题', '计算题'], ['推导题', '计算题'],
    ['计算', '计算题'], ['解答', '计算题']
]);
function normalizeTypeInfo(value) {
    const raw = asString(value).trim();
    if (raw === '') return { type: null, raw: '', mapped: false };
    if (QUESTION_TYPES.includes(raw)) return { type: raw, raw, mapped: false };
    const mapped = TYPE_ALIASES.get(raw) ?? null;
    return { type: mapped, raw, mapped: mapped !== null };
}
function normalizeType(value) { return normalizeTypeInfo(value).type; }
function normalizeRole(value) {
    const raw = asString(value).trim().toLowerCase();
    return FIGURE_ROLES.includes(raw) ? raw : 'unknown';
}
function normalizeSlot(value, role) {
    if (role !== 'option') return null;
    const raw = asString(value).trim().toUpperCase();
    return /^[A-D]$/.test(raw) ? raw : null;
}
function normalizeBBox(value) {
    if (!Array.isArray(value) || value.length !== 4) return null;
    const nums = value.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) return null;
    const [x0, y0, x1, y1] = nums.map((n) => Math.max(0, Math.min(1, n)));
    if (!(x0 < x1 && y0 < y1)) return null;
    return [x0, y0, x1, y1].map((n) => Number(n.toFixed(4)));
}
function normalizeConfidence(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
}

/**
 * 按命令名遍历 \cmd{...}（支持嵌套花括号/转义），用 getReplacement(content) 决定是否改写参数。
 * 返回 null 表示保留原样；返回字符串表示替换为 `{字符串}`。用于把答案命令统一规范为占位符。
 */
function replaceCommandArgs(text, command, getReplacement) {
    const source = String(text ?? '');
    const marker = `\\${command}`;
    let out = '';
    let i = 0;
    let changed = 0;
    while (i < source.length) {
        const at = source.indexOf(marker, i);
        if (at < 0) { out += source.slice(i); break; }
        const after = source[at + marker.length] || '';
        if (/[A-Za-z]/.test(after)) { out += source.slice(i, at + marker.length); i = at + marker.length; continue; }
        out += source.slice(i, at + marker.length);
        let j = at + marker.length;
        while (j < source.length && /[ \t]/.test(source[j])) { out += source[j]; j += 1; }
        if (source[j] !== '{') { i = j; continue; }
        let depth = 0;
        let k = j;
        for (; k < source.length; k += 1) {
            const ch = source[k];
            if (ch === '\\') { k += 1; continue; }
            if (ch === '{') depth += 1;
            else if (ch === '}') { depth -= 1; if (depth === 0) break; }
        }
        if (k >= source.length) { out += source.slice(j); i = source.length; break; }
        const content = source.slice(j + 1, k);
        const replacement = getReplacement(content);
        if (typeof replacement === 'string' && replacement !== content) {
            out += `{${replacement}}`;
            changed += 1;
        } else {
            out += `{${content}}`;
        }
        i = k + 1;
    }
    return { text: out, changed };
}

/** 统一规范化模型 JSON；返回附带结构性问题，不静默丢弃。 */
export function normalizeModelResult(raw, { mode, sourceName = 'source' } = {}) {
    const issues = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('模型返回的不是 JSON 对象');
    const rawProblems = Array.isArray(raw.problems) ? raw.problems : [];
    const rawFigures = Array.isArray(raw.figures) ? raw.figures : [];
    const usedIds = new Set();
    const problems = rawProblems.map((item, index) => {
        let id = asString(item?.id).trim() || `p${index + 1}`;
        if (usedIds.has(id)) { const fixed = `${id}-${index + 1}`; issues.push({ level: 'warn', code: 'duplicate-problem-id', message: `题目 id 重复：${id}，已改为 ${fixed}` }); id = fixed; }
        usedIds.add(id);
        let qtex = asString(item?.qtex ?? item?.q_tex ?? item?.tex).trim();
        qtex = qtex.replace(/^```(?:latex|tex)?\s*/i, '').replace(/```\s*$/i, '').trim();
        const extraWarnings = [];
        const typeInfo = normalizeTypeInfo(item?.type);
        const type = typeInfo.type;
        if (typeInfo.raw !== '' && typeInfo.type === null) {
            issues.push({ level: 'warn', code: 'invalid-type', message: `题目 ${id} 的题型“${typeInfo.raw}”不在三类枚举内，已置 null 交由本地 detectType 兜底` });
        }
        if (typeInfo.mapped) extraWarnings.push(`题型“${typeInfo.raw}”已按三类口径归一为“${typeInfo.type}”`);
        // 服务端确定性修复：选项图 \djyxx 的 4 个图片占位符。模型偶发把参数写成
        // \djyxx{选项图} 单参数四项 或 \djyxx{占位符}{占位符}… 少写/多写外层花括号；
        // 只要 \djyxx 后紧跟恰好 4 个 {{fig:id}} 占位符（允许各异的花括号包层与空白），
        // 一律规范为 4 个参数：每个参数 = {占位符}（即 \djyxx{{{fig:a}}}{{{fig:b}}}…）。
        const djyxxFigSeq = /\\djyxx\s*((?:\s*\{*\s*\{\{\s*fig\s*:\s*[^}]+\s*\}\}\s*\}*){4})/g;
        if (djyxxFigSeq.test(qtex)) {
            qtex = qtex.replace(djyxxFigSeq, (match, body) => {
                const refs = [...body.matchAll(/\{\{\s*fig\s*:\s*([^}]+?)\s*\}\}/g)].map((m) => `{{fig:${m[1].trim()}}}`);
                if (refs.length !== 4) return match;
                return `\\djyxx${refs.map((ref) => `{${ref}}`).join('')}`;
            });
            extraWarnings.push('服务端修复了 \\djyxx 四个选项图占位符的参数花括号');
        }
        // GuaTeX 占位符规范化（对齐 gua-learningplan-organizer）：
        // ① \djytk 只留占位 {答案}：空参数、真答案、连续下划线全部归一（真答案写进会泄给学生版）。
        const tkFix = replaceCommandArgs(qtex, 'djytk', () => '答案');
        if (tkFix.changed > 0) {
            qtex = tkFix.text;
            extraWarnings.push(`服务端将 ${tkFix.changed} 处 \\djytk 填空规范为 \\djytk{答案}`);
            issues.push({ level: 'warn', code: 'djytk-placeholder-normalized', message: `题目 ${id} 的 ${tkFix.changed} 处 \\djytk 已规范为 \\djytk{答案}`, problemId: id });
        }
        const rawBlankCount = (qtex.match(/(?<!\\)_{2,}/g) || []).length;
        if (rawBlankCount > 0) {
            qtex = qtex.replace(/(?<!\\)_{2,}/g, '\\djytk{答案}');
            extraWarnings.push(`服务端将 ${rawBlankCount} 处连续下划线填空规范为 \\djytk{答案}`);
        }
        // ② \djykh 空占位（含纯空白）→ \djykh{答案}
        const khFix = replaceCommandArgs(qtex, 'djykh', (content) => (content.trim() === '' ? '答案' : null));
        if (khFix.changed > 0) {
            qtex = khFix.text;
            extraWarnings.push(`服务端将 ${khFix.changed} 处 \\djykh 空括号规范为 \\djykh{答案}`);
        }
        // ③ 选择题题干末尾必须有 \djykh{答案}；模型常写成手写空括号（ ）/（　　）/( )，按占位替换；漏写则补在题尾。
        const isChoice = type === '选择题' || /\\djyxx\b/.test(qtex);
        if (isChoice) {
            if (!/\\djykh\s*\{/.test(qtex)) {
                const blankParen = /[（(][\s\u3000~～]*[）)]/g;
                let last = null;
                let match;
                while ((match = blankParen.exec(qtex)) !== null) last = { index: match.index, length: match[0].length };
                if (last) {
                    qtex = `${qtex.slice(0, last.index)}\\djykh{答案}${qtex.slice(last.index + last.length)}`;
                } else {
                    const anchor = /\\begin\{center\}|\\begin\{flushright\}|\\djyxx\b|\\end\{djyproblem\}/.exec(qtex);
                    if (anchor) qtex = `${qtex.slice(0, anchor.index)}\\djykh{答案}\n\n${qtex.slice(anchor.index)}`;
                    else qtex = `${qtex}\n\\djykh{答案}`;
                }
                extraWarnings.push('服务端为选择题补全 \\djykh{答案} 占位');
                issues.push({ level: 'warn', code: 'djykh-placeholder-added', message: `题目 ${id} 缺少 \\djykh{答案}，服务端已补全`, problemId: id });
            } else {
                // \djykh 自带青框括号，紧邻的手写空括号去掉
                qtex = qtex.replace(/[（(][\s\u3000~～]*[）)]\s*(\\djykh\s*\{[^{}]*\})/g, '$1');
                qtex = qtex.replace(/(\\djykh\s*\{[^{}]*\})\s*[（(][\s\u3000~～]*[）)]/g, '$1');
            }
            // \djykh 与后续 \djyxx / 图 / 手写选项之间必须空一行（功能正确性）
            qtex = qtex.replace(/(\\djykh\s*\{[^{}]*\})([ \t]*\n)?[ \t]*(?=\\(?:djyxx|begin\{center\}|begin\{flushright\}|noindent\b|includegraphics|textbf))/g, '$1\n\n');
        }
        // 去掉误带的文档壳（只保留题目块）
        const docBody = /\\begin\{document\}[\s\S]*?\\end\{document\}/.exec(qtex);
        if (docBody) qtex = docBody[0].replace(/^\\begin\{document\}/, '').replace(/\\end\{document\}$/, '').trim();
        let wrappedByServer = false;
        const blocks = [...qtex.matchAll(/\\begin\{djyproblem\}[\s\S]*?\\end\{djyproblem\}/g)].map((m) => m[0]);
        if (blocks.length === 0 && qtex !== '') {
            qtex = `\\begin{djyproblem}\n${qtex}\n\\end{djyproblem}`;
            wrappedByServer = true;
        } else if (blocks.length > 1) {
            issues.push({ level: 'error', code: 'multiple-djyproblem-blocks', message: `题目 ${id} 的 qtex 含 ${blocks.length} 个 djyproblem 环境` });
        } else if (blocks.length === 1) {
            const outside = qtex.replace(blocks[0], '').trim();
            if (outside !== '') {
                issues.push({ level: 'warn', code: 'qtex-outside-text-stripped', message: `题目 ${id} 的 qtex 在 djyproblem 外有额外文字，已丢弃` });
                qtex = blocks[0];
            }
        } else {
            issues.push({ level: 'error', code: 'empty-qtex', message: `题目 ${id} 没有 qtex 内容` });
        }
        let answer = asString(item?.answer).trim();
        let analysis = asString(item?.analysis).trim();
        return {
            id,
            title: asString(item?.title).trim() || `第${index + 1}题`,
            typeOriginal: typeInfo.raw || null,
            type,
            qtex,
            answer: answer === '' ? null : answer,
            analysis: analysis === '' ? null : analysis,
            solvedByAI: item?.solvedByAI === true,
            confidence: normalizeConfidence(item?.confidence),
            warnings: [
                ...(Array.isArray(item?.warnings) ? item.warnings.map((w) => asString(w)).filter(Boolean) : []),
                ...extraWarnings
            ],
            wrappedByServer
        };
    });

    const seenFigIds = new Set();
    const figureProblemIds = new Set(problems.map((p) => p.id));
    const figures = rawFigures.map((item, index) => {
        let id = asString(item?.id).trim() || `f${index + 1}`;
        if (seenFigIds.has(id)) { const fixed = `${id}-${index + 1}`; issues.push({ level: 'warn', code: 'duplicate-figure-id', message: `图 id 重复：${id}，已改为 ${fixed}` }); id = fixed; }
        seenFigIds.add(id);
        const role = normalizeRole(item?.role);
        const slot = normalizeSlot(item?.slot, role);
        const bbox = normalizeBBox(item?.bbox);
        let problemId = asString(item?.problemId ?? item?.questionId ?? '').trim();
        if (problemId === '' && item?.question != null) {
            const n = String(item.question).trim();
            problemId = /^\d+$/.test(n) ? `p${n}` : n;
        }
        if (problemId !== '' && !figureProblemIds.has(problemId)) {
            issues.push({ level: 'warn', code: 'figure-unknown-problem', message: `图 ${id} 指向不存在的题号 ${problemId}` });
        }
        return {
            id,
            problemId: problemId || null,
            ref: asString(item?.ref).trim(),
            role,
            slot,
            page: Number.isFinite(Number(item?.page)) ? Number(item.page) : null,
            bbox,
            widthRatio: Number.isFinite(Number(item?.widthRatio)) ? Math.max(0, Math.min(1, Number(item.widthRatio))) : null,
            confidence: normalizeConfidence(item?.confidence),
            reason: asString(item?.reason).trim(),
            rawSlotInvalid: role === 'option' && slot === null
        };
    });

    const pageMap = Array.isArray(raw.pageMap) ? raw.pageMap.map((entry) => ({
        page: Number(entry?.page),
        problemIds: Array.isArray(entry?.problemIds) ? entry.problemIds.map((v) => asString(v)) : []
    })).filter((entry) => Number.isFinite(entry.page)) : [];
    const unreadable = Array.isArray(raw.unreadable) ? raw.unreadable.map((u) => ({ ref: asString(u?.ref), reason: asString(u?.reason) })) : [];
    const warnings = Array.isArray(raw.warnings) ? raw.warnings.map((w) => asString(w)).filter(Boolean) : [];
    const schemaVersion = Number(raw.schemaVersion);
    if (schemaVersion !== SCHEMA_VERSION) issues.push({ level: 'warn', code: 'schema-version', message: `schemaVersion=${raw.schemaVersion ?? '缺失'}，按 1 处理` });
    if (raw.mode !== mode) issues.push({ level: 'warn', code: 'mode-mismatch', message: `模型 mode=${raw.mode ?? '缺失'}，请求 mode=${mode}` });
    for (const p of problems) if (p.wrappedByServer) p.warnings.push('服务端补全了 djyproblem 外壳');
    return { schemaVersion: SCHEMA_VERSION, mode, problems, figures, pageMap, unreadable, warnings, issues, sourceName };
}

function placeholdersIn(qtex) {
    const out = [];
    const re = /\{\{\s*fig\s*:\s*([^}]+?)\s*\}\}/g;
    let match;
    while ((match = re.exec(String(qtex))) !== null) out.push({ raw: match[0], id: match[1].trim(), index: match.index });
    return out;
}
function candidateNormalizedBBox(candidate, pageSizePt) {
    if (!candidate?.bbox_pt || !Array.isArray(pageSizePt) || pageSizePt.length !== 2) return null;
    const [w, h] = pageSizePt;
    if (!(w > 0 && h > 0)) return null;
    return [candidate.bbox_pt[0] / w, candidate.bbox_pt[1] / h, candidate.bbox_pt[2] / w, candidate.bbox_pt[3] / h].map((v) => Number(v.toFixed(4)));
}
/** 解析 qtex 中每个 \djyxx 后面紧跟的花括号参数个数（支持嵌套花括号/转义）。 */
function djyxxArgCounts(qtex) {
    const text = String(qtex ?? '');
    const out = [];
    const re = /\\djyxx\b/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        let i = m.index + m[0].length;
        let count = 0;
        while (i < text.length) {
            while (i < text.length && /\s/.test(text[i])) i += 1;
            if (text[i] !== '{') break;
            let depth = 0;
            for (; i < text.length; i += 1) {
                const ch = text[i];
                if (ch === '\\') { i += 1; continue; }
                if (ch === '{') depth += 1;
                else if (ch === '}') { depth -= 1; if (depth === 0) { i += 1; break; } }
            }
            count += 1;
        }
        out.push(count);
    }
    return out;
}

function bboxDiff(a, b) {
    if (!a || !b) return null;
    return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
}

/**
 * 结构 / 引用一致性校验：不抛错（便于冒烟观察），返回 errors/warnings 列表。
 */
export function validateRecognition(result, { candidates = [], pageSizePt = null, pageCount = 0, solveMissingAnswer = false, localFigures = [] } = {}) {
    const issues = [];
    const add = (level, code, message, extra = {}) => issues.push({ level, code, message, ...extra });
    if (!MODES.includes(result.mode)) add('error', 'bad-mode', `非法 mode：${result.mode}`);
    const candidateById = new Map(candidates.map((c) => [c.id, c]));
    const problemById = new Map(result.problems.map((p) => [p.id, p]));
    const figureById = new Map(result.figures.map((f) => [f.id, f]));
    const refCount = new Map();
    const placeholderById = new Map();

    for (const problem of result.problems) {
        const ph = placeholdersIn(problem.qtex);
        placeholderById.set(problem.id, ph);
        if (!/\\begin\{djyproblem\}[\s\S]*\\end\{djyproblem\}/.test(problem.qtex)) add('error', 'qtex-missing-env', `题目 ${problem.id} 缺少完整 djyproblem 环境`, { problemId: problem.id });
        if (/\\documentclass|\\begin\{document\}|\\begin\{djyproblem\}/.test(problem.qtex.replace(/\\begin\{djyproblem\}/, ''))) add('error', 'qtex-document-shell', `题目 ${problem.id} 仍含文档壳或重复环境`, { problemId: problem.id });
        if (problem.type === null) add('warn', 'type-null', `题目 ${problem.id} 未返回合法题型，将交给本地 detectType 兜底`, { problemId: problem.id });
        const isChoiceProblem = problem.type === '选择题' || /\\djyxx\b/.test(problem.qtex);
        if (isChoiceProblem && !/\\djykh\s*\{/.test(problem.qtex)) add('error', 'choice-missing-djykh', `题目 ${problem.id} 为选择题但缺少 \\djykh{答案} 占位`, { problemId: problem.id });
        if (/\\djytk\s*\{([^{}]*)\}/.test(problem.qtex)) {
            const badTk = [...problem.qtex.matchAll(/\\djytk\s*\{([^{}]*)\}/g)].map((m) => m[1].trim()).filter((v) => v !== '答案');
            if (badTk.length > 0) add('warn', 'djytk-not-placeholder', `题目 ${problem.id} 的 \\djytk 应只留占位 {答案}，发现 ${badTk.length} 处非占位内容`, { problemId: problem.id });
        }
        if (/\\djykh\s*\{[^{}]*\}[ \t]*\n?[ \t]*(?=\\djyxx)/.test(problem.qtex)) add('warn', 'djykh-no-blank-line', `题目 ${problem.id} 的 \\djykh 与 \\djyxx 之间缺少空行`, { problemId: problem.id });
        for (const count of djyxxArgCounts(problem.qtex)) {
            if (count !== 4) add('error', 'djyxx-arg-count', `题目 ${problem.id} 的 \\djyxx 参数个数为 ${count}（必须恰好 4 个），会导致 XeLaTeX 编译失败`, { problemId: problem.id });
        }
        if (problem.solvedByAI && !solveMissingAnswer) add('error', 'ai-solve-not-allowed', `题目 ${problem.id} 标注 solvedByAI=true，但请求未允许 AI 解答`, { problemId: problem.id });
        // 选择题固定带 \djykh{答案}、填空固定带 \djytk{答案} 占位，不算「有答案」；只有命令内出现非占位内容才算结构含答案。
        const commandHasRealContent = (cmd) => [...problem.qtex.matchAll(new RegExp(`\\\\${cmd}\\s*\\{([^{}]*)\\}`, 'g'))]
            .some((m) => { const v = m[1].trim(); return v !== '' && v !== '答案'; });
        const hasAnswerStruct = commandHasRealContent('djyda') || commandHasRealContent('djykh') || /\\begin\{djyjiexi\}/.test(problem.qtex);
        if (!solveMissingAnswer && !problem.answer && !problem.analysis && hasAnswerStruct) {
            add('warn', 'qtex-has-answer-but-fields-empty', `题目 ${problem.id} qtex 含答案/解析结构，但 answer/analysis 字段为空，请核对源文是否自带答案`, { problemId: problem.id });
        }
        for (const item of ph) {
            const figure = figureById.get(item.id);
            if (!figure) { add('error', 'placeholder-unknown-figure', `题目 ${problem.id} 引用了不存在的图 id ${item.id}`, { problemId: problem.id }); continue; }
            if (figure.problemId !== problem.id) add('error', 'figure-problem-mismatch', `图 ${item.id} 的 problemId=${figure.problemId}，却在题目 ${problem.id} 中被引用`, { problemId: problem.id });
            if (['answer', 'unknown'].includes(figure.role)) add('error', 'placeholder-forbidden-role', `图 ${item.id} 角色为 ${figure.role}，不应放入题区`, { problemId: problem.id });
            refCount.set(item.id, (refCount.get(item.id) || 0) + 1);
        }
        if (result.mode === 'pdf_full') {
            for (const fig of result.figures.filter((f) => f.problemId === problem.id && ['stem', 'option', 'experiment', 'data'].includes(f.role))) {
                if (!ph.some((p) => p.id === fig.id)) add('warn', 'figure-not-referenced', `图 ${fig.id}（题目 ${problem.id}）未在 qtex 中引用`, { problemId: problem.id });
            }
        }
    }
    for (const figure of result.figures) {
        const count = refCount.get(figure.id) || 0;
        if (count > 1) add('error', 'figure-referenced-multiple', `图 ${figure.id} 被引用 ${count} 次（应只引用一次）`);
        if (figure.role === 'option' && !figure.slot) add('warn', 'option-slot-missing', `选项图 ${figure.id} 缺少合法 slot(A-D)`);
        if (!QUESTION_TYPES.includes(problemById.get(figure.problemId)?.type) && figure.problemId) {
            // 题 type 为空由 detectType 兜底，不阻止
        }
        if (result.mode === 'pdf_full') {
            if (figure.ref && figure.ref !== 'page') {
                const candidate = candidateById.get(figure.ref);
                if (!candidate) add('error', 'unknown-candidate-ref', `图 ${figure.id} 引用了不存在的候选图 ${figure.ref}`);
                else {
                    if (figure.page != null && candidate.page !== figure.page) add('warn', 'figure-page-mismatch', `图 ${figure.id} 页码 ${figure.page} 与候选图 ${figure.ref} 的页码 ${candidate.page} 不一致`);
                    const expected = candidateNormalizedBBox(candidate, pageSizePt);
                    const diff = bboxDiff(figure.bbox, expected);
                    if (diff != null && diff > BBOX_DRIFT_TOL) add('warn', 'figure-bbox-drift', `图 ${figure.id} 的 bbox 与本地候选 ${figure.ref} 偏差 ${diff.toFixed(3)}（不一致，按模型 bbox 重新裁切）`);
                }
            } else if (figure.ref === 'page' || figure.ref === '') {
                if (!figure.bbox) add('error', 'figure-missing-bbox', `图 ${figure.id} 使用页面坐标但缺少合法 bbox`);
            }
            // 页码/页框合法性：越界页码无法裁切，直接判错（避免 p15@8页 这类整单失败）
            if (figure.page != null) {
                if (!Number.isInteger(figure.page) || figure.page < 1 || (pageCount > 0 && figure.page > pageCount)) {
                    add('error', 'figure-page-out-of-range', `图 ${figure.id} 的 page=${figure.page} 超出页码范围 1..${pageCount || '?'}`);
                }
            } else if (figure.bbox || figure.ref === 'page' || figure.ref === '') {
                add('error', 'figure-missing-page', `图 ${figure.id} 缺少合法页码 page`);
            }
            if (figure.bbox) {
                const bw = figure.bbox[2] - figure.bbox[0];
                const bh = figure.bbox[3] - figure.bbox[1];
                if (bw < 0.01 || bh < 0.01) add('warn', 'figure-bbox-tiny', `图 ${figure.id} 的 bbox 宽高 ${bw.toFixed(3)}×${bh.toFixed(3)} 过小，疑似定位错误`);
                else if (bw > 0.98 && bh > 0.98) add('warn', 'figure-bbox-fullpage', `图 ${figure.id} 的 bbox 几乎覆盖整页（${bw.toFixed(2)}×${bh.toFixed(2)}），疑似未定位到题图`);
            }
        } else if (result.mode === 'image_full') {
            const candidate = figure.ref && figure.ref !== 'source' ? candidateById.get(figure.ref) : null;
            if (candidate) {
                const expected = candidate.bbox_norm ?? null;
                const diff = bboxDiff(figure.bbox, expected);
                if (diff != null && diff > BBOX_DRIFT_TOL) add('warn', 'figure-bbox-drift', `图 ${figure.id} 的 bbox 与本地候选 ${figure.ref} 偏差 ${diff.toFixed(3)}（不一致，按模型 bbox 重新裁切）`);
                if (figure.page != null && figure.page !== 1) add('warn', 'figure-page-mismatch', `image_full 图 ${figure.id} 的 page=${figure.page} 应为 1`);
            } else if (figure.ref === 'source' || figure.ref === '') {
                if (!figure.bbox) add('error', 'figure-missing-bbox', `图 ${figure.id} 使用 source 坐标但缺少合法 bbox`);
            } else {
                add('error', 'unknown-candidate-ref', `image_full 图 ${figure.id} 引用了不存在的候选图 ${figure.ref}`);
            }
        } else if (result.mode === 'selection' && result.figures.length > 0 && localFigures.length === 0) {
            add('warn', 'selection-has-figures', 'selection 场景未提供本地框选图清单，却返回了 figures');
        } else if (result.mode === 'selection' && localFigures.length > 0) {
            const local = new Map(localFigures.map((f) => [f.id, f]));
            if (!local.has(figure.id)) add('error', 'selection-unknown-local-figure', `selection 图 ${figure.id} 不在本地框选图清单中`);
            else {
                const meta = local.get(figure.id);
                if (figure.role !== 'unknown' && meta.role && figure.role !== meta.role) add('warn', 'selection-role-mismatch', `selection 图 ${figure.id} 角色与本地清单不一致（以本地为准）`);
                if (meta.role === 'option' && meta.slot && figure.slot !== meta.slot) add('warn', 'selection-slot-mismatch', `选项图 ${figure.id} 槽位与本地清单不一致（以本地为准）`);
            }
        }
        if (figure.confidence < 0.6) add('warn', 'figure-low-confidence', `图 ${figure.id} 置信度 ${figure.confidence} 低于 0.6，标 needsReview`);
    }
    if (result.mode === 'pdf_full' && pageCount > 0) {
        const pages = new Map(result.pageMap.map((e) => [e.page, e]));
        for (let page = 1; page <= pageCount; page += 1) {
            if (!pages.has(page)) add('warn', 'page-map-missing', `pageMap 缺少第 ${page} 页`);
        }
        for (const entry of result.pageMap) {
            if (pageCount > 0 && (!Number.isFinite(entry.page) || entry.page < 1 || entry.page > pageCount)) {
                add('warn', 'page-map-page-out-of-range', `pageMap 页码 ${entry.page} 超出页码范围 1..${pageCount}`);
            }
            for (const pid of entry.problemIds) if (!problemById.has(pid)) add('warn', 'page-map-unknown-problem', `pageMap 第 ${entry.page} 页引用不存在的题 ${pid}`);
        }
        for (const problem of result.problems) {
            if (!result.pageMap.some((entry) => entry.problemIds.includes(problem.id))) add('warn', 'problem-not-in-page-map', `题目 ${problem.id} 未出现在 pageMap 中`);
        }
    }
    return issues;
}

function cropFileToProblem({ sourceFile, outDir, name, crop = null, dpi = RENDER_DPI }) {
    return prepImageFile(sourceFile, outDir, { name, crop, dpi });
}

/** 答案/解析是否为有效内容（排除空串与占位词）。 */
function hasRealAnswerContent(value) {
    const text = String(value ?? '').trim();
    return text !== '' && !/^(?:答案|解析|略)$/.test(text);
}

/** q.tex 是否缺少 answer/analysis 对应的答案结构（缺才回填，已有真实内容不覆盖）。 */
function needsAnswerBackfill(tex, { isChoice, answer, analysis }) {
    const hasAns = hasRealAnswerContent(answer);
    const hasAna = String(analysis ?? '').trim() !== '';
    if (!hasAns && !hasAna) return false;
    if (isChoice) {
        const kh = findBraceArg(tex, '\\djykh');
        const answerMissing = hasAns && kh !== null && !hasRealAnswerContent(kh);
        const analysisMissing = hasAna && !(findEnv(tex, 'djyjiexi')?.trim());
        return answerMissing || analysisMissing;
    }
    const da = findBraceArg(tex, '\\djyda');
    const answerMissing = hasAns && (da === null || !hasRealAnswerContent(da));
    const analysisMissing = hasAna && !(findEnv(tex, 'djyjiexi')?.trim());
    return answerMissing || analysisMissing;
}

/** 组装 apply.py 需要的求解结果结构（答案/解析落点规则全部交给 apply.py）。 */
function buildQtexApplyResult({ tex, type, isChoice, answer, analysis }) {
    const ans = String(answer ?? '').trim();
    const ana = String(analysis ?? '').trim();
    const result = { type: type ?? '', answer: ans, analysis: ana };
    if (isChoice) {
        // apply.py 对选择题会用 answer 重写 \\djykh{...}；没有真实答案时保留原占位，避免清空。
        if (!hasRealAnswerContent(ans)) {
            const current = findBraceArg(tex, '\\djykh');
            result.answer = current && current.trim() !== '' ? current.trim() : '答案';
        }
    } else if (hasRealAnswerContent(ans)) {
        result.tex_answer = `\\djyda{${ans}}`;
    }
    if (ana !== '') result.tex_jiexi = `\\begin{djyjiexi}\n${ana}\n\\end{djyjiexi}`;
    return result;
}

/**
 * 按校验后的配对结果落地题图并用本地实测宽度替换占位符，输出每题目录 q.tex + fig/qN.png。
 * 规则：qN 编号按每道题内占位符首次出现顺序；优先复用本地候选裁切产物。
 */
export async function materializeProblems({ result, outRoot, prepared, options = {} }) {
    const { pageFiles = [], candidates = [], pageSizePt = null, dpi = RENDER_DPI, sourceImage = null, sourceSize = null, localFigures = [] } = prepared;
    const candidateById = new Map(candidates.map((c) => [c.id, c]));
    const figureById = new Map(result.figures.map((f) => [f.id, f]));
    const usedCandidates = new Set();
    const materialized = [];
    ensureDir(outRoot);

    for (const problem of result.problems) {
        const problemDir = ensureDir(path.join(outRoot, problem.id));
        const figDir = ensureDir(path.join(problemDir, 'fig'));
        const ph = placeholdersIn(problem.qtex);
        const order = [];
        for (const p of ph) if (!order.includes(p.id)) order.push(p.id);
        const mapping = new Map();
        const figRecords = [];
        let n = 0;
        for (const figId of order) {
            const figure = figureById.get(figId);
            if (!figure) continue;
            n += 1;
            const qName = `q${n}`;
            let cropped = null;
            let cropFrom = '';
            let error = null;
            try {
                if (result.mode === 'pdf_full') {
                    const candidate = figure.ref && figure.ref !== 'page' ? candidateById.get(figure.ref) : null;
                    if (candidate && usedCandidates.has(candidate.id)) {
                        error = `候选图 ${candidate.id} 已被前面的题目占用`;
                    } else {
                        // 模型返回的 bbox 与本地候选（自估）不一致时，以模型返回的结果重新裁切组装；
                        // 一致（或模型未给 bbox）时直接复用本地候选裁图。
                        const candNorm = candidate ? candidateNormalizedBBox(candidate, pageSizePt) : null;
                        const drift = figure.bbox && candNorm ? bboxDiff(figure.bbox, candNorm) : null;
                        const modelWins = figure.bbox != null && (drift == null || drift > BBOX_DRIFT_TOL);
                        if (modelWins && figure.page != null && pageFiles[figure.page - 1]) {
                            const pageFile = pageFiles[figure.page - 1];
                            const size = readPngSize(pageFile);
                            const bbox = figure.bbox;
                            const px = [
                                Math.floor(bbox[0] * size.width), Math.floor(bbox[1] * size.height),
                                Math.ceil(bbox[2] * size.width), Math.ceil(bbox[3] * size.height)
                            ];
                            const cut = await prepImageFile(pageFile, figDir, { name: qName, crop: px, dpi });
                            cropped = cut;
                            cropFrom = `model-bbox:page-${figure.page}`;
                        } else if (candidate && candidate.usable && candidate.file && !usedCandidates.has(candidate.id)) {
                            usedCandidates.add(candidate.id);
                            cropped = {
                                file: path.join(figDir, `${qName}.png`),
                                widthCm: candidate.width_cm,
                                widthPx: candidate.width_px,
                                heightPx: candidate.height_px
                            };
                            fs.copyFileSync(candidate.file, cropped.file);
                            cropFrom = `candidate:${candidate.id}`;
                        } else if (figure.bbox && figure.page != null && pageFiles[figure.page - 1]) {
                            const pageFile = pageFiles[figure.page - 1];
                            const size = readPngSize(pageFile);
                            const bbox = figure.bbox;
                            const px = [
                                Math.floor(bbox[0] * size.width), Math.floor(bbox[1] * size.height),
                                Math.ceil(bbox[2] * size.width), Math.ceil(bbox[3] * size.height)
                            ];
                            const cut = await prepImageFile(pageFile, figDir, { name: qName, crop: px, dpi });
                            cropped = cut;
                            cropFrom = `model-bbox:page-${figure.page}`;
                        } else {
                            error = '既无可用本地候选图，也无合法页内 bbox';
                        }
                    }
                } else if (result.mode === 'image_full') {
                    const candidate = figure.ref && figure.ref !== 'source' ? candidateById.get(figure.ref) : null;
                    if (candidate && usedCandidates.has(candidate.id)) {
                        error = `候选图 ${candidate.id} 已被前面的题目占用`;
                    } else {
                        // 同 pdf_full：模型 bbox 与候选不一致时按模型 bbox 从源图重新裁切
                        const candNorm = candidate?.bbox_norm ?? null;
                        const drift = figure.bbox && candNorm ? bboxDiff(figure.bbox, candNorm) : null;
                        const modelWins = figure.bbox != null && (drift == null || drift > BBOX_DRIFT_TOL);
                        if (modelWins) {
                            if (!sourceImage || !fs.existsSync(sourceImage)) throw new Error('缺少源图文件');
                            const size = sourceSize || readPngSize(sourceImage);
                            if (!size) throw new Error('无法读取源图尺寸');
                            const px = [
                                Math.floor(figure.bbox[0] * size.width), Math.floor(figure.bbox[1] * size.height),
                                Math.ceil(figure.bbox[2] * size.width), Math.ceil(figure.bbox[3] * size.height)
                            ];
                            const cut = await prepImageFile(sourceImage, figDir, { name: qName, crop: px, dpi });
                            cropped = cut;
                            cropFrom = 'model-bbox:source';
                        } else if (candidate && candidate.usable && candidate.file && !usedCandidates.has(candidate.id)) {
                            usedCandidates.add(candidate.id);
                            cropped = {
                                file: path.join(figDir, `${qName}.png`),
                                widthCm: candidate.width_cm,
                                widthPx: candidate.width_px,
                                heightPx: candidate.height_px
                            };
                            fs.copyFileSync(candidate.file, cropped.file);
                            cropFrom = `image-candidate:${candidate.id}`;
                        } else {
                            error = 'image_full 图既无可用本地候选，也无合法 bbox';
                        }
                    }
                } else if (result.mode === 'selection') {
                    const local = localFigures.find((f) => f.id === figure.id);
                    if (!local || !local.file || !fs.existsSync(local.file)) throw new Error(`selection 缺少本地框选图 ${figure.id}`);
                    const cut = await prepImageFile(local.file, figDir, { name: qName, dpi });
                    cropped = cut;
                    cropFrom = `selection-local:${local.id}`;
                } else {
                    error = '未知识别模式，无法落地图片';
                }
            } catch (err) {
                error = String(err?.message ?? err);
            }
            if (!cropped || !fs.existsSync(cropped.file)) {
                figRecords.push({ id: figId, target: null, error, figure });
                continue;
            }
            mapping.set(figId, { file: `fig/${qName}.png`, absPath: cropped.file, widthCm: Number(cropped.widthCm) || 0, widthPx: cropped.widthPx, heightPx: cropped.heightPx, cropFrom });
            figRecords.push({
                id: figId,
                ref: figure.ref,
                role: figure.role,
                slot: figure.slot,
                page: figure.page,
                bbox: figure.bbox,
                widthRatioHint: figure.widthRatio,
                widthCm: Number(cropped.widthCm) || 0,
                widthPx: cropped.widthPx,
                heightPx: cropped.heightPx,
                file: `fig/${qName}.png`,
                cropFrom,
                confidence: figure.confidence,
                needsReview: figure.confidence < 0.6 || ['answer', 'unknown'].includes(figure.role),
                reason: figure.reason
            });
        }

        let tex = problem.qtex;
        const replaceIssues = [];
        for (const item of ph) {
            const mapped = mapping.get(item.id);
            if (!mapped) { replaceIssues.push(`占位符 ${item.raw} 没有可落地的本地图片`); continue; }
            const width = mapped.widthCm > 0 ? `[width=${mapped.widthCm.toFixed(2)}cm]` : '';
            tex = tex.replace(item.raw, `\\includegraphics${width}{${mapped.file}}`);
        }
        const formatTex = (text) => {
            try {
                const { formatGuatex } = require('../../v1/lib/host/tex-format.cjs');
                const formatted = formatGuatex(text);
                if (formatted?.ok && typeof formatted.tex === 'string') return formatted.tex;
            } catch (error) {
                replaceIssues.push(`formatGuatex 失败：${String(error?.message ?? error)}`);
            }
            return text;
        };
        tex = formatTex(tex);

        // 兜底题型：模型给 null 时用既有 detectType（答案回填前先确定是否选择题）
        let finalType = problem.type;
        if (!finalType) {
            try {
                const metaRules = require('../../v1/lib/host/meta-rules.cjs');
                const detected = metaRules.detectType(tex);
                finalType = normalizeType(detected?.type);
            } catch { finalType = null; }
        }

        // AI 解答/源文答案回填 q.tex：复用编辑页「模型求解 → 应用并保存」同一 apply.py（不另写回填实现）。
        let answerBackfilled = false;
        const isChoiceForApply = finalType === '选择题' || /\\djyxx\b/.test(tex) || /\\djykh\s*\{/.test(tex);
        if (needsAnswerBackfill(tex, { isChoice: isChoiceForApply, answer: problem.answer, analysis: problem.analysis })) {
            try {
                const applyResult = buildQtexApplyResult({ tex, type: finalType ?? '', isChoice: isChoiceForApply, answer: problem.answer, analysis: problem.analysis });
                const applied = await applySolutionToQtex(tex, applyResult);
                if (typeof applied.tex === 'string' && applied.tex.trim() !== '' && applied.tex !== tex) {
                    tex = formatTex(applied.tex).replace(/\s+$/, '');
                    answerBackfilled = true;
                    problem.warnings.push('服务端已复用 apply.py 将答案/解析回填到 q.tex');
                }
            } catch (error) {
                replaceIssues.push(`答案/解析回填 q.tex 失败：${String(error?.message ?? error)}`);
            }
        }

        // 装配定稿前规范自检 + 无损自动修复（异常静默降级；提示走 problem.warnings，不阻断入库）
        try {
            const spec = repairQtexText(`${tex.replace(/\s+$/, '')}\n`);
            if (spec.changed) {
                tex = spec.tex.replace(/\s+$/, '');
                problem.warnings.push(`规范自动修复 ${spec.specFixed} 项`);
            }
            if (spec.specWarnings.length) {
                problem.warnings.push(`规范提示 ${spec.specWarnings.length} 条：${spec.specNotice}`);
            }
        } catch { /* 规范检查异常不影响装配 */ }

        for (const count of djyxxArgCounts(tex)) {
            if (count !== 4) replaceIssues.push(`\\djyxx 参数个数为 ${count}（应为 4 个）`);
        }
        const referencedFiles = [...tex.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)].map((m) => m[1]);
        const missingFiles = referencedFiles.filter((rel) => !fs.existsSync(path.join(problemDir, rel)));
        const leftoverPlaceholders = placeholdersIn(tex);
        if (missingFiles.length > 0) replaceIssues.push(`q.tex 引用了不存在的图片：${missingFiles.join(', ')}`);
        if (leftoverPlaceholders.length > 0) replaceIssues.push(`仍有未替换占位符：${leftoverPlaceholders.map((p) => p.raw).join(', ')}`);
        const qtexPath = path.join(problemDir, 'q.tex');
        fs.writeFileSync(qtexPath, `${tex.replace(/\s+$/, '')}\n`, 'utf8');

        materialized.push({
            id: problem.id,
            title: problem.title,
            type: finalType,
            typeFromModel: problem.type,
            dir: problemDir,
            qtexPath,
            qtex: fs.readFileSync(qtexPath, 'utf8'),
            answer: problem.answer,
            analysis: problem.analysis,
            solvedByAI: problem.solvedByAI,
            answerBackfilled,
            confidence: problem.confidence,
            warnings: problem.warnings,
            figures: figRecords,
            issues: replaceIssues,
            includeGraphics: referencedFiles
        });
    }
    return materialized;
}

function writePromptSnapshot(workDir, messages) {
    fs.writeFileSync(path.join(workDir, 'prompt.json'), JSON.stringify({
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        messages: messages.map((m) => ({
            role: m.role,
            content: typeof m.content === 'string' ? m.content : m.content.map((part) => part.type === 'text' ? part : { type: 'image_url', image_url: { url: '<data-url-omitted>' } })
        }))
    }, null, 2), 'utf8');
}

async function callModelAndParse({ invoke, messages, workDir, callLog, log = true }) {
    const first = await invoke(messages);
    if (!first || first.ok !== true) throw Object.assign(new Error(first?.message || first?.error || '模型调用失败'), { code: first?.code || 'model-failed', raw: first });
    if (log) callLog.push({ attempt: 1, usage: first.usage ?? null, model: first.model ?? null, textLength: String(first.text ?? '').length });
    fs.writeFileSync(path.join(workDir, 'model-raw.txt'), String(first.text ?? ''), 'utf8');
    try {
        return extractJsonObject(first.text);
    } catch (error) {
        const repairMessages = buildRepairMessages({ rawText: first.text, error: error?.message });
        const second = await invoke(repairMessages);
        if (log) callLog.push({ attempt: 2, kind: 'json-repair', usage: second?.usage ?? null, model: second?.model ?? null, textLength: String(second?.text ?? '').length });
        fs.writeFileSync(path.join(workDir, 'model-repaired-raw.txt'), String(second?.text ?? ''), 'utf8');
        if (!second || second.ok !== true) throw new Error(`JSON 解析失败且修复调用失败：${second?.message || second?.error || error.message}`);
        return extractJsonObject(second.text);
    }
}

/**
 * PDF 核心冒烟入口（不依赖 HTTP 服务与前端）：
 *   prepare → prompt → model（可注入 callModel）→ parse（失败修复 1 次）→ normalize → validate → materialize
 */
export async function runPdfCoreRecognition({
    pdfPath,
    providerId,
    workDir,
    solveMissingAnswer = false,
    callModel = null,
    signal = null,
    temperature = 0.1,
    timeoutMs = 900000
} = {}) {
    if (!pdfPath || !fs.existsSync(pdfPath)) throw new Error(`PDF 不存在：${pdfPath}`);
    if (!workDir) throw new Error('缺少 workDir');
    ensureDir(workDir);
    const startedAt = Date.now();
    const prepared = await preparePdfInputs({ pdfPath, workDir });
    const messages = buildPdfMessages({ pdfPath, prepared, solveMissingAnswer });
    writePromptSnapshot(workDir, messages);
    const invoke = callModel || ((msgs) => modelChat({ providerId, messages: msgs, temperature, timeoutMs, signal }));
    const callLog = [];
    const parsed = await callModelAndParse({ invoke, messages, workDir, callLog });
    const result = normalizeModelResult(parsed, { mode: 'pdf_full', sourceName: path.basename(pdfPath) });
    const validationIssues = validateRecognition(result, {
        candidates: prepared.candidates,
        pageSizePt: prepared.extracted.pageSizePt,
        pageCount: prepared.pageFiles.length,
        solveMissingAnswer
    });
    const outRoot = ensureDir(path.join(workDir, 'out'));
    const problems = await materializeProblems({
        result,
        outRoot,
        prepared: { pageFiles: prepared.pageFiles, candidates: prepared.candidates, pageSizePt: prepared.extracted.pageSizePt, dpi: prepared.dpi }
    });
    const summary = {
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        pdfPath,
        sourceName: path.basename(pdfPath),
        mode: 'pdf_full',
        solveMissingAnswer,
        pageCount: prepared.pageFiles.length,
        candidateCount: prepared.candidates.length,
        candidateSheet: prepared.sheet ? { file: path.relative(workDir, prepared.sheet.file), count: prepared.sheet.count, cols: prepared.sheet.cols } : null,
        candidates: prepared.candidates.map((c) => ({
            id: c.id, page: c.page, source: c.source ?? 'embedded', width_cm_local: c.width_cm ?? null, width_cm_pdf: c.width_cm_pdf ?? null,
            width_px: c.width_px ?? null, height_px: c.height_px ?? null, usable: c.usable === true,
            file: c.file ? path.relative(workDir, c.file) : null, bbox_px: c.bbox_px ?? null
        })),
        probedPages: prepared.probedPages ?? [],
        modelCalls: callLog,
        modelResult: result,
        validationIssues,
        problems: problems.map((p) => ({ ...p, dir: path.relative(workDir, p.dir), qtexPath: path.relative(workDir, p.qtexPath) })),
        workDir
    };
    fs.writeFileSync(path.join(workDir, 'normalized.json'), JSON.stringify(result, null, 2), 'utf8');
    fs.writeFileSync(path.join(workDir, 'report.json'), JSON.stringify(summary, null, 2), 'utf8');
    return { summary, prepared, result, problems };
}


/**
 * image_full / selection 核心入口（不依赖 HTTP 服务与前端）。
 *
 * image_full：输入一张完整图/整页图，模型返回 source 归一化 bbox，由本地 prep_image.py 裁切。
 * selection：输入一张或多张框选图；可选 localFigures 为调用方已裁好并确定 id/role/slot 的本地选区图，
 *            模型只写 {{fig:<id>}} 占位、不重新配对；服务端用本地文件落地。
 */
export async function runImageCoreRecognition({
    mode,
    workDir,
    providerId,
    imagePath = '',
    selectionImages = [],
    localFigures = [],
    solveMissingAnswer = false,
    callModel = null,
    signal = null,
    temperature = 0.1,
    timeoutMs = 900000,
    sourceName = ''
} = {}) {
    if (!['image_full', 'selection'].includes(mode)) throw new Error(`runImageCoreRecognition 不支持模式：${mode}`);
    if (!workDir) throw new Error('缺少 workDir');
    ensureDir(workDir);
    const startedAt = Date.now();
    const localList = (Array.isArray(localFigures) ? localFigures : []).map((f, i) => ({
        id: String(f?.id || `lf-${i + 1}`),
        file: f?.file ? path.resolve(f.file) : '',
        role: ['stem', 'option', 'experiment', 'data'].includes(f?.role) ? f.role : 'stem',
        slot: f?.slot && /^[A-D]$/.test(String(f.slot).toUpperCase()) ? String(f.slot).toUpperCase() : null
    }));
    let prepared;
    let images = [];
    let candidatePayload = [];
    if (mode === 'image_full') {
        if (!imagePath || !fs.existsSync(imagePath)) throw new Error(`源图不存在：${imagePath}`);
        const full = await prepareImageFullInputs({ imagePath, workDir });
        const rotation = full.probe?.rotation || null;
        prepared = {
            sourceImage: full.sourceImage, sourceSize: full.sourceSize, candidates: full.candidates, dpi: RENDER_DPI,
            sheet: full.sheet,
            preprocess: {
                deskewApplied: rotation?.applied === true,
                rotationDeg: Number(rotation?.applied_deg) || 0,
                detectedDeg: Number(rotation?.detected_deg) || 0,
                probeError: full.probeError || null
            }
        };
        images = [{ label: `源图（整张图片${prepared.preprocess.deskewApplied ? `，已倾斜矫正 ${prepared.preprocess.rotationDeg}°` : '，未倾斜'}）`, dataUrl: imageDataUrl(full.sourceImage) }];
        if (full.sheet) {
            images.push({
                label: `候选图拼版（${full.sheet.count} 张本地候选裁图，按 fig-001… 升序、${full.sheet.cols} 列行优先；每格左上角标注 文件名 宽x高）`,
                dataUrl: imageDataUrl(full.sheet.file)
            });
            for (const candidate of full.candidates) {
                if (!candidate.usable || !candidate.file) continue;
                candidatePayload.push({ id: candidate.id, page: 1, width_cm: candidate.width_cm, bbox_norm: candidate.bbox_norm });
            }
        } else {
            for (const candidate of full.candidates) {
                if (!candidate.usable || !candidate.file) continue;
                images.push({ label: `候选图 ${candidate.id}（${candidate.width_cm}cm）`, dataUrl: imageDataUrl(candidate.file) });
                candidatePayload.push({ id: candidate.id, page: 1, width_cm: candidate.width_cm, bbox_norm: candidate.bbox_norm });
            }
        }
    } else {
        const files = (Array.isArray(selectionImages) ? selectionImages : [selectionImages]).filter((file) => file && fs.existsSync(file));
        if (files.length === 0) throw new Error('selection 缺少选区截图');
        for (const file of localList) {
            if (!file.file || !fs.existsSync(file.file)) throw new Error(`本地框选图不存在：${file.id}`);
        }
        prepared = { dpi: RENDER_DPI, localFigures: localList };
        images = files.map((file, i) => ({ label: `选区图 ${i + 1}`, dataUrl: imageDataUrl(file) }));
    }
    const name = sourceName || (mode === 'image_full' ? path.basename(imagePath) : (selectionImages[0] ? path.basename(selectionImages[0]) : 'selection'));
    const messages = buildMessages({
        mode,
        sourceName: name,
        sourceLabel: mode === 'image_full' ? '整张图片' : '局部框选',
        images,
        candidates: candidatePayload,
        candidateSheet: mode === 'image_full' && prepared.sheet ? { cols: prepared.sheet.cols, count: prepared.sheet.count } : null,
        localFigures: mode === 'selection' ? localList.map(({ id, role, slot }) => ({ id, role, slot })) : [],
        pageCount: mode === 'image_full' ? 1 : 0,
        solveMissingAnswer
    });
    writePromptSnapshot(workDir, messages);
    const invoke = callModel || ((msgs) => modelChat({ providerId, messages: msgs, temperature, timeoutMs, signal }));
    const callLog = [];
    const parsed = await callModelAndParse({ invoke, messages, workDir, callLog });
    const result = normalizeModelResult(parsed, { mode, sourceName: name });

    if (mode === 'selection' && localList.length > 0) {
        const localById = new Map(localList.map((f) => [f.id, f]));
        const used = new Set();
        for (const problem of result.problems) {
            for (const ph of placeholdersIn(problem.qtex)) {
                const local = localById.get(ph.id);
                if (!local || used.has(ph.id)) continue;
                used.add(ph.id);
                let figure = result.figures.find((f) => f.id === ph.id);
                if (!figure) {
                    figure = {
                        id: ph.id, problemId: problem.id, ref: `selection:${ph.id}`, role: local.role, slot: local.slot,
                        page: null, bbox: null, widthRatio: null, confidence: 1, reason: '本地框选图', rawSlotInvalid: false
                    };
                    result.figures.push(figure);
                } else {
                    figure.problemId = problem.id;
                    figure.ref = `selection:${ph.id}`;
                    figure.role = local.role;
                    figure.slot = local.slot;
                    figure.reason = figure.reason || '本地框选图';
                }
            }
        }
    }

    const validationIssues = validateRecognition(result, {
        candidates: mode === 'image_full' ? (prepared.candidates || []) : [],
        pageSizePt: null,
        pageCount: 0,
        solveMissingAnswer,
        localFigures: mode === 'selection' ? localList : []
    });
    const outRoot = ensureDir(path.join(workDir, 'out'));
    const problems = await materializeProblems({ result, outRoot, prepared });
    const summary = {
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        mode,
        sourceName: name,
        sourceImage: mode === 'image_full' ? path.relative(workDir, prepared.sourceImage) : null,
        preprocess: mode === 'image_full' ? prepared.preprocess : null,
        candidateSheet: mode === 'image_full' && prepared.sheet ? { file: path.relative(workDir, prepared.sheet.file), count: prepared.sheet.count, cols: prepared.sheet.cols } : null,
        candidateCount: mode === 'image_full' ? (prepared.candidates || []).length : 0,
        candidates: mode === 'image_full' ? (prepared.candidates || []).map((c) => ({ id: c.id, usable: c.usable, width_cm: c.width_cm ?? null, width_px: c.width_px ?? null, height_px: c.height_px ?? null, bbox_px: c.bbox_px ?? null, bbox_norm: c.bbox_norm ?? null, file: c.file ? path.relative(workDir, c.file) : null })) : [],
        selectionImages: mode === 'selection' ? selectionImages : [],
        localFigures: mode === 'selection' ? localList.map((f) => ({ ...f, file: path.basename(f.file) })) : [],
        solveMissingAnswer,
        modelCalls: callLog,
        modelResult: result,
        validationIssues,
        problems: problems.map((p) => ({ ...p, dir: path.relative(workDir, p.dir), qtexPath: path.relative(workDir, p.qtexPath) })),
        workDir
    };
    fs.writeFileSync(path.join(workDir, 'normalized.json'), JSON.stringify(result, null, 2), 'utf8');
    fs.writeFileSync(path.join(workDir, 'report.json'), JSON.stringify(summary, null, 2), 'utf8');
    return { summary, prepared, result, problems };
}
