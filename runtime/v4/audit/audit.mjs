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

    return { write, dir };
}
