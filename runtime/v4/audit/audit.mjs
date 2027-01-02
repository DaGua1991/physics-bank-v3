/**
 * 审计写入（M2）：<stateDir>/audit/audit-YYYY-MM.jsonl 追加写。
 * 约束：不记录密码、不记录题目答案/解析、不记录 Cookie/sid/csrf。
 */
import fs from 'node:fs';
import path from 'node:path';

export const AUDIT_ACTIONS = new Set([
    'login.success',
    'login.failure',
    'logout',
    'password.changed',
    'user.created',
    'user.updated',
    'user.status',
    'user.reset_password',
    'teacher.settings.updated',
    'permission.denied',
    'index.reindex_requested',
    'index.rebuilt',
    'settings.write_blocked',
    // M3 协作域
    'favorite.add',
    'favorite.remove',
    'correction.create',
    'correction.resolve',
    'submission.create',
    'submission.withdraw',
    'submission.process',
    'submission.reject',
    'submission.intake',
    // M4 试卷发布 / 导出
    'paper.publish',
    'paper.publish.update',
    'paper.unpublish',
    'export.create',
    'export.download'
]);

export class AuditQueryError extends Error {
    constructor(message) {
        super(message);
        this.name = 'AuditQueryError';
        this.code = 'VALIDATION_FAILED';
    }
}

const AUDIT_FILE_RE = /^audit-(\d{4})-(\d{2})\.jsonl$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 解析日期参数：YYYY-MM-DD（按 UTC 日界）或 ISO datetime；非法返回 undefined。 */
function parseBound(value, endOfDay = false) {
    if (typeof value !== 'string' || value.trim() === '') return null;
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        const date = new Date(`${text}T00:00:00.000Z`);
        if (Number.isNaN(date.getTime())) return undefined;
        return new Date(date.getTime() + (endOfDay ? DAY_MS - 1 : 0));
    }
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

/** 回溯 12 个月（按 UTC 月份）。 */
function minusMonths(date, months) {
    const out = new Date(date.getTime());
    out.setUTCMonth(out.getUTCMonth() - months);
    return out;
}

function actionMatches(recordAction, filter) {
    if (!filter) return true;
    const wanted = String(filter).split(',').map((item) => item.trim()).filter(Boolean);
    if (wanted.length === 0) return true;
    const value = String(recordAction ?? '');
    return wanted.some((item) => (item.endsWith('*') ? value.startsWith(item.slice(0, -1)) : value === item));
}

export function createAudit({ stateDir, now = () => new Date(), log = () => {} }) {
    const dir = path.join(stateDir, 'audit');

    function write(event) {
        try {
            const at = now();
            const record = {
                at: at.toISOString(),
                actorId: event.actorId ?? null,
                actorRole: event.actorRole ?? null,
                action: String(event.action ?? ''),
                targetType: event.targetType ?? null,
                targetId: event.targetId ?? null,
                summary: typeof event.summary === 'string' ? event.summary.slice(0, 300) : '',
                result: event.result ?? 'ok',
                ...(event.ip ? { ip: String(event.ip) } : {})
            };
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, `audit-${at.toISOString().slice(0, 7)}.jsonl`);
            fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
        } catch (error) {
            // 审计写失败不阻断业务，但记日志（不含敏感值）
            log(`[v4-audit] 写入失败：${String(error?.message ?? error)}`);
        }
    }

    /**
     * 只读查询（M5）：跨月过滤 + 分页。
     * 参数：actor（actorId 或角色名）、action（精确/逗号多值/前缀 *）、
     *       from/to（YYYY-MM-DD 或 ISO；缺省 to=now、from=to-30 天；窗口上限 12 个月）、
     *       page（≥1）、pageSize（1–100，缺省 50）。
     * 返回 { items, total, page, pageSize, window:{from,to,truncated} }。
     */
    function query(params = {}) {
        const at = now();
        const parsedTo = parseBound(params.to, false);
        if (parsedTo === undefined) throw new AuditQueryError('to 不是合法日期');
        const toDate = parsedTo === null ? at : parsedTo;
        const parsedFrom = parseBound(params.from, false);
        if (parsedFrom === undefined) throw new AuditQueryError('from 不是合法日期');
        const rawFrom = parsedFrom === null ? new Date(toDate.getTime() - 30 * DAY_MS) : parsedFrom;
        if (rawFrom.getTime() > toDate.getTime()) throw new AuditQueryError('from 不能晚于 to');

        const minFrom = minusMonths(toDate, 12);
        let fromDate = rawFrom;
        let truncated = false;
        if (fromDate.getTime() < minFrom.getTime()) {
            fromDate = minFrom;
            truncated = true;
        }

        const actor = typeof params.actor === 'string' ? params.actor.trim() : '';
        const action = typeof params.action === 'string' ? params.action.trim() : '';
        const page = Math.max(1, Number.parseInt(params.page, 10) || 1);
        const rawSize = Number.parseInt(params.pageSize, 10);
        const pageSize = Math.min(100, Math.max(1, Number.isFinite(rawSize) ? rawSize : 50));

        let names = [];
        try {
            names = fs.readdirSync(dir).filter((name) => AUDIT_FILE_RE.test(name)).sort().reverse();
        } catch {
            names = [];
        }

        const fromTime = fromDate.getTime();
        const toTime = toDate.getTime();
        const rows = [];
        for (const name of names) {
            const match = AUDIT_FILE_RE.exec(name);
            const year = Number(match[1]);
            const month = Number(match[2]);
            const monthStart = Date.UTC(year, month - 1, 1);
            const monthEnd = Date.UTC(year, month, 1) - 1;
            if (monthEnd < fromTime || monthStart > toTime) continue;
            let text = '';
            try {
                text = fs.readFileSync(path.join(dir, name), 'utf8');
            } catch {
                continue;
            }
            for (const line of text.split('\n')) {
                if (!line) continue;
                let rec;
                try { rec = JSON.parse(line); } catch { continue; }
                if (!rec || typeof rec !== 'object') continue;
                const t = Date.parse(rec.at);
                if (Number.isNaN(t) || t < fromTime || t > toTime) continue;
                if (actor && rec.actorId !== actor && rec.actorRole !== actor) continue;
                if (!actionMatches(rec.action, action)) continue;
                rows.push(rec);
            }
        }
        rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
        const total = rows.length;
        const start = (page - 1) * pageSize;
        return {
            items: rows.slice(start, start + pageSize),
            total,
            page,
            pageSize,
            window: { from: fromDate.toISOString(), to: toDate.toISOString(), truncated }
        };
    }

    return { write, query, dir };
}
