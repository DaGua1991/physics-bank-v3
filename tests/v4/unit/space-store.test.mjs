/** M8 单元：教师空间存储（sweep 幂等 / 读过滤标注 / counts）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPapersStore } from '../../../runtime/v4/papers/papers-store.mjs';
import { createSpaceStore } from '../../../runtime/v4/papers/space-store.mjs';
import { createFakeAccounts } from '../helpers/fake-accounts.mjs';

function setup() {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-space-'));
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-space-state-'));
    const dir = path.join(dataRoot, '工具箱', '试卷');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'papers.json');
    fs.writeFileSync(file, JSON.stringify({
        version: 1,
        paperTree: {
            nodes: [
                { id: 'PF', type: 'folder', name: '公共', parent: null },
                { id: 'P1', type: 'paper', name: '公共卷', parent: 'PF', ids: ['Q1'] }
            ]
        },
        sourceGroups: {}
    }, null, 2));
    const accounts = createFakeAccounts();
    const audits = [];
    const papersStore = createPapersStore({ dataRoot, log: () => {} });
    const spaceStore = createSpaceStore({ papersStore, accounts, audit: { write: (e) => audits.push(e) }, log: () => {} });
    const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    return { accounts, spaceStore, audits, readFile, stateDir, dataRoot };
}

test('sweep：建「教师试卷」系统组 + 每位教师唯一根（挂组下），重复 sweep 幂等', async () => {
    const ctx = setup();
    const first = await ctx.spaceStore.sweep();
    assert.equal(first.created, 2, 'U-t1 / U-t2 各建一个根');
    assert.equal(first.failed, 0);
    const second = await ctx.spaceStore.sweep();
    assert.equal(second.created, 0);
    assert.equal(second.existing, 2);
    const nodes = ctx.readFile().paperTree.nodes;
    const group = nodes.find((n) => n.id === 'teachers-spaces');
    assert.ok(group, '应创建系统组 teachers-spaces');
    assert.equal(group.type, 'folder');
    assert.equal(group.name, '教师试卷');
    assert.equal(group.parent, null);
    assert.equal(group.space, true);
    assert.equal(group.locked, true);
    assert.equal(group.system, true);
    const roots = nodes.filter((n) => String(n.id ?? '').startsWith('own-'));
    assert.deepEqual(roots.map((n) => n.id).sort(), ['own-U-t1', 'own-U-t2']);
    for (const root of roots) {
        assert.equal(root.type, 'folder');
        assert.equal(root.locked, true);
        assert.equal(root.space, true);
        assert.equal(root.parent, 'teachers-spaces');
        assert.equal(root.name, '我的试卷');
    }
    assert.equal(ctx.audits.filter((e) => e.action === 'paper.space.init').length, 2);
    assert.equal(ctx.audits.filter((e) => e.action === 'paper.space.group.init').length, 1);
    // 公共域节点不受影响
    assert.equal(nodes.find((n) => n.id === 'P1').name, '公共卷');
});

test('迁移：rc.4 旧根（parent=null）在 sweep 时被归入「教师试卷」组（幂等）', async () => {
    const ctx = setup();
    const file = path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.paperTree.nodes.push({ id: 'own-U-t1', type: 'folder', name: '我的试卷', parent: null, ownerId: 'U-t1', space: true, locked: true });
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
    const first = await ctx.spaceStore.sweep();
    assert.equal(first.created, 1, 'U-t2 新建；U-t1 已存在（迁移）');
    assert.equal(first.existing, 1);
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    const root1 = disk.paperTree.nodes.find((n) => n.id === 'own-U-t1');
    assert.equal(root1.parent, 'teachers-spaces');
    assert.ok(disk.paperTree.nodes.some((n) => n.id === 'teachers-spaces'));
    assert.equal(ctx.audits.filter((e) => e.action === 'paper.space.grouped').length, 1);
    // 再 sweep 不再迁移、不再新建
    const second = await ctx.spaceStore.sweep();
    assert.equal(second.created, 0);
    assert.equal(second.existing, 2);
    assert.equal(ctx.audits.filter((e) => e.action === 'paper.space.grouped').length, 1);
});

test('filterPapersResponse：教师只见公共域+本人空间；管理员全量并带所有者名；不改原文件', async () => {
    const ctx = setup();
    await ctx.spaceStore.sweep();
    const before = fs.readFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), 'utf8');
    // 在 t1 空间放一张卷
    const store = JSON.parse(before);
    store.paperTree.nodes.push({ id: 'T1P', type: 'paper', name: '张老师卷', parent: 'own-U-t1', ids: ['Q1', 'Q2'] });
    fs.writeFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), JSON.stringify(store, null, 2));

    const raw = fs.readFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), 'utf8');
    const teacherView = JSON.parse(ctx.spaceStore.filterPapersResponse(raw, { id: 'U-t1', role: 'teacher' }));
    const ids = teacherView.paperTree.nodes.map((n) => n.id);
    assert.ok(ids.includes('own-U-t1') && ids.includes('T1P'), '可见自己空间');
    assert.equal(ids.includes('own-U-t2'), false, '看不到他人空间根');
    assert.equal(ids.includes('teachers-spaces'), false, '教师视图看不到系统组');
    assert.equal(teacherView.paperTree.nodes.find((n) => n.id === 'own-U-t1').parent, null, '教师视图本人根提到顶层');
    assert.ok(ids.includes('PF') && ids.includes('P1'), '公共域可见');
    assert.equal(teacherView.paperTree.nodes.find((n) => n.id === 'T1P')._pb4Writable, true);
    assert.equal(teacherView.paperTree.nodes.find((n) => n.id === 'own-U-t1')._pb4Writable, false);
    assert.equal(teacherView.paperTree.nodes.find((n) => n.id === 'own-U-t1')._pb4Target, true, '本人根可作为落点');
    assert.equal(teacherView.paperTree.nodes.find((n) => n.id === 'P1')._pb4Writable, false);
    assert.equal(teacherView.stats.papers, 2, 'stats 按可见重算（公共 P1 + 自己 T1P）');

    const adminView = JSON.parse(ctx.spaceStore.filterPapersResponse(raw, { id: 'U-admin', role: 'admin' }));
    const aIds = adminView.paperTree.nodes.map((n) => n.id);
    assert.ok(aIds.includes('teachers-spaces'), '管理员可见系统组');
    assert.ok(aIds.includes('own-U-t2') && aIds.includes('own-U-t1') && aIds.includes('T1P'));
    const groupNode = adminView.paperTree.nodes.find((n) => n.id === 'teachers-spaces');
    assert.equal(groupNode._pb4Writable, false);
    assert.equal(groupNode._pb4Target, false, '系统组不可作为落点');
    const rootT2 = adminView.paperTree.nodes.find((n) => n.id === 'own-U-t2');
    assert.equal(rootT2._pb4OwnerName.length > 0, true, '管理员视图带所有者显示名');
    assert.equal(rootT2._pb4Writable, false);
    assert.equal(rootT2._pb4Target, false, '锁定根不作为落点');
    assert.equal(rootT2.parent, 'teachers-spaces');
    assert.equal(adminView.paperTree.nodes.find((n) => n.id === 'T1P')._pb4Writable, true, '管理员可管理教师空间内节点');

    // 读过滤是纯输出变换：磁盘文件未变
    assert.equal(fs.readFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), 'utf8'), raw);
});

test('filterPapersResponse：损坏/非 JSON 原文返回；countsFor 统计根下节点', async () => {
    const ctx = setup();
    assert.equal(ctx.spaceStore.filterPapersResponse('{bad', { id: 'U-t1', role: 'teacher' }), '{bad');
    await ctx.spaceStore.sweep();
    const store = ctx.readFile();
    store.paperTree.nodes.push(
        { id: 'T1F', type: 'folder', name: '夹', parent: 'own-U-t1' },
        { id: 'T1P2', type: 'paper', name: '卷2', parent: 'T1F', ids: ['Q1'] }
    );
    fs.writeFileSync(path.join(ctx.dataRoot, '工具箱', '试卷', 'papers.json'), JSON.stringify(store, null, 2));
    const counts = ctx.spaceStore.countsFor('U-t1');
    assert.equal(counts.papers, 1);
    assert.equal(counts.folders, 1, '根自身不计入 folders');
    assert.equal(ctx.spaceStore.rootOf('U-t1').id, 'own-U-t1');
    assert.equal(ctx.spaceStore.rootOf('U-nope'), null);
});
