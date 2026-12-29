/**
 * 题库 v2 工具箱任务管理。
 *
 * 设计：每个任务一个目录 + job.json 真源；索引损坏可从目录恢复。
 * 目前适配：docx 提图、截图 OCR、图片预处理、格式清洗。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { JOB_ACTIVE, JOB_TERMINAL, isUnfinishedJob, newJobId } from './job-protocol.mjs';
import { createJobQueue } from './job-queue.mjs';
import { ocr as modelOcr, format as modelFormat } from './model-gateway.mjs';
import { activeBankRoot, isLoopbackRequest } from './bank-root.mjs';
import { readJsonBody, httpError, errorStatus, pipeStream } from './http-body.mjs';
import { invalidateStorageCache } from './storage-cache.mjs';
import platform from '../../platform.cjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = '/physics-bank-v2/toolbox/jobs';
const ACTIVE = JOB_ACTIVE;
const TERMINAL = JOB_TERMINAL;

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
}

function bankRoot() {
    return activeBankRoot();
}

function safeName(name) {
    return String(name ?? 'input').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 160) || 'input';
}

function atomicWrite(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(temp, file);
}

function pythonCommand(options = {}) {
    return options.python || process.env.PHYSICS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function run(command, args, timeout = 120000, cwd = undefined, signal = undefined) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd });
        let out = ''; let err = '';
        const finish = (error) => {
            clearTimeout(timer);
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            if (error) reject(error);
        };
        const timer = setTimeout(() => finish(new Error('任务超时')), timeout);
        if (signal) {
            if (signal.aborted) { finish(new Error('任务已取消')); return; }
            signal.addEventListener('abort', () => finish(new Error('任务已取消')), { once: true });
        }
        child.stdout.on('data', (chunk) => { out += String(chunk); });
        child.stderr.on('data', (chunk) => { err += String(chunk); });
        child.on('error', (error) => { clearTimeout(timer); reject(error); });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (signal?.aborted) { reject(new Error('任务已取消')); return; }
            if (code === 0) resolve(out); else reject(new Error((err || out || `退出 ${code}`).trim().slice(-1200)));
        });
    });
}

export function registerToolboxJobs(ctx, options = {}) {
    const log = typeof options.log === 'function' ? options.log : (message) => console.log(`[toolbox-jobs] ${message}`);
    const rootDir = () => path.join(activeBankRoot(), '工具箱', 'jobs');
    try { fs.mkdirSync(rootDir(), { recursive: true }); } catch { /* 目录不可写时由具体任务报错 */ }
    const running = new Map();
    const controllers = new Map();
    const activeJobs = new Map();

    const jobDir = (id) => path.join(rootDir(), id);
    const jobFile = (id) => path.join(jobDir(id), 'job.json');

    function legacyCandidates() {
        return [
            { dir: path.join(rootDir(), 'docx'), toolId: 'docx-images' }
        ];
    }

    function legacyList() {
        const result = [];
        for (const { dir, toolId } of legacyCandidates()) {
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                const file = path.join(dir, entry.name, 'job.json');
                let job;
                try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
                result.push({
                    ...job, id: job.id ?? entry.name, toolId,
                    legacy: true, dir: path.join(dir, entry.name),
                    createdAt: job.createdAt ?? new Date().toISOString(),
                    updatedAt: job.updatedAt ?? job.createdAt ?? new Date().toISOString(),
                    progress: typeof job.progress === 'number' ? { percent: job.progress, stage: job.stage ?? '', current: 0, total: 0 } : (job.progress ?? { percent: job.status === 'done' ? 100 : 0, stage: job.stage ?? job.message ?? '', current: 0, total: 0 }),
                    outputUrls: {},
                    inputUrl: null
                });
            }
        }
        return result;
    }


    function readJob(id) {
        const job = readJobRaw(id);
        if (job) return job;
        return legacyJob(id);
    }

    function readJobRaw(id) {
        try { return JSON.parse(fs.readFileSync(jobFile(id), 'utf8')); } catch { return null; }
    }

    function saveJob(job) {
        job.updatedAt = new Date().toISOString();
        atomicWrite(jobFile(job.id), job);
    }

    // 启动恢复：重启后内存队列/运行态不会恢复，残留 queued/running 必须明确标失败，
    // 否则会永久停在「进行中」（不可删、不可重试、清理规则永远跳过）。
    function recoverInterruptedJobs() {
        let entries = [];
        try { entries = fs.readdirSync(rootDir(), { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            if (!entry.isDirectory() || !entry.name.startsWith('job-')) continue;
            const job = readJobRaw(entry.name);
            if (!job || !JOB_ACTIVE.has(job.status)) continue;
            job.status = 'failed';
            job.error = '应用重启中断，请重试';
            job.finishedAt = job.finishedAt ?? new Date().toISOString();
            if (job.progress && typeof job.progress === 'object') job.progress = { ...job.progress, stage: '应用重启中断' };
            job.updatedAt = new Date().toISOString();
            saveJob(job);
        }
    }
    recoverInterruptedJobs();

    function listJobs() {
        let entries = [];
        try { entries = fs.readdirSync(rootDir(), { withFileTypes: true }); } catch { return []; }
        const owned = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith('job-'))
            .map((entry) => readJobRaw(entry.name)).filter(Boolean);
        return [...owned, ...legacyList()]
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    }

    function publicJob(job) {
        const dir = job.dir || jobDir(job.id);
        return {
            ...job,
            dir,
            inputDir: path.join(dir, 'input'),
            outputDir: path.join(dir, 'output'),
            outputUrls: job.outputFiles ?? {},
            inputUrl: job.input?.name ? `${PREFIX}/${job.id}/raw/input/${encodeURIComponent(job.input.name)}` : null,
            rawBase: `${PREFIX}/${job.id}/raw`,
            zipUrl: `${PREFIX}/${job.id}/zip`
        };
    }

    function transition(job, status, patch = {}) {
        if (TERMINAL.has(job.status) && !patch.force) throw new Error(`任务已结束：${job.status}`);
        job.status = status;
        Object.assign(job, patch);
        if (status === 'running' && !job.startedAt) job.startedAt = new Date().toISOString();
        if (TERMINAL.has(status)) job.finishedAt = new Date().toISOString();
        saveJob(job);
    }

    function outputUrl(job, file) {
        return `${PREFIX}/${job.id}/raw/${file.split(path.sep).join('/')}`;
    }

    function makeJob(toolId, title, input = {}, options = {}) {
        const id = newJobId('job');
        const dir = jobDir(id);
        fs.mkdirSync(path.join(dir, 'input'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'output'), { recursive: true });
        const job = {
            schema: 1, id, toolId, title, status: 'queued',
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            startedAt: null, finishedAt: null,
            progress: { percent: 0, stage: '排队中', current: 0, total: 0 },
            input, options, outputFiles: {}, error: null, retentionDays: 30
        };
        saveJob(job);
        return job;
    }

    function complete(job, outputs = {}) {
        if (job.cancelRequested) {
            job.status = 'cancelled';
            job.progress = { ...(job.progress ?? {}), stage: '已取消' };
            job.finishedAt = new Date().toISOString();
            saveJob(job);
            return;
        }
        job.outputFiles = outputs;
        job.progress = { percent: 100, stage: '完成', current: job.progress?.total ?? 0, total: job.progress?.total ?? 0 };
        transition(job, 'done', { force: true });
    }

    function fail(job, error) {
        if (job.cancelRequested) return;
        job.error = String(error?.message ?? error).slice(0, 1200);
        job.progress = { ...(job.progress ?? {}), stage: '失败' };
        transition(job, 'failed', { force: true });
    }

    async function runDocx(job, payload, signal) {
        const input = path.join(jobDir(job.id), 'input', safeName(payload.name || 'input.docx'));
        fs.writeFileSync(input, Buffer.from(String(payload.data ?? '').replace(/^data:[^,]+,/, ''), 'base64'));
        transition(job, 'running', { progress: { percent: 10, stage: '解析 docx', current: 0, total: 1 } });
        const script = path.join(HERE, '..', 'tools', 'word-import', 'extract_docx_images.py');
        const output = path.join(jobDir(job.id), 'output');
        const args = [script, input, '-o', output, '--json', '--align', String(job.options.align ?? 'center'), '--min-width', String(job.options.minWidth ?? 0.2)];
        if (job.options.includeHeaderFooter) args.push('--include-header-footer');
        if (job.options.includeVector) args.push('--include-vector');
        const out = await run(pythonCommand(options), args, 120000, undefined, signal);
        const first = out.indexOf('{'); const last = out.lastIndexOf('}');
        const parsed = first >= 0 && last > first ? JSON.parse(out.slice(first, last + 1)) : null;
        if (!parsed || parsed.ok !== true) throw new Error(parsed?.error || '提图失败');
        const rel = (absolute) => path.relative(output, absolute).split(path.sep).join('/');
        const outputs = {};
        const images = (parsed.images ?? []).map((image) => {
            const file = path.relative(jobDir(job.id), path.join(parsed.figs_dir, image.file)).split(path.sep).join('/');
            outputs[image.file] = outputUrl(job, file);
            return { ...image, url: outputs[image.file] };
        });
        if (parsed.preview_html) outputs.preview = outputUrl(job, path.relative(jobDir(job.id), parsed.preview_html).split(path.sep).join('/'));
        job.result = { counts: parsed.counts ?? null, images, docImageTotal: parsed.doc_image_total ?? null };
        job.progress = { percent: 90, stage: '写入产物', current: 1, total: 1 };
        complete(job, outputs);
    }

    async function runOcr(job, payload, signal) {
        const data = String(payload.data ?? '').replace(/^data:[^,]+,/, '');
        fs.writeFileSync(path.join(jobDir(job.id), 'input', safeName(payload.name || 'image.png')), Buffer.from(data, 'base64'));
        transition(job, 'running', { progress: { percent: 20, stage: '识别中', current: 1, total: 1 }, ...(job.status === 'done' ? { force: true } : {}) });
        const ocr = await modelOcr({
            images: [data],
            model: String(payload.options?.ocrModel || 'glm-ocr:latest'),
            endpoint: String(payload.options?.endpoint || process.env.OLLAMA_ENDPOINT || 'http://127.0.0.1:11434'),
            signal: signal ?? AbortSignal.timeout(300000)
        });
        const text = String(ocr.text ?? '');
        fs.writeFileSync(path.join(jobDir(job.id), 'output', 'result.txt'), text);
        job.result = { text };
        complete(job, { text: outputUrl(job, 'output/result.txt') });
    }

    async function runImage(job, payload, signal) {
        const data = String(payload.data ?? '').replace(/^data:[^,]+,/, '');
        const source = path.join(jobDir(job.id), 'input', safeName(payload.name || 'image.png'));
        fs.writeFileSync(source, Buffer.from(data, 'base64'));
        transition(job, 'running', { progress: { percent: 30, stage: '裁白边', current: 1, total: 1 } });
        const output = path.join(jobDir(job.id), 'output', 'output.png');
        await run(pythonCommand(options), [path.join(HERE, '..', 'tools', 'word-import', 'image_prep.py'), source, output, '--trim', '1'], 60000, undefined, signal);
        complete(job, { image: outputUrl(job, 'output/output.png') });
    }

    async function runFormat(job, payload, signal) {
        const text = String(payload.text ?? '');
        fs.writeFileSync(path.join(jobDir(job.id), 'input', 'input.txt'), text);
        transition(job, 'running', { progress: { percent: 20, stage: '整理单位', current: 1, total: 1 } });
        const data = await modelFormat({ text, origin: `http://${payload.host || '127.0.0.1'}` });
        const safeText = data.verdict === 'ok' && typeof data.text === 'string' ? data.text : text;
        fs.writeFileSync(path.join(jobDir(job.id), 'output', 'result.txt'), safeText);
        job.result = { text: safeText, verdict: data.verdict, problems: data.problems ?? [], rejectedText: data.verdict === 'ok' ? null : data.text };
        complete(job, { text: outputUrl(job, 'output/result.txt') });
    }

    /**
     * 对已完成 OCR 任务做格式清洗（异步执行，由 beginFormat 启动）。
     * 清洗后把清洗文本写回任务 result / outputFiles，并结束任务（done / cancelled）。
     * polish 的 verdict 不为 ok 时不要写入模型改写后的文本；否则会出现
     * “输入题干 + 输出：题干”这类重复/改写结果。
     */
    async function runFormatOnOcr(job, text, signal, host = '127.0.0.1') {
        const data = await modelFormat({ text, origin: `http://${host}`, signal: signal ?? AbortSignal.timeout(300000) });
        const safeText = data.verdict === 'ok' && typeof data.text === 'string' ? data.text : text;
        fs.writeFileSync(path.join(jobDir(job.id), 'output', 'formatted.txt'), safeText);
        job.result = { ...(job.result ?? {}), text: safeText, verdict: data.verdict, problems: data.problems ?? [], rejectedText: data.verdict === 'ok' ? null : data.text };
        job.outputFiles = { ...(job.outputFiles ?? {}), text: outputUrl(job, 'output/formatted.txt') };
        complete(job, { ...(job.outputFiles ?? {}) });
    }

    async function runImageAnalyze(job, payload, signal) {
        const source = path.join(jobDir(job.id), 'input', safeName(payload.name || 'image.png'));
        fs.writeFileSync(source, Buffer.from(String(payload.data ?? '').replace(/^data:[^,]+,/, ''), 'base64'));
        transition(job, 'running', { progress: { percent: 15, stage: '分析版面', current: 0, total: 1 } });
        const output = path.join(jobDir(job.id), 'output');
        const analysisDir = path.join(output, 'analysis');
        const deskewDir = path.join(analysisDir, 'deskew');
        fs.mkdirSync(deskewDir, { recursive: true });
        const script = path.join(HERE, '..', 'tools', 'image', 'layout_probe.py');
        const box = path.join(analysisDir, 'overlay.png');
        const args = [script, source, '--json', '--save-deskew', deskewDir, '--box', box];
        if (job.options.deskew === false) args.push('--no-deskew');
        const py = pythonCommand(options);
        const out = await run(py, args, 120000, undefined, signal);
        const first = out.indexOf('{'); const last = out.lastIndexOf('}');
        const parsed = first >= 0 && last > first ? JSON.parse(out.slice(first, last + 1)) : null;
        if (!parsed) throw new Error('版面分析没有返回 JSON');
        const stem = path.parse(path.basename(source)).name;
        let deskew = path.join(deskewDir, `${stem}.png`);
        if (!fs.existsSync(deskew)) {
            const found = fs.readdirSync(deskewDir).filter((name) => name.endsWith('.png')).sort()[0];
            if (!found) throw new Error('版面分析没有导出摆正图片');
            deskew = path.join(deskewDir, found);
        }
        const original = path.join(analysisDir, `original${path.extname(source) || '.png'}`);
        fs.copyFileSync(source, original);
        const rel = (absolute) => path.relative(output, absolute).split(path.sep).join('/');
        job.analysis = { rotation: parsed.rotation ?? null, text: parsed.text ?? null, figures: parsed.figures ?? [], imageSize: parsed.size ?? null, deskewRel: rel(deskew), boxRel: rel(box), originalRel: rel(original) };
        job.result = { analysis: job.analysis };
        job.outputFiles = {
            deskew: outputUrl(job, `output/${job.analysis.deskewRel}`),
            overlay: outputUrl(job, `output/${job.analysis.boxRel}`),
            original: outputUrl(job, `output/${job.analysis.originalRel}`)
        };
        job.status = 'waiting-user';
        job.progress = { percent: 50, stage: '分析完成，等待处理', current: 1, total: 1 };
        saveJob(job);
    }

    async function prepSameJob(job, rawOptions = {}, signal = undefined) {
        if (job.toolId !== 'image-analyze' || !job.analysis?.deskewRel) throw new Error('任务还没有完成版面分析');
        const base = path.join(jobDir(job.id), 'output', ...String(job.analysis.deskewRel).split('/'));
        if (!fs.existsSync(base)) throw new Error('任务摆正图不存在');
        transition(job, 'running', { progress: { percent: 65, stage: '裁切 / 去背景', current: 1, total: 1 } });
        const output = path.join(jobDir(job.id), 'output');
        const script = path.join(HERE, '..', 'tools', 'image', 'prep_image.py');
        const opts = { ...job.options, ...rawOptions };
        const args = [script, base, '-o', output, '-n', 'prep', '--json', '--preview', '--align', String(opts.align ?? 'center')];
        if (opts.scope === 'figure') {
            const figure = job.analysis.figures?.[Number(opts.figureIndex) || 0];
            if (!figure) throw new Error('选定题图不存在');
            args.push('--crop', `${figure.x0},${figure.y0},${figure.x1},${figure.y1}`);
        }
        if (opts.removeBackground) args.push('--remove-bg');
        if (opts.removeBackground && opts.bgFlood) args.push('--bg-flood');
        if (opts.trim === false) args.push('--no-trim');
        args.push('--padding', String(opts.padding ?? 0));
        args.push('--trim-tolerance', String(opts.trimTolerance ?? 30));
        args.push('--bg-tolerance', String(opts.bgTolerance ?? 50));
        if (Number(opts.widthCm) > 0) args.push('--width-cm', String(opts.widthCm)); else args.push('--dpi', String(opts.dpi ?? 120));
        const py = pythonCommand(options);
        const out = await run(py, args, 120000, undefined, signal);
        const first = out.indexOf('{'); const last = out.lastIndexOf('}');
        const parsed = first >= 0 && last > first ? JSON.parse(out.slice(first, last + 1)) : null;
        const image = parsed?.images?.[0];
        if (!parsed || !image) throw new Error(parsed?.error || '图片预处理失败');
        const rel = path.relative(output, String(image.out_path || '')).split(path.sep).join('/');
        if (!rel || rel.startsWith('..')) throw new Error('预处理输出路径越界');
        job.options = opts;
        job.images = [{ file: image.file, width_cm: image.width_cm, height_cm: image.height_cm, width_px: image.width_px, height_px: image.height_px, snippet: image.latex, dpi_assumed: image.dpi_assumed, warnings: image.warnings ?? [], url: outputUrl(job, `output/${rel}`) }];
        job.result = { ...(job.result ?? {}), image: job.images[0] };
        job.progress = { percent: 100, stage: '处理完成', current: 1, total: 1 };
        const outputs = { ...(job.outputFiles ?? {}), image: job.images[0].url };
        if (parsed.preview_html) outputs.preview = outputUrl(job, `output/${path.relative(output, parsed.preview_html).split(path.sep).join('/')}`);
        complete(job, outputs);
    }

    async function runImagePrep(job, payload, signal) {
        const sourceId = String(job.options.sourceJobId ?? '');
        const sourceJob = readJob(sourceId);
        if (!sourceJob || sourceJob.toolId !== 'image-analyze' || sourceJob.status !== 'done' || !sourceJob.analysis?.deskewRel) throw new Error('源分析任务不存在或未完成');
        const sourceBase = path.join(jobDir(sourceId), 'output', ...String(sourceJob.analysis.deskewRel).split('/'));
        if (!fs.existsSync(sourceBase)) throw new Error('源任务的摆正图已不存在');
        transition(job, 'running', { progress: { percent: 25, stage: '裁切 / 去背景', current: 0, total: 1 } });
        const output = path.join(jobDir(job.id), 'output');
        fs.mkdirSync(output, { recursive: true });
        const script = path.join(HERE, '..', 'tools', 'image', 'prep_image.py');
        const args = [script, sourceBase, '-o', output, '-n', 'prep', '--json', '--preview', '--align', String(job.options.align ?? 'center')];
        if (job.options.scope === 'figure') {
            const figure = sourceJob.analysis.figures?.[Number(job.options.figureIndex) || 0];
            if (!figure) throw new Error('选定题图不存在');
            args.push('--crop', `${figure.x0},${figure.y0},${figure.x1},${figure.y1}`);
        }
        if (job.options.removeBackground) args.push('--remove-bg');
        if (job.options.removeBackground && job.options.bgFlood) args.push('--bg-flood');
        if (job.options.trim === false) args.push('--no-trim');
        args.push('--padding', String(job.options.padding ?? 0));
        args.push('--trim-tolerance', String(job.options.trimTolerance ?? 30));
        args.push('--bg-tolerance', String(job.options.bgTolerance ?? 50));
        if (Number(job.options.widthCm) > 0) args.push('--width-cm', String(job.options.widthCm)); else args.push('--dpi', String(job.options.dpi ?? 120));
        const py = pythonCommand(options);
        const out = await run(py, args, 120000, undefined, signal);
        const first = out.indexOf('{'); const last = out.lastIndexOf('}');
        const parsed = first >= 0 && last > first ? JSON.parse(out.slice(first, last + 1)) : null;
        const image = parsed?.images?.[0];
        if (!parsed || !image) throw new Error(parsed?.error || '图片预处理失败');
        const rel = path.relative(output, String(image.out_path || '')).split(path.sep).join('/');
        if (!rel || rel.startsWith('..')) throw new Error('预处理输出路径越界');
        job.sourceJobId = sourceId;
        job.images = [{ file: image.file, width_cm: image.width_cm, height_cm: image.height_cm, width_px: image.width_px, height_px: image.height_px, snippet: image.latex, dpi_assumed: image.dpi_assumed, warnings: image.warnings ?? [], url: outputUrl(job, `output/${rel}`) }];
        job.result = { image: job.images[0] };
        job.progress = { percent: 100, stage: '处理完成', current: 1, total: 1 };
        complete(job, { image: job.images[0].url, preview: parsed.preview_html ? outputUrl(job, `output/${path.relative(output, parsed.preview_html).split(path.sep).join('/')}`) : undefined });
    }

    const runners = { 'docx-images': runDocx, ocr: runOcr, image: runImage, format: runFormat, 'image-analyze': runImageAnalyze, 'image-prep': runImagePrep };

    function retryPayload(job, req) {
        const base = path.join(jobDir(job.id), 'input');
        let files = [];
        try { files = fs.readdirSync(base).filter((name) => fs.statSync(path.join(base, name)).isFile()); } catch { /* ignore */ }
        const name = files[0] || job.input?.name || 'input.bin';
        const file = path.join(base, name);
        const base64 = fs.existsSync(file) ? fs.readFileSync(file).toString('base64') : '';
        const payload = {
            host: req.headers.host || '127.0.0.1',
            cookie: req.headers.cookie || '',
            name,
            data: base64 === '' ? '' : `data:application/octet-stream;base64,${base64}`,
            text: job.toolId === 'format' && fs.existsSync(path.join(base, 'input.txt')) ? fs.readFileSync(path.join(base, 'input.txt'), 'utf8') : (job.result?.text ?? ''),
            options: job.options ?? {}
        };
        return payload;
    }

    const jobQueue = createJobQueue({
        concurrency: 1,
        run: async ({ job, payload }) => {
            const runner = runners[job.toolId];
            if (!runner) { fail(job, new Error(`没有这个工具：${job.toolId}`)); return; }
            const controller = new AbortController();
            controllers.set(job.id, controller);
            activeJobs.set(job.id, job);
            try { await runner(job, payload, controller.signal); }
            catch (error) { fail(job, error); }
            finally { running.delete(job.id); controllers.delete(job.id); activeJobs.delete(job.id); }
        }
    });
    function start(job, payload) {
        if (!runners[job.toolId]) { fail(job, new Error(`没有这个工具：${job.toolId}`)); return; }
        jobQueue.enqueue({ job, payload });
    }

    /**
     * 启动 OCR 任务的异步格式清洗：立即把任务置为 running（stage 格式清洗中），
     * 后台调用模型；完成后写回 result 并置 done，失败置 failed，可被 cancel 中止。
     * 同一任务已有操作在进行时拒绝（job-busy）。
     */
    function beginFormat(job, text, host = '127.0.0.1') {
        if (isUnfinishedJob(job.status) || controllers.has(job.id)) {
            throw Object.assign(new Error('任务正在处理中，请等待当前操作完成后再做格式清洗'), { code: 'job-busy' });
        }
        job.cancelRequested = false;
        job.error = null;
        job.finishedAt = null;
        job.startedAt = new Date().toISOString();
        transition(job, 'running', { progress: { percent: 20, stage: '格式清洗中', current: 0, total: 1 }, force: true });
        const controller = new AbortController();
        controllers.set(job.id, controller);
        activeJobs.set(job.id, job);
        void runFormatOnOcr(job, text, controller.signal, host)
            .catch((error) => fail(job, error))
            .finally(() => { controllers.delete(job.id); activeJobs.delete(job.id); });
        return job;
    }

    async function pdfImagesTool(payload) {
        const cacheDir = path.join(os.tmpdir(), 'physics-bank-v2-pdf-cache');
        fs.mkdirSync(cacheDir, { recursive: true });
        try {
            const now = Date.now();
            for (const name of fs.readdirSync(cacheDir)) {
                const file = path.join(cacheDir, name);
                try { if (now - fs.statSync(file).mtimeMs > 60 * 60 * 1000) fs.rmSync(file, { force: true }); } catch { /* ignore */ }
            }
        } catch { /* ignore */ }

        const token = String(payload?.pdfToken ?? '');
        const hasData = typeof payload?.data === 'string' && payload.data.trim() !== '';
        if (!hasData && !/^[a-f0-9-]{36}$/i.test(token)) throw new Error('缺少 PDF 数据或有效的 pdfToken');

        let temp = null;
        let file = '';
        let pdfToken = token;
        if (hasData) {
            temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-pdf-'));
            file = path.join(temp, 'input.pdf');
            const data = String(payload.data ?? '').replace(/^data:[^,]+,/, '');
            fs.writeFileSync(file, Buffer.from(data, 'base64'));
            pdfToken = randomUUID();
            fs.copyFileSync(file, path.join(cacheDir, `${pdfToken}.pdf`));
        } else {
            const cached = path.join(cacheDir, `${token}.pdf`);
            if (!fs.existsSync(cached)) throw new Error('PDF 缓存已过期，请重新导入');
            file = cached;
        }

        const work = temp ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pb-pdf-out-'));
        try {
            const gs = process.env.GS_BIN || ['/opt/homebrew/bin/gs', '/usr/local/bin/gs', '/usr/bin/gs'].find((candidate) => fs.existsSync(candidate)) || platform.findBinary('gswin64c') || platform.findBinary('gswin32c') || 'gs';
            const requested = Number(payload.page);
            const onePage = Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : 0;
            const first = onePage > 0 ? onePage : 1;
            const output = path.join(work, `pb-page-${randomUUID()}-%03d.png`);
            const args = ['-q', '-dNOSAFER', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r' + String(Number(payload.dpi) || 200), '-dFirstPage=' + first, '-dLastPage=' + first, '-sOutputFile=' + output, file];
            if (onePage === 0) args.splice(args.indexOf('-dFirstPage=' + first), 2);
            await run(gs, args, 120000);
            const outputDir = path.dirname(output);
            const prefix = path.basename(output).replace(/%03d\.png$/, '');
            const images = fs.readdirSync(outputDir).filter((name) => name.startsWith(prefix) && name.endsWith('.png')).sort().map((name) => ({ file: name, data: `data:image/png;base64,${fs.readFileSync(path.join(outputDir, name)).toString('base64')}` }));
            let pageCount = onePage > 0 ? null : images.length;
            let widthPt = null; let heightPt = null;
            if (Number.isFinite(Number(payload.page)) || payload.info === true) {
                const psFile = file.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
                try {
                    const countOut = await run(gs, ['-q', '-dNOSAFER', '-dNODISPLAY', '-dBATCH', '-c', `(${psFile}) (r) file runpdfbegin pdfpagecount = quit`], 30000);
                    const count = Number(String(countOut).trim().split(/\s+/).pop());
                    if (Number.isFinite(count) && count > 0) pageCount = count;
                } catch { /* pageCount 可为空 */ }
                try {
                    const boxOut = await run(gs, ['-q', '-dNOSAFER', '-dNODISPLAY', '-dBATCH', '-c', `(${psFile}) (r) file runpdfbegin ${first} pdfgetpage /MediaBox get == quit`], 30000);
                    const nums = String(boxOut).match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
                    if (nums.length >= 4) { widthPt = Math.abs(nums[2] - nums[0]); heightPt = Math.abs(nums[3] - nums[1]); }
                } catch { /* 尺寸可为空 */ }
            }
            return {
                images,
                pdfToken,
                page: onePage || 1,
                pageCount,
                widthPt,
                heightPt,
                widthCm: widthPt === null ? null : Math.round(widthPt / 72 * 2.54 * 100) / 100,
                heightCm: heightPt === null ? null : Math.round(heightPt / 72 * 2.54 * 100) / 100
            };
        } finally { fs.rmSync(work, { recursive: true, force: true }); }
    }

    function createJob(payload, req) {
        const next = { ...(payload ?? {}) };
        if (req) { next.host = req.headers.host || '127.0.0.1'; next.cookie = req.headers.cookie || ''; }
        const toolId = String(next.toolId ?? '');
        if (!runners[toolId]) throw new Error(`没有这个工具：${toolId || '未知'}`);
        const job = makeJob(toolId, String(next.title ?? `${toolId} 任务`), { name: next.name, text: next.text ?? null }, next.options ?? {});
        start(job, next);
        return job;
    }

    async function handler(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const parts = rest === '' ? [] : rest.split('/');
        // 旧前端路径：/toolbox/jobs/tools/pdf-images；保留兼容。
        if (parts.length === 2 && parts[0] === 'tools' && parts[1] === 'pdf-images' && req.method === 'POST') {
            try {
                const payload = await body(req);
                const result = await pdfImagesTool(payload);
                json(res, 200, { ok: true, ...result });
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts.length === 0 && req.method === 'GET') { json(res, 200, { ok: true, jobs: listJobs().map(publicJob) }); return; }
        if (parts.length === 0 && req.method === 'POST') {
            try {
                const payload = await body(req);
                const job = createJob(payload, req);
                json(res, 202, { ok: true, job: publicJob(job) });
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && req.method === 'GET') {
            const job = readJob(parts[0]);
            if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            if (parts[1] === 'raw') {
                const relative = decodeURIComponent(parts.slice(2).join('/'));
                const base = path.resolve(jobDir(job.id));
                const target = path.resolve(base, relative);
                if (!target.startsWith(base + path.sep) || !fs.existsSync(target)) { json(res, 404, { ok: false, error: '文件不存在' }); return; }
                const mime = target.endsWith('.png') ? 'image/png' : target.endsWith('.html') ? 'text/html; charset=utf-8' : target.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream';
                const headers = { 'content-type': mime, 'cache-control': 'no-store' };
                // 同源 HTML 预览禁用脚本与同源能力，防止产物页面反过来调用本机 API
                if (target.endsWith('.html')) headers['content-security-policy'] = 'sandbox';
                res.writeHead(200, headers); pipeStream(res, fs.createReadStream(target)); return;
            }
            if (parts[1] === 'zip') {
                if (job.status !== 'done') { json(res, 409, { ok: false, error: '任务还没完成' }); return; }
                try {
                    const base = job.dir || jobDir(job.id);
                    const output = path.join(base, 'output');
                    const zipFile = path.join(base, 'artifacts.zip');
                    if (!fs.existsSync(zipFile)) await run('zip', ['-r', '-q', zipFile, '.'], 120000, output);
                    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${job.id}.zip"`, 'cache-control': 'no-store' });
                    pipeStream(res, fs.createReadStream(zipFile));
                } catch (error) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
                return;
            }
            json(res, 200, { ok: true, job: publicJob(job) }); return;
        }
        if (parts[0] && parts[1] === 'ocr-result' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job || job.toolId !== 'ocr') { json(res, 404, { ok: false, error: 'OCR 任务不存在' }); return; }
            try {
                const payload = await body(req);
                const text = String(payload.text ?? '');
                fs.writeFileSync(path.join(jobDir(job.id), 'output', 'result.txt'), text);
                job.result = { ...(job.result ?? {}), text };
                job.outputFiles = { ...(job.outputFiles ?? {}), text: outputUrl(job, 'output/result.txt') };
                job.updatedAt = new Date().toISOString();
                saveJob(job);
                json(res, 200, { ok: true, job: publicJob(job) });
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && parts[1] === 'format' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job || job.toolId !== 'ocr') { json(res, 404, { ok: false, error: 'OCR 任务不存在' }); return; }
            try {
                const payload = await body(req);
                const text = String(payload.text ?? job.result?.text ?? '');
                beginFormat(job, text, req.headers.host || '127.0.0.1');
                json(res, 202, { ok: true, job: publicJob(job) });
            } catch (error) { json(res, error?.code === 'job-busy' ? 409 : 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && parts[1] === 'ocr-run' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job || job.toolId !== 'ocr') { json(res, 404, { ok: false, error: 'OCR 任务不存在' }); return; }
            try {
                const payload = await body(req);
                payload.host = req.headers.host || '127.0.0.1';
                payload.cookie = req.headers.cookie || '';
                json(res, 202, { ok: true, job: publicJob(job) });
                void runOcr(job, payload).catch((error) => fail(job, error));
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && parts[1] === 'prep' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            try {
                const payload = await body(req);
                if (job.status !== 'waiting-user') { json(res, 409, { ok: false, error: '当前状态不能继续处理' }); return; }
                json(res, 202, { ok: true, job: publicJob(job) });
                void prepSameJob(job, payload.options ?? {}).then(() => {}).catch((error) => fail(job, error));
            } catch (error) { json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && parts[1] === 'reveal' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            try { const target = job.dir || jobDir(job.id); spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [target], { detached: true, stdio: 'ignore' }).unref(); json(res, 200, { ok: true, dir: target }); }
            catch (error) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
            return;
        }
        if (parts[0] && parts[1] === 'cancel' && req.method === 'POST') {
            const job = readJob(parts[0]); if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            jobQueue.remove(job.id);
            if (!isUnfinishedJob(job.status)) { json(res, 409, { ok: false, error: '任务不可取消' }); return; }
            const active = activeJobs.get(job.id) ?? job;
            active.cancelRequested = true;
            active.status = 'cancelled';
            active.finishedAt = new Date().toISOString();
            saveJob(active);
            try { controllers.get(job.id)?.abort(); } catch { /* ignore */ }
            transition(job, 'cancelled', { force: true });
            json(res, 200, { ok: true, job: publicJob(job) });
            return;
        }
        if (parts[0] && (parts[1] === 'pin' || parts[1] === 'unpin') && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            if (job.legacy) { json(res, 409, { ok: false, error: '旧任务不能固定' }); return; }
            job.pinned = parts[1] === 'pin';
            job.updatedAt = new Date().toISOString();
            saveJob(job);
            json(res, 200, { ok: true, job: publicJob(job) });
            return;
        }
        if (parts[0] && parts[1] === 'retry' && req.method === 'POST') {
            const job = readJob(parts[0]);
            if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            if (job.legacy) { json(res, 409, { ok: false, error: '旧任务请到对应工具里重试' }); return; }
            if (!['failed', 'cancelled'].includes(job.status)) { json(res, 409, { ok: false, error: '只有失败/取消任务可重试' }); return; }
            const payload = retryPayload(job, req);
            job.cancelRequested = false;
            job.status = 'queued';
            job.error = null;
            job.startedAt = null;
            job.finishedAt = null;
            job.progress = { percent: 0, stage: '排队中', current: 0, total: 0 };
            saveJob(job);
            json(res, 202, { ok: true, job: publicJob(job) });
            start(job, payload);
            return;
        }
        if (parts[0] && req.method === 'DELETE') {
            const job = readJob(parts[0]); if (!job) { json(res, 404, { ok: false, error: '任务不存在' }); return; }
            if (ACTIVE.has(job.status)) { json(res, 409, { ok: false, error: '运行中任务不能删除' }); return; }
            fs.rmSync(job.dir || jobDir(job.id), { recursive: true, force: true }); json(res, 200, { ok: true }); return;
        }
        json(res, 404, { ok: false, error: '没有任务接口' });
    }

    if (options.exposeRoutes !== false) ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'physics-bank-v2: toolbox jobs');
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: '/physics-bank-v2/tools/pdf-images',
        method: 'POST',
        handler: async (req, res) => {
            try {
                const payload = await body(req);
                const result = await pdfImagesTool(payload);
                json(res, 200, { ok: true, ...result });
            } catch (error) {
                json(res, 400, { ok: false, error: String(error?.message ?? error) });
            }
        }
    }), 'physics-bank-v2: PDF to images');

    function adapterGet(id) {
        const own = readJobRaw(id);
        if (own) return own;
        // 仅接管 docx 历史任务
        return legacyList().find((job) => job.id === id) ?? null;
    }
    const adapter = {
        type: 'toolbox',
        get root() { return rootDir(); },
        create: (payload, origin) => createJob(payload, { headers: { host: String(origin || '').replace(/^https?:\/\//, '') } }),
        list: () => listJobs(),
        get: (id) => adapterGet(id),
        cancel: (id) => {
            const job = readJob(id); if (!job) return null;
            if (job.legacy) throw Object.assign(new Error('旧任务请使用旧路径操作'), { code: 'legacy-job' });
            if (!isUnfinishedJob(job.status)) throw Object.assign(new Error('任务不可取消'), { code: 'job-not-cancelable' });
            const active = activeJobs.get(job.id) ?? job;
            active.cancelRequested = true; active.status = 'cancelled'; active.finishedAt = new Date().toISOString(); saveJob(active);
            try { controllers.get(job.id)?.abort(); } catch { /* ignore */ }
            transition(job, 'cancelled', { force: true });
            return job;
        },
        ocrRun: (id, payload, req) => {
            const job = readJob(id); if (!job) return null;
            if (job.toolId !== 'ocr') throw Object.assign(new Error('OCR 任务不存在'), { code: 'bad-tool' });
            const next = { ...(payload ?? {}), host: req?.headers?.host || '127.0.0.1', cookie: req?.headers?.cookie || '' };
            void runOcr(job, next).catch((error) => fail(job, error));
            return job;
        },
        ocrResult: (id, payload) => {
            const job = readJob(id); if (!job || job.toolId !== 'ocr') throw Object.assign(new Error('OCR 任务不存在'), { code: 'bad-tool' });
            const text = String(payload?.text ?? '');
            fs.writeFileSync(path.join(jobDir(job.id), 'output', 'result.txt'), text);
            job.result = { ...(job.result ?? {}), text };
            job.outputFiles = { ...(job.outputFiles ?? {}), text: outputUrl(job, 'output/result.txt') };
            job.updatedAt = new Date().toISOString(); saveJob(job); return job;
        },
        format: (id, payload, req) => {
            const job = readJob(id); if (!job || job.toolId !== 'ocr') throw Object.assign(new Error('OCR 任务不存在'), { code: 'bad-tool' });
            const text = String(payload?.text ?? job.result?.text ?? '');
            return beginFormat(job, text, req?.headers?.host || '127.0.0.1');
        },
        prep: (id, payload, req) => {
            const job = readJob(id); if (!job) return null;
            if (job.status !== 'waiting-user') throw Object.assign(new Error('当前状态不能继续处理'), { code: 'bad-status' });
            const next = { ...(payload ?? {}), host: req?.headers?.host || '127.0.0.1', cookie: req?.headers?.cookie || '' };
            void prepSameJob(job, next.options ?? {}).catch((error) => fail(job, error));
            return job;
        },
        retry: (id, req) => { const job = readJob(id); if (!job) return null; if (job.legacy) throw Object.assign(new Error('旧任务请使用旧路径重试'), { code: 'legacy-job' }); if (!['failed', 'cancelled'].includes(job.status)) throw Object.assign(new Error('只有失败/取消任务可重试'), { code: 'job-not-retryable' }); const payload = retryPayload(job, req || { headers: {} }); job.cancelRequested = false; job.status = 'queued'; job.error = null; job.startedAt = null; job.finishedAt = null; job.progress = { percent: 0, stage: '排队中', current: 0, total: 0 }; saveJob(job); start(job, payload); return job; },
        pin: (id, pinned) => { const job = readJob(id); if (!job) return null; if (job.legacy) throw Object.assign(new Error('旧任务不能固定'), { code: 'legacy-job' }); job.pinned = pinned === true; job.updatedAt = new Date().toISOString(); saveJob(job); return job; },
        remove: (id) => {
            const job = readJob(id); if (!job) return null;
            // 历史 docx 任务允许直接删除其遗留目录
            if (job.legacy && job.toolId !== 'docx-images') throw Object.assign(new Error('旧任务请使用旧路径删除'), { code: 'legacy-job' });
            if (ACTIVE.has(job.status)) throw Object.assign(new Error('运行中任务不能删除'), { code: 'job-active' });
            fs.rmSync(job.dir || jobDir(job.id), { recursive: true, force: true }); return job;
        }
    };
    return { PREFIX, get root() { return rootDir(); }, adapter };
}

async function body(req) {
    return readJsonBody(req);
}
