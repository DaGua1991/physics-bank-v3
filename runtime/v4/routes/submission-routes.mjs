/**
 * 投稿接口（M3 · F 组，素材制：PDF / 题目截图 + 说明）：
 *   POST /physics-bank-v4/submissions                     教师上传素材（1–10 文件，≤20MB/个，≤60MB 合计）
 *   GET  /physics-bank-v4/submissions                     教师=本人 / admin=全部
 *   GET  /physics-bank-v4/submissions/{id}                提交人 / admin
 *   GET  /physics-bank-v4/submissions/{id}/files/{index}  提交人 / admin（inline 预览，?download=1 附件）
 *   POST /physics-bank-v4/submissions/{id}/withdraw       提交人：pending → withdrawn
 *   POST /physics-bank-v4/submissions/{id}/process        admin：pending → processed（可回填题号）
 *   POST /physics-bank-v4/submissions/{id}/reject         admin：pending → rejected（必填原因）
 *   POST /physics-bank-v4/submissions/{id}/intake         admin：以第 1 个文件回环创建 v3 智能识别任务
 * 投稿只记录素材与处理结论，不写 bank/，入库由管理员走 v3 既有入库流程。
 */
import fs from 'node:fs';

import { clientIp, fail, noContent, ok, parsePaging, readJsonBody } from '../http/respond.mjs';
import { LIMITS, SubmissionError, decodeUploads, sanitizeNote } from '../submissions/files.mjs';

const PREFIX = '/physics-bank-v4/submissions';
const STATUSES = ['pending', 'processed', 'rejected', 'withdrawn'];

function decodeSegment(segment) {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

export function submissionRoutes({ submissions, accounts, audit, itemsByIds }) {
    function submitterName(id) {
        const user = accounts.getById(id);
        return user ? (user.displayName || user.username) : id;
    }

    function publicRecord(record) {
        return { ...record, submitterName: submitterName(record.submitterId) };
    }

    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        const ip = clientIp(req);
        if (actor === null) {
            fail(res, 401, 'UNAUTHENTICATED', '请先登录');
            return;
        }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = (rest === '' ? [] : rest.split('/').filter(Boolean)).map(decodeSegment);

        try {
            // —— 集合 ——
            if (segments.length === 0) {
                if (method === 'POST') {
                    if (actor.role !== 'teacher') {
                        fail(res, 403, 'FORBIDDEN', '仅教师可提交投稿');
                        return;
                    }
                    const parsed = await readJsonBody(req, LIMITS.maxBodyBytes);
                    if (parsed.error) {
                        fail(res, parsed.error.status, parsed.error.code, parsed.error.message);
                        return;
                    }
                    const decoded = decodeUploads(parsed.value.files);
                    const note = sanitizeNote(parsed.value.note);
                    const record = submissions.create({
                        submitterId: actor.id,
                        submitterRole: actor.role,
                        note,
                        decoded
                    });
                    audit.write({
                        actorId: actor.id, actorRole: actor.role, action: 'submission.create',
                        targetType: 'submission', targetId: record.id,
                        summary: `提交投稿：${decoded.length} 个文件`, result: 'ok', ip
                    });
                    ok(res, {
                        id: record.id,
                        status: record.status,
                        files: record.files.map((file) => ({ index: file.index, name: file.name, size: file.size }))
                    }, 201);
                    return;
                }
                if (method === 'GET') {
                    const status = url.searchParams.get('status') || '';
                    if (status && !STATUSES.includes(status)) {
                        fail(res, 400, 'VALIDATION_FAILED', 'status 不合法', { field: 'status' });
                        return;
                    }
                    const { page, pageSize } = parsePaging(url.searchParams, { defaultSize: 20, maxSize: 50 });
                    const all = submissions.list({
                        submitterId: actor.role === 'admin' ? null : actor.id,
                        status: status || null
                    });
                    const total = all.length;
                    const pages = Math.max(1, Math.ceil(total / pageSize));
                    const current = Math.max(1, Math.min(pages, page));
                    const items = all.slice((current - 1) * pageSize, (current - 1) * pageSize + pageSize).map(publicRecord);
                    ok(res, { items, total, page: current, pageSize, pages });
                    return;
                }
                fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET / POST');
                return;
            }

            const id = segments[0];
            const record = submissions.read(id);
            if (!record) {
                fail(res, 404, 'NOT_FOUND', '投稿不存在');
                return;
            }
            const isOwner = record.submitterId === actor.id;
            const isAdmin = actor.role === 'admin';

            // —— 详情 ——
            if (segments.length === 1) {
                if (method !== 'GET') {
                    fail(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
                    return;
                }
                if (!isOwner && !isAdmin) {
                    fail(res, 404, 'NOT_FOUND', '投稿不存在');
                    return;
                }
                ok(res, {
                    submission: publicRecord(record),
                    files: record.files.map((file) => ({
                        index: file.index, name: file.name, size: file.size, mime: file.mime
                    }))
                });
                return;
            }

            // —— 文件流 ——
            if (segments.length === 3 && segments[1] === 'files' && method === 'GET') {
                if (!isOwner && !isAdmin) {
                    fail(res, 404, 'NOT_FOUND', '投稿不存在');
                    return;
                }
                const { entry, absPath } = submissions.fileOf(record, segments[2]);
                if (!fs.existsSync(absPath)) {
                    fail(res, 404, 'NOT_FOUND', '文件不存在');
                    return;
                }
                const download = url.searchParams.get('download') === '1';
                res.writeHead(200, {
                    'content-type': entry.mime,
                    'content-length': String(entry.size),
                    'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
                    'cache-control': 'private, no-store',
                    'x-content-type-options': 'nosniff'
                });
                fs.createReadStream(absPath).pipe(res);
                return;
            }

            // —— 动作 ——
            if (segments.length === 2 && method === 'POST') {
                const action = segments[1];

                if (action === 'withdraw') {
                    if (!isOwner) {
                        if (isAdmin) fail(res, 403, 'FORBIDDEN', '仅提交人可撤回投稿');
                        else fail(res, 404, 'NOT_FOUND', '投稿不存在');
                        return;
                    }
                    const next = submissions.transition(id, ['pending'], { status: 'withdrawn' });
                    audit.write({
                        actorId: actor.id, actorRole: actor.role, action: 'submission.withdraw',
                        targetType: 'submission', targetId: id, summary: '撤回投稿', result: 'ok', ip
                    });
                    ok(res, { id, status: next.status });
                    return;
                }

                if (action === 'process' || action === 'reject' || action === 'intake') {
                    if (!isAdmin) {
                        fail(res, 403, 'FORBIDDEN', '无权限执行该操作');
                        return;
                    }
                    const parsed = await readJsonBody(req);
                    if (parsed.error) {
                        fail(res, parsed.error.status, parsed.error.code, parsed.error.message);
                        return;
                    }
                    const body = parsed.value;

                    if (action === 'reject') {
                        const reviewNote = String(body.reviewNote ?? '').trim();
                        if (reviewNote.length < 1 || reviewNote.length > 500) {
                            fail(res, 400, 'VALIDATION_FAILED', '驳回原因需为 1–500 字', { field: 'reviewNote' });
                            return;
                        }
                        const next = submissions.transition(id, ['pending'], {
                            status: 'rejected',
                            handledBy: actor.id,
                            handledAt: new Date().toISOString(),
                            handleNote: reviewNote
                        });
                        audit.write({
                            actorId: actor.id, actorRole: actor.role, action: 'submission.reject',
                            targetType: 'submission', targetId: id, summary: '驳回投稿', result: 'ok', ip
                        });
                        ok(res, { id, status: next.status });
                        return;
                    }

                    if (action === 'process') {
                        const questionId = typeof body.publishedQuestionId === 'string' ? body.publishedQuestionId.trim() : '';
                        if (questionId !== '' && itemsByIds([questionId]).size === 0) {
                            fail(res, 400, 'VALIDATION_FAILED', `题号不存在：${questionId}`, { field: 'publishedQuestionId' });
                            return;
                        }
                        const note = String(body.note ?? '').trim();
                        if (note.length > 500) {
                            fail(res, 400, 'VALIDATION_FAILED', '备注最多 500 字', { field: 'note' });
                            return;
                        }
                        const next = submissions.transition(id, ['pending'], {
                            status: 'processed',
                            handledBy: actor.id,
                            handledAt: new Date().toISOString(),
                            handleNote: note,
                            publishedQuestionId: questionId || null
                        });
                        audit.write({
                            actorId: actor.id, actorRole: actor.role, action: 'submission.process',
                            targetType: 'submission', targetId: id,
                            summary: questionId ? `投稿已入库（题号 ${questionId}）` : '投稿已入库', result: 'ok', ip
                        });
                        ok(res, { id, status: next.status, publishedQuestionId: next.publishedQuestionId });
                        return;
                    }

                    // action === 'intake'：以第 1 个文件回环创建 v3 智能识别任务
                    const providerId = String(body.providerId ?? '').trim();
                    if (providerId === '') {
                        fail(res, 400, 'VALIDATION_FAILED', '缺少 providerId', { field: 'providerId' });
                        return;
                    }
                    if (record.status !== 'pending') {
                        fail(res, 409, 'INVALID_STATE', `当前状态 ${record.status} 不允许送入识别`);
                        return;
                    }
                    const first = record.files[0];
                    if (!first) {
                        fail(res, 400, 'VALIDATION_FAILED', '投稿没有文件');
                        return;
                    }
                    const { absPath } = submissions.fileOf(record, first.index);
                    if (!fs.existsSync(absPath)) {
                        fail(res, 404, 'NOT_FOUND', '投稿文件不存在');
                        return;
                    }
                    const mode = first.ext === 'pdf' ? 'pdf_full' : 'image_full';
                    const dataUrl = `data:${first.mime};base64,${fs.readFileSync(absPath).toString('base64')}`;
                    const localPort = req.socket?.localPort;
                    let upstream;
                    try {
                        upstream = await fetch(`http://127.0.0.1:${localPort}/physics-bank-v2/intake/jobs`, {
                            method: 'POST',
                            headers: {
                                'content-type': 'application/json',
                                ...(req.headers.cookie ? { cookie: String(req.headers.cookie) } : {})
                            },
                            body: JSON.stringify({
                                mode, providerId,
                                name: first.name,
                                sourceName: first.name,
                                data: dataUrl
                            })
                        });
                    } catch (error) {
                        fail(res, 502, 'INTAKE_UNAVAILABLE', '无法连接智能入库服务');
                        return;
                    }
                    const payload = await upstream.json().catch(() => null);
                    if (!upstream.ok || !payload || payload.ok !== true) {
                        const message = String(payload?.message ?? payload?.error ?? '智能入库任务创建失败');
                        fail(res, upstream.ok ? 502 : upstream.status, 'INTAKE_FAILED', message);
                        return;
                    }
                    const jobId = String(payload.job?.id ?? '');
                    submissions.patch(id, { intakeJobId: jobId });
                    audit.write({
                        actorId: actor.id, actorRole: actor.role, action: 'submission.intake',
                        targetType: 'submission', targetId: id,
                        summary: `投稿送入智能入库（${mode}，job ${jobId}）`, result: 'ok', ip
                    });
                    ok(res, { jobId, batchId: String(payload.job?.batchId ?? '') }, 202);
                    return;
                }
            }

            fail(res, 404, 'NOT_FOUND', '没有这个投稿接口');
        } catch (error) {
            if (error instanceof SubmissionError) {
                fail(res, error.status, error.code, error.message, error.details);
                return;
            }
            throw error;
        }
    }

    return [{ kind: 'prefix', path: PREFIX, handler: handle }];
}
