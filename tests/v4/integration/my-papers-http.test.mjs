/** 集成：学生看卷数据链路（卷树过滤、item-texts 按答案可见性剥离/保留、按卷覆盖头、原生导出权限）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';
import { sampleItems } from '../helpers/bank-fixture.mjs';

const Q1_TEX = '\\begin{djyproblem}\n下列说法正确的是 \\djykh{AD}\n\\djyda{（1）$14\\,\\mathrm{s}$；（2）$36\\,\\mathrm{s}$}\n\\begin{djyjiexi}由速度公式得解析文字\\end{djyjiexi}\n\\end{djyproblem}\n';

function customItems() {
    const items = sampleItems();
    items[0] = { ...items[0], answer: 'B', analysis: '元数据解析', answerSource: 'human', tex: Q1_TEX };
    return items;
}

function writePapers(dataRoot, nodes) {
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'papers.json'), `${JSON.stringify({ version: 1, paperTree: { nodes }, sourceGroups: { hidden: 1 } }, null, 2)}\n`, 'utf8');
}

function nodesFor(teacherId, studentId) {
    const snap = (qids) => ({ qids, count: qids.length, exportConfig: { template: 'guaExam', title: '卷', printAnswer: false, groupBy: 'none' }, takenAt: '2027-01-02T08:00:00.000Z' });
    return [
        { id: 'F1', type: 'folder', name: '力学篇', parent: null },
        { id: 'F2', type: 'folder', name: '第 01 章', parent: 'F1' },
        { id: 'P1', type: 'paper', name: '力学卷 01', parent: 'F2', ids: ['TST-2027-0001', 'TST-2027-0002'], exportConfig: { template: 'guaExam', title: '力学卷 01', printAnswer: false, groupBy: 'none' }, publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: teacherId, publishedByName: '张老师', publishedAt: '2027-01-02T08:00:00.000Z', version: 1, snapshot: snap(['TST-2027-0001', 'TST-2027-0002']) } },
        { id: 'P2', type: 'paper', name: '未发布卷', parent: null, ids: ['TST-2027-0003'], publish: { status: 'draft', audience: 'my_students', answerOverride: 'inherit', publishedBy: teacherId, publishedByName: '张老师', publishedAt: '2027-01-01T08:00:00.000Z', version: 2, snapshot: snap(['TST-2027-0003']) } },
        { id: 'P3', type: 'paper', name: '别老师的卷', parent: null, ids: ['TST-2027-0004'], publish: { status: 'published', audience: 'my_students', answerOverride: 'inherit', publishedBy: 'U-other', publishedByName: '别的老师', publishedAt: '2027-01-03T08:00:00.000Z', version: 1, snapshot: snap(['TST-2027-0004']) } },
        { id: 'P4', type: 'paper', name: '指定学生卷', parent: null, ids: ['TST-2027-0005'], publish: { status: 'published', audience: 'student_ids', studentIds: [studentId], answerOverride: 'allow', publishedBy: 'U-other', publishedByName: '别的老师', publishedAt: '2027-01-05T08:00:00.000Z', version: 1, snapshot: snap(['TST-2027-0005']) } }
    ];
}

test('学生看卷链路：卷树过滤 / item-texts 剥离 / 按卷覆盖 / 原生导出权限', async () => {
    const server = await startTestServer({ items: customItems() });
    try {
        const { teacher, student, teacherId, studentId } = await seedUsers(server);
        writePapers(server.dataRoot, nodesFor(teacherId, studentId));

        // —— 1) 卷树：学生只见 P1（my_students）+ P4（指定自己）+ 祖先文件夹；无 publish / file；stats 重算 ——
        const treeS = await server.request('GET', '/physics-bank-v2/papers', { cookie: student.cookie });
        assert.equal(treeS.status, 200, treeS.text.slice(0, 200));
        const nodesS = treeS.json.paperTree.nodes;
        assert.deepEqual(nodesS.map((n) => n.id).sort(), ['F1', 'F2', 'P1', 'P4']);
        for (const node of nodesS) assert.equal('publish' in node, false, '学生卷树不暴露 publish');
        assert.equal('file' in treeS.json, false);
        assert.deepEqual(treeS.json.sourceGroups, {});
        assert.equal(treeS.json.stats.papers, 2);
        assert.equal(treeS.json.stats.folders, 2);

        const treeT = await server.request('GET', '/physics-bank-v2/papers', { cookie: teacher.cookie });
        assert.equal(treeT.status, 200);
        assert.equal(treeT.json.paperTree.nodes.length, 6, '教师看全量卷树');

        // 学生写卷树 → 403
        const writeS = await server.request('POST', '/physics-bank-v2/papers/nodes', {
            cookie: student.cookie, csrf: student.csrf, body: { type: 'paper', name: 'x' }
        });
        assert.equal(writeS.status, 403);

        // —— 2) 我的试卷 ——
        const mine = await server.request('GET', '/physics-bank-v4/my-papers', { cookie: student.cookie });
        assert.equal(mine.status, 200);
        assert.deepEqual(mine.json.data.items.map((i) => i.paperId), ['P4', 'P1']);
        const detailP1 = await server.request('GET', '/physics-bank-v4/my-papers/P1', { cookie: student.cookie });
        assert.equal(detailP1.json.data.answerVisible, false);
        assert.equal(detailP1.json.data.answerSource, 'teacher_default');
        const detailP4 = await server.request('GET', '/physics-bank-v4/my-papers/P4', { cookie: student.cookie });
        assert.equal(detailP4.json.data.answerVisible, true);
        assert.equal(detailP4.json.data.answerSource, 'paper_override');
        assert.equal((await server.request('GET', '/physics-bank-v4/my-papers/P2', { cookie: student.cookie })).status, 404, '未发布 404');
        assert.equal((await server.request('GET', '/physics-bank-v4/my-papers/P3', { cookie: student.cookie })).status, 404, '别人的 404');
        assert.equal((await server.request('GET', '/physics-bank-v4/my-papers', { cookie: teacher.cookie })).status, 403, '教师不走学生接口');
        const a2 = await server.request('POST', '/physics-bank-v4/my-papers/P1/export', { cookie: teacher.cookie, csrf: teacher.csrf, body: {} });
        assert.equal(a2.status, 403);

        // —— 3) item-texts：开关关 → 学生拿剥离版，教师拿原文 ——
        const textsS = await server.request('POST', '/physics-bank/item-texts', { cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] } });
        assert.equal(textsS.status, 200, textsS.text.slice(0, 200));
        const texS = textsS.json.texts['TST-2027-0001'];
        assert.equal(texS.includes('AD'), false, '答案字母被剥');
        assert.equal(texS.includes('14'), false, '\\djyda 参数被剥');
        assert.equal(texS.includes('解析文字'), false, '解析环境被剥');
        assert.ok(texS.includes('下列说法正确的是'), '题面保留');

        const textsT = await server.request('POST', '/physics-bank/item-texts', { cookie: teacher.cookie, csrf: teacher.csrf, body: { ids: ['TST-2027-0001'] } });
        assert.ok(textsT.json.texts['TST-2027-0001'].includes('AD'), '教师拿原文（含答案）');
        assert.ok(textsT.json.texts['TST-2027-0001'].includes('解析文字'));

        // —— 4) 老师开关开 → 学生拿原文（在线可看答案版）；加 X-PB4-Paper 指向 P4(allow) 同理 ——
        await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: true } });
        const textsOn = await server.request('POST', '/physics-bank/item-texts', { cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] } });
        assert.ok(textsOn.json.texts['TST-2027-0001'].includes('AD'), '开关开后原文');

        // —— 5) 按卷 override：P1 deny 覆盖开关开；P4 allow 在开关关时仍可见 ——
        const deny = await server.request('PATCH', '/physics-bank-v4/papers/P1/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { answerOverride: 'deny' }
        });
        assert.equal(deny.status, 200);
        const textsDeny = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }, headers: { 'x-pb4-paper': 'P1' }
        });
        assert.equal(textsDeny.json.texts['TST-2027-0001'].includes('AD'), false, '按卷 deny 覆盖统一开关（开）');
        const textsNoHeader = await server.request('POST', '/physics-bank/item-texts', { cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] } });
        assert.ok(textsNoHeader.json.texts['TST-2027-0001'].includes('AD'), '不带按卷头 → 跟随统一开关');

        // 关闭统一开关：带 P4 头（allow）可见；带未发布 P2 头 → 回落统一开关（剥离）
        await server.request('PUT', '/physics-bank-v4/teacher/settings', { cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: false } });
        const textsAllow = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }, headers: { 'x-pb4-paper': 'P4' }
        });
        assert.ok(textsAllow.json.texts['TST-2027-0001'].includes('AD'), '按卷 allow 覆盖统一开关（关）');
        const textsFakeHeader = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }, headers: { 'x-pb4-paper': 'P2' }
        });
        assert.equal(textsFakeHeader.json.texts['TST-2027-0001'].includes('AD'), false, '指向不可见卷的头被忽略 → 回落统一开关');
        const textsOtherHeader = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }, headers: { 'x-pb4-paper': 'P3' }
        });
        assert.equal(textsOtherHeader.json.texts['TST-2027-0001'].includes('AD'), false, '别人的卷不可作按卷上下文');

        // —— 6) /items 列表：学生无答案键；excerpt 用去答案摘要（不含 AD / 解析） ——
        const listS = await server.request('GET', '/physics-bank/items?page=1&pageSize=10', { cookie: student.cookie });
        assert.equal(listS.status, 200);
        const first = listS.json.items.find((item) => item.id === 'TST-2027-0001');
        assert.ok(first, '列表含首题');
        assert.equal('answer' in first, false);
        assert.equal('analysis' in first, false);
        assert.equal('answerSource' in first, false);
        assert.equal('excerptPublic' in first, false, '内部字段不外泄');
        assert.equal(String(first.excerpt).includes('AD'), false, '学生摘要不含答案文字');
        assert.equal(String(first.excerpt).includes('解析文字'), false, '学生摘要不含解析文字');
        const listT = await server.request('GET', '/physics-bank/items?page=1&pageSize=10', { cookie: teacher.cookie });
        assert.equal('answer' in listT.json.items.find((item) => item.id === 'TST-2027-0001'), true, '教师可见答案');

        // —— 7) 教师原生导出权限（/physics-bank/build → AT）；学生 403 ——
        const buildS = await server.request('POST', '/physics-bank/build', { cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] } });
        assert.equal(buildS.status, 403);
        const buildT = await server.request('POST', '/physics-bank/build', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { ids: ['TST-2027-0001'], title: '教师导出测试', compile: false }
        });
        assert.equal(buildT.status, 200, buildT.text.slice(0, 300));
        assert.equal(buildT.json.ok, true);
        assert.equal(typeof buildT.json.outRel, 'string');
        assert.equal(buildT.json.count, 1);

        // 教师可下载导出产物（storage/files/download → AT），学生 403
        const dlS = await server.request('GET', `/physics-bank-v2/storage/files/download?path=${encodeURIComponent(buildT.json.outRel + '/导出说明.txt')}`, { cookie: student.cookie });
        assert.equal(dlS.status, 403);
        const dlT = await server.request('GET', `/physics-bank-v2/storage/files/download?path=${encodeURIComponent(buildT.json.outRel + '/导出说明.txt')}`, { cookie: teacher.cookie });
        assert.equal(dlT.status, 200, dlT.text.slice(0, 200));
    } finally {
        await server.close();
    }
});
