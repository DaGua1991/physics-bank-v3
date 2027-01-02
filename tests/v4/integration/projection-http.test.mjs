import test from 'node:test';
import assert from 'node:assert/strict';

import { sampleItems } from '../helpers/bank-fixture.mjs';
import { seedUsers, startTestServer } from '../helpers/server-harness.mjs';

function bankWithSecret() {
    const items = sampleItems();
    items.push({
        id: 'TST-2027-0099',
        type: '计算题',
        track: '竞赛',
        stage: '复赛',
        difficulty: 5,
        tags: ['电磁学'],
        knowledge: [{ library: 'competition', id: 'C18.9', name: '电磁感应综合', path: ['电磁学'] }],
        catalog: [],
        source: '密卷',
        answer: 'ZZUNIQUEANSWER',
        analysis: 'ZZUNIQUEANALYSIS 推导过程',
        answerSource: 'human',
        review: '已复核',
        fingerprint: 'fp-0099',
        stem: '普通题干不含那两个词',
        created: '2027-01-15T00:00:00.000Z'
    });
    return items;
}

test('投影（HTTP）：学生列表/题面/聚合无答案；教师开关即时生效；搜索不泄露答案；老师禁用回落', async () => {
    const server = await startTestServer({ items: bankWithSecret() });
    try {
        const { admin, teacher, student } = await seedUsers(server);

        // —— 默认（老师开关 off）：学生看不到答案 ——
        const list = await server.request('GET', '/physics-bank/items?page=1&pageSize=50', { cookie: student.cookie });
        assert.equal(list.status, 200);
        assert.equal(list.json.total, 11);
        for (const item of list.json.items) {
            assert.equal('answer' in item, false);
            assert.equal('analysis' in item, false);
            assert.equal('answerSource' in item, false);
        }
        const byIds = await server.request('GET', '/physics-bank/items?ids=TST-2027-0099', { cookie: student.cookie });
        assert.equal(byIds.json.items[0].id, 'TST-2027-0099');
        assert.equal('answer' in byIds.json.items[0], false);

        const texts = await server.request('POST', '/physics-bank/item-texts', { cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0099'] } });
        assert.equal(texts.status, 200);
        assert.equal(texts.text.includes('ZZUNIQUEANSWER'), false, '题面文本不得含答案');

        const v2Agg = await server.request('GET', '/physics-bank-v2/items?page=1&pageSize=50&include=texts', { cookie: student.cookie });
        assert.equal(v2Agg.status, 200);
        for (const item of v2Agg.json.items) {
            assert.equal('answer' in item, false, 'v2 聚合接口同样要投影');
            assert.equal('analysis' in item, false);
        }

        // 预览接口不对学生开放（xelatex 重活 + 学生无需）
        const previewForStudent = await server.request('POST', '/physics-bank/preview', { cookie: student.cookie, csrf: student.csrf, body: {} });
        assert.equal(previewForStudent.status, 403);

        // —— 搜索不泄露答案：学生搜答案词不命中；教师命中 ——
        const sSearch = await server.request('GET', `/physics-bank/items?page=1&pageSize=50&q=${encodeURIComponent('zzuniqueanswer')}`, { cookie: student.cookie });
        assert.equal(sSearch.status, 200);
        assert.equal(sSearch.json.total, 0, '学生按答案词搜索不得命中');
        const sSearch2 = await server.request('GET', `/physics-bank/items?page=1&pageSize=50&q=${encodeURIComponent('zzuniqueanalysis')}`, { cookie: student.cookie });
        assert.equal(sSearch2.json.total, 0, '学生按解析词搜索不得命中');
        const tSearch = await server.request('GET', `/physics-bank/items?page=1&pageSize=50&q=${encodeURIComponent('zzuniqueanswer')}`, { cookie: teacher.cookie });
        assert.equal(tSearch.status, 200);
        assert.equal(tSearch.json.total, 1, '教师应按答案词命中');
        assert.equal(tSearch.json.items[0].answer, 'ZZUNIQUEANSWER');

        // —— 教师打开统一开关：学生下一次请求即见答案（无需重登） ——
        const on = await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true } });
        assert.equal(on.status, 200);
        const listOn = await server.request('GET', '/physics-bank/items?ids=TST-2027-0099', { cookie: student.cookie });
        assert.equal(listOn.json.items[0].answer, 'ZZUNIQUEANSWER', '开关打开后学生应看到答案');
        assert.equal(listOn.json.items[0].analysis.includes('ZZUNIQUEANALYSIS'), true);
        const sSearchOn = await server.request('GET', `/physics-bank/items?page=1&pageSize=50&q=${encodeURIComponent('zzuniqueanswer')}`, { cookie: student.cookie });
        assert.equal(sSearchOn.json.total, 1, '已开答案的学生可用答案词搜索');

        // —— 教师关掉：立即恢复不可见 ——
        const off = await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: false } });
        assert.equal(off.status, 200);
        const listOff = await server.request('GET', '/physics-bank/items?ids=TST-2027-0099', { cookie: student.cookie });
        assert.equal('answer' in listOff.json.items[0], false);

        // —— 老师被禁用：即使开关原本为开，学生也不可见；学生本身仍可读题 ——
        await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true } });
        const disableTeacher = await server.request('POST', `/physics-bank-v4/users/${teacher.user.id}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'disabled' } });
        assert.equal(disableTeacher.status, 200);
        const listTeacherDisabled = await server.request('GET', '/physics-bank/items?ids=TST-2027-0099', { cookie: student.cookie });
        assert.equal(listTeacherDisabled.status, 200, '学生自身会话不受老师被禁影响');
        assert.equal('answer' in listTeacherDisabled.json.items[0], false, '老师禁用后学生不可见答案');
        const sSearchDisabled = await server.request('GET', `/physics-bank/items?page=1&pageSize=50&q=${encodeURIComponent('zzuniqueanswer')}`, { cookie: student.cookie });
        assert.equal(sSearchDisabled.json.total, 0);

        // 教师自己的会话已被吊销
        const teacherMe = await server.request('GET', '/physics-bank-v4/auth/me', { cookie: teacher.cookie });
        assert.equal(teacherMe.status, 401);
    } finally {
        await server.close();
    }
});
