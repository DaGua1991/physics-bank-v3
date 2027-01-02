import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fakepngbody', 'latin1')]);
const dataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString('base64')}`;

async function upload(server, session, files, note) {
    return server.request('POST', '/physics-bank-v4/submissions', {
        cookie: session.cookie,
        csrf: session.csrf,
        body: { files, note }
    });
}

test('投稿接口：上传校验、权限、文件流、撤回/入库/驳回/送识别状态机', async () => {
    const server = await startTestServer();
    try {
        const { admin, teacher, student } = await seedUsers(server);

        // 权限：学生 403（策略）；管理员 403（仅教师可投稿）
        const studentTry = await upload(server, student, [{ name: 'a.pdf', data: dataUrl('application/pdf', PDF) }]);
        assert.equal(studentTry.status, 403);
        const adminTry = await upload(server, admin, [{ name: 'a.pdf', data: dataUrl('application/pdf', PDF) }]);
        assert.equal(adminTry.status, 403);
        assert.equal(adminTry.json.error.code, 'FORBIDDEN');

        // 上传校验
        const noFiles = await server.request('POST', '/physics-bank-v4/submissions', { cookie: teacher.cookie, csrf: teacher.csrf, body: { files: [] } });
        assert.equal(noFiles.status, 400);
        const badExt = await upload(server, teacher, [{ name: 'a.txt', data: 'aGVsbG8=' }]);
        assert.equal(badExt.status, 400);
        const badMagic = await upload(server, teacher, [{ name: 'a.pdf', data: PNG.toString('base64') }]);
        assert.equal(badMagic.status, 400);
        const badBase64 = await upload(server, teacher, [{ name: 'a.pdf', data: '%%%' }]);
        assert.equal(badBase64.status, 400);

        // 教师上传（PDF + 截图）
        const created = await upload(server, teacher, [
            { name: '第三章 电磁感应.pdf', data: dataUrl('application/pdf', PDF) },
            { name: '截图 1.png', data: dataUrl('image/png', PNG) }
        ], '这两题请入库');
        assert.equal(created.status, 201);
        const subId = created.json.data.id;
        assert.match(subId, /^SUB-\d{8}-\d{4}$/);
        assert.equal(created.json.data.status, 'pending');
        assert.equal(created.json.data.files.length, 2);
        assert.equal(created.json.data.files[0].name, '第三章 电磁感应.pdf');

        // 列表与详情
        const listT = await server.request('GET', '/physics-bank-v4/submissions', { cookie: teacher.cookie });
        assert.equal(listT.status, 200);
        assert.equal(listT.json.data.total, 1);
        assert.equal(listT.json.data.items[0].id, subId);
        assert.equal(listT.json.data.items[0].submitterName, '张老师');

        const detail = await server.request('GET', `/physics-bank-v4/submissions/${subId}`, { cookie: teacher.cookie });
        assert.equal(detail.status, 200);
        assert.equal(detail.json.data.submission.note, '这两题请入库');
        assert.equal(detail.json.data.submission.submitterId, teacher.user.id);
        assert.equal(detail.json.data.files.length, 2);
        assert.equal(detail.json.data.files[1].mime, 'image/png');

        const detailA = await server.request('GET', `/physics-bank-v4/submissions/${subId}`, { cookie: admin.cookie });
        assert.equal(detailA.status, 200);

        // 文件流：本人 / 管理员可读；内容与类型正确；download 附件头
        const file1 = await server.request('GET', `/physics-bank-v4/submissions/${subId}/files/1`, { cookie: teacher.cookie });
        assert.equal(file1.status, 200);
        assert.equal(file1.headers['content-type'], 'application/pdf');
        assert.ok(file1.text.startsWith('%PDF-1.4'));
        assert.ok(String(file1.headers['content-disposition']).startsWith('inline;'));

        const fileDl = await server.request('GET', `/physics-bank-v4/submissions/${subId}/files/1?download=1`, { cookie: admin.cookie });
        assert.equal(fileDl.status, 200);
        assert.ok(String(fileDl.headers['content-disposition']).startsWith('attachment;'));

        const fileMissing = await server.request('GET', `/physics-bank-v4/submissions/${subId}/files/9`, { cookie: teacher.cookie });
        assert.equal(fileMissing.status, 404);

        const fileStudent = await server.request('GET', `/physics-bank-v4/submissions/${subId}/files/1`, { cookie: student.cookie });
        assert.equal(fileStudent.status, 403, '学生走策略即被拒');

        // 第二位教师：看不到、动不了别人的投稿
        const createdSecond = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'teacher_02', displayName: '李老师', role: 'teacher', initialPassword: 'Teacher212345' }
        });
        assert.equal(createdSecond.status, 201);
        const teacher2 = await server.loginAndChangePassword('teacher_02', 'Teacher212345', 'Teacher2New12345');
        const otherDetail = await server.request('GET', `/physics-bank-v4/submissions/${subId}`, { cookie: teacher2.cookie });
        assert.equal(otherDetail.status, 404);
        const otherWithdraw = await server.request('POST', `/physics-bank-v4/submissions/${subId}/withdraw`, { cookie: teacher2.cookie, csrf: teacher2.csrf, body: {} });
        assert.equal(otherWithdraw.status, 404);
        const listT2 = await server.request('GET', '/physics-bank-v4/submissions', { cookie: teacher2.cookie });
        assert.equal(listT2.json.data.total, 0);

        // 管理员不能替提交人撤回；教师不能执行 process/reject/intake
        const adminWithdraw = await server.request('POST', `/physics-bank-v4/submissions/${subId}/withdraw`, { cookie: admin.cookie, csrf: admin.csrf, body: {} });
        assert.equal(adminWithdraw.status, 403);
        const teacherProcess = await server.request('POST', `/physics-bank-v4/submissions/${subId}/process`, { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
        assert.equal(teacherProcess.status, 403);

        // 管理员驳回：必须填原因
        const rejectEmpty = await server.request('POST', `/physics-bank-v4/submissions/${subId}/reject`, { cookie: admin.cookie, csrf: admin.csrf, body: {} });
        assert.equal(rejectEmpty.status, 400);
        const rejected = await server.request('POST', `/physics-bank-v4/submissions/${subId}/reject`, { cookie: admin.cookie, csrf: admin.csrf, body: { reviewNote: '截图不清晰，请重拍' } });
        assert.equal(rejected.status, 200);
        assert.equal(rejected.json.data.status, 'rejected');
        const afterReject = await server.request('GET', `/physics-bank-v4/submissions/${subId}`, { cookie: teacher.cookie });
        assert.equal(afterReject.json.data.submission.handleNote, '截图不清晰，请重拍');
        // 终态不可再流转
        const processRejected = await server.request('POST', `/physics-bank-v4/submissions/${subId}/process`, { cookie: admin.cookie, csrf: admin.csrf, body: {} });
        assert.equal(processRejected.status, 409);
        assert.equal(processRejected.json.error.code, 'INVALID_STATE');

        // 第二单：管理员标记已入库（题号需存在）
        const second = await upload(server, teacher, [{ name: '新题.pdf', data: dataUrl('application/pdf', PDF) }]);
        assert.equal(second.status, 201);
        const sub2 = second.json.data.id;
        const processBad = await server.request('POST', `/physics-bank-v4/submissions/${sub2}/process`, { cookie: admin.cookie, csrf: admin.csrf, body: { publishedQuestionId: 'PHY-2099-9999' } });
        assert.equal(processBad.status, 400);
        const processed = await server.request('POST', `/physics-bank-v4/submissions/${sub2}/process`, { cookie: admin.cookie, csrf: admin.csrf, body: { publishedQuestionId: 'TST-2027-0001', note: '已入库' } });
        assert.equal(processed.status, 200);
        assert.equal(processed.json.data.status, 'processed');
        assert.equal(processed.json.data.publishedQuestionId, 'TST-2027-0001');
        const rejectAfterProcess = await server.request('POST', `/physics-bank-v4/submissions/${sub2}/reject`, { cookie: admin.cookie, csrf: admin.csrf, body: { reviewNote: '晚了' } });
        assert.equal(rejectAfterProcess.status, 409);

        // 第三单：提交人撤回 + 撤回后不可处理
        const third = await upload(server, teacher, [{ name: '待撤回.pdf', data: dataUrl('application/pdf', PDF) }]);
        const sub3 = third.json.data.id;
        const withdrawn = await server.request('POST', `/physics-bank-v4/submissions/${sub3}/withdraw`, { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
        assert.equal(withdrawn.status, 200);
        assert.equal(withdrawn.json.data.status, 'withdrawn');
        const withdrawAgain = await server.request('POST', `/physics-bank-v4/submissions/${sub3}/withdraw`, { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
        assert.equal(withdrawAgain.status, 409);

        // 第四单：送智能入库（回环调 v3 intake/jobs）
        const fourth = await upload(server, teacher, [{ name: '识别样本.pdf', data: dataUrl('application/pdf', PDF) }]);
        assert.equal(fourth.status, 201);
        const sub4 = fourth.json.data.id;
        const intakeNoProv = await server.request('POST', `/physics-bank-v4/submissions/${sub4}/intake`, { cookie: admin.cookie, csrf: admin.csrf, body: {} });
        assert.equal(intakeNoProv.status, 400);
        const intake = await server.request('POST', `/physics-bank-v4/submissions/${sub4}/intake`, { cookie: admin.cookie, csrf: admin.csrf, body: { providerId: 'provider-not-exist' } });
        assert.equal(intake.status, 202, `intake 应转发成功：${intake.text.slice(0, 200)}`);
        assert.ok(String(intake.json.data.jobId || '').length > 0);
        const detail4 = await server.request('GET', `/physics-bank-v4/submissions/${sub4}`, { cookie: admin.cookie });
        assert.equal(detail4.json.data.submission.intakeJobId, intake.json.data.jobId);
    } finally {
        await server.close();
    }
});
