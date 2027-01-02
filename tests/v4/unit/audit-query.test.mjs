import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAudit, AuditQueryError } from '../../../runtime/v4/audit/audit.mjs';

function makeAudit() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-auditq-'));
    const stateDir = path.join(base, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    let current = new Date('2026-11-10T08:00:00.000Z');
    const audit = createAudit({ stateDir, now: () => current });
    return {
        stateDir,
        audit,
        setNow: (iso) => { current = new Date(iso); },
        cleanup: () => fs.rmSync(base, { recursive: true, force: true })
    };
}

function seed(audit, at) {
    audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'a', ip: '127.0.0.1' });
    audit.write({ actorId: 'U-2', actorRole: 'teacher', action: 'user.created', summary: 'b' });
    audit.write({ actorId: 'U-2', actorRole: 'teacher', action: 'login.success', summary: 'c' });
    audit.write({ actorId: 'U-3', actorRole: 'student', action: 'favorite.add', summary: 'd' });
    return at;
}

test('audit.query：默认最近 30 天、倒序、分页与 window 结构', () => {
    const h = makeAudit();
    try {
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'a' });
        h.setNow('2026-11-11T08:00:00.000Z');
        h.audit.write({ actorId: 'U-2', actorRole: 'teacher', action: 'user.created', summary: 'b' });
        h.setNow('2026-12-20T08:00:00.000Z');
        h.audit.write({ actorId: 'U-2', actorRole: 'teacher', action: 'login.success', summary: 'c' });
        h.setNow('2026-12-21T08:00:00.000Z');
        h.audit.write({ actorId: 'U-3', actorRole: 'student', action: 'favorite.add', summary: 'd' });
        h.setNow('2027-01-02T00:00:00.000Z');

        // 默认窗口：to=now(2027-01-02)，from=to-30d(2026-12-03) → 只含 12 月两条
        const def = h.audit.query({});
        assert.equal(def.total, 2, '默认最近 30 天');
        assert.deepEqual(def.items.map((it) => it.summary), ['d', 'c'], '按时间倒序');
        assert.equal(def.page, 1);
        assert.equal(def.pageSize, 50);
        assert.equal(def.window.truncated, false);

        // 显式窗口能查到 11 月
        const wide = h.audit.query({ from: '2026-11-01', to: '2026-12-31' });
        assert.equal(wide.total, 4);
        assert.deepEqual(wide.items.map((it) => it.summary), ['d', 'c', 'b', 'a']);
    } finally {
        h.cleanup();
    }
});

test('audit.query：actor / action 过滤（精确、多值、前缀通配）', () => {
    const h = makeAudit();
    try {
        seed(h.audit);
        h.setNow('2026-12-20T00:00:00.000Z');
        const range = { from: '2026-11-01', to: '2026-12-31' };

        assert.equal(h.audit.query({ ...range, actor: 'U-2' }).total, 2, 'actorId 精确');
        assert.equal(h.audit.query({ ...range, actor: 'teacher' }).total, 2, '角色名匹配');
        assert.equal(h.audit.query({ ...range, actor: 'nobody' }).total, 0);

        assert.equal(h.audit.query({ ...range, action: 'login.success' }).total, 2, '精确');
        assert.equal(h.audit.query({ ...range, action: 'login.success,favorite.add' }).total, 3, '逗号多值');
        assert.equal(h.audit.query({ ...range, action: 'user.*' }).total, 1, '前缀通配');
        assert.equal(h.audit.query({ ...range, action: 'nope.none' }).total, 0);
        // 组合过滤
        assert.equal(h.audit.query({ ...range, actor: 'teacher', action: 'login.*' }).total, 1);
    } finally {
        h.cleanup();
    }
});

test('audit.query：分页、pageSize 夹紧到 100、非法参数报 AuditQueryError', () => {
    const h = makeAudit();
    try {
        for (let i = 0; i < 5; i += 1) {
            h.setNow(`2026-12-0${i + 1}T08:00:00.000Z`);
            h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: `n${i}` });
        }
        h.setNow('2026-12-20T00:00:00.000Z');
        const range = { from: '2026-12-01', to: '2026-12-31' };

        const p1 = h.audit.query({ ...range, page: 1, pageSize: 2 });
        assert.equal(p1.total, 5);
        assert.equal(p1.items.length, 2);
        assert.deepEqual(p1.items.map((it) => it.summary), ['n4', 'n3'], '分页按时间倒序');
        const p3 = h.audit.query({ ...range, page: 3, pageSize: 2 });
        assert.equal(p3.items.length, 1);
        assert.equal(p3.items[0].summary, 'n0');
        const p9 = h.audit.query({ ...range, page: 9, pageSize: 2 });
        assert.equal(p9.items.length, 0);

        const clamped = h.audit.query({ ...range, pageSize: 999 });
        assert.equal(clamped.pageSize, 100, 'pageSize 上限 100（夹紧）');

        assert.throws(() => h.audit.query({ from: 'not-a-date' }), (error) => error instanceof AuditQueryError);
        assert.throws(() => h.audit.query({ to: '2026-13-99' }), (error) => error instanceof AuditQueryError);
        assert.throws(() => h.audit.query({ from: '2026-12-31', to: '2026-12-01' }), (error) => error instanceof AuditQueryError);
    } finally {
        h.cleanup();
    }
});

test('audit.query：窗口上限 12 个月（truncated 标记）与空目录容错', () => {
    const h = makeAudit();
    try {
        h.setNow('2027-01-02T00:00:00.000Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'now' });

        const cut = h.audit.query({ from: '2020-01-01', to: '2027-01-02' });
        assert.equal(cut.window.truncated, true, '超过 12 个月的 from 被截断');
        assert.equal(cut.total, 1, '窗口内最新记录仍返回');
        const months = (Date.parse(cut.window.to) - Date.parse(cut.window.from)) / (30 * 24 * 3600 * 1000);
        assert.ok(months > 11 && months <= 12.2, '窗口长度约 12 个月');

        // 空 stateDir：无 audit 目录时查询返回空集而不报错
        const emptyBase = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-auditq-empty-'));
        try {
            const empty = createAudit({ stateDir: emptyBase });
            const res = empty.query({});
            assert.equal(res.total, 0);
            assert.deepEqual(res.items, []);
        } finally {
            fs.rmSync(emptyBase, { recursive: true, force: true });
        }
    } finally {
        h.cleanup();
    }
});

test('audit.query：坏行与缺失字段容错', () => {
    const h = makeAudit();
    try {
        h.setNow('2027-01-02T08:00:00.000Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'ok' });
        const file = path.join(h.stateDir, 'audit', 'audit-2027-01.jsonl');
        fs.appendFileSync(file, '{broken json\n');
        fs.appendFileSync(file, `${JSON.stringify({ at: '2027-01-02T07:30:00.000Z', action: 'favorite.add' })}\n`);
        const res = h.audit.query({});
        assert.equal(res.total, 2, '坏行跳过，缺 actorId 的合法记录仍计入');
        assert.equal(res.items[0].action, 'login.success');
        const legacy = res.items.find((it) => it.action === 'favorite.add');
        assert.ok(legacy, '缺字段的合法记录仍计入');
        assert.equal(legacy.actorId, undefined);
    } finally {
        h.cleanup();
    }
});

test('M10：to=YYYY-MM-DD 取当日末尾（from=to=同一天能查到当天记录）', () => {
    const h = makeAudit();
    try {
        h.setNow('2027-01-02T00:00:00.000Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'day-start' });
        h.setNow('2027-01-02T12:34:56.000Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'day-noon' });
        h.setNow('2027-01-02T23:59:59.999Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'day-end' });
        h.setNow('2027-01-03T00:00:00.001Z');
        h.audit.write({ actorId: 'U-1', actorRole: 'admin', action: 'login.success', summary: 'next-day' });
        h.setNow('2027-01-03T08:00:00.000Z');

        const sameDay = h.audit.query({ from: '2027-01-02', to: '2027-01-02' });
        assert.equal(sameDay.total, 3, 'from=to=2027-01-02 应含当天全部 3 条（不含次日）');
        assert.deepEqual(sameDay.items.map((it) => it.summary), ['day-end', 'day-noon', 'day-start']);
        assert.equal(sameDay.window.to, '2027-01-02T23:59:59.999Z', 'window.to 为当日末尾');
        assert.equal(sameDay.window.from, '2027-01-02T00:00:00.000Z');
    } finally {
        h.cleanup();
    }
});
