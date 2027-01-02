/**
 * 导出执行器（M4）：学生看卷下载 PDF（恒无答案）。
 * 队列复用 v2 job-queue（并发 = config.exportConcurrency）；作业状态落 v4 自己的 job.json。
 * 产物只写 <stateDir>/exports/<EXP-ID>/（work 工作区 + files 产物），不碰 DataRoot/build。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { createJobQueue } from '../../v2/lib/job-queue.mjs';
import { EXPORT_TTL_MS } from './store.mjs';

const require = createRequire(import.meta.url);
const { layout } = require('../../v1/lib/host/paths.cjs');
const v3Build = require('../../v1/lib/host/build.cjs');
const v3ConfigMod = require('../../v1/lib/host/config.cjs');
const v3CompileMod = require('../../v1/lib/host/compile.cjs');
const v3Templates = require('../../v1/lib/host/templates.cjs');

export const EXPORT_MAX_QUESTIONS = 100;

class ExportFailure extends Error {
    constructor(code, message, logTail = '') {
        super(message);
        this.code = code;
        this.logTail = logTail;
    }
}

export function createExportRunner({ store, dataRoot, config, log = () => {}, compileFn = null, now = () => new Date() }) {
    const dirs = layout(dataRoot);
    const v3Config = v3ConfigMod.resolveConfig({ bankRoot: dataRoot, followSessionWorkspace: false });
    const concurrency = Math.max(1, Math.min(5, Number(config?.exportConcurrency) || 2));
    const compile = typeof compileFn === 'function' ? compileFn : (options) => v3CompileMod.compileProject(options);
    let sweepTimer = null;

    async function execute(job) {
        const id = job.id;
        const dir = store.dirOf(id);
        const work = path.join(dir, 'work');
        const filesDir = path.join(dir, 'files');
        store.update(id, { status: 'running', startedAt: now().toISOString(), error: null });
        try {
            fs.mkdirSync(work, { recursive: true });
            fs.mkdirSync(filesDir, { recursive: true });

            // 1) 模板资产：优先复制 <DataRoot>/templates；缺则用 v3 ensureTemplates 补齐后再复制
            if (!fs.existsSync(dirs.templates)) {
                const ensured = v3Templates.ensureTemplates(dataRoot, v3Config);
                if (!ensured || ensured.ok !== true) {
                    throw new ExportFailure('TEMPLATES_MISSING', `模板资产缺失：${(ensured?.missing ?? []).join('、') || '未知'}`);
                }
            }
            fs.cpSync(dirs.templates, path.join(work, 'templates'), { recursive: true });

            // 2) 调 v3 build（只读题库；输出重定向到 work）
            const opts = job.effectiveOptions ?? {};
            const qids = Array.isArray(job.qids) ? job.qids : [];
            if (qids.length === 0) throw new ExportFailure('EXPORT_EMPTY', '试卷没有可导出的题目');
            const title = String(opts.title || job.paperName || '试卷').slice(0, 120) || '试卷';
            const buildDirs = { ...dirs, root: work, indexJson: dirs.indexJson, indexCsv: dirs.indexCsv };
            let result;
            try {
                result = v3Build.build(buildDirs, v3Config, {
                    ids: qids,
                    title,
                    printAnswer: opts.printAnswer === true,
                    groupBy: typeof opts.groupBy === 'string' ? opts.groupBy : 'none',
                    template: typeof opts.template === 'string' && opts.template !== '' ? opts.template : 'guaExam',
                    paperInfo: typeof opts.paperInfo === 'string' ? opts.paperInfo : ''
                });
            } catch (error) {
                throw new ExportFailure(error?.code === 'empty-selection' ? 'EXPORT_EMPTY' : 'BUILD_FAILED', String(error?.message ?? error));
            }

            // 3) 编译 PDF（xelatex 两遍，成功后清中间文件）
            const mainTex = path.basename(result.mainTex);
            let compiled;
            try {
                compiled = await compile({ outDir: result.outDir, mainTex, passes: 2, clean: true });
            } catch (error) {
                throw new ExportFailure('COMPILE_FAILED', String(error?.message ?? error));
            }
            if (!compiled || compiled.ok !== true || !compiled.pdfPath || !fs.existsSync(compiled.pdfPath)) {
                throw new ExportFailure('COMPILE_FAILED', String(compiled?.error || 'xelatex 编译失败'), String(compiled?.logTail ?? ''));
            }

            // 4) 产物落地 + 收尾
            const slug = v3Build.slugify(title, '试卷');
            const fileName = `${slug}.pdf`;
            const target = path.join(filesDir, fileName);
            fs.copyFileSync(compiled.pdfPath, target);
            const bytes = fs.statSync(target).size;
            const finished = now();
            store.update(id, {
                status: 'done',
                finishedAt: finished.toISOString(),
                expiresAt: new Date(finished.getTime() + EXPORT_TTL_MS).toISOString(),
                files: [{ name: fileName, type: 'pdf', bytes }],
                primaryFile: fileName,
                error: null
            });
            try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 工作区清不掉不影响产物 */ }
            log(`[v4-export] ${id} done ${fileName} (${bytes}B)`);
        } catch (error) {
            const finished = now();
            const code = error instanceof ExportFailure ? error.code : 'EXPORT_FAILED';
            const tail = String(error?.logTail ?? '').slice(-800);
            const message = String(error?.message ?? error).slice(0, 300);
            store.update(id, {
                status: 'failed',
                finishedAt: finished.toISOString(),
                expiresAt: new Date(finished.getTime() + EXPORT_TTL_MS).toISOString(),
                error: { code, message, ...(tail ? { logTail: tail } : {}) }
            });
            log(`[v4-export] ${id} failed ${code}: ${message}`);
        }
    }

    const queue = createJobQueue({
        concurrency,
        run: (job) => execute(job),
        onError: (error, job) => log(`[v4-export] queue error ${job?.id ?? '?'}: ${String(error?.message ?? error)}`)
    });

    /** 建作业并入队（调用方已完成校验与 effectiveOptions 计算）。 */
    function submit(job) {
        store.create(job);
        queue.enqueue(job);
        return job;
    }

    /** 启动：恢复中断作业 + 清理过期 + 定时清理。 */
    function start({ sweepDelayMs = 5 * 60 * 1000, sweepIntervalMs = 60 * 60 * 1000 } = {}) {
        try {
            const recovered = store.recoverInterrupted();
            if (recovered > 0) log(`[v4-export] 启动恢复：${recovered} 个中断作业标记为 failed(INTERRUPTED)`);
            store.sweep();
        } catch (error) {
            log(`[v4-export] 启动清理失败：${String(error?.message ?? error)}`);
        }
        if (sweepTimer === null) {
            sweepTimer = setInterval(() => {
                try { store.sweep(); } catch { /* ignore */ }
            }, sweepIntervalMs);
            if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
            if (sweepDelayMs > 0) {
                const first = setTimeout(() => { try { store.sweep(); } catch { /* ignore */ } }, sweepDelayMs);
                if (typeof first.unref === 'function') first.unref();
            }
        }
    }

    function stop() {
        if (sweepTimer !== null) { clearInterval(sweepTimer); sweepTimer = null; }
    }

    return { submit, start, stop, queue, concurrency };
}
