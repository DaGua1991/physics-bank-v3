/**
 * 轻量任务存储适配器。
 *
 * 各任务的目录与主文件名不同，但读写语义一致：
 *   toolbox   : 工具箱/jobs/<id>/job.json
 *   workbench : 工具箱/workbench/<id>/task.json
 *
 * 这里只做只读/基础写入，不接管各模块的队列和领域动作。
 */
import fs from 'node:fs';
import path from 'node:path';
import { listJobIds, readJsonFile, writeJsonAtomic, normalizeJobStatus, jobStatusGroup, jobTypeLabel, normalizeCapabilities } from './job-protocol.mjs';

function safeId(id) {
    const value = String(id ?? '');
    return value !== '' && value === path.basename(value) && value !== '.' && value !== '..' ? value : null;
}

export function createJobStore(root, { fileName = 'job.json', type = 'unknown', defaults = {} } = {}) {
    const base = path.resolve(root);
    const normalize = (job, id) => ({
        ...defaults,
        ...job,
        id: job.id ?? id,
        type: job.type ?? type,
        store: base,
        dir: job.dir ?? path.join(base, id)
    });
    return {
        type,
        root: base,
        file: fileName,
        dir(id) {
            const clean = safeId(id);
            return clean === null ? null : path.join(base, clean);
        },
        fileOf(id) {
            const dir = this.dir(id);
            return dir === null ? null : path.join(dir, fileName);
        },
        list() {
            return listJobIds(base)
                .map((id) => {
                    const file = path.join(base, id, fileName);
                    const job = readJsonFile(file);
                    return job && typeof job === 'object' ? normalize(job, id) : null;
                })
                .filter(Boolean);
        },
        get(id) {
            const file = this.fileOf(id);
            if (file === null) return null;
            const job = readJsonFile(file);
            return job && typeof job === 'object' ? normalize(job, id) : null;
        },
        save(id, job) {
            const file = this.fileOf(id);
            if (file === null) throw new Error('任务 id 不合法');
            writeJsonAtomic(file, { ...job, id });
            return job;
        },
        remove(id) {
            const dir = this.dir(id);
            if (dir === null || !fs.existsSync(dir)) return false;
            fs.rmSync(dir, { recursive: true, force: true });
            return true;
        }
    };
}

export function jobSummary(job, meta = {}) {
    const id = String(job.id ?? '');
    const type = String(meta.type ?? job.type ?? '');
    const status = normalizeJobStatus(job.status);
    const raw = job?.progress;
    const percent = raw && typeof raw === 'object'
        ? Number(raw.percent ?? raw.progress ?? 0)
        : Number(raw ?? 0);
    const stage = raw && typeof raw === 'object' && raw.stage !== undefined
        ? String(raw.stage ?? '')
        : String(job?.stage ?? '');
    const safePercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    const artifactsUrl = (rel) => `/physics-bank-v2/jobs/${encodeURIComponent(id)}/artifacts/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
    const outputUrls = (() => {
        const source = job.outputUrls ?? job.outputFiles ?? job.outputs;
        if (source && typeof source === 'object') {
            const out = {};
            for (const [key, value] of Object.entries(source)) {
                out[key] = typeof value === 'string'
                    ? value.replace(/^.*\/toolbox\/jobs\/[^/]+\/raw\//, `/physics-bank-v2/jobs/${encodeURIComponent(id)}/artifacts/`)
                    : value;
            }
            return out;
        }
        // solve 等任务的产物写在 job.output 里（相对任务目录的路径），统一转成统一产物 URL
        if (job.output && typeof job.output === 'object') {
            const out = {};
            for (const [key, value] of Object.entries(job.output)) {
                if (typeof value === 'string' && value !== '') out[key] = artifactsUrl(value);
            }
            return Object.keys(out).length > 0 ? out : null;
        }
        return source ?? null;
    })();
    return {
        id: String(job.id ?? ''),
        type,
        typeLabel: String(meta.typeLabel ?? job.typeLabel ?? jobTypeLabel(type)),
        toolId: String(job.toolId ?? type),
        title: String(job.title ?? job.label ?? job.name ?? job.filename ?? ''),
        name: String(job.name ?? ''),
        status,
        statusGroup: jobStatusGroup(status),
        stage,
        progress: { percent: safePercent, stage },
        percent: safePercent,
        capabilities: normalizeCapabilities(meta.capabilities ?? job.capabilities),
        createdAt: job.createdAt ?? null,
        updatedAt: job.updatedAt ?? job.finishedAt ?? job.startedAt ?? job.createdAt ?? null,
        error: job.error ?? null,
        pinned: job.pinned === true,
        legacy: job.legacy === true,
        itemId: job.itemId ?? null,
        providerId: job.providerId ?? null,
        model: job.model ?? null,
        dir: job.dir ?? null,
        inputUrl: job.inputUrl ?? (job.input?.name ? `/physics-bank-v2/jobs/${encodeURIComponent(id)}/artifacts/input/${encodeURIComponent(job.input.name)}` : null),
        zipUrl: job.zipUrl ?? `/physics-bank-v2/jobs/${encodeURIComponent(id)}/archive`,
        outputUrls,
        output: job.output ?? null,
        pdfTaskId: job.pdfTaskId ?? null
    };
}
