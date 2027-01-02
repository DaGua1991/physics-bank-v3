/**
 * 导出作业查询与下载（M4 · I 组 #37 #38）：
 *   GET /physics-bank-v4/exports/{id}           作业状态（发起人本人 / admin）
 *   GET /physics-bank-v4/exports/{id}/download  下载产物（仅 done；过期 410；未完成 409）
 * 非发起人且非 admin 一律 404（不泄露作业存在性）。产物只会是学生 PDF（恒无答案）。
 */
import fs from 'node:fs';
import path from 'node:path';

import { clientIp, fail, ok } from '../http/respond.mjs';

const PREFIX = '/physics-bank-v4/exports';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

const MIME = {
    '.pdf': 'application/pdf',
    '.zip': 'application/zip'
};

export function exportRoutes({ exportsStore, audit }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) { fail(res, 401, 'UNAUTHENTICATED', '请先登录'); return; }
        if (method !== 'GET') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET'); return; }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = rest === '' ? [] : rest.split('/').filter(Boolean).map(decodeSegment);
        if (segments.length === 0 || segments.length > 2) { fail(res, 404, 'NOT_FOUND', '没有这个导出接口'); return; }
        const id = segments[0];
        const isDownload = segments.length === 2 && segments[1] === 'download';
        if (segments.length === 2 && !isDownload) { fail(res, 404, 'NOT_FOUND', '没有这个导出接口'); return; }

        try {
            const job = exportsStore.read(id);
            if (!job) { fail(res, 404, 'NOT_FOUND', '导出作业不存在'); return; }
            if (job.requesterId !== actor.id && actor.role !== 'admin') {
                fail(res, 404, 'NOT_FOUND', '导出作业不存在');
                return;
            }
            if (exportsStore.isExpired(job)) {
                fail(res, 410, 'EXPIRED', '导出产物已过期（24 小时），请重新发起导出');
                return;
            }
            if (!isDownload) {
                ok(res, {
                    id: job.id,
                    kind: job.kind,
                    status: job.status,
                    paperId: job.paperId,
                    paperName: job.paperName,
                    format: job.format,
                    effectiveOptions: job.effectiveOptions,
                    requestedOptions: job.requestedOptions,
                    createdAt: job.createdAt,
                    startedAt: job.startedAt,
                    finishedAt: job.finishedAt,
                    expiresAt: job.expiresAt,
                    error: job.error ?? null,
                    files: job.files ?? [],
                    primaryFile: job.primaryFile ?? null,
                    downloadPath: job.status === 'done' ? `${PREFIX}/${job.id}/download` : null
                });
                return;
            }

            if (job.status !== 'done') {
                if (job.status === 'failed') {
                    fail(res, 409, 'EXPORT_FAILED', job.error?.message || '导出失败，请重新发起');
                    return;
                }
                fail(res, 409, 'NOT_READY', '导出仍在进行中，请稍候再下载');
                return;
            }
            const primary = String(job.primaryFile ?? '');
            if (primary === '' || primary !== path.basename(primary) || primary.startsWith('.')) {
                fail(res, 404, 'NOT_FOUND', '产物文件不存在');
                return;
            }
            const dir = exportsStore.dirOf(job.id);
            const file = path.join(dir, 'files', primary);
            if (!fs.existsSync(file)) { fail(res, 404, 'NOT_FOUND', '产物文件不存在'); return; }
            const ext = path.extname(primary).toLowerCase();
            const stat = fs.statSync(file);
            if (audit) {
                audit.write({
                    actorId: actor.id, actorRole: actor.role, action: 'export.download',
                    targetType: 'export', targetId: job.id,
                    summary: `下载 ${primary}（${job.format}，带答案=${job.effectiveOptions?.printAnswer === true ? '是' : '否'}）`,
                    result: 'ok', ip
                });
            }
            res.writeHead(200, {
                'content-type': MIME[ext] || 'application/octet-stream',
                'content-length': String(stat.size),
                'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(primary)}`,
                'cache-control': 'no-store'
            });
            await new Promise((resolve) => {
                const stream = fs.createReadStream(file);
                stream.on('error', () => { try { res.end(); } catch { /* ignore */ } resolve(); });
                stream.on('end', resolve);
                stream.pipe(res);
            });
        } catch (error) {
            fail(res, 500, 'EXPORT_FAILED', String(error?.message ?? error));
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
