/** 集成：学生导出（仅 PDF、恒无答案、异步、去重、下载、过期、越权、上限）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';
import { sampleItems } from '../helpers/bank-fixture.mjs';

const Q1_TEX = '\\begin{djyproblem}\n下列说法正确的是 \\djykh{AD}\n\\djyda{（1）$14\\,\\mathrm{s}$}\n\\end{djyproblem}\n';

function customItems() {
    const items = sampleItems();
    items[0] = { ...items[0], answer: 'B', tex: Q1_TEX };
    return items;
}

function writePapers(dataRoot, nodes) {
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'papers.json'), `${JSON.stringify({ version: 1, paperTree: { nodes }, sourceGroups: {} }, null, 2)}\n`, 'utf8');
}

async function waitFor(fn, timeoutMs = 120000, intervalMs = 300) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await fn();
        if (value) return value;
        if (Date.now() > deadline) return null;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
}

test('学生导出：仅 PDF、恒无答案、异步下载、去重、上限、越权、过期', async () => {
    const server = await startTestServer({ items: customItems() });
    try {
        const { admin, teacher, student, teacherId, studentId } = await seedUsers(server);
        const bigIds = Array.from({ length: 101 }, (_, i) => `SYN-2027-${String(i + 1).padStart(4, '0')}`);
        const snap = (qids) => ({ qids, count: qids.length, exportConfig: { template: 'guaExam', title: '力学卷 01', paperInfo: '', printAnswer: false, groupBy: 'none' }, takenAt: '2027-01-02T08:00:00.000Z' });
        writePapers(server.dataRoot, [
            { id: 'P1', type: 'paper', name: '力学卷 01', parent: null, ids: ['TST-2027-0001', 'TST-2027-0002'], publish: { status: 'published', audience: 'my_students', answerOverride: 'allow', publishedBy: teacherId, publishedByName: '张老师', publishedAt: '2027-01-02T08:00:00.000Z', version: 1, snapshot: snap(['TST-2027-0001', 'TST-2027-0002']) } },
            { id: 'PBIG', type: 'paper', name: '超大卷', parent: null, ids: bigIds, publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: teacherId, publishedByName: '张老师', publishedAt: '2027-01-02T08:00:00.000Z', version: 1, snapshot: snap(bigIds) } }
        ]);

        // 1) 学生只允许 pdf
        const texTry = await server.request('POST', '/physics-bank-v4/my-papers/P1/export', {
            cookie: student.cookie, csrf: student.csrf, body: { format: 'tex' }
        });
        assert.equal(texTry.status, 400);
        assert.equal(texTry.json.error.code, 'FORMAT_NOT_ALLOWED');

        // 2) 发起 PDF 导出：请求里塞 printAnswer:true 也必须被忽略（即便 answerOverride=allow，下载仍无答案）
        const start = await server.request('POST', '/physics-bank-v4/my-papers/P1/export', {
            cookie: student.cookie, csrf: student.csrf, body: { format: 'pdf', printAnswer: true }
        });
        assert.equal(start.status, 202, start.text.slice(0, 200));
        assert.equal(start.json.data.format, 'pdf');
        assert.equal(start.json.data.effectiveOptions.printAnswer, false);
        const exportId = start.json.data.exportId;
        assert.match(exportId, /^EXP-\d{8}-\d{4}$/);

        // 3) 去重：立刻再发一次 → 同 exportId + deduped
        const dup = await server.request('POST', '/physics-bank-v4/my-papers/P1/export', {
            cookie: student.cookie, csrf: student.csrf, body: { format: 'pdf' }
        });
        assert.equal(dup.status, 202);
        assert.equal(dup.json.data.exportId, exportId);
        assert.equal(dup.json.data.deduped, true);

        // 4) 越权：教师（非发起人）与别的学生 404；admin 可查
        assert.equal((await server.request('GET', `/physics-bank-v4/exports/${exportId}`, { cookie: teacher.cookie })).status, 404);
        const created = await server.request('POST', '/physics-bank-v4/users', {
            cookie: admin.cookie, csrf: admin.csrf,
            body: { username: 'student_02', displayName: '其他同学', role: 'student', teacherId, initialPassword: 'Student12345' }
        });
        assert.equal(created.status, 201);
        const other = await server.loginAndChangePassword('student_02', 'Student12345', 'StudentNew12345');
        assert.equal((await server.request('GET', `/physics-bank-v4/exports/${exportId}`, { cookie: other.cookie })).status, 404);
        assert.equal((await server.request('GET', `/physics-bank-v4/exports/${exportId}/download`, { cookie: other.cookie })).status, 404);
        const jobInfo = await server.request('GET', `/physics-bank-v4/exports/${exportId}`, { cookie: student.cookie });
        assert.equal(jobInfo.status, 200);
        assert.equal(jobInfo.json.data.effectiveOptions.printAnswer, false);
        assert.deepEqual(jobInfo.json.data.requestedOptions, { format: 'pdf' });

        // 5) 轮询到 done（真实 xelatex 编译）
        const done = await waitFor(async () => {
            const res = await server.request('GET', `/physics-bank-v4/exports/${exportId}`, { cookie: student.cookie });
            if (res.json?.data?.status === 'done' || res.json?.data?.status === 'failed') return res.json.data;
            return null;
        }, 120000, 400);
        assert.ok(done, '导出应在 120s 内完成');
        if (done.status === 'failed') assert.fail(`导出失败：${JSON.stringify(done.error)}`);
        assert.equal(done.status, 'done');
        assert.equal(done.effectiveOptions.printAnswer, false);
        assert.match(done.primaryFile, /\.pdf$/);
        assert.ok(done.expiresAt, '有过期时间');
        assert.equal(done.downloadPath, `/physics-bank-v4/exports/${exportId}/download`);

        // 6) 下载：%PDF- 开头，报告下载审计
        const dl = await server.request('GET', `/physics-bank-v4/exports/${exportId}/download`, { cookie: student.cookie });
        assert.equal(dl.status, 200);
        assert.equal(dl.headers['content-type'], 'application/pdf');
        assert.equal(dl.text.slice(0, 5), '%PDF-');
        const auditDir = path.join(server.stateDir, 'audit');
        const auditText = fs.readdirSync(auditDir).filter((n) => n.endsWith('.jsonl')).map((n) => fs.readFileSync(path.join(auditDir, n), 'utf8')).join('');
        assert.ok(auditText.includes('"action":"export.create"'));
        assert.ok(auditText.includes('"action":"export.download"'));

        // 7) 超 100 题 → 400
        const big = await server.request('POST', '/physics-bank-v4/my-papers/PBIG/export', { cookie: student.cookie, csrf: student.csrf, body: { format: 'pdf' } });
        assert.equal(big.status, 400);
        assert.equal(big.json.error.code, 'EXPORT_TOO_LARGE');

        // 8) 未完成 → 409 NOT_READY；失败 → 409 EXPORT_FAILED
        const exportDir = path.join(server.stateDir, 'exports', 'EXP-20270102-9999');
        fs.mkdirSync(exportDir, { recursive: true });
        const fakeJob = { id: 'EXP-20270102-9999', kind: 'my-paper', requesterId: studentId, requesterRole: 'student', paperId: 'P1', paperName: '力学卷 01', format: 'pdf', status: 'queued', createdAt: '2027-01-02T08:00:00.000Z', effectiveOptions: { printAnswer: false }, files: [], primaryFile: null, error: null };
        fs.writeFileSync(path.join(exportDir, 'job.json'), JSON.stringify(fakeJob));
        const queued = await server.request('GET', '/physics-bank-v4/exports/EXP-20270102-9999', { cookie: student.cookie });
        assert.equal(queued.status, 200);
        assert.equal(queued.json.data.status, 'queued');
        const notReady = await server.request('GET', '/physics-bank-v4/exports/EXP-20270102-9999/download', { cookie: student.cookie });
        assert.equal(notReady.status, 409);
        assert.equal(notReady.json.error.code, 'NOT_READY');
        fs.writeFileSync(path.join(exportDir, 'job.json'), JSON.stringify({ ...fakeJob, status: 'failed', error: { code: 'COMPILE_FAILED', message: '模拟失败' } }));
        const failedDl = await server.request('GET', '/physics-bank-v4/exports/EXP-20270102-9999/download', { cookie: student.cookie });
        assert.equal(failedDl.status, 409);
        assert.equal(failedDl.json.error.code, 'EXPORT_FAILED');

        // 9) 过期 → 410（job 还在但 expiresAt 已过）
        const jobFile = path.join(server.stateDir, 'exports', exportId, 'job.json');
        const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
        job.expiresAt = '2000-01-01T00:00:00.000Z';
        fs.writeFileSync(jobFile, JSON.stringify(job));
        const expiredInfo = await server.request('GET', `/physics-bank-v4/exports/${exportId}`, { cookie: student.cookie });
        assert.equal(expiredInfo.status, 410);
        assert.equal(expiredInfo.json.error.code, 'EXPIRED');
        const expiredDl = await server.request('GET', `/physics-bank-v4/exports/${exportId}/download`, { cookie: student.cookie });
        assert.equal(expiredDl.status, 410);

        // 10) 撤回发布后学生不能导出（404）
        const un = await server.request('POST', '/physics-bank-v4/papers/P1/unpublish', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(un.status, 200);
        const afterUn = await server.request('POST', '/physics-bank-v4/my-papers/P1/export', { cookie: student.cookie, csrf: student.csrf, body: { format: 'pdf' } });
        assert.equal(afterUn.status, 404);
    } finally {
        await server.close();
    }
});
