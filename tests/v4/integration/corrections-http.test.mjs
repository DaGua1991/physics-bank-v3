import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

test('纠错接口：提交/校验/限频、角色范围过滤、处理状态机', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);

        // 校验与不存在
        const empty = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-0001', content: '   ' } });
        assert.equal(empty.status, 400);
        const noQ = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-9999', content: '答案有问题' } });
        assert.equal(noQ.status, 404);
        const tooLong = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-0001', content: 'x'.repeat(1001) } });
        assert.equal(tooLong.status, 400);

        // 学生提交
        const created = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-0001', content: '选项 C 应为正确答案，解析里写错了' } });
        assert.equal(created.status, 201);
        assert.match(created.json.data.id, /^COR-\d{8}-\d{4}$/);
        assert.equal(created.json.data.status, 'open');

        // 教师也能提交（teacherId=自身）
        const tCreate = await server.request('POST', '/physics-bank-v4/corrections', { cookie: teacher.cookie, csrf: teacher.csrf, body: { questionId: 'TST-2027-0002', content: '题干单位写错' } });
        assert.equal(tCreate.status, 201);

        // 24h 同人同题 ≤5：学生已 1 条，再 4 条 OK，第 6 条 429
        for (let i = 0; i < 4; i += 1) {
            const res = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-0001', content: `补充 ${i + 1}` } });
            assert.equal(res.status, 201);
        }
        const over = await server.request('POST', '/physics-bank-v4/corrections', { cookie: student.cookie, csrf: student.csrf, body: { questionId: 'TST-2027-0001', content: '第六条' } });
        assert.equal(over.status, 429);
        assert.equal(over.json.error.code, 'RATE_LIMITED');

        // 范围过滤
        const listS = await server.request('GET', '/physics-bank-v4/corrections', { cookie: student.cookie });
        assert.equal(listS.status, 200);
        assert.equal(listS.json.data.total, 5, '学生只看本人提交');
        assert.ok(listS.json.data.items.every((item) => item.submitterId === student.user.id));

        const listT = await server.request('GET', '/physics-bank-v4/corrections', { cookie: teacher.cookie });
        assert.equal(listT.json.data.total, 6, '教师看本人+名下学生');
        assert.ok(listT.json.data.items.some((item) => item.submitterRole === 'student'));
        assert.ok(listT.json.data.items.every((item) => typeof item.submitterName === 'string' && item.submitterName.length > 0));

        const listA = await server.request('GET', '/physics-bank-v4/corrections', { cookie: admin.cookie });
        assert.equal(listA.json.data.total, 6);

        // 过滤参数
        const filtered = await server.request('GET', '/physics-bank-v4/corrections?questionId=TST-2027-0002', { cookie: admin.cookie });
        assert.equal(filtered.json.data.total, 1);
        const badStatus = await server.request('GET', '/physics-bank-v4/corrections?status=weird', { cookie: admin.cookie });
        assert.equal(badStatus.status, 400);

        // 处理：教师不可处理；管理员可处理；重复处理 409；不存在 404
        const corId = created.json.data.id;
        const byTeacher = await server.request('POST', `/physics-bank-v4/corrections/${corId}/resolve`, { cookie: teacher.cookie, csrf: teacher.csrf, body: { result: 'resolved' } });
        assert.equal(byTeacher.status, 403);

        const badResult = await server.request('POST', `/physics-bank-v4/corrections/${corId}/resolve`, { cookie: admin.cookie, csrf: admin.csrf, body: { result: 'done' } });
        assert.equal(badResult.status, 400);

        const resolved = await server.request('POST', `/physics-bank-v4/corrections/${corId}/resolve`, { cookie: admin.cookie, csrf: admin.csrf, body: { result: 'resolved', note: '已订正解析' } });
        assert.equal(resolved.status, 200);
        assert.equal(resolved.json.data.status, 'resolved');

        const again = await server.request('POST', `/physics-bank-v4/corrections/${corId}/resolve`, { cookie: admin.cookie, csrf: admin.csrf, body: { result: 'rejected' } });
        assert.equal(again.status, 409);
        assert.equal(again.json.error.code, 'ALREADY_HANDLED');

        const missing = await server.request('POST', '/physics-bank-v4/corrections/COR-20000101-0001/resolve', { cookie: admin.cookie, csrf: admin.csrf, body: { result: 'resolved' } });
        assert.equal(missing.status, 404);

        // 处理结果可在列表看到
        const afterResolve = await server.request('GET', '/physics-bank-v4/corrections?status=resolved', { cookie: admin.cookie });
        assert.equal(afterResolve.json.data.total, 1);
        assert.equal(afterResolve.json.data.items[0].handleNote, '已订正解析');
    } finally {
        await server.close();
    }
});
