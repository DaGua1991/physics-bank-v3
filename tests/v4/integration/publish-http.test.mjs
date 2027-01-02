/** 集成：试卷发布接口（#26–#29）权限 / 校验 / 归属 / 状态机。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

function writePapers(dataRoot, nodes) {
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'papers.json'), `${JSON.stringify({ version: 1, paperTree: { nodes }, sourceGroups: {} }, null, 2)}\n`, 'utf8');
}

test('发布接口：发布/预览/改覆盖/撤回 + 越权与校验', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student, teacherId } = await seedUsers(server);
        // M8：P1/P2/P3 放在张老师的「我的试卷」空间内；P_PUB 为公共域卷（教师不可发布）
        const own = `own-${teacherId}`;
        writePapers(server.dataRoot, [
            { id: own, type: 'folder', name: '我的试卷', parent: null, ownerId: teacherId, space: true, locked: true },
            { id: 'F1', type: 'folder', name: '力学篇', parent: own },
            { id: 'P1', type: 'paper', name: '力学卷 01', parent: 'F1', ids: ['TST-2027-0001', 'TST-2027-0002'], exportConfig: { template: 'guaExam', title: '力学卷 01', printAnswer: false, groupBy: 'none' } },
            { id: 'P2', type: 'paper', name: '待发卷', parent: own, ids: ['TST-2027-0003'] },
            { id: 'P3', type: 'paper', name: '空卷', parent: own, ids: [] },
            { id: 'P_PUB', type: 'paper', name: '公共精品卷', parent: null, ids: ['TST-2027-0001'] }
        ]);

        // 未登录 401
        const anon = await server.request('GET', '/physics-bank-v4/papers/P1/publish');
        assert.equal(anon.status, 401);

        // 学生不能访问发布接口（策略 v4.papers.publish → AT）
        const stu = await server.request('POST', `/physics-bank-v4/papers/P1/publish`, {
            cookie: student.cookie, csrf: student.csrf, body: { audience: 'my_students' }
        });
        assert.equal(stu.status, 403);

        // 教师发布给全部学生
        const pub = await server.request('POST', '/physics-bank-v4/papers/P1/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(pub.status, 200, pub.text.slice(0, 200));
        const publish = pub.json.data.publish;
        assert.equal(publish.status, 'published');
        assert.equal(publish.audience, 'my_students');
        assert.equal(publish.answerOverride, 'inherit');
        assert.equal(publish.version, 1);
        assert.deepEqual(publish.snapshot.qids, ['TST-2027-0001', 'TST-2027-0002']);
        assert.equal(publish.snapshot.exportConfig.template, 'guaExam');
        assert.equal(fs.existsSync(path.join(server.dataRoot, '工具箱', '试卷', 'papers.json.bak')), true);

        // GET publish：接收人 + 答案生效预览（默认老师开关 off → false）
        const info = await server.request('GET', '/physics-bank-v4/papers/P1/publish', { cookie: teacher.cookie });
        assert.equal(info.status, 200);
        assert.equal(info.json.data.publish.status, 'published');
        assert.equal(info.json.data.receivers.length, 1);
        assert.equal(info.json.data.receivers[0].displayName, '李同学');
        assert.equal(info.json.data.receivers[0].effectiveAnswerVisible, false);
        assert.equal(info.json.data.receivers[0].answerSource, 'teacher_default');

        // 管理员：未发布卷首次发布不能用 my_students
        const adminMy = await server.request('POST', '/physics-bank-v4/papers/P2/publish', {
            cookie: admin.cookie, csrf: admin.csrf, body: { audience: 'my_students' }
        });
        assert.equal(adminMy.status, 400);
        assert.equal(adminMy.json.error.code, 'AUDIENCE_REQUIRES_TEACHER');

        // 教师指定非名下学生（管理员名下的？造一个别的教师的学生）
        const t2 = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'teacher_02', displayName: '王老师', role: 'teacher', initialPassword: 'Teacher12345' }
        });
        assert.equal(t2.status, 201);
        const t2Id = t2.json.data.id;
        const s1 = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'student_02', displayName: '赵同学', role: 'student', teacherId: t2Id, initialPassword: 'Student12345' }
        });
        assert.equal(s1.status, 201);
        const otherStudentId = s1.json.data.id;
        const wrongStu = await server.request('POST', '/physics-bank-v4/papers/P2/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'student_ids', studentIds: [otherStudentId] }
        });
        assert.equal(wrongStu.status, 400);
        assert.equal(wrongStu.json.error.code, 'STUDENT_NOT_YOURS');
        const noStu = await server.request('POST', '/physics-bank-v4/papers/P2/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'student_ids', studentIds: ['U-nope'] }
        });
        assert.equal(noStu.status, 400);
        assert.equal(noStu.json.error.code, 'STUDENT_NOT_FOUND');
        const badOverride = await server.request('POST', '/physics-bank-v4/papers/P2/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students', answerOverride: 'x' }
        });
        assert.equal(badOverride.status, 400);

        // M8 归属：教师不能发布公共域卷（OUT_OF_SPACE）；管理员可发布；教师不能改管理员发布的卷
        const outOfSpace = await server.request('POST', '/physics-bank-v4/papers/P_PUB/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(outOfSpace.status, 403, outOfSpace.text.slice(0, 200));
        assert.equal(outOfSpace.json.error.code, 'OUT_OF_SPACE');
        const adminPub = await server.request('POST', '/physics-bank-v4/papers/P_PUB/publish', {
            cookie: admin.cookie, csrf: admin.csrf, body: { audience: 'student_ids', studentIds: [otherStudentId] }
        });
        assert.equal(adminPub.status, 200, adminPub.text.slice(0, 200));
        assert.equal(adminPub.json.data.publish.publishedBy, admin.user.id);
        const teacherPatch = await server.request('PATCH', '/physics-bank-v4/papers/P_PUB/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { answerOverride: 'deny' }
        });
        assert.equal(teacherPatch.status, 403);
        assert.equal(teacherPatch.json.error.code, 'NOT_PUBLISHER');

        // 空卷 / 不存在
        const empty = await server.request('POST', '/physics-bank-v4/papers/P3/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(empty.status, 400);
        assert.equal(empty.json.error.code, 'EMPTY_PAPER');
        const missing = await server.request('POST', '/physics-bank-v4/papers/NOPE/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students' }
        });
        assert.equal(missing.status, 404);

        // 另一位教师（teacher_02）不能改/撤回被 teacher_01 发布的卷
        const t2Login = await server.loginAndChangePassword('teacher_02', 'Teacher12345', 'TeacherNew12345');
        const notOwner = await server.request('PATCH', '/physics-bank-v4/papers/P1/publish', {
            cookie: t2Login.cookie, csrf: t2Login.csrf, body: { answerOverride: 'allow' }
        });
        assert.equal(notOwner.status, 403);
        assert.equal(notOwner.json.error.code, 'NOT_PUBLISHER');
        const notOwnerUn = await server.request('POST', '/physics-bank-v4/papers/P1/unpublish', { cookie: t2Login.cookie, csrf: t2Login.csrf });
        assert.equal(notOwnerUn.status, 403);

        // PATCH 改答案覆盖（快照不变）
        const patched = await server.request('PATCH', '/physics-bank-v4/papers/P1/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { answerOverride: 'allow' }
        });
        assert.equal(patched.status, 200);
        assert.equal(patched.json.data.publish.answerOverride, 'allow');
        assert.equal(patched.json.data.publish.version, 2);
        assert.deepEqual(patched.json.data.publish.snapshot.qids, publish.snapshot.qids, '快照不变');
        const info2 = await server.request('GET', '/physics-bank-v4/papers/P1/publish', { cookie: teacher.cookie });
        assert.equal(info2.json.data.receivers[0].effectiveAnswerVisible, true);
        assert.equal(info2.json.data.receivers[0].answerSource, 'paper_override');

        // 管理员可代管 PATCH 与撤回
        const adminPatch = await server.request('PATCH', '/physics-bank-v4/papers/P1/publish', {
            cookie: admin.cookie, csrf: admin.csrf, body: { answerOverride: 'inherit' }
        });
        assert.equal(adminPatch.status, 200);

        // 学生通过「我的试卷」可见；撤回后 404
        const mine = await server.request('GET', '/physics-bank-v4/my-papers', { cookie: student.cookie });
        assert.deepEqual(mine.json.data.items.map((i) => i.paperId), ['P1']);
        const un = await server.request('POST', '/physics-bank-v4/papers/P1/unpublish', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(un.status, 200);
        assert.equal(un.json.data.publish.status, 'draft');
        const after = await server.request('GET', '/physics-bank-v4/my-papers/P1', { cookie: student.cookie });
        assert.equal(after.status, 404);
        const unAgain = await server.request('POST', '/physics-bank-v4/papers/P1/unpublish', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(unAgain.status, 409);
        assert.equal(unAgain.json.error.code, 'NOT_PUBLISHED');

        // 审计有 paper.publish / paper.publish.update / paper.unpublish
        const auditDir = path.join(server.stateDir, 'audit');
        const files = fs.readdirSync(auditDir).filter((name) => name.endsWith('.jsonl'));
        const text = files.map((name) => fs.readFileSync(path.join(auditDir, name), 'utf8')).join('');
        for (const action of ['paper.publish', 'paper.publish.update', 'paper.unpublish']) {
            assert.ok(text.includes(`"action":"${action}"`), `审计含 ${action}`);
        }
    } finally {
        await server.close();
    }
});
