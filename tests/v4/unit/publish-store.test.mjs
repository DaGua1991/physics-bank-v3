/** M4 · 发布存储单元测试（papers.json publish 字段：发布/更新/撤回/改范围/校验/写入安全）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPublishStore, PublishError } from '../../../runtime/v4/papers/publish-store.mjs';
import { createFakeAccounts } from '../helpers/fake-accounts.mjs';

function setup({ broken = false } = {}) {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-publish-'));
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    const store = {
        version: 1,
        paperTree: {
            nodes: [
                // M8：教师 U-t1 的个人空间根（P1/P2 都在空间内；P3 为公共域卷）
                { id: 'own-U-t1', type: 'folder', name: '我的试卷', parent: null, ownerId: 'U-t1', space: true, locked: true },
                { id: 'F1', type: 'folder', name: '力学篇', parent: 'own-U-t1' },
                { id: 'P1', type: 'paper', name: '力学卷 01', parent: 'F1', ids: ['Q1', 'Q2', 'Q1', 'Q3'], exportConfig: { template: 'guaExam', title: '力学卷 01', printAnswer: false, groupBy: 'none' } },
                { id: 'P2', type: 'paper', name: '空卷', parent: 'own-U-t1', ids: [] },
                { id: 'P3', type: 'paper', name: '公共精品卷', parent: null, ids: ['Q9'] }
            ]
        },
        sourceGroups: { keep: true }
    };
    const file = path.join(dir, 'papers.json');
    fs.writeFileSync(file, broken ? '{ bad json' : `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    const accounts = createFakeAccounts();
    const audits = [];
    const audit = { write: (event) => audits.push(event) };
    const publishStore = createPublishStore({ dataRoot, accounts, audit, log: () => {} });
    const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const actor = { ...accounts.getById('U-t1') };
    const admin = { ...accounts.getById('U-admin') };
    const teacher2 = { ...accounts.getById('U-t2') };
    return { dataRoot, file, publishStore, audits, readFile, actor, admin, teacher2, accounts };
}

async function expectError(promise, status, code) {
    try {
        await promise;
    } catch (error) {
        assert.ok(error instanceof PublishError, `应为 PublishError，实际：${error}`);
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        return error;
    }
    assert.fail(`应当抛出 ${status} ${code}`);
}

test('首次发布：写 publish（快照、版本 1、.bak、审计；v3 未知字段保留）', async () => {
    const ctx = setup();
    const out = await ctx.publishStore.publish(ctx.actor, '1.2.3.4', 'P1', { audience: 'my_students' });
    assert.equal(out.paperId, 'P1');
    assert.equal(out.publish.status, 'published');
    assert.equal(out.publish.audience, 'my_students');
    assert.equal(out.publish.answerOverride, 'inherit');
    assert.equal(out.publish.publishedBy, 'U-t1');
    assert.equal(out.publish.version, 1);
    assert.deepEqual(out.publish.snapshot.qids, ['Q1', 'Q2', 'Q3'], '题号去重保序');
    assert.equal(out.publish.snapshot.count, 3);
    assert.equal(out.publish.snapshot.exportConfig.template, 'guaExam');
    assert.equal(ctx.audits.at(-1).action, 'paper.publish');

    const disk = ctx.readFile();
    const node = disk.paperTree.nodes.find((n) => n.id === 'P1');
    assert.equal(node.publish.status, 'published');
    assert.equal(node.exportConfig.template, 'guaExam', 'v3 字段原样保留');
    assert.equal(disk.sourceGroups.keep, true, '其它顶层字段保留');
    assert.equal(fs.existsSync(`${ctx.file}.bak`), true, '写前留 .bak');
    // 多出来的键不影响其它节点
    assert.equal(disk.paperTree.nodes.find((n) => n.id === 'P2').publish, undefined);
});

test('更新发布：刷新快照、version+1、发布人不变；无权限发布人 403', async () => {
    const ctx = setup();
    await ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'my_students' });
    // 改卷内容（模拟 v3 编辑）
    const disk = ctx.readFile();
    disk.paperTree.nodes.find((n) => n.id === 'P1').ids = ['Q1', 'Q9'];
    fs.writeFileSync(ctx.file, `${JSON.stringify(disk, null, 2)}\n`, 'utf8');

    await expectError(ctx.publishStore.publish(ctx.teacher2, '', 'P1', { audience: 'my_students' }), 403, 'NOT_PUBLISHER');

    const out = await ctx.publishStore.publish(ctx.admin, '', 'P1', { audience: 'my_students' });
    assert.equal(out.publish.version, 2);
    assert.equal(out.publish.publishedBy, 'U-t1', '管理员更新发布不抢占发布人');
    assert.deepEqual(out.publish.snapshot.qids, ['Q1', 'Q9']);
    assert.equal(ctx.audits.at(-1).action, 'paper.publish.update');
});

test('audience 校验：admin 不能用 my_students；指定学生须存在且属自己名下', async () => {
    const ctx = setup();
    await expectError(ctx.publishStore.publish(ctx.admin, '', 'P1', { audience: 'my_students' }), 400, 'AUDIENCE_REQUIRES_TEACHER');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'student_ids' }), 400, 'VALIDATION_FAILED');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'student_ids', studentIds: ['U-s3'] }), 400, 'STUDENT_NOT_YOURS');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'student_ids', studentIds: ['U-nope'] }), 400, 'STUDENT_NOT_FOUND');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'nope' }), 400, 'VALIDATION_FAILED');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'student_ids', studentIds: ['U-s1'], answerOverride: 'maybe' }), 400, 'VALIDATION_FAILED');
    const ok = await ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'student_ids', studentIds: ['U-s1', 'U-s1', 'U-s2'] });
    assert.deepEqual(ok.publish.studentIds, ['U-s1', 'U-s2'], '去重');
    assert.equal(ctx.readFile().paperTree.nodes.find((n) => n.id === 'P1').publish.studentIds.length, 2);
});

test('空卷 / 不存在的卷 / 文件夹：拒绝', async () => {
    const ctx = setup();
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P2', { audience: 'my_students' }), 400, 'EMPTY_PAPER');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'NOPE', { audience: 'my_students' }), 404, 'PAPER_NOT_FOUND');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'F1', { audience: 'my_students' }), 404, 'PAPER_NOT_FOUND');
});

test('PATCH 只改范围/覆盖、不动快照；空 PATCH 400；未发布 409；撤回后 409', async () => {
    const ctx = setup();
    await ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'my_students' });
    const before = ctx.readFile().paperTree.nodes.find((n) => n.id === 'P1').publish;

    const patched = await ctx.publishStore.patch(ctx.actor, '', 'P1', { answerOverride: 'deny' });
    assert.equal(patched.publish.answerOverride, 'deny');
    assert.equal(patched.publish.version, 2);
    assert.deepEqual(patched.publish.snapshot, before.snapshot, '快照不变');

    const patched2 = await ctx.publishStore.patch(ctx.actor, '', 'P1', { audience: 'student_ids', studentIds: ['U-s2'] });
    assert.equal(patched2.publish.audience, 'student_ids');
    assert.deepEqual(patched2.publish.studentIds, ['U-s2']);
    assert.equal('studentIds' in (await ctx.publishStore.patch(ctx.actor, '', 'P1', { audience: 'my_students' })).publish, false, '切回 my_students 去掉 studentIds');

    await expectError(ctx.publishStore.patch(ctx.actor, '', 'P1', {}), 400, 'VALIDATION_FAILED');
    await expectError(ctx.publishStore.patch(ctx.teacher2, '', 'P1', { answerOverride: 'allow' }), 403, 'NOT_PUBLISHER');

    await expectError(ctx.publishStore.patch(ctx.actor, '', 'P2', { answerOverride: 'allow' }), 409, 'NOT_PUBLISHED');

    const un = await ctx.publishStore.unpublish(ctx.actor, '', 'P1');
    assert.equal(un.publish.status, 'draft');
    assert.equal(un.publish.publishedBy, 'U-t1', '撤回保留发布人');
    assert.ok(un.publish.snapshot, '撤回保留快照');
    assert.equal(ctx.audits.at(-1).action, 'paper.unpublish');
    await expectError(ctx.publishStore.unpublish(ctx.actor, '', 'P1'), 409, 'NOT_PUBLISHED');
    await expectError(ctx.publishStore.patch(ctx.actor, '', 'P1', { answerOverride: 'allow' }), 409, 'NOT_PUBLISHED');
});

test('summary：receivers 的答案生效值按 覆盖 × 老师开关 计算', async () => {
    const ctx = setup();
    await ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'my_students' });
    // t1 开关 off（默认）→ 学生都不可见答案
    let s = ctx.publishStore.summary(ctx.actor, 'P1');
    assert.equal(s.publisherStudentAnswerAccess, false);
    const r1 = Object.fromEntries(s.receivers.map((r) => [r.id, r]));
    assert.equal(r1['U-s1'].effectiveAnswerVisible, false);
    assert.equal(r1['U-s1'].answerSource, 'teacher_default');
    assert.equal(r1['U-s4'], undefined, '禁用学生不在接收人里');

    ctx.accounts.setStudentAnswerAccess('U-t1', true);
    s = ctx.publishStore.summary(ctx.actor, 'P1');
    assert.equal(Object.fromEntries(s.receivers.map((r) => [r.id, r]))['U-s1'].effectiveAnswerVisible, true);

    await ctx.publishStore.patch(ctx.actor, '', 'P1', { answerOverride: 'deny' });
    s = ctx.publishStore.summary(ctx.actor, 'P1');
    const r2 = Object.fromEntries(s.receivers.map((r) => [r.id, r]))['U-s2'];
    assert.equal(r2.effectiveAnswerVisible, false);
    assert.equal(r2.answerSource, 'paper_override');

    await ctx.publishStore.patch(ctx.actor, '', 'P1', { answerOverride: 'allow' });
    ctx.accounts.setStudentAnswerAccess('U-t1', false);
    s = ctx.publishStore.summary(ctx.actor, 'P1');
    const r3 = Object.fromEntries(s.receivers.map((r) => [r.id, r]))['U-s2'];
    assert.equal(r3.effectiveAnswerVisible, true, '按卷 allow 优先于统一开关');
    assert.equal(r3.answerSource, 'paper_override');

    // 非发布人教师不能看发布信息；管理员可以
    await expectError(Promise.resolve().then(() => ctx.publishStore.summary(ctx.teacher2, 'P1')), 403, 'NOT_PUBLISHER');
    assert.equal(ctx.publishStore.summary(ctx.admin, 'P1').publish.publishedBy, 'U-t1');
});

test('papers.json 损坏：拒绝写入（不覆盖坏文件）', async () => {
    const ctx = setup({ broken: true });
    const before = fs.readFileSync(ctx.file, 'utf8');
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P1', { audience: 'my_students' }), 500, 'PUBLISH_STORE_BROKEN');
    assert.equal(fs.readFileSync(ctx.file, 'utf8'), before);
});

test('M8 发布归属：教师只能发布本人空间卷；公共卷 OUT_OF_SPACE；管理员任意；历史本人发布可更新', async () => {
    const ctx = setup();
    // 公共域卷 P3：教师首次发布 → 403 OUT_OF_SPACE
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P3', { audience: 'my_students' }), 403, 'OUT_OF_SPACE');
    // 管理员可发布公共卷（不可用 my_students）
    const adminPub = await ctx.publishStore.publish(ctx.admin, '', 'P3', { audience: 'student_ids', studentIds: ['U-s1'] });
    assert.equal(adminPub.publish.publishedBy, 'U-admin');
    // 教师不能改管理员发布的公共卷
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P3', { audience: 'my_students' }), 403, 'NOT_PUBLISHER');
    // 历史本人发布：即便卷被挪到公共域（fixture 中把 P1 移到 F1=own）——直接造一条 publishedBy=U-t1 的公共域发布记录
    const raw = JSON.parse(fs.readFileSync(ctx.file, 'utf8'));
    const node = raw.paperTree.nodes.find((n) => n.id === 'P3');
    node.publish = {
        status: 'published', audience: 'my_students', answerOverride: 'inherit',
        publishedBy: 'U-t1', publishedByName: '张老师', publishedAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z', version: 1,
        snapshot: { qids: ['Q9'], count: 1, exportConfig: null, takenAt: '2027-01-01T00:00:00.000Z' }
    };
    fs.writeFileSync(ctx.file, JSON.stringify(raw, null, 2));
    // 原发布人更新/撤回历史发布 → 允许（不要求卷在本人空间）
    const upd = await ctx.publishStore.publish(ctx.actor, '', 'P3', { audience: 'my_students' });
    assert.equal(upd.publish.publishedBy, 'U-t1');
    assert.equal(upd.publish.version, 2);
    const un = await ctx.publishStore.unpublish(ctx.actor, '', 'P3');
    assert.equal(un.publish.status, 'draft');
    // 撤回后再发布（同教师、公共域卷、非"已发布"状态）→ 403 OUT_OF_SPACE
    await expectError(ctx.publishStore.publish(ctx.actor, '', 'P3', { audience: 'my_students' }), 403, 'OUT_OF_SPACE');
});
