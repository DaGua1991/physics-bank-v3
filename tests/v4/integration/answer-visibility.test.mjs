/**
 * M9 集成：学生答案显隐（API 层矩阵）——统一开关 × 按卷覆盖 × 有/无按卷头。
 * 夹具题 TST-2027-0001 的 q.tex 含答案宏：\djykh{AD} / \djyda{答案文字ALPHA} / \begin{djyjiexi}解析文字BETA\end{djyjiexi}
 * 覆盖：
 *   - GET /physics-bank-v4/my-papers/:id → answerVisible 生效值
 *   - POST /physics-bank/item-texts → 带/不带 X-PB4-Paper 头时题面含/不含答案原文（页面渲染直接吃这份文本）
 *   - GET /physics-bank-v2/items → 带/不带按卷头时 items 含/不含 answer/analysis
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, seedUsers } from '../helpers/server-harness.mjs';
import { sampleItems } from '../helpers/bank-fixture.mjs';

const TEX = '\\begin{djyproblem}\n一物体做匀加速直线运动，速度 $v=\\frac{s}{t}$，下列说法正确的是 \\djykh{AD}\n\\djyda{答案文字ALPHA}\n\\begin{djyjiexi}\n解析文字BETA\n\\end{djyjiexi}\n\\end{djyproblem}\n';

function itemsWithAnswer() {
    return sampleItems().map((item) => (item.id === 'TST-2027-0001' ? { ...item, answer: 'AD', analysis: '解析文字BETA', tex: TEX } : item));
}

function writePapers(dataRoot, teacherId) {
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    // 保留 seedUsers 建好的教师空间根/系统组，追加公共文件夹 + 教师空间内试卷
    let store = { version: 1, paperTree: { nodes: [] }, sourceGroups: {} };
    const file = path.join(dir, 'papers.json');
    if (fs.existsSync(file)) {
        try { store = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* ignore */ }
    }
    const own = `own-${teacherId}`;
    if (!store.paperTree.nodes.some((n) => n.id === own)) {
        if (!store.paperTree.nodes.some((n) => n.id === 'teachers-spaces')) {
            store.paperTree.nodes.push({ id: 'teachers-spaces', type: 'folder', name: '教师试卷', parent: null, space: true, locked: true, system: true, order: -100 });
        }
        store.paperTree.nodes.push({ id: own, type: 'folder', name: '我的试卷', parent: 'teachers-spaces', ownerId: teacherId, space: true, locked: true });
    }
    store.paperTree.nodes = store.paperTree.nodes.filter((n) => n.id !== 'P1');
    store.paperTree.nodes.push({ id: 'P1', type: 'paper', name: '答案显隐测试卷', parent: own, ids: ['TST-2027-0001'] });
    fs.writeFileSync(file, JSON.stringify(store, null, 2));
}

async function setSwitch(server, teacher, on) {
    const res = await server.request('PUT', '/physics-bank-v4/teacher/settings', {
        cookie: teacher.cookie, csrf: teacher.csrf, body: { studentAnswerAccess: on === true }
    });
    assert.equal(res.status, 200, res.text.slice(0, 200));
}

async function setOverride(server, teacher, value) {
    const res = await server.request('PATCH', '/physics-bank-v4/papers/P1/publish', {
        cookie: teacher.cookie, csrf: teacher.csrf, body: { answerOverride: value }
    });
    assert.equal(res.status, 200, res.text.slice(0, 200));
}

test('M9 学生答案显隐矩阵：统一开关 × 按卷覆盖（my-papers / item-texts / items）', async () => {
    const server = await startTestServer({ items: itemsWithAnswer() });
    try {
        const { teacher, student, teacherId } = await seedUsers(server);
        writePapers(server.dataRoot, teacherId);
        const pub = await server.request('POST', '/physics-bank-v4/papers/P1/publish', {
            cookie: teacher.cookie, csrf: teacher.csrf, body: { audience: 'my_students', answerOverride: 'inherit' }
        });
        assert.equal(pub.status, 200, pub.text.slice(0, 200));

        async function probe(label, { expectVisible, expectToggleAttr }) {
            // ① /my-papers/:id：页面据此设置 data-pb4-answer="on"/"off"
            const mine = await server.request('GET', '/physics-bank-v4/my-papers/P1', { cookie: student.cookie });
            assert.equal(mine.status, 200, `${label} my-papers ${mine.text.slice(0, 120)}`);
            assert.equal(mine.json.data.answerVisible, expectVisible, `${label} answerVisible`);

            // ② item-texts：详情/题卡渲染直接吃这份文本；带按卷头
            const texts = await server.request('POST', '/physics-bank/item-texts', {
                cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }, headers: { 'x-pb4-paper': 'P1' }
            });
            assert.equal(texts.status, 200, `${label} item-texts ${texts.text.slice(0, 120)}`);
            const tex = String(texts.json.texts['TST-2027-0001'] ?? '');
            assert.equal(tex.includes('解析文字BETA'), expectVisible, `${label} item-texts 解析可见性`);
            assert.equal(tex.includes('答案文字ALPHA'), expectVisible, `${label} item-texts 答案宏可见性`);
            assert.ok(tex.includes('一物体做匀加速直线运动'), `${label} 题面永远保留`);

            // ③ items：列表/详情项的 answer/analysis 字段
            const list = await server.request('GET', '/physics-bank/items?page=1&pageSize=50', {
                cookie: student.cookie, headers: { 'x-pb4-paper': 'P1' }
            });
            assert.equal(list.status, 200, `${label} items ${list.text.slice(0, 120)}`);
            const item = (list.json.items || []).find((it) => it.id === 'TST-2027-0001');
            assert.ok(item, `${label} items 含首题`);
            if (expectVisible) {
                assert.equal('answer' in item, true, `${label} 可见时保留 answer`);
            } else {
                assert.equal('answer' in item, false, `${label} 不可见时剥离 answer`);
                assert.equal('analysis' in item, false, `${label} 不可见时剥离 analysis`);
                assert.equal(String(item.excerpt ?? '').includes('ALPHA'), false, `${label} 摘要不含答案文字`);
            }

            // ④ M10（D5）：v2 聚合出口必须透传按卷头，与 v1 行为一致（含 include=texts 的题面文本）
            const v2list = await server.request('GET', '/physics-bank-v2/items?page=1&pageSize=50&include=texts', {
                cookie: student.cookie, headers: { 'x-pb4-paper': 'P1' }
            });
            assert.equal(v2list.status, 200, `${label} v2 items ${v2list.text.slice(0, 120)}`);
            const v2item = (v2list.json.items || []).find((it) => it.id === 'TST-2027-0001');
            assert.ok(v2item, `${label} v2 items 含首题`);
            if (expectVisible) {
                assert.equal('answer' in v2item, true, `${label} v2 items 可见时保留 answer`);
                assert.equal('analysis' in v2item, true, `${label} v2 items 可见时保留 analysis`);
            } else {
                assert.equal('answer' in v2item, false, `${label} v2 items 不可见时剥离 answer`);
                assert.equal('analysis' in v2item, false, `${label} v2 items 不可见时剥离 analysis`);
                assert.equal(String(v2item.excerpt ?? '').includes('ALPHA'), false, `${label} v2 摘要不含答案文字`);
            }
            const v2tex = String(v2list.json.texts?.['TST-2027-0001'] ?? '');
            assert.equal(v2tex.includes('解析文字BETA'), expectVisible, `${label} v2 include=texts 解析可见性`);
            assert.equal(v2tex.includes('答案文字ALPHA'), expectVisible, `${label} v2 include=texts 答案宏可见性`);
        }

        // 1) 统一开关 off + inherit → 不可见
        await setSwitch(server, teacher, false);
        await probe('开关off·inherit', { expectVisible: false });
        // 无按卷头（收藏页等上下文）同样按统一开关：off → 不可见
        const textsNoHeader = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }
        });
        assert.equal(String(textsNoHeader.json.texts['TST-2027-0001']).includes('解析文字BETA'), false, '无按卷头·开关off 不可见');

        // 2) 开关 on + inherit → 可见
        await setSwitch(server, teacher, true);
        await probe('开关on·inherit', { expectVisible: true });

        // 3) 开关 off + allow → 可见（按卷优先）
        await setSwitch(server, teacher, false);
        await setOverride(server, teacher, 'allow');
        await probe('开关off·allow', { expectVisible: true });
        const noHeaderAllow = await server.request('POST', '/physics-bank/item-texts', {
            cookie: student.cookie, csrf: student.csrf, body: { ids: ['TST-2027-0001'] }
        });
        assert.equal(String(noHeaderAllow.json.texts['TST-2027-0001']).includes('解析文字BETA'), false, '无按卷头仍按统一开关（off 不可见）');

        // 4) 开关 on + deny → 不可见（按卷优先）
        await setSwitch(server, teacher, true);
        await setOverride(server, teacher, 'deny');
        await probe('开关on·deny', { expectVisible: false });

        // 5) 恢复 inherit + 开关 off：撤回发布 → my-papers 404（页面按 404 回首页）
        await setOverride(server, teacher, 'inherit');
        await setSwitch(server, teacher, false);
        const un = await server.request('POST', '/physics-bank-v4/papers/P1/unpublish', { cookie: teacher.cookie, csrf: teacher.csrf });
        assert.equal(un.status, 200);
        const after = await server.request('GET', '/physics-bank-v4/my-papers/P1', { cookie: student.cookie });
        assert.equal(after.status, 404, '撤回后 my-papers 404');
    } finally {
        await server.close();
    }
});
