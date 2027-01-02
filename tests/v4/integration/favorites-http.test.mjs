import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

test('收藏接口：幂等、投影（学生默认无答案/开关开可见）、404、CSRF 与越权', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);

        // 未登录 401
        const anon = await server.request('GET', '/physics-bank-v4/me/favorites');
        assert.equal(anon.status, 401);

        // 教师收藏（幂等 PUT）
        const put1 = await server.request('PUT', '/physics-bank-v4/me/favorites/TST-2027-0001', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(put1.status, 204);
        const put2 = await server.request('PUT', '/physics-bank-v4/me/favorites/TST-2027-0001', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(put2.status, 204);

        const listT = await server.request('GET', '/physics-bank-v4/me/favorites', { cookie: teacher.cookie });
        assert.equal(listT.status, 200);
        assert.equal(listT.json.data.total, 1);
        assert.equal(listT.json.data.items[0].id, 'TST-2027-0001');
        assert.equal(listT.json.data.items[0].answer, 'B', '教师可见答案');
        assert.ok(typeof listT.json.data.items[0].favoritedAt === 'string');

        // 不存在的题 404
        const notFound = await server.request('PUT', '/physics-bank-v4/me/favorites/TST-2027-9999', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(notFound.status, 404);

        // 学生收藏：默认投影掉答案字段
        const putS = await server.request('PUT', '/physics-bank-v4/me/favorites/TST-2027-0002', { cookie: student.cookie, csrf: student.csrf });
        assert.equal(putS.status, 204);
        const listS = await server.request('GET', '/physics-bank-v4/me/favorites', { cookie: student.cookie });
        assert.equal(listS.status, 200);
        assert.equal(listS.json.data.total, 1);
        const item = listS.json.data.items[0];
        assert.equal(item.id, 'TST-2027-0002');
        assert.equal('answer' in item, false, '学生默认看不到答案');
        assert.equal('analysis' in item, false);
        assert.equal('answerSource' in item, false);

        // 学生列表只含自己的收藏
        assert.equal(listT.json.data.items.some((entry) => entry.id === 'TST-2027-0002'), false);

        // 老师开开关 → 学生收藏列表立即带答案
        const on = await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true } });
        assert.equal(on.status, 200);
        const listOn = await server.request('GET', '/physics-bank-v4/me/favorites', { cookie: student.cookie });
        assert.equal(listOn.json.data.items[0].answer, 'a=3 m/s^2');

        // 其他用户（admin）看不到学生的收藏
        const listA = await server.request('GET', '/physics-bank-v4/me/favorites', { cookie: admin.cookie });
        assert.equal(listA.json.data.total, 0);

        // 删除幂等
        const del1 = await server.request('DELETE', '/physics-bank-v4/me/favorites/TST-2027-0002', { cookie: student.cookie, csrf: student.csrf });
        assert.equal(del1.status, 204);
        const del2 = await server.request('DELETE', '/physics-bank-v4/me/favorites/TST-2027-0002', { cookie: student.cookie, csrf: student.csrf });
        assert.equal(del2.status, 204);
        const listAfter = await server.request('GET', '/physics-bank-v4/me/favorites', { cookie: student.cookie });
        assert.equal(listAfter.json.data.total, 0);

        // CSRF：浏览器特征但缺令牌 → 403
        const csrf = await server.request('PUT', '/physics-bank-v4/me/favorites/TST-2027-0003', {
            cookie: teacher.cookie, headers: { origin: 'http://127.0.0.1' }
        });
        assert.equal(csrf.status, 403);
        assert.equal(csrf.json.error.code, 'CSRF_INVALID');
    } finally {
        await server.close();
    }
});
