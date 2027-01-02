/**
 * 我的试卷（M4 · G 组 #30 #31 #32）：
 *   GET  /physics-bank-v4/my-papers                 学生可见的已发布试卷列表
 *   GET  /physics-bank-v4/my-papers/{paperId}       单个可见试卷摘要 + 答案生效值
 *   POST /physics-bank-v4/my-papers/{paperId}/export 导出 PDF（仅 pdf、恒无答案、异步）
 * 策略：v4.my-papers → 仅 student。题目展示由 v3 原生试卷详情组件完成（本模块不返回题目数组）。
 */
import { clientIp, fail, ok, readJsonBody } from '../http/respond.mjs';
import { EXPORT_MAX_QUESTIONS } from '../exports/runner.mjs';
import { EXPORT_TTL_MS } from '../exports/store.mjs';

const PREFIX = '/physics-bank-v4/my-papers';

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

function tooLarge(res) {
    fail(res, 400, 'EXPORT_TOO_LARGE', `单卷最多导出 ${EXPORT_MAX_QUESTIONS} 题，请拆分试卷后再导出`);
}

export function myPaperRoutes({ papersAccess, accounts, exportsStore, exportsRunner, audit }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) { fail(res, 401, 'UNAUTHENTICATED', '请先登录'); return; }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = rest === '' ? [] : rest.split('/').filter(Boolean).map(decodeSegment);

        try {
            if (segments.length === 0) {
                if (method !== 'GET') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET'); return; }
                const items = papersAccess.listMyPapers(actor, accounts);
                ok(res, { items, total: items.length });
                return;
            }

            if (segments.length === 1) {
                if (method !== 'GET') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET'); return; }
                const summary = papersAccess.getMyPaper(actor, accounts, segments[0]);
                if (!summary) { fail(res, 404, 'NOT_FOUND', '试卷不存在或未发布给你'); return; }
                ok(res, summary);
                return;
            }

            if (segments.length === 2 && segments[1] === 'export') {
                if (method !== 'POST') { fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST'); return; }
                const paperId = segments[0];
                const parsed = await readJsonBody(req);
                if (parsed.error) { fail(res, parsed.error.status, parsed.error.code, parsed.error.message); return; }
                const body = parsed.value ?? {};
                const node = papersAccess.getVisibleNode(actor, accounts, paperId);
                if (!node) { fail(res, 404, 'NOT_FOUND', '试卷不存在或未发布给你'); return; }
                // 学生只允许 PDF；tex/其它一律拒绝（答案版仅在线看，不可下载；不下发工程包）
                const format = body.format === undefined ? 'pdf' : body.format;
                if (format !== 'pdf') {
                    fail(res, 400, 'FORMAT_NOT_ALLOWED', '学生端只支持导出 PDF（format 只能为 pdf）', { field: 'format' });
                    return;
                }
                const publish = node.publish || {};
                const qids = Array.isArray(publish.snapshot?.qids) ? publish.snapshot.qids.slice() : [];
                if (qids.length === 0) { fail(res, 400, 'EXPORT_EMPTY', '该试卷没有可导出的题目'); return; }
                if (qids.length > EXPORT_MAX_QUESTIONS) { tooLarge(res); return; }

                const existing = exportsStore.findActive(actor.id, paperId, 'pdf');
                if (existing) {
                    ok(res, {
                        exportId: existing.id, status: existing.status, format: 'pdf',
                        effectiveOptions: { printAnswer: false, format: 'pdf' }, deduped: true
                    }, 202);
                    return;
                }

                const cfg = (publish.snapshot && typeof publish.snapshot.exportConfig === 'object' && publish.snapshot.exportConfig) || {};
                const effectiveOptions = {
                    printAnswer: false, // 学生下载永远无答案（答案版仅在线看）
                    template: typeof cfg.template === 'string' && cfg.template !== '' ? cfg.template : 'guaExam',
                    title: typeof cfg.title === 'string' && cfg.title.trim() !== '' ? cfg.title.trim() : (String(node.name ?? '') || '试卷'),
                    paperInfo: typeof cfg.paperInfo === 'string' ? cfg.paperInfo : '',
                    groupBy: typeof cfg.groupBy === 'string' && cfg.groupBy !== '' ? cfg.groupBy : 'none',
                    compile: true,
                    clean: true
                };
                const id = exportsStore.nextId();
                const createdAt = new Date().toISOString();
                const job = {
                    id,
                    kind: 'my-paper',
                    requesterId: actor.id,
                    requesterRole: actor.role,
                    paperId,
                    paperName: String(node.name ?? ''),
                    format: 'pdf',
                    requestedOptions: { format },
                    effectiveOptions,
                    qids,
                    status: 'queued',
                    createdAt,
                    startedAt: null,
                    finishedAt: null,
                    expiresAt: null,
                    files: [],
                    primaryFile: null,
                    error: null,
                    ttlMs: EXPORT_TTL_MS
                };
                exportsRunner.submit(job);
                if (audit) {
                    audit.write({
                        actorId: actor.id, actorRole: actor.role, action: 'export.create',
                        targetType: 'paper', targetId: paperId,
                        summary: `导出 PDF「${String(node.name ?? '').slice(0, 40)}」${qids.length} 题（无答案），作业 ${id}`,
                        result: 'ok', ip
                    });
                }
                ok(res, {
                    exportId: id, status: 'queued', format: 'pdf',
                    effectiveOptions: { printAnswer: false, format: 'pdf' }
                }, 202);
                return;
            }

            fail(res, 404, 'NOT_FOUND', '没有这个我的试卷接口');
        } catch (error) {
            fail(res, 500, 'MY_PAPERS_FAILED', String(error?.message ?? error));
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
