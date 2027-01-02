/**
 * 管理与系统接口（M5 · 技术文档 §6.2 H 组 #33/#34）：
 *   GET /physics-bank-v4/admin/overview  → 概览数字（题目/用户/投稿/纠错/试卷/索引状态）
 *   GET /physics-bank-v4/admin/audit     → 审计查询（actor/action/from/to/page/pageSize）
 * 权限：策略 v4.admin（仅 admin）；POST /physics-bank-v4/admin/reindex 在 index.mjs 中注册，同属 v4.admin。
 * 约束：只读、不返回任何答案/解析正文；审计查询对缺失的旧记录字段容错。
 */
import { fail, ok } from '../http/respond.mjs';
import { AuditQueryError } from '../audit/audit.mjs';

const PREFIX = '/physics-bank-v4/admin';

/** 概览数字：任一数据源缺失/异常都以安全默认值返回，不抛错。 */
export function buildOverview({ store, accounts, submissions, corrections, papersAccess } = {}) {
    const generatedAt = new Date().toISOString();

    let questions = { count: null, broken: 0, indexReady: false, gramsReady: false };
    let index = { builtAt: null, lastReconcileAt: null, lastReconcile: null };
    if (store && typeof store.status === 'function') {
        try {
            const status = store.status();
            questions = {
                count: typeof status.count === 'number' ? status.count : null,
                broken: typeof status.broken === 'number' ? status.broken : 0,
                indexReady: status.ready === true,
                gramsReady: status.gramsReady === true
            };
            index = {
                builtAt: status.builtAt ?? null,
                lastReconcileAt: status.lastReconcileAt ?? null,
                lastReconcile: status.lastReconcile ?? null
            };
        } catch {
            /* 保持默认值 */
        }
    }

    let users = { total: 0, active: 0, disabled: 0, byRole: { admin: 0, teacher: 0, student: 0 } };
    try {
        const list = accounts && typeof accounts.list === 'function' ? accounts.list() : [];
        const byRole = { admin: 0, teacher: 0, student: 0 };
        for (const user of list) {
            if (user && Object.prototype.hasOwnProperty.call(byRole, user.role)) byRole[user.role] += 1;
        }
        users = {
            total: list.length,
            active: list.filter((user) => user && user.status === 'active').length,
            disabled: list.filter((user) => user && user.status === 'disabled').length,
            byRole
        };
    } catch {
        /* 保持默认值 */
    }

    let submissionStats = { total: 0, byStatus: { pending: 0, processed: 0, rejected: 0, withdrawn: 0 } };
    try {
        const list = submissions && typeof submissions.list === 'function' ? submissions.list() : [];
        const byStatus = { pending: 0, processed: 0, rejected: 0, withdrawn: 0 };
        for (const item of list) {
            const status = String(item?.status ?? '');
            if (Object.prototype.hasOwnProperty.call(byStatus, status)) byStatus[status] += 1;
        }
        submissionStats = { total: list.length, byStatus };
    } catch {
        /* 保持默认值 */
    }

    let correctionStats = { total: 0, byStatus: { open: 0, resolved: 0, rejected: 0 } };
    try {
        const list = corrections && typeof corrections.list === 'function' ? corrections.list({ role: 'admin' }) : [];
        const byStatus = { open: 0, resolved: 0, rejected: 0 };
        for (const item of list) {
            const status = String(item?.status ?? '');
            if (Object.prototype.hasOwnProperty.call(byStatus, status)) byStatus[status] += 1;
        }
        correctionStats = { total: list.length, byStatus };
    } catch {
        /* 保持默认值 */
    }

    let papers = { folders: 0, papers: 0, published: 0 };
    try {
        const nodes = papersAccess && typeof papersAccess.readNodes === 'function' ? papersAccess.readNodes() : [];
        let folders = 0;
        let paperCount = 0;
        let published = 0;
        for (const node of nodes) {
            if (!node || typeof node !== 'object') continue;
            if (node.type === 'folder') folders += 1;
            else if (node.type === 'paper') {
                paperCount += 1;
                if (node.publish && node.publish.status === 'published') published += 1;
            }
        }
        papers = { folders, papers: paperCount, published };
    } catch {
        /* 保持默认值 */
    }

    return {
        generatedAt,
        questions,
        users,
        submissions: submissionStats,
        corrections: correctionStats,
        papers,
        index
    };
}

export function adminRoutes({ store, accounts, submissions, corrections, papersAccess, audit }) {
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = String(req.method || 'GET').toUpperCase();
        const actor = req.pb4?.user ?? null;
        if (actor === null) {
            fail(res, 401, 'UNAUTHENTICATED', '请先登录');
            return;
        }
        const rest = url.pathname.slice(PREFIX.length).replace(/^\/+/, '');
        const segments = rest === '' ? [] : rest.split('/').filter(Boolean);

        if (segments.length === 1 && segments[0] === 'overview' && method === 'GET') {
            ok(res, buildOverview({ store, accounts, submissions, corrections, papersAccess }));
            return;
        }

        if (segments.length === 1 && segments[0] === 'audit' && method === 'GET') {
            if (!audit || typeof audit.query !== 'function') {
                fail(res, 503, 'AUDIT_UNAVAILABLE', '审计查询未装配');
                return;
            }
            try {
                const result = audit.query({
                    actor: url.searchParams.get('actor') ?? '',
                    action: url.searchParams.get('action') ?? '',
                    from: url.searchParams.get('from') ?? '',
                    to: url.searchParams.get('to') ?? '',
                    page: url.searchParams.get('page') ?? 1,
                    pageSize: url.searchParams.get('pageSize') ?? 50
                });
                ok(res, result);
            } catch (error) {
                if (error instanceof AuditQueryError) {
                    fail(res, 400, 'VALIDATION_FAILED', String(error.message ?? '查询参数不合法'));
                    return;
                }
                fail(res, 500, 'AUDIT_QUERY_FAILED', '审计查询失败');
            }
            return;
        }

        fail(res, 404, 'NOT_FOUND', '接口不存在');
    }

    return [
        {
            kind: 'prefix',
            path: PREFIX,
            handler: handle
        }
    ];
}
