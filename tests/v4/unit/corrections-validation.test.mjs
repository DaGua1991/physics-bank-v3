import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCorrections } from '../../../runtime/v4/corrections/corrections.mjs';

function tmpState() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'v4-cor-'));
}

test('纠错存储：校验、限频、范围过滤、处理状态机与持久化', () => {
    const stateDir = tmpState();
    try {
        let current = new Date('2027-01-02T00:00:00.000Z');
        const now = () => new Date(current.getTime());
        const cor = createCorrections({ stateDir, now });

        // 内容校验
        assert.throws(() => cor.create({ questionId: 'Q', content: '  ', submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' }), (e) => e.code === 'VALIDATION_FAILED');
        assert.throws(() => cor.create({ questionId: 'Q', content: 'x'.repeat(1001), submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' }), (e) => e.code === 'VALIDATION_FAILED');

        // 24 小时同人同题 5 条上限
        const created = [];
        for (let i = 0; i < 5; i += 1) {
            current = new Date(current.getTime() + 1000);
            created.push(cor.create({ questionId: 'PHY-2026-0001', content: `第 ${i + 1} 条`, submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' }));
        }
        assert.equal(created[0].id, 'COR-20270102-0001');
        assert.equal(created[0].status, 'open');
        assert.equal(created[0].teacherId, 'U-00001');
        current = new Date(current.getTime() + 1000);
        assert.throws(
            () => cor.create({ questionId: 'PHY-2026-0001', content: '第 6 条', submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' }),
            (e) => e.status === 429 && e.code === 'RATE_LIMITED'
        );
        // 另一题不受限
        cor.create({ questionId: 'PHY-2026-0002', content: '另一题', submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' });
        // 同题但已过 24h 可再提交
        current = new Date(current.getTime() + 25 * 60 * 60 * 1000);
        cor.create({ questionId: 'PHY-2026-0001', content: '第二天', submitterId: 'U-00002', submitterRole: 'student', teacherId: 'U-00001' });

        // 另一位教师提交（teacherId=自身）
        cor.create({ questionId: 'PHY-2026-0001', content: '教师补充', submitterId: 'U-00003', submitterRole: 'teacher', teacherId: 'U-00003' });

        // 可见范围
        assert.equal(cor.list({ role: 'student', userId: 'U-00002' }).length, 7);
        assert.equal(cor.list({ role: 'student', userId: 'U-00099' }).length, 0);
        assert.equal(cor.list({ role: 'teacher', userId: 'U-00001' }).length, 7, '教师看到名下学生（不含别的教师）');
        assert.equal(cor.list({ role: 'teacher', userId: 'U-00003' }).length, 1);
        assert.equal(cor.list({ role: 'admin', userId: 'U-00001' }).length, 8);
        assert.equal(cor.list({ role: 'admin', questionId: 'PHY-2026-0002' }).length, 1);
        assert.equal(cor.list({ role: 'admin', status: 'open' }).length, 8);

        // 处理状态机
        const target = created[0];
        assert.throws(() => cor.resolve('COR-00000000-0000', { result: 'resolved', handledBy: 'U-00001' }), (e) => e.status === 404);
        assert.throws(() => cor.resolve(target.id, { result: 'done', handledBy: 'U-00001' }), (e) => e.code === 'VALIDATION_FAILED');
        const resolved = cor.resolve(target.id, { result: 'resolved', note: '已订正解析', handledBy: 'U-00001' });
        assert.equal(resolved.status, 'resolved');
        assert.equal(resolved.handleNote, '已订正解析');
        assert.equal(resolved.handledBy, 'U-00001');
        assert.ok(resolved.handledAt);
        assert.throws(() => cor.resolve(target.id, { result: 'rejected', handledBy: 'U-00001' }), (e) => e.status === 409 && e.code === 'ALREADY_HANDLED');

        // 持久化：重读后状态一致
        const cor2 = createCorrections({ stateDir, now });
        assert.equal(cor2.get(target.id).status, 'resolved');
        assert.equal(cor2.list({ role: 'admin' }).length, 8);
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});
