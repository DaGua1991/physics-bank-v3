import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

test('前端融合后端契约：/public/landing 未登录可取且只含 4 个计数字段', async () => {
    const server = await startTestServer();
    try {
        const res = await server.request('GET', '/physics-bank-v4/public/landing');
        assert.equal(res.status, 200, res.text.slice(0, 200));
        assert.equal(res.json.ok, true);
        const data = res.json.data || {};
        assert.deepEqual(Object.keys(data).sort(), ['paperQuestions', 'totalPapers', 'totalQuestions', 'updatedAt']);
        assert.equal(typeof data.totalQuestions, 'number');
        assert.ok(data.totalQuestions > 0, '题目总数应大于 0');
        assert.equal(data.totalPapers, 0, '无 papers.json 时为 0');
        assert.equal(data.paperQuestions, 0);
        // 不得泄露题面/用户
        assert.equal('items' in data, false);
        assert.equal('users' in data, false);
        assert.ok(!res.text.includes('加速度'), '不应含题面内容');
    } finally {
        await server.close();
    }
});

test('前端融合后端契约：landing 登出/未登录可用，其它业务接口仍 401；收藏 idsOnly=1 只返题号', async () => {
    const server = await startTestServer();
    try {
        const anon = await server.request('GET', '/physics-bank/items?page=1&pageSize=1');
        assert.equal(anon.status, 401);

        const { student } = await seedUsers(server);
        const qid = 'TST-2027-0001';
        const put = await server.request('PUT', `/physics-bank-v4/me/favorites/${encodeURIComponent(qid)}`, {
            cookie: student.cookie, csrf: student.csrf
        });
        assert.ok([200, 204].includes(put.status), put.text.slice(0, 160));

        const ids = await server.request('GET', '/physics-bank-v4/me/favorites?idsOnly=1', { cookie: student.cookie });
        assert.equal(ids.status, 200, ids.text.slice(0, 200));
        assert.deepEqual(ids.json.data, { ids: [qid] });

        const full = await server.request('GET', '/physics-bank-v4/me/favorites?page=1&pageSize=20', { cookie: student.cookie });
        assert.equal(full.status, 200);
        assert.equal(Array.isArray(full.json.data.items), true);
        assert.equal(full.json.data.items.length, 1);
        assert.equal(full.json.data.missing.length, 0);
    } finally {
        await server.close();
    }
});
