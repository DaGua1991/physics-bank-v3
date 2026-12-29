/**
 * 考试阅卷 · 卷与答题卡产物生成（task runners 供 exam-jobs 调用）。
 *
 * 考试卷：build(guaExam) + compileProject（临时根在 <exam>/.export-tmp/<jobId>，不写题库根）。
 * 答题卡：vendor make_cards.mjs（一题一卡，参数全部由 exam 派生）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import platform from '../../platform.cjs';
import { activeBankRoot } from './bank-root.mjs';
import { createZip } from './zip-lite.mjs';
import { loadExam, saveExam, withExamMutex, examSubdir, audit, nowIso } from './exam-store.mjs';
import { fail, isConfigComplete, refreshExam } from './exam-config.mjs';
import { renderHashOf } from './exam-view.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR_CARD = path.resolve(HERE, '..', 'vendor', 'gua-card-maker');
const SKILL_CARD = VENDOR_CARD;

function sha256File(file) {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFilesRecursive(root, current = root, out = []) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) listFilesRecursive(root, full, out);
        else if (entry.isFile()) out.push(path.relative(root, full));
    }
    return out;
}

function pruneHistory(dir, keep = 3) {
    try {
        const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
        while (entries.length > keep) {
            const name = entries.shift();
            fs.rmSync(path.join(dir, name), { recursive: true, force: true });
        }
    } catch { /* 无历史 */ }
}

function archiveDir(src, destBase) {
    if (!fs.existsSync(src)) return null;
    const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15);
    fs.mkdirSync(destBase, { recursive: true });
    const dest = path.join(destBase, `${stamp}-${Date.now().toString(36)}`);
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
    return dest;
}

/* ------------------------------ 考试卷生成 ------------------------------ */

export async function runPaperExport(job, ctl) {
    const examId = job.examId;
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    if (!isConfigComplete(exam)) throw fail(400, 'bad-config', '配置不完整（试卷或逐题分值未填完整），不能生成考试卷');
    const bankRoot = activeBankRoot();
    const printAnswer = job.payload?.printAnswer === true;
    const renderHash = renderHashOf(exam);
    const configVersion = exam.config.configVersion;
    const tmpRoot = examSubdir(examId, '.export-tmp', job.id);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.mkdirSync(tmpRoot, { recursive: true });
    ctl.update({ percent: 5, stage: '准备导出工程' });

    try {
        const builder = require('../../v1/lib/host/build.cjs');
        const { compileProject } = require('../../v1/lib/host/compile.cjs');
        const { layout } = require('../../v1/lib/host/paths.cjs');
        const baseDirs = layout(bankRoot);
        // 索引缓存也落到临时工程根（只读真实题库：bank 指向题库根，其余全在 tmpRoot）
        const dirsClone = {
            ...baseDirs,
            root: tmpRoot,
            templates: path.join(tmpRoot, 'templates'),
            build: path.join(tmpRoot, 'build'),
            drafts: path.join(tmpRoot, '_drafts'),
            indexJson: path.join(tmpRoot, 'index.json'),
            indexCsv: path.join(tmpRoot, 'index.csv')
        };
        try { if (fs.existsSync(baseDirs.indexJson)) fs.copyFileSync(baseDirs.indexJson, dirsClone.indexJson); } catch { /* 读不到就由 ensureIndex 在 tmpRoot 内重建 */ }
        const buildConfig = { build: { outDir: 'build' }, templateSource: '', templateFallbacks: [] };
        let result;
        try {
            result = builder.build(dirsClone, buildConfig, {
                ids: exam.paper.ids, title: exam.title, template: 'guaExam', printAnswer, groupBy: 'none'
            });
        } catch (error) {
            const code = error?.code === 'templates-missing' ? 'template-missing' : (error?.code || 'export-failed');
            throw fail(500, code, `生成 TeX 工程失败：${error?.message ?? error}`);
        }
        ctl.update({ percent: 30, stage: '编译考试卷（xelatex 两遍）' });
        const compile = await compileProject({ outDir: result.outDir, mainTex: path.basename(result.mainTex), passes: 2, clean: true });
        if (!compile.ok) throw fail(500, 'compile-failed', `编译失败：${compile.error ?? ''} ${compile.logTail ?? ''}`.trim().slice(0, 1200));
        const pdfPath = compile.pdfPath;
        ctl.update({ percent: 80, stage: '打包工程 ZIP' });
        const zipPath = path.join(result.outDir, 'project.zip');
        const names = listFilesRecursive(result.outDir).filter((name) => name !== 'project.zip');
        await createZip(zipPath, result.outDir, names);

        // 产物移交 exports/paper/（旧产物移入 _history）
        const target = examSubdir(examId, 'exports', 'paper');
        const history = examSubdir(examId, 'exports', '_history');
        if (fs.existsSync(target)) {
            const archived = archiveDir(target, history);
            pruneHistory(history, 3);
            void archived;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(result.outDir, target);
        fs.rmSync(tmpRoot, { recursive: true, force: true });

        const pdfName = path.basename(pdfPath);
        const finalPdf = path.join(target, pdfName);
        const finalZip = path.join(target, 'project.zip');
        const artifact = {
            artifactId: 'paper', renderHash, configVersion,
            name: pdfName.replace(/\.pdf$/i, ''),
            pdfName, zipName: 'project.zip', printAnswer,
            createdAt: nowIso(),
            size: fs.existsSync(finalPdf) ? fs.statSync(finalPdf).size : 0,
            sha256: fs.existsSync(finalPdf) ? sha256File(finalPdf) : null,
            pages: null
        };
        await withExamMutex(examId, async () => {
            const fresh = loadExam(examId);
            if (!fresh) return;
            fresh.artifacts.paper = artifact;
            const derived = refreshExam(fresh);
            fresh.status = derived.status;
            audit(fresh, job.payload?.by || 'system', 'artifact.export', `考试卷 ${pdfName}（${renderHash.slice(0, 8)}）`);
            saveExam(fresh);
        });
        return { status: 'done', stage: '完成', result: { artifact, bytes: artifact.size, zipBytes: fs.existsSync(finalZip) ? fs.statSync(finalZip).size : 0 } };
    } catch (error) {
        // 失败后清理临时目录；保留已有旧产物
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
        throw error;
    }
}

/* ------------------------------ 答题卡生成 ------------------------------ */

function pythonBin() {
    return platform.pythonBin();
}

function ghostscript() {
    for (const file of [process.env.GS, process.env.GS_BIN, '/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/usr/bin/gs']) {
        if (file && fs.existsSync(file)) return file;
    }
    // Windows：Ghostscript 可执行文件名是 gswin64c / gswin32c
    const win = platform.findBinary('gswin64c') || platform.findBinary('gswin32c');
    if (win) return win;
    try { if (spawnSync('gs', ['--version'], { stdio: 'ignore' }).status === 0) return 'gs'; } catch { /* 未安装 */ }
    return null;
}

function mergeCards(dir, id, report) {
    const files = (Array.isArray(report?.results) ? report.results : [])
        .map((item) => String(item?.pdf || ''))
        .filter(Boolean)
        .map((rel) => path.join(dir, rel))
        .filter((file) => fs.existsSync(file));
    const existingMerged = path.join(dir, `${id}.pdf`);
    if (!Array.isArray(report?.results) || fs.existsSync(existingMerged)) {
        const fallback = path.join(dir, `${path.basename(dir)}.pdf`);
        if (fs.existsSync(existingMerged)) return { file: existingMerged, files: files.length };
        if (fs.existsSync(fallback)) return { file: fallback, files: files.length };
    }
    if (files.length === 0) return { file: null, files: 0 };
    if (files.length === 1) return { file: files[0], files: 1 };
    const gs = ghostscript();
    if (!gs) return { file: null, files: files.length };
    const merged = path.join(dir, `merged-${id}.pdf`);
    const result = spawnSync(gs, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite', `-sOutputFile=${merged}`, ...files], { timeout: 180000 });
    if (result.status === 0 && fs.existsSync(merged) && fs.statSync(merged).size > 0) return { file: merged, files: files.length };
    try { fs.rmSync(merged, { force: true }); } catch { /* ignore */ }
    return { file: null, files: files.length };
}

function spawnCardGenerator(args, env, ctl) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, { cwd: SKILL_CARD, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let log = '';
        child.stdout.on('data', (chunk) => { log += chunk; });
        child.stderr.on('data', (chunk) => { log += chunk; });
        ctl.onAbort(() => { try { child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000).unref(); } catch { /* ignore */ } });
        child.on('error', (error) => resolve({ code: -1, log: `${log}\n${error?.message ?? error}` }));
        child.on('close', (code) => resolve({ code, log }));
    });
}

export async function runCardsExport(job, ctl) {
    const examId = job.examId;
    const exam = loadExam(examId);
    if (!exam) throw fail(404, 'exam-not-found', '考试不存在');
    if (!isConfigComplete(exam)) throw fail(400, 'bad-config', '配置不完整（试卷或逐题分值未填完整），不能生成答题卡');
    const params = job.payload || {};
    const layout = params.layout || 'per-question';
    if (layout !== 'per-question') throw fail(400, 'layout-unsupported', '一期只支持 per-question（一题一卡）');
    const bankRoot = activeBankRoot();
    const renderHash = renderHashOf(exam);
    const configVersion = exam.config.configVersion;
    const outDir = examSubdir(examId, 'cards', job.id);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const ids = exam.paper.ids;
    const points = exam.config.perQuestion.map((item) => Number(item.score) || 0);
    const answer = params.answer === true;
    const idGrid = ['first', 'all', 'none'].includes(params.idGrid) ? params.idGrid : 'first';
    const answerPages = /^\d+(,\d+)*$/.test(String(params.answerPages ?? '0')) ? String(params.answerPages ?? '0') : '0';
    const minAnswer = Number.isFinite(Number(params.minAnswer)) && Number(params.minAnswer) >= 15 && Number(params.minAnswer) <= 120 ? Number(params.minAnswer) : 30;
    const args = [path.join(SKILL_CARD, 'scripts', 'make_cards.mjs'), '--out', outDir, '--ids', ids.join(','), '--title', `${exam.title} 答题卡`, '--points', points.join(','), '--start', '1'];
    if (answer) args.push('--answer');
    else {
        if (params.forceNext === true) args.push('--force-next');
        args.push('--id-grid', idGrid, '--answer-pages', answerPages, '--min-answer', String(minAnswer));
    }
    const env = {
        ...process.env,
        BANK_ROOT: bankRoot, PHYSICS_BANK_ROOT: bankRoot,
        GUA_TEMPLATE: path.join(SKILL_CARD, 'template'),
        PYTHON: pythonBin(), ELECTRON_RUN_AS_NODE: '1'
    };
    ctl.update({ percent: 10, stage: '生成答题卡（make_cards）' });
    const { code, log } = await spawnCardGenerator(args, env, ctl);
    if (ctl.isCancelled()) return { status: 'cancelled', stage: '已取消', error: '任务已取消' };
    if (code !== 0) throw fail(500, 'compile-failed', `答题卡生成失败（退出 ${code}）：${String(log).slice(-1000)}`);

    const report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'));
    const results = Array.isArray(report.results) ? report.results : [];
    const okResults = results.filter((item) => Number(item.pages) > 0 && !item.error);
    const failedItems = results.filter((item) => !(Number(item.pages) > 0 && !item.error)).map((item) => ({ bankId: String(item.id), error: String(item.error || '未生成 PDF') }));
    if (okResults.length === 0) throw fail(500, 'compile-failed', `答题卡没有产出任何题目（失败 ${failedItems.length}）`);
    ctl.update({ percent: 80, stage: '合并答题卡 PDF' });
    const merged = mergeCards(outDir, job.id, report);

    // 归档旧答题卡目录（保留最近 3 份历史）
    const history = examSubdir(examId, 'cards', '_history');
    const previous = exam.artifacts.cards;
    if (previous && previous.cardsDir) {
        const prevDir = examSubdir(examId, previous.cardsDir);
        if (fs.existsSync(prevDir) && path.resolve(prevDir) !== path.resolve(outDir)) {
            archiveDir(prevDir, history);
            pruneHistory(history, 3);
        }
    }
    const artifact = {
        artifactId: 'cards', layout, renderHash, configVersion,
        name: `${exam.title} 答题卡`,
        pdfName: merged.file ? path.basename(merged.file) : null,
        cardsDir: `cards/${job.id}`,
        count: okResults.length, pages: okResults.reduce((sum, item) => sum + (Number(item.pages) || 0), 0),
        failed: failedItems, answer,
        createdAt: nowIso(),
        size: merged.file && fs.existsSync(merged.file) ? fs.statSync(merged.file).size : 0,
        sha256: merged.file && fs.existsSync(merged.file) ? sha256File(merged.file) : null
    };
    await withExamMutex(examId, async () => {
        const fresh = loadExam(examId);
        if (!fresh) return;
        fresh.artifacts.cards = artifact;
        const derived = refreshExam(fresh);
        fresh.status = derived.status;
        audit(fresh, params.by || 'system', 'artifact.export', `答题卡 ${okResults.length} 张（${renderHash.slice(0, 8)}）`);
        saveExam(fresh);
    });
    return { status: 'done', stage: '完成', result: { artifact, bytes: artifact.size } };
}

/* --------------------------- 产物列表 / 下载 --------------------------- */

export function artifactItems(exam) {
    const rh = renderHashOf(exam);
    const items = [];
    const paper = exam.artifacts?.paper;
    if (paper) {
        const dir = examSubdir(exam.id, 'exports', 'paper');
        const stale = paper.renderHash !== rh || paper.configVersion !== exam.config?.configVersion;
        if (paper.pdfName && fs.existsSync(path.join(dir, paper.pdfName))) {
            items.push({
                id: 'paper-pdf', kind: 'paper-pdf', name: `${paper.name || exam.title}.pdf`,
                size: fs.statSync(path.join(dir, paper.pdfName)).size, createdAt: paper.createdAt || null, stale,
                url: `/physics-bank-v2/exams/${exam.id}/artifacts/paper-pdf/download`,
                meta: { pages: paper.pages ?? null, renderHash: paper.renderHash, printAnswer: paper.printAnswer === true }
            });
        }
        if (paper.zipName && fs.existsSync(path.join(dir, paper.zipName))) {
            items.push({
                id: 'paper-tex', kind: 'paper-tex', name: `${exam.title}-tex.zip`,
                size: fs.statSync(path.join(dir, paper.zipName)).size, createdAt: paper.createdAt || null, stale,
                url: `/physics-bank-v2/exams/${exam.id}/artifacts/paper-tex/download`, meta: {}
            });
        }
    }
    const cards = exam.artifacts?.cards;
    if (cards) {
        const stale = cards.renderHash !== rh || cards.configVersion !== exam.config?.configVersion;
        const dir = cards.cardsDir ? examSubdir(exam.id, cards.cardsDir) : null;
        if (cards.pdfName && dir && fs.existsSync(path.join(dir, cards.pdfName))) {
            items.push({
                id: 'cards-pdf', kind: 'cards-pdf', name: '答题卡-合集.pdf',
                size: fs.statSync(path.join(dir, cards.pdfName)).size, createdAt: cards.createdAt || null, stale,
                url: `/physics-bank-v2/exams/${exam.id}/artifacts/cards-pdf/download`,
                meta: { layout: cards.layout, count: cards.count, answer: cards.answer === true }
            });
        }
    }
    return items;
}

export const ARTIFACT_KINDS = new Set(['paper-pdf', 'paper-tex', 'cards-pdf']);
